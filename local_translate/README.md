# VideoTrans 本地 bilibili / Index-Translate 2B 离线翻译服务指南

[IndexTeam/Index-Translate-2B](https://huggingface.co/IndexTeam/Index-Translate-2B) 是 Bilibili 开源的 2B 参数专精翻译模型（Apache-2.0、基于 Qwen3.5、支持 150 种语言与口语/梗/字幕约束翻译）。

VideoTrans 已内置 **Index-Translate 2B 官方对齐提示词**（单轮 user 消息、`temperature=0`、`enable_thinking=false` 及批量 `instTrans` 字幕硬约束），任选下面一种方式在本地启动 OpenAI 兼容服务（端口 `8000`）即可零配置直连：

## 方式一：macOS Apple Silicon 推荐（`llama-server`，约 1.5 GB 内存，含原生离线视觉译图）

```bash
brew install llama.cpp
llama-server \
  -hf mradermacher/Index-Translate-2B-GGUF:Q4_K_M \
  --host 127.0.0.1 --port 8000 --ctx-size 8192 --reasoning-budget 0
```
> 若手动指定本地 GGUF，同时挂载 `--mmproj Index-Translate-2B.mmproj-Q8_0.gguf` 即可开启 **100% 断网离线看图直译**（无需 `ocr.space`）。

## 方式二：macOS Apple Silicon MLX 原生加速（`mlx-lm`，4-bit）

```bash
pip install mlx-lm
mlx_lm.server \
  --model zerodegress/Index-Translate-2B-MLX-4bit \
  --host 127.0.0.1 --port 8000
```

## 方式三：CUDA GPU 服务器（官方 `vLLM`）

```bash
pip install -U vllm
vllm serve IndexTeam/Index-Translate-2B \
  --served-model-name IndexTeam/Index-Translate-2B \
  --host 127.0.0.1 --port 8000 --max-model-len 32768
```

## 在 VideoTrans 中启用

1. 打开插件弹窗 → **引擎与 API 配置**
2. 在「1. 文本与图片翻译引擎」点击 **「Index-Translate 2B」** 预设（自动填入 `http://127.0.0.1:8000/v1/chat/completions` 与 `IndexTeam/Index-Translate-2B`，API Key 留空即可）
3. 点击 **「测翻译」** 验证连通，再点 **「保存配置」**。
