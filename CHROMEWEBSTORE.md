# Chrome Web Store Listing — VideoTrans 双语视频与图片翻译

> Last Updated: 2026-12-16

## Store Listing

**Extension Name** [REQUIRED]
<!-- Must match manifest.json "name". Max 75 characters. -->
VideoTrans 双语视频与图片翻译

**Short Description** [REQUIRED]
<!-- Max 132 characters. Shown in search results and tiles. Be specific about function. -->
YouTube/X 视频原位双语字幕、无字幕短视频0延迟预转写、20+音色完整顺序中文配音与网页图片一键翻译。

**Detailed Description** [REQUIRED]
<!-- Plain text only (CWS strips markdown). User benefits only — no implementation details. -->
VideoTrans 是一款面向外语视频观看与外文网页阅读的沉浸式双语翻译插件，帮助你在 YouTube、X (Twitter) 及全网网页上零障碍获取中文信息。

核心功能一览：

视频原位双语字幕与仅中文替换
自动识别 YouTube 与 X 视频自带的英文软字幕，实时生成流畅的双语对照字幕并柔和隐藏原字幕避免重影；切换到「仅显示中文」模式后，直接在原英文字幕位置用紧凑中文字幕原位替换，支持句间停留延展，阅读更轻松。

无字幕短视频 0 延迟预转写
遇到没有自带字幕的英文短视频，直接点击视频右下角的红色「译」图标即可自动识别语音并翻译。4 分钟以内的短视频会在后台快速完成整段带时间戳预转写并自动缓存，拖动进度条与再次观看均可毫秒级同步；长视频与直播自动切换低延迟实时识别，并内置云端备用模型与本地语音服务自动容错切换。

影院级悬浮微控条与 4 套字幕主题
鼠标悬停在字幕上即可呼出悬浮微控条，无需打开弹窗就能 1 秒切换黑底胶囊、电影无底黑描边、磨砂玻璃和高对比影院黄字 4 套主题，随时调节字号、开关配音或复制当前字幕。支持按住字幕自由拖拽定位并按网站自动记住位置，双击即可复位，全屏观看自动跟随。

20+ 音色中文配音（完整顺读不掐断）
开启中文配音后，可从 20 多种高清普通话男女声、台湾国语与粤语中自由挑选并调节语速。朗读时自动将原视频音量平滑压低，严格按顺序完整读完每一句话再顺接下一句，绝不出现半句被打断的情况。

网页大图与外文截图一键译图
鼠标悬停在网页大图、X 推文截图或英文图表右上角点击「译图」，或右键任意图片选择翻译，即可快速识别图中文字并弹出可拖拽的中文译文卡片，支持一键复制。未填写任何密钥时开箱可用免费引擎，也可一键切换 DeepSeek、Gemini、OpenAI 或 Groq 免费云端服务并支持一键实测连通性。

快速上手步骤：
1. 安装后将红色「译」图标固定到 Chrome 工具栏。
2. 打开任意 YouTube 或 X 英文视频，点击视频右下角控制栏的红色「译」图标即可开启双语字幕。
3. 如需翻译无字幕视频，点击工具栏图标进入「引擎与 API 配置」，一键选择 Groq 免费云端预设并填入免费申请的密钥，点击「测语音识别」验证通过后保存即可。
4. 浏览外文网页或推文截图时，悬停图片右上角点击「译图」即可查看中文译文。

隐私与权限说明：
VideoTrans 开源透明，不设任何开发者服务器，不收集浏览历史，不植入广告或统计追踪。仅在你主动开启翻译时，将当前视频字幕、音频或选定图片直接发送给你选择的翻译或语音识别服务。

问题反馈与开源仓库：
https://github.com/hellocw1024/videotrans-extension

---

**Detailed Description (English — Optional Secondary Locale)**
VideoTrans brings bilingual video subtitles, fast speech-to-text transcription for uncaptioned videos, natural Chinese voice dubbing, and one-click webpage image translation directly to Chrome.

Key Features:

Bilingual & Chinese-Only In-Video Subtitles
Automatically detects captions on YouTube and X (Twitter) videos and displays smooth bilingual subtitles without overlapping the original captions. Switch to Chinese-only mode to seamlessly replace original English captions in place with extended reading time between lines.

