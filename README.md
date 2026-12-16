<div align="center">
  <img src="icons/icon128.png" width="88" height="88" alt="VideoTrans Logo" />
  <h1>VideoTrans 双语视频与图片翻译</h1>
  <p><b>Chrome Manifest V3 插件 · 零构建开箱即用 · 原位双语字幕 / 无字幕 0 延迟预转写 / 20+ 音色中文配音 / 网页一键译图</b></p>
  <p>
    <a href="https://github.com/hellocw1024/videotrans-extension/releases/download/v1.1.0/VideoTrans-Tutorial-1080p-zh.mp4"><b>▶ 观看 1080p 动态实操视频教程</b></a>
    &nbsp;·&nbsp;
    <a href="https://github.com/hellocw1024/videotrans-extension/releases/tag/v1.1.0"><b>📦 下载 v1.1.0 插件安装包</b></a>
    &nbsp;·&nbsp;
    <a href="#30-秒极速安装"><b>⚡ 快速安装指南</b></a>
  </p>
</div>

---

## 🎬 动态实操视频教程（1080p@30fps · Gemini 中文配音 + Lyria 配乐）

点击下方封面直接观看或下载完整 **02:40** 高清实操教程（托管于 GitHub Release `v1.1.0`，免克隆大文件）：

<p align="center">
  <a href="https://github.com/hellocw1024/videotrans-extension/releases/download/v1.1.0/VideoTrans-Tutorial-1080p-zh.mp4" title="点击观看 VideoTrans 1080p 动态实操视频教程">
    <img src="docs/tutorial-poster.png" alt="VideoTrans 1080p 动态实操视频教程封面" width="100%" />
  </a>
</p>

<details>
<summary><b>📑 展开 8 幕教程时间戳目录（00:00 – 02:40）</b></summary>

| 时间 | 章节 | 演示内容 |
| :--- | :--- | :--- |
| `00:00` | **01 · 全景亮相** | 核心能力总览与点击红色「译」图标瞬间点亮双语字幕 |
| `00:18` | **02 · 极速安装** | `chrome://extensions/` 开启开发者模式加载与置顶图标 |
| `00:34` | **03 · 引擎配置** | DeepSeek / Gemini / Groq 一键预设、15 句批量上下文与语音连通实测 |
| `00:55` | **04 · 软字幕实操** | YouTube / X 原生 CC 软字幕识别、「仅显示中文」原位无缝替换 |
| `01:16` | **05 · 无字幕黑科技** | ≤4 分钟短视频纯音轨 0 延迟预转写、IndexedDB 秒开与 Groq 429 容错 |
| `01:39` | **06 · 影院级微调** | 悬停微控条、4 套电影主题切换、字号调节与按站点持久化拖拽记忆 |
| `02:02` | **07 · 沉浸式配音** | 20+ 高清中文音色选择、FIFO 完整顺序朗读不掐断与 200ms 柔压原声 |
| `02:24` | **08 · 译图与开源** | 网页大图 / X 截图悬停与右键一键译图、复制译文与开源地址 |

</details>

---

## ✨ 核心特性

- **YouTube / X 原生 CC 软字幕原位双语**：自动识别视频内嵌 CC 软字幕（绝不误开语音识别），支持 12 句上下文批量预翻译、句间停留延展（2.8s）与无占位闪烁；开启**「仅显示中文」**时自动隐藏原英文字幕并在原位精准替换，零重影。
- **无字幕短视频 0 延迟预转写 + 实时识别双引擎**：
  - 点击视频右下角红色**「译」**图标直接捕获当前视频音频，告别繁琐权限弹窗；
  - **≤4 分钟短视频**：后台自动提取纯音轨整段带时间戳预转写（约 2–3 秒完成），全片毫秒级同步并写入 **IndexedDB 持久缓存**（拖动进度条与二次观看秒开）；
  - **长视频 / 直播**：自动切换低延迟 VAD 语音流实时识别，并内置 **Groq 429 双模型自动切换（`whisper-large-v3-turbo` ↔ `whisper-large-v3`）+ 本地 Whisper（`127.0.0.1:8765`）容错降级**。
- **影院级悬浮微控条与 4 套主题**：鼠标悬停字幕即现微控条，1 秒切换**黑底胶囊 / 电影无底黑描边 / 磨砂玻璃 / 高对比影院黄字**、调节字号与开关配音；支持任意拖拽定位并按站点持久化记忆（双击复位），全屏自动跟随。
- **20+ 音色中文配音（严格 FIFO 完整顺序不掐断）**：自动扫描 Apple Premium 高清音色与 Google 云端中文音色（普通话男女声、台湾国语、粤语），朗读时以 **200ms 柔和淡出**将原视频音量压低至设定比例（默认 18%），严格按队列完整读完每句话再顺接下一句，绝不半句掐断。
- **网页图片一键翻译**：鼠标悬停在网页大图（≥120×120px）右上角点击**「译图」**，或在任意图片上**右键 → VideoTrans：翻译此图片为中文**；配置 Gemini / OpenAI 等视觉模型时直连多模态翻译，未配 Key 自动回退**免费 OCR + 免费翻译**。
- **一键预设与连通性实测**：内置免费 Google、DeepSeek、Gemini、OpenAI、Ollama 与 Groq 免费云端 / 本地 Whisper 一键预设；支持 **15 句上下文批量翻译**与一键发送测试音频实测语音识别延迟。

---

## ⚡ 30 秒极速安装

1. 前往 [**Releases v1.1.0**](https://github.com/hellocw1024/videotrans-extension/releases/tag/v1.1.0) 下载 `VideoTrans-v1.1.0-chrome.zip` 并解压（或直接 `git clone https://github.com/hellocw1024/videotrans-extension.git`）。
2. 打开 Chrome 浏览器，地址栏输入 `chrome://extensions/` 并回车。
3. 打开右上角 **「开发者模式」** 开关，点击左上角 **「加载已解压的扩展程序」**，选择插件根目录即可完成安装。
4. 点击浏览器右上角拼图图标，将红色 **「译」** 图标固定到工具栏；后续更新代码后点击扩展卡片右下角 **刷新图标** 即可生效。

### 推荐配置（免费免绑卡）
- **带字幕视频**：安装即用，默认走免费 Google 翻译；如需电影级上下文连贯翻译，可在弹窗「引擎与 API 配置」一键点选 **DeepSeek** 或 **Gemini**。
- **无字幕视频**：前往 [console.groq.com/keys](https://console.groq.com/keys) 免费申请 `gsk_` 密钥，在弹窗一键点选 **「Groq 免费云端」** 填入密钥，点击 **「测语音识别」** 显示绿勾后保存即可。
