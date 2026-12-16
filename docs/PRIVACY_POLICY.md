# Privacy Policy — VideoTrans (VideoTrans 双语视频与图片翻译)

**Last Updated:** 2026-12-16

VideoTrans ("the Extension") is an open-source Chrome browser extension for bilingual video subtitles, speech-to-text transcription for uncaptioned videos, Chinese voice dubbing, and webpage image translation. We respect your privacy and do **not** operate any developer-owned backend server, analytics service, or advertising tracker.

---

## 1. What Data Is Processed & Stored

VideoTrans only processes data when you explicitly enable or trigger a feature:

1. **User Settings & Preferences** (`chrome.storage.sync`):
   - Subtitle display mode (bilingual or Chinese-only), subtitle theme, font size, voiceover toggle, voice selection, speech rate, background volume level, selected translation/ASR provider presets, and optional user-provided API keys/endpoints.
   - Because Chrome Sync (`chrome.storage.sync`) is used to keep your settings consistent across your signed-in Chrome browsers, these preferences are transmitted to and stored on Google's Chrome Sync servers under your Google Account.
2. **Per-Site Subtitle Position** (`chrome.storage.local`):
   - Saved drag-and-drop subtitle coordinates per website hostname, stored locally on your device only.
3. **Local Subtitle Cache** (`IndexedDB`):
   - Previously transcribed and translated subtitle tracks for videos you watched, stored locally on your device to enable instant loading on replay or timeline scrubbing.
4. **User-Initiated Website Content** (transmitted only on demand to your selected provider):
   - **Video Subtitle Text**: When you activate video translation on a captioned video, caption lines from the active video are sent to your chosen translation engine to generate Chinese translations.
   - **Video Audio Clips**: When you activate translation on an uncaptioned video, audio from the active video/tab is captured and sent to your chosen speech-to-text (ASR) endpoint (e.g., Groq Whisper, OpenAI Whisper, or your own local Whisper server at `127.0.0.1:8765`).
   - **Selected Webpage Images**: When you click the hover "译图" button or use the right-click "Translate image" menu on an image, that specific image is sent to your chosen vision model (or the free OCR + translation fallback) to extract and translate text.

**We do NOT collect:** personally identifiable information, health information, financial or payment information, personal communications, location data, general web browsing history, keystrokes, or background activity.

---

## 2. Third-Party Services

VideoTrans sends user-initiated content **directly from your browser** to the third-party (or local) service you select. No data passes through any server owned by the VideoTrans developers.

Depending on your configuration, the following services may receive only the specific text, audio segment, or image you choose to translate:

- **Google Translate** (default free text translation): [Google Privacy Policy](https://policies.google.com/privacy)
- **OCR.space** (default free OCR fallback for image translation when no Vision API key is set): [OCR.space Privacy Policy](https://ocr.space/privacy)
- **Groq** (optional user-configured Whisper ASR): [Groq Privacy Policy](https://groq.com/privacy-policy/)
- **Google Gemini API** (optional user-configured translation/vision): [Google AI Terms & Privacy](https://ai.google.dev/gemini-api/terms)
- **DeepSeek API** (optional user-configured translation): [DeepSeek Privacy Policy](https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html)
- **OpenAI API** (optional user-configured translation/vision/Whisper): [OpenAI Privacy Policy](https://openai.com/policies/privacy-policy)
- **Local Services** (`http://127.0.0.1:11434` Ollama / `http://127.0.0.1:8765` Local Whisper): Stays 100% on your local machine; no off-device transmission occurs.

---

## 3. Data Sharing & Selling

- We **never sell** user data to third parties.
- We **never use** user data for advertising, profiling, creditworthiness, lending, or any purpose unrelated to the extension's single purpose of video and image translation.
- We **never collect** telemetry, crash reports, or usage analytics.

---

## 4. Data Retention & User Controls

- Settings in `chrome.storage.sync`, local coordinates in `chrome.storage.local`, and cached subtitles in `IndexedDB` remain stored until you clear them or uninstall the extension.
- You can remove all saved API keys at any time in the extension popup ("引擎与 API 配置" → clear fields → Save), or delete all locally stored data by uninstalling VideoTrans or clearing site/extension storage in Chrome Settings.
- All third-party API providers retain or discard request data according to their own published privacy policies linked above.

---

## 5. Changes to This Policy

If our data handling practices change in a future release, we will update this document and the "Last Updated" date above, and reflect the change in the release notes and Chrome Web Store listing.

---

## 6. Contact

For privacy questions, data concerns, or security reports, please open an issue on our public repository:
- **GitHub Issues:** https://github.com/hellocw1024/videotrans-extension/issues
- **Repository:** https://github.com/hellocw1024/videotrans-extension

---

# 隐私政策（中文版）— VideoTrans 双语视频与图片翻译

**最后更新日期：** 2026-12-16

VideoTrans 是一款开源 Chrome 浏览器扩展，用于提供视频双语字幕、无字幕视频语音识别翻译、中文语音配音与网页图片翻译。开发者**不运营任何自建后端服务器、统计追踪服务或广告系统**。

1. **处理与存储的数据**：
   - **用户配置**（`chrome.storage.sync`）：字幕模式、主题、字号、配音音色与语速、原声压低比例、翻译/语音识别预设以及您主动填入的 API Key。使用 Chrome 同步存储以在您的多个 Chrome 设备间同步配置（由您的 Google 账号托管）。
   - **站点字幕坐标**（`chrome.storage.local`）：您拖拽调整后的字幕位置，仅保存在本地设备。
   - **本地字幕缓存**（`IndexedDB`）：已转写/翻译的短视频字幕缓存，仅保存在本地设备，用于二次播放秒开。
   - **用户主动触发的网页内容**：仅在您主动点击「译」或「译图」后，将当前视频字幕文本、音频片段或选定图片直接发送至您选择的翻译 / OCR / 语音识别服务（或您本机的 `127.0.0.1` 本地模型）。
2. **绝不收集的数据**：本扩展不收集身份信息、健康信息、财务信息、个人通讯、地理位置、常规浏览历史、键盘输入或任何后台埋点遥测，绝不向第三方出售用户数据。
3. **数据控制与删除**：您随时可在扩展弹窗清空 API Key，或通过卸载扩展 / 清除浏览器扩展存储彻底删除全部本地与同步配置。
4. **联系方式**：如有任何隐私疑问，请通过 https://github.com/hellocw1024/videotrans-extension/issues 联系我们。
