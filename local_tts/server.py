import base64
import io
import json
import os
import subprocess
import tempfile
import threading
from typing import Optional

# 默认关闭匿名遥测，保障本机隐私
os.environ.setdefault("NEUTTS_TELEMETRY", "0")

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from pydantic import BaseModel
import soundfile as sf
import uvicorn

HOST = os.environ.get("NEUTTS_HOST", "127.0.0.1")
PORT = int(os.environ.get("NEUTTS_PORT", "8766"))
DEFAULT_VOICE = os.environ.get("NEUTTS_VOICE", "mei")  # 中文内置音色: mei (女), wei (男), hao (男)
MODEL_DIR = os.environ.get("NEUTTS_MODEL_DIR", "").strip()
REF_AUDIO = os.environ.get("NEUTTS_REF_AUDIO", "").strip()
REF_TEXT = os.environ.get("NEUTTS_REF_TEXT", "").strip()

app = FastAPI(title="VideoTrans Local NeuTTS Mini 1 Server")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

_tts = None
_tts_lock = threading.Lock()
_cloned_codes = None


class SpeechRequest(BaseModel):
    model: Optional[str] = "neutts-mini-1"
    input: str
    voice: Optional[str] = DEFAULT_VOICE
    language: Optional[str] = "zh"
    speed: Optional[float] = 1.0
    response_format: Optional[str] = "wav"


class OcrRequest(BaseModel):
    base64: str
    mime_type: Optional[str] = "image/jpeg"


MAC_OCR_BIN = os.environ.get(
    "VIDEOTRANS_MAC_OCR_BIN",
    os.path.expanduser("~/.local/share/videotrans/mac_ocr"),
)


def get_tts():
    global _tts, _cloned_codes
    with _tts_lock:
        if _tts is None:
            from neutts import NeuTTSMini

            print("[VideoTrans NeuTTS] 正在加载 NeuTTS Mini 1（Mac M2+ 将自动启用 Neural Engine）...", flush=True)
            _tts = NeuTTSMini(MODEL_DIR) if MODEL_DIR else NeuTTSMini()
            if REF_AUDIO and os.path.exists(REF_AUDIO):
                print(f"[VideoTrans NeuTTS] 正在编码参考音色: {REF_AUDIO}", flush=True)
                _cloned_codes = _tts.encode_reference(REF_AUDIO)
            print("[VideoTrans NeuTTS] 模型就绪，随时可配音！", flush=True)
        return _tts


@app.get("/health")
def health():
    return {
        "ok": True,
        "engine": "neutts-mini-1",
        "ready": _tts is not None,
        "default_voice": DEFAULT_VOICE,
        "mac_ocr": os.path.isfile(MAC_OCR_BIN) and os.access(MAC_OCR_BIN, os.X_OK),
    }


_ocr_proc = None
_ocr_lock = threading.Lock()


def _ensure_ocr_daemon():
    global _ocr_proc
    if _ocr_proc is not None and _ocr_proc.poll() is None:
        return _ocr_proc
    _ocr_proc = subprocess.Popen(
        [MAC_OCR_BIN, "--daemon"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        bufsize=1,
    )
    return _ocr_proc


def _run_warm_ocr(image_path: str) -> dict:
    global _ocr_proc
    with _ocr_lock:
        for attempt in range(2):
            proc = _ensure_ocr_daemon()
            try:
                assert proc.stdin is not None and proc.stdout is not None
                proc.stdin.write(image_path + "\n")
                proc.stdin.flush()
                line = proc.stdout.readline()
                if not line:
                    raise RuntimeError("mac_ocr daemon closed")
                return json.loads(line)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
                _ocr_proc = None
                if attempt == 1:
                    raise


@app.post("/v1/ocr")
def ocr_image(req: OcrRequest):
    if not os.path.isfile(MAC_OCR_BIN) or not os.access(MAC_OCR_BIN, os.X_OK):
        raise HTTPException(status_code=501, detail="mac_ocr binary not installed")
    raw_b64 = (req.base64 or "").strip()
    if not raw_b64:
        raise HTTPException(status_code=400, detail="empty base64 image")
    if "," in raw_b64 and raw_b64.startswith("data:"):
        raw_b64 = raw_b64.split(",", 1)[1]

    try:
        img_bytes = base64.b64decode(raw_b64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"invalid base64: {exc}")

    ext = ".png" if "png" in (req.mime_type or "").lower() else ".jpg"
    tmp_path = ""
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as tmp:
            tmp.write(img_bytes)
            tmp_path = tmp.name

        data = _run_warm_ocr(tmp_path)
        if data.get("error"):
            raise HTTPException(status_code=500, detail=str(data["error"])[:200])
        return {
            "ok": True,
            "width": data.get("width", 0),
            "height": data.get("height", 0),
            "text": data.get("text", ""),
            "lineBoxes": data.get("lineBoxes", []),
        }
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


@app.post("/v1/audio/speech")
def create_speech(req: SpeechRequest):
    text = (req.input or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="input text is empty")

    tts = get_tts()
    voice = (req.voice or DEFAULT_VOICE).strip()
    lang = (req.language or "zh").strip()

    with _tts_lock:
        if _cloned_codes is not None and voice == "clone":
            wav = tts.infer(text, ref_codes=_cloned_codes, ref_text=REF_TEXT, language=lang)
        else:
            wav = tts.infer(text, speaker=voice, language=lang)

    buf = io.BytesIO()
    sf.write(buf, wav, tts.sample_rate, format="WAV", subtype="PCM_16")
    return Response(content=buf.getvalue(), media_type="audio/wav")


if __name__ == "__main__":
    get_tts()
    print(f"[VideoTrans NeuTTS] 本地中文配音服务已启动：http://{HOST}:{PORT}/v1/audio/speech", flush=True)
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning")
