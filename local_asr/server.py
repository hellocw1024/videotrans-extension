import os
import tempfile
import threading
from fastapi import FastAPI, File, Form, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from faster_whisper import WhisperModel
import uvicorn

HOST = "127.0.0.1"
PORT = 8765
# base 模型兼顾速度与准确率（约 140MB），如需更高精度可改为 small
DEFAULT_MODEL = os.environ.get("WHISPER_MODEL", "base")

app = FastAPI(title="VideoTrans Local Whisper ASR")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

_model = None
_model_name = None
_model_lock = threading.Lock()


def get_model(model_name: str = DEFAULT_MODEL) -> WhisperModel:
    global _model, _model_name
    target = model_name if model_name in ("tiny", "base", "small", "medium", "large-v3", "turbo") else DEFAULT_MODEL
    with _model_lock:
        if _model is None or _model_name != target:
            print(f"[VideoTrans ASR] 正在加载本地 Whisper 模型: {target}（首次运行会自动下载，请稍候）...", flush=True)
            _model = WhisperModel(target, device="cpu", compute_type="int8")
            _model_name = target
            print(f"[VideoTrans ASR] 模型 {target} 加载完成，随时可识别！", flush=True)
        return _model


@app.get("/health")
def health():
    return {"ok": True, "model": _model_name or DEFAULT_MODEL, "ready": _model is not None}


@app.post("/v1/audio/transcriptions")
async def transcribe(
    file: UploadFile = File(...),
    model: str = Form(DEFAULT_MODEL),
    language: str = Form(None),
    response_format: str = Form("json"),
):
    suffix = os.path.splitext(file.filename or "segment.webm")[1] or ".webm"
    data = await file.read()
    if len(data) < 1000:
        return {"text": "", "segments": []} if response_format == "verbose_json" else {"text": ""}

    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
        tmp.write(data)
        tmp_path = tmp.name

    try:
        whisper_model = get_model(model)
        lang_arg = language if language and language != "auto" else None
        segments_iter, _info = whisper_model.transcribe(
            tmp_path,
            language=lang_arg,
            beam_size=1,
            vad_filter=True,
            condition_on_previous_text=False,
        )
        seg_list = []
        texts = []
        for seg in segments_iter:
            t = (seg.text or "").strip()
            if not t:
                continue
            texts.append(t)
            seg_list.append({
                "start": round(float(seg.start), 2),
                "end": round(float(seg.end), 2),
                "text": t,
            })
        text = " ".join(texts).strip()
        if response_format == "verbose_json":
            return {"text": text, "segments": seg_list}
        return {"text": text}
    finally:
        try:
            os.remove(tmp_path)
        except OSError:
            pass


if __name__ == "__main__":
    # 启动时预加载模型，避免第一句视频识别等待过久
    get_model(DEFAULT_MODEL)
    print(f"[VideoTrans ASR] 本地语音识别服务已启动：http://{HOST}:{PORT}", flush=True)
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning")
