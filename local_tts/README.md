# VideoTrans 本机 NeuTTS Mini 1 高拟真中文配音服务

基于 [neuphonic/neutts](https://github.com/neuphonic/neutts)（Open TTS 榜一、80 MB、47 ms 首音延迟、支持 Apple Neural Engine），对外暴露与 OpenAI `/v1/audio/speech` 完全兼容的本机 HTTP 接口。

## 快速启动（macOS / Linux / Windows，Python 3.10+）

1. **安装依赖**（无需 PyTorch / GPU）：
   ```bash
   cd local_tts
   python3 -m venv .venv && source .venv/bin/activate
   pip install neutts fastapi uvicorn soundfile
   ```

2. **首次登录 HuggingFace 同意模型协议**（NeuTTS Mini 1 为 gated 仓库，仅需一次）：
   - 浏览器打开 https://huggingface.co/neuphonic/neutts-mini-1 点击 Agree
   - 终端运行 `hf auth login` 粘贴你的只读 Token

3. **启动本地配音服务**：
   ```bash
   python server.py
   ```
   服务将监听 `http://127.0.0.1:8766/v1/audio/speech`。

4. **在 VideoTrans 弹窗中启用**：
   - 打开「显示与配音」→ 开启「中文语音配音朗读」
   - 配音引擎选择 **「本地 NeuTTS / OpenAI 兼容 TTS」** → 点 **「本地 NeuTTS Mini 1」** 预设 → 点 **「试听中文配音」**。

## 内置中文音色

- `mei`：中文女声（默认）
- `wei`：中文男声
- `hao`：中文男声

## 进阶：5 秒自定义音色克隆

```bash
NEUTTS_REF_AUDIO=./my_voice.wav NEUTTS_REF_TEXT="参考音频对应的文字" python server.py
```
启动后在插件弹窗将「音色名称」改为 `clone` 即可用自定义声线朗读中文字幕。
