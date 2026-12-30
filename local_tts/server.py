import io
import os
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
    return {"ok": True, "engine": "neutts-mini-1", "ready": _tts is not None, "default_voice": DEFAULT_VOICE}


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