Zero-Latency Transcription for Uncaptioned Videos
Click the red translate icon on any uncaptioned video to start automatic speech recognition and translation. Short videos under 4 minutes are pre-transcribed with precise timestamps and cached locally for instant playback and scrubbing; longer videos and livestreams use low-latency real-time recognition with automatic fallback.

Cinema Subtitle Themes & Hover Controls
Hover over subtitles to instantly switch between 4 visual themes (Capsule, Cinema Stroke, Frosted Glass, and High-Contrast Yellow), adjust font size, toggle voiceover, or copy text. Drag subtitles anywhere on the video with per-site position memory and fullscreen support.

20+ Chinese Dubbing Voices with Smooth Audio Ducking
Choose from over 20 high-definition Chinese voices (Mandarin, Taiwanese, and Cantonese). Original video audio gently ducks while dubbing plays, and every sentence is spoken completely in order without cutting off mid-sentence.

One-Click Webpage Image Translation
Hover over large images, charts, or screenshots and click the translate button — or right-click any image — to extract and translate text into Chinese in a draggable result card with one-click copy. Works out of the box with free defaults, and includes one-click presets for DeepSeek, Gemini, OpenAI, Groq, and local servers.

Privacy:
VideoTrans is open source, has no developer backend, and never tracks your browsing history. Content is only sent directly to the translation or speech-to-text provider you choose when you actively trigger translation.

Support & Source Code:
https://github.com/hellocw1024/videotrans-extension

**Category** [REQUIRED]
Accessibility

**Single Purpose** [REQUIRED]
Translates web video subtitles, video speech audio, and webpage images into Chinese directly inside the browser.

**Primary Language** [REQUIRED]
Chinese (Simplified)

---

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `icons/icon128.png` |
| Screenshot 1 [REQUIRED] | 1280×800 PNG (24-bit RGB) | ✅ Ready | `store-assets/screenshot-1-bilingual-subtitles.png` |
| Screenshot 2 [RECOMMENDED] | 1280×800 PNG (24-bit RGB) | ✅ Ready | `store-assets/screenshot-2-zero-latency-asr.png` |
| Screenshot 3 [RECOMMENDED] | 1280×800 PNG (24-bit RGB) | ✅ Ready | `store-assets/screenshot-3-cinema-themes.png` |
| Screenshot 4 | 1280×800 PNG (24-bit RGB) | ✅ Ready | `store-assets/screenshot-4-chinese-dubbing.png` |
| Screenshot 5 | 1280×800 PNG (24-bit RGB) | ✅ Ready | `store-assets/screenshot-5-image-translate-presets.png` |
| Small Promo Tile [RECOMMENDED] | 440×280 PNG (24-bit RGB) | ✅ Ready | `store-assets/promo-small-440x280.png` |
| Marquee Promo Tile | 1400×560 PNG (24-bit RGB) | ✅ Ready | `store-assets/promo-marquee-1400x560.png` |

### Screenshot Notes
1. `screenshot-1-bilingual-subtitles.png`: Shows bilingual subtitles and "Chinese-only in-place replacement" active inside a video player with the red translate control button.
2. `screenshot-2-zero-latency-asr.png`: Demonstrates the 0-latency pre-transcription pipeline for uncaptioned short videos with timestamp sync and fallback protection.
3. `screenshot-3-cinema-themes.png`: Highlights the floating subtitle hover mini-bar, High-Contrast Cinema Yellow theme on light video backgrounds, font scaling, and drag memory.
4. `screenshot-4-chinese-dubbing.png`: Showcases the non-interrupting sequential Chinese voiceover queue with real-time audio ducking monitor.
5. `screenshot-5-image-translate-presets.png`: Shows webpage chart/screenshot hover-to-translate result card alongside one-click translation & ASR provider presets.

---

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `storage` | permissions | Saves user preferences (subtitle display mode, theme, font size, voiceover settings, selected translation/ASR presets, and optional user API keys) in Chrome Sync storage, and stores per-site subtitle drag positions in local storage so settings persist across sessions. |
| `activeTab` | permissions | Grants temporary access to the currently active browser tab when the user clicks the extension toolbar icon or context menu so the extension can detect active videos, apply translation settings, or trigger image translation on the current page. |
| `tabCapture` | permissions | Captures audio from the currently playing browser tab only when the user explicitly activates speech-to-text translation on an uncaptioned video or livestream, allowing the extension to transcribe spoken audio into bilingual subtitles while keeping original audio audible. |
| `offscreen` | permissions | Hosts an offscreen audio processing document required by Manifest V3 to read and chunk captured tab audio streams with voice-activity detection when transcribing uncaptioned videos or livestreams. |
| `contextMenus` | permissions | Adds the "VideoTrans：翻译此图片为中文" right-click context menu item on webpage images so users can translate any image on demand. |
| `<all_urls>` | host_permissions | Required for two core user-initiated features that work across the open web: (1) Translating webpage images via the hover "译图" button or right-click menu on any site requires fetching cross-origin image bytes cleanly without CORS canvas blocking; (2) Translating HTML5 videos and calling user-selected translation/ASR endpoints (such as Google Translate, OCR.space, Groq, DeepSeek, Gemini, OpenAI, or custom OpenAI-compatible/local endpoints) requires host access to the active video page and configured API hosts. No data is read or transmitted unless the user explicitly enables or clicks translate. |

---

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** Yes (only user-initiated Website Content and extension settings synced via Chrome Sync — zero developer server collection)

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Personally identifiable info | No | No | — | No |
| Health info | No | No | — | No |
| Financial info | No | No | — | No |
| Authentication info | No | No | — | No |
| Personal communications | No | No | — | No |
| Location | No | No | — | No |
| Web history | No | No | — | No |
| User activity | No | No | — | No |
| Website content | Yes | Yes (only when user initiates translation) | Video subtitles, video audio clips, or user-selected images are sent directly to the user's chosen translation/OCR/ASR provider solely to return Chinese translations | Only to the specific translation/OCR/ASR API chosen by the user (e.g., Google Translate, OCR.space, or user-configured API key provider); never to any developer server |

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

---

## Privacy Policy

**Privacy Policy URL** [REQUIRED]
https://github.com/hellocw1024/videotrans-extension/blob/main/docs/PRIVACY_POLICY.md

---

## Distribution

**Visibility**: Public
**Regions**: All regions

## Developer Info

**Publisher Name** [REQUIRED]
`[Fill in your Chrome Web Store Developer Display Name]`

**Contact Email** [REQUIRED]
`[Fill in your monitored developer email address]`

**Support URL / Email** [RECOMMENDED]
https://github.com/hellocw1024/videotrans-extension/issues

**Homepage URL** [RECOMMENDED]
https://github.com/hellocw1024/videotrans-extension

---

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.1.0 | 2026-12-16 | Initial Chrome Web Store submission: YouTube/X in-video bilingual & Chinese-only subtitles, 0-latency short-video pre-transcription with IndexedDB cache & Groq 429 failover, 4 cinema subtitle themes with hover mini-bar & drag memory, 20+ voice sequential Chinese dubbing with 200ms ducking, webpage image translation, one-click presets & ASR test. | Ready to Submit |

---

## Review Notes

### Reviewer Testing Instructions (No API Key Required)
1. **Captioned Video Translation**: Open any English YouTube video with CC captions enabled (or an X/Twitter video with CC), click the red "译" button injected into the video player control bar. Bilingual Chinese/English subtitles appear immediately using the built-in free Google Translate default (no API key needed). Hover over the subtitle to test theme switching, font sizing, and dragging.
2. **Chinese Dubbing**: Click the extension toolbar icon, toggle on "开启中文配音朗读", and play the captioned video to verify sequential Chinese TTS and automatic original volume ducking.
3. **Webpage Image Translation**: Visit any English webpage with an image (≥120×120px), hover over the image and click the top-right "译图" button (or right-click → "VideoTrans：翻译此图片为中文"). The default free OCR + translation pipeline opens a draggable translation card without requiring an API key.
4. **Uncaptioned Video ASR (Optional)**: Open the popup → "引擎与 API 配置" → select "Groq 免费云端" → enter a Groq API key (`gsk_...`) → click "测语音识别" to verify connectivity, then click "译" on any uncaptioned video.

### Known Issues / Limitations
- Chrome restricts content script injection on `chrome://`, `chrome-extension://`, and Chrome Web Store pages by browser design; the extension gracefully skips restricted pages.
- Uncaptioned video speech-to-text requires a user-configured Whisper-compatible API key (e.g., free Groq key) or a local Whisper server at `http://127.0.0.1:8765`.

### Rejection History
<!-- None yet -->
