// 默认配置
const DEFAULT_SETTINGS = {
  enabled: true,
  mode: 'hybrid', // 'hybrid' | 'subtitle' | 'audio'
  displayMode: 'bilingual', // 'bilingual' | 'zh_only'
  subtitleTheme: 'netflix', // 'netflix' | 'cinema' | 'glass' | 'yellow'
  fontSize: 18,
  targetLang: 'zh-CN',
  sourceLang: 'auto',
  // 中文语音配音配置
  ttsEnabled: false,
  ttsProvider: 'browser', // 'browser' | 'openai_compat'（支持本机 NeuTTS / OpenAI TTS）
  ttsVoice: 'auto',
  ttsApiUrl: 'http://127.0.0.1:8766/v1/audio/speech',
  ttsApiKey: '',
  ttsModel: 'neutts-mini-1',
  ttsApiVoice: 'mei',
  ttsRate: 1.15,
  duckVolume: 18, // 配音时原视频保留音量百分比 (0-60)
  // 网页图片翻译配置
  imageTranslateHover: true,
  // 翻译引擎配置
  translateProvider: 'free_google', // 'free_google' | 'openai_compat' | 'gemini'
  translateApiUrl: 'https://api.deepseek.com/v1/chat/completions',
  translateApiKey: '',
  translateModel: 'deepseek-chat',
  // 语音识别配置（默认采用浏览器纯离线 TinyASR WASM，零配置免 Key）
  asrProvider: 'browser_tinyasr',
  asrApiUrl: 'https://api.groq.com/openai/v1/audio/transcriptions',
  asrApiKey: '',
  asrModel: 'whisper-large-v3-turbo'
};

// 内存翻译缓存
const translationCache = new Map();
const MAX_CACHE_SIZE = 2000;
const imageResultCache = new Map();
const MAX_IMAGE_CACHE_SIZE = 60;

// ================= IndexedDB 持久化字幕缓存（保留最近 200 条视频） =================
const IDB_NAME = 'VideoTransDB';
const IDB_STORE = 'subtitles';
const IDB_MAX_ENTRIES = 200;
let idbPromise = null;

function openSubtitlesDB() {
  if (idbPromise) return idbPromise;
  idbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        const store = db.createObjectStore(IDB_STORE, { keyPath: 'key' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      idbPromise = null;
      reject(req.error || new Error('IndexedDB 打开失败'));
    };
  });
  return idbPromise;
}

async function idbGetVideoSubs(key) {
  if (!key) return null;
  try {
    const db = await openSubtitlesDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch (_) {
    return null;
  }
}

async function idbPruneOldEntries(db) {
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    const countReq = store.count();
    countReq.onsuccess = () => {
      const total = countReq.result || 0;
      if (total <= IDB_MAX_ENTRIES) return;
      let toDelete = total - IDB_MAX_ENTRIES;
      const cursorReq = store.index('updatedAt').openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor && toDelete > 0) {
          cursor.delete();
          toDelete--;
          cursor.continue();
        }
      };
    };
  } catch (_) {}
}

async function idbPutVideoSubs(key, cues, translations) {
  if (!key) return false;
  try {
    const db = await openSubtitlesDB();
    const existing = await idbGetVideoSubs(key);
    const mergedCues = Array.isArray(cues) && cues.length > 0 ? cues : (existing?.cues || []);
    const mergedTranslations = {
      ...(existing?.translations || {}),
      ...(translations && typeof translations === 'object' ? translations : {})
    };
    if (mergedCues.length === 0 && Object.keys(mergedTranslations).length === 0) {
      return false;
    }
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put({
        key,
        cues: mergedCues,
        translations: mergedTranslations,
        updatedAt: Date.now()
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    idbPruneOldEntries(db);
    return true;
  } catch (_) {
    return false;
  }
}

// 当前正在进行音频捕获的 Tab ID
let activeCaptureTabId = null;

function setCache(key, value) {
  if (translationCache.size >= MAX_CACHE_SIZE) {
    const firstKey = translationCache.keys().next().value;
    translationCache.delete(firstKey);
  }
  translationCache.set(key, value);
}

async function getSettings() {
  const raw = await chrome.storage.sync.get(null);
  const merged = { ...DEFAULT_SETTINGS, ...raw };
  // 平滑兼容老用户：若历史配置未写过 asrProvider 但已填云端 Key 或本地 Whisper 地址，保留 openai_compat
  if (raw.asrProvider === undefined) {
    const hasCustomKey = Boolean((raw.asrApiKey || '').trim());
    const hasLocalUrl =
      typeof raw.asrApiUrl === 'string' &&
      (raw.asrApiUrl.includes('127.0.0.1') || raw.asrApiUrl.includes('localhost'));
    if (hasCustomKey || hasLocalUrl) {
      merged.asrProvider = 'openai_compat';
    }
  }
  return merged;
}

function registerContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'videotrans-translate-image',
      title: 'VideoTrans：翻译此图片为中文',
      contexts: ['image']
    });
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.sync.get(null);
  if (Object.keys(existing).length === 0) {
    await chrome.storage.sync.set(DEFAULT_SETTINGS);
  }
  registerContextMenus();
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenus();
});

// 右键点击图片触发图片翻译
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'videotrans-translate-image' && info.srcUrl && tab?.id) {
    chrome.tabs.sendMessage(tab.id, {
      type: 'TRIGGER_IMAGE_TRANSLATE',
      srcUrl: info.srcUrl
    }).catch(() => {});
  }
});

// ================= 文本翻译引擎 =================

async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('翻译请求超时，请检查网络连接或切换翻译引擎');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function translateWithFreeGoogle(text, targetLang = 'zh-CN') {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(text)}`;
  const res = await fetchWithTimeout(url, {}, 10000);
  if (!res.ok) {
    throw new Error(`免费翻译接口请求失败 (HTTP ${res.status})`);
  }
  const data = await res.json();
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error('免费翻译返回格式异常');
  }
  return data[0].map(seg => seg[0]).join('').trim();
}

async function translateWithOpenAICompat(text, settings) {
  if (!settings.translateApiKey && !settings.translateApiUrl.includes('localhost') && !settings.translateApiUrl.includes('127.0.0.1')) {
    throw new Error('请先在插件设置中填写翻译 API Key');
  }
  const headers = { 'Content-Type': 'application/json' };
  if (settings.translateApiKey) {
    headers['Authorization'] = `Bearer ${settings.translateApiKey}`;
  }
  const res = await fetchWithTimeout(settings.translateApiUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: settings.translateModel || 'gpt-4o-mini',
      temperature: 0.2,
      messages: [
        {
          role: 'system',
          content: '你是专业双语翻译助手。将输入的文字准确、自然地翻译为简体中文。只输出译文本身，不要加任何解释、引号或前缀。'
        },
        { role: 'user', content: text }
      ]
    })
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`API 请求失败 (${res.status}): ${errText.slice(0, 120)}`);
  }
  const data = await res.json();
  const translated = data?.choices?.[0]?.message?.content?.trim();
  if (!translated) throw new Error('API 未返回有效译文');
  return translated;
}

async function translateWithGemini(text, settings) {
  if (!settings.translateApiKey) {
    throw new Error('请先填写 Gemini API Key');
  }
  const model = settings.translateModel || 'gemini-2.0-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(settings.translateApiKey)}`;
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            {
              text: `将以下内容翻译成自然流畅的简体中文，只输出译文，不要任何解释：\n${text}`
            }
          ]
        }
      ],
      generationConfig: { temperature: 0.2 }
    })
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini API 失败 (${res.status}): ${errText.slice(0, 120)}`);
  }
  const data = await res.json();
  const translated = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
  if (!translated) throw new Error('Gemini 未返回有效译文');
  return translated;
}

function stripThinkingBlocks(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

async function translateWithChromeBuiltin(text, settings) {
  await ensureOffscreenDocument();
  const res = await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'CHROME_TRANSLATE',
    text,
    sourceLang: settings.sourceLang || 'auto',
    targetLang: settings.targetLang || 'zh'
  });
  if (!res?.ok) {
    throw new Error(res?.error || 'Chrome 原生离线翻译不可用');
  }
  return res.translated || '';
}

async function translateBatchWithChromeBuiltin(lines, settings) {
  await ensureOffscreenDocument();
  const res = await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'CHROME_TRANSLATE',
    texts: lines,
    sourceLang: settings.sourceLang || 'auto',
    targetLang: settings.targetLang || 'zh'
  });
  if (!res?.ok || !Array.isArray(res.translations) || res.translations.length !== lines.length) {
    return null;
  }
  return res.translations;
}

// bilibili / Index-Translate 2B 官方对齐提示词（单轮 user 消息 + temperature=0 + 关闭 thinking）
async function translateWithIndexTranslate(text, settings) {
  const url = (settings.translateApiUrl || 'http://127.0.0.1:8000/v1/chat/completions').trim();
  const headers = { 'Content-Type': 'application/json' };
  const apiKey = (settings.translateApiKey || '').trim();
  if (apiKey && apiKey.toUpperCase() !== 'EMPTY') {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }
  const prompt = `请将以下文本翻译为简体中文，直接输出翻译结果，不要进行任何解释。\n\n${text}`;
  let res;
  try {
    res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: (settings.translateModel || 'IndexTeam/Index-Translate-2B').trim(),
          temperature: 0,
          max_tokens: 1024,
          chat_template_kwargs: { enable_thinking: false },
          messages: [{ role: 'user', content: prompt }]
        })
      },
      18000
    );
  } catch (err) {
    if (/failed to fetch|networkerror|err_connection/i.test(err?.message || '')) {
      throw new Error(`无法连接本地 Index-Translate 2B 服务 (${url})，请先在终端启动本地服务，或切回「Chrome 原生离线 / 免费 Google」`);
    }
    throw err;
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Index-Translate 请求失败 (${res.status}): ${errText.slice(0, 120)}`);
  }
  const data = await res.json();
  const translated = stripThinkingBlocks(data?.choices?.[0]?.message?.content || '');
  if (!translated) throw new Error('Index-Translate 未返回有效译文');
  return translated;
}

async function translateBatchWithIndexTranslate(lines, settings) {
  const url = (settings.translateApiUrl || 'http://127.0.0.1:8000/v1/chat/completions').trim();
  const headers = { 'Content-Type': 'application/json' };
  const apiKey = (settings.translateApiKey || '').trim();
  if (apiKey && apiKey.toUpperCase() !== 'EMPTY') {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }
  // 使用 Index-Translate 官方 instTrans 硬约束格式批量翻字幕
  const prompt =
    `请将以下字幕翻译成简体中文，并且严格遵循所有约束要求。\n\n` +
    `【源文】\n${JSON.stringify(lines)}\n\n` +
    `【约束要求】\n` +
    `1. 【硬性要求】严格返回与源文等长的 JSON 字符串数组，不得添加编号、解释或 markdown 代码块。\n` +
    `2. 【注意】结合上下文保持口语自然与人称指代一致。\n\n` +
    `只输出译文，不要有任何额外说明。`;

  let res;
  try {
    res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: (settings.translateModel || 'IndexTeam/Index-Translate-2B').trim(),
          temperature: 0,
          max_tokens: 2048,
          chat_template_kwargs: { enable_thinking: false },
          messages: [{ role: 'user', content: prompt }]
        })
      },
      25000
    );
  } catch (err) {
    if (/failed to fetch|networkerror|err_connection/i.test(err?.message || '')) {
      throw new Error(`无法连接本地 Index-Translate 2B 服务 (${url})，请先在终端启动本地服务，或切回「Chrome 原生离线 / 免费 Google」`);
    }
    throw err;
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Index-Translate 批量翻译失败 (${res.status}): ${errText.slice(0, 120)}`);
  }
  const data = await res.json();
  const raw = stripThinkingBlocks(data?.choices?.[0]?.message?.content || '');
  return parseBatchJsonArray(raw, lines.length);
}

let localIndexTranslateAliveCache = { checkedAt: 0, alive: false };

async function isLocalIndexTranslateAlive() {
  const now = Date.now();
  if (now - localIndexTranslateAliveCache.checkedAt < 30000) {
    return localIndexTranslateAliveCache.alive;
  }
  try {
    const res = await fetchWithTimeout('http://127.0.0.1:8000/v1/models', {}, 600);
    localIndexTranslateAliveCache = { checkedAt: now, alive: res.ok };
  } catch (_) {
    localIndexTranslateAliveCache = { checkedAt: now, alive: false };
  }
  return localIndexTranslateAliveCache.alive;
}

async function translateText(text, { allowChromeFallback = true } = {}) {
  const cleanText = (text || '').replace(/\s+/g, ' ').trim();
  if (!cleanText) return '';

  const chineseChars = (cleanText.match(/[\u4e00-\u9fa5]/g) || []).length;
  if (chineseChars / cleanText.length > 0.65) {
    return cleanText;
  }

  const settings = await getSettings();
  const cacheKey = `${settings.translateProvider}:${settings.translateModel}:${cleanText}`;
  if (translationCache.has(cacheKey)) {
    return translationCache.get(cacheKey);
  }

  let result = '';
  if (settings.translateProvider === 'chrome_builtin') {
    try {
      result = await translateWithChromeBuiltin(cleanText, settings);
    } catch (chromeErr) {
      if (!allowChromeFallback) throw chromeErr;
      // Chrome 原生翻译不可用或不支持该语种对时：优先自动降级至本机 Index-Translate 2B，其次免费翻译
      if (await isLocalIndexTranslateAlive()) {
        try {
          result = await translateWithIndexTranslate(cleanText, {
            ...settings,
            translateApiUrl: 'http://127.0.0.1:8000/v1/chat/completions',
            translateModel: 'IndexTeam/Index-Translate-2B',
            translateApiKey: ''
          });
        } catch (_) {
          result = await translateWithFreeGoogle(cleanText, settings.targetLang);
        }
      } else {
        result = await translateWithFreeGoogle(cleanText, settings.targetLang);
      }
    }
  } else if (settings.translateProvider === 'index_translate_2b') {
    result = await translateWithIndexTranslate(cleanText, settings);
  } else if (settings.translateProvider === 'openai_compat') {
    result = await translateWithOpenAICompat(cleanText, settings);
  } else if (settings.translateProvider === 'gemini') {
    result = await translateWithGemini(cleanText, settings);
  } else {
    result = await translateWithFreeGoogle(cleanText, settings.targetLang);
  }

  setCache(cacheKey, result);
  return result;
}

// ================= 上下文批量字幕翻译（保持语境连贯 + 减少 90% 请求量） =================

function parseBatchJsonArray(raw, expectedLen) {
  if (!raw || typeof raw !== 'string') return null;
  let cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const firstBracket = cleaned.indexOf('[');
  const lastBracket = cleaned.lastIndexOf(']');
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    cleaned = cleaned.slice(firstBracket, lastBracket + 1);
  }
  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed) && parsed.length === expectedLen && parsed.every((item) => typeof item === 'string')) {
      return parsed.map((s) => s.replace(/\s+/g, ' ').trim());
    }
  } catch (_) {}
  return null;
}

async function translateBatchWithOpenAI(lines, settings) {
  if (!settings.translateApiKey && !settings.translateApiUrl.includes('localhost') && !settings.translateApiUrl.includes('127.0.0.1')) {
    throw new Error('请先在插件设置中填写翻译 API Key');
  }
  const headers = { 'Content-Type': 'application/json' };
  if (settings.translateApiKey) {
    headers['Authorization'] = `Bearer ${settings.translateApiKey}`;
  }
  const res = await fetchWithTimeout(
    settings.translateApiUrl,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: settings.translateModel || 'gpt-4o-mini',
        temperature: 0.2,
        messages: [
          {
            role: 'system',
            content:
              '你是专业影视双语字幕翻译专家。请结合整组字幕的上下文语境，将输入的 JSON 字符串数组逐条自然、口语化地翻译成简体中文，确保人称指代与专有名词前后一致。严格返回一个等长的 JSON 字符串数组，不要包含编号、解释或 markdown 代码块。'
          },
          { role: 'user', content: JSON.stringify(lines) }
        ]
      })
    },
    22000
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`API 批量翻译失败 (${res.status}): ${errText.slice(0, 120)}`);
  }
  const data = await res.json();
  const raw = data?.choices?.[0]?.message?.content?.trim() || '';
  return parseBatchJsonArray(raw, lines.length);
}

async function translateBatchWithGemini(lines, settings) {
  if (!settings.translateApiKey) {
    throw new Error('请先填写 Gemini API Key');
  }
  const model = settings.translateModel || 'gemini-2.0-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(settings.translateApiKey)}`;
  const res = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: `你是专业影视字幕翻译。请结合上下文将以下 JSON 数组中的每条字幕自然流畅地翻译为简体中文，保持专有名词与代词一致。严格只返回一个等长的 JSON 字符串数组，不要任何 markdown 或解释：\n${JSON.stringify(lines)}`
              }
            ]
          }
        ],
        generationConfig: { temperature: 0.2 }
      })
    },
    22000
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini 批量翻译失败 (${res.status}): ${errText.slice(0, 120)}`);
  }
  const data = await res.json();
  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
  return parseBatchJsonArray(raw, lines.length);
}

async function translateBatchWithFreeGoogle(lines, targetLang = 'zh-CN') {
  // 将短句按行合并一次翻译，既提供上下文又大幅减少请求次数
  const joined = lines.join('\n');
  if (joined.length > 1800) return null;
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(joined)}`;
  const res = await fetchWithTimeout(url, {}, 12000);
  if (!res.ok) {
    throw new Error(`免费翻译接口请求失败 (HTTP ${res.status})`);
  }
  const data = await res.json();
  if (!Array.isArray(data) || !Array.isArray(data[0])) return null;
  const full = data[0].map((seg) => seg[0] || '').join('');
  const parts = full.split(/\r?\n/).map((s) => s.trim());
  if (parts.length === lines.length && parts.every(Boolean)) {
    return parts;
  }
  return null;
}

async function translateBatch(rawTexts) {
  if (!Array.isArray(rawTexts) || rawTexts.length === 0) return {};

  const settings = await getSettings();
  const resultMap = {};
  const uncached = [];
  const seenUncached = new Set();

  for (const raw of rawTexts) {
    const clean = (raw || '').replace(/\s+/g, ' ').trim();
    if (!clean) continue;

    const chineseChars = (clean.match(/[\u4e00-\u9fa5]/g) || []).length;
    if (chineseChars / clean.length > 0.65) {
      resultMap[clean] = clean;
      continue;
    }

    const cacheKey = `${settings.translateProvider}:${settings.translateModel}:${clean}`;
    if (translationCache.has(cacheKey)) {
      resultMap[clean] = translationCache.get(cacheKey);
      continue;
    }

    if (!seenUncached.has(clean)) {
      seenUncached.add(clean);
      uncached.push(clean);
    }
  }

  if (uncached.length === 0) return resultMap;

  const CHUNK_SIZE = settings.translateProvider === 'free_google' ? 8 : 15;
  for (let i = 0; i < uncached.length; i += CHUNK_SIZE) {
    const chunk = uncached.slice(i, i + CHUNK_SIZE);
    let translatedList = null;

    if (chunk.length > 1) {
      try {
        if (settings.translateProvider === 'chrome_builtin') {
          translatedList = await translateBatchWithChromeBuiltin(chunk, settings);
          if (!translatedList) {
            if (await isLocalIndexTranslateAlive()) {
              translatedList = await translateBatchWithIndexTranslate(chunk, {
                ...settings,
                translateApiUrl: 'http://127.0.0.1:8000/v1/chat/completions',
                translateModel: 'IndexTeam/Index-Translate-2B',
                translateApiKey: ''
              }).catch(() => null);
            }
            if (!translatedList) {
              translatedList = await translateBatchWithFreeGoogle(chunk, settings.targetLang);
            }
          }
        } else if (settings.translateProvider === 'index_translate_2b') {
          translatedList = await translateBatchWithIndexTranslate(chunk, settings);
        } else if (settings.translateProvider === 'openai_compat') {
          translatedList = await translateBatchWithOpenAI(chunk, settings);
        } else if (settings.translateProvider === 'gemini') {
          translatedList = await translateBatchWithGemini(chunk, settings);
        } else {
          translatedList = await translateBatchWithFreeGoogle(chunk, settings.targetLang);
        }
      } catch (err) {
        // 缺少 Key 等配置错误直接抛出；其他格式/网络波动降级逐条翻译
        if (/API Key|请先填写/i.test(err?.message || '')) {
          throw err;
        }
        translatedList = null;
      }
    }

    if (translatedList && translatedList.length === chunk.length) {
      for (let j = 0; j < chunk.length; j++) {
        const orig = chunk[j];
        const zh = translatedList[j];
        if (zh) {
          const cacheKey = `${settings.translateProvider}:${settings.translateModel}:${orig}`;
          setCache(cacheKey, zh);
          resultMap[orig] = zh;
        }
      }
    } else {
      // 平滑回退：逐条并发翻译（每批最多 4 并发）
      for (let j = 0; j < chunk.length; j += 4) {
        const sub = chunk.slice(j, j + 4);
        await Promise.all(
          sub.map(async (orig) => {
            const zh = await translateText(orig);
            if (zh) resultMap[orig] = zh;
          })
        );
      }
    }
  }

  return resultMap;
}

// ================= 网页图片翻译引擎（支持多模态直翻 + 免费 OCR 兜底） =================

async function fetchImageAsBase64(imageUrl) {
  if (imageUrl.startsWith('data:')) {
    const match = imageUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!match) throw new Error('不支持的 Data URL 图片格式');
    return { mimeType: match[1], base64: match[2], dataUrl: imageUrl };
  }
  const res = await fetch(imageUrl);
  if (!res.ok) throw new Error(`图片下载失败 (HTTP ${res.status})`);
  const blob = await res.blob();
  const mimeType = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/jpeg';
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  const base64 = btoa(binary);
  return { mimeType, base64, dataUrl: `data:${mimeType};base64,${base64}` };
}

async function translateImageWithGemini(imgData, settings) {
  const model = settings.translateModel || 'gemini-2.0-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(settings.translateApiKey)}`;
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            {
              text: '请识别这张图片中的所有文字块，翻译成自然简体中文，并给出每个文字块在图中的归一化边界框 [ymin, xmin, ymax, xmax]（范围 0-1000）。严格返回 JSON，不要 markdown 或解释：{"original":"全部原文","translated":"全部中文译文","blocks":[{"original":"块原文","translated":"块译文","bbox":[ymin,xmin,ymax,xmax]}]}。若无文字则全部留空。'
            },
            {
              inline_data: {
                mime_type: imgData.mimeType,
                data: imgData.base64
              }
            }
          ]
        }
      ],
      generationConfig: { temperature: 0.1 }
    })
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini 视觉识别失败 (${res.status}): ${errText.slice(0, 120)}`);
  }
  const data = await res.json();
  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
  return parseVisionJson(raw);
}

async function translateImageWithOpenAIVision(imgData, settings) {
  const headers = { 'Content-Type': 'application/json' };
  if (settings.translateApiKey) {
    headers['Authorization'] = `Bearer ${settings.translateApiKey}`;
  }
  const res = await fetchWithTimeout(settings.translateApiUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: settings.translateModel,
      temperature: 0.1,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: '请提取这张图片中的所有文字块并翻译为简体中文，附带每块归一化边界框 [ymin, xmin, ymax, xmax]（0-1000）。严格返回 JSON：{"original":"全部原文","translated":"全部译文","blocks":[{"original":"块原文","translated":"块译文","bbox":[ymin,xmin,ymax,xmax]}]}，不要附加 markdown 代码块或解释。'
            },
            {
              type: 'image_url',
              image_url: { url: imgData.dataUrl }
            }
          ]
        }
      ]
    })
  });
  if (!res.ok) {
    throw new Error(`VISION_UNSUPPORTED:${res.status}`);
  }
  const data = await res.json();
  const raw = data?.choices?.[0]?.message?.content?.trim() || '';
  return parseVisionJson(raw);
}

function normalizeVisionBlocks(rawBlocks) {
  if (!Array.isArray(rawBlocks)) return [];
  const out = [];
  for (const b of rawBlocks) {
    const translated = String(b?.translated || '').trim();
    const original = String(b?.original || '').trim();
    const box = Array.isArray(b?.bbox) ? b.bbox.map(Number) : null;
    if (!translated || !box || box.length !== 4 || !box.every(Number.isFinite)) continue;
    const [ymin, xmin, ymax, xmax] = box;
    if (ymax <= ymin || xmax <= xmin || ymin < 0 || xmin < 0 || ymax > 1050 || xmax > 1050) continue;
    // 过滤模型返回整图范围 [0,0,1000,1000] 的无效大框，避免黑框盖满整张图
    if (xmax - xmin > 940 && ymax - ymin > 880) continue;
    out.push({
      original,
      translated,
      coordSpace: 'norm1000',
      bbox: [
        Math.max(0, Math.min(1000, ymin)),
        Math.max(0, Math.min(1000, xmin)),
        Math.max(0, Math.min(1000, ymax)),
        Math.max(0, Math.min(1000, xmax))
      ]
    });
  }
  return out;
}

function parseVisionJson(raw) {
  let cleaned = (raw || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  try {
    const parsed = JSON.parse(cleaned);
    const blocks = normalizeVisionBlocks(parsed.blocks);
    const orig = (parsed.original || blocks.map((b) => b.original).filter(Boolean).join('\n')).trim();
    const trans = (parsed.translated || blocks.map((b) => b.translated).filter(Boolean).join('\n')).trim();
    return {
      original: orig,
      translated: trans,
      blocks
    };
  } catch (_) {
    return { original: '', translated: (raw || '').trim(), blocks: [] };
  }
}

async function ocrWithFreeSpace(imageUrl, imgData) {
  const formData = new FormData();
  formData.append('apikey', 'helloworld');
  formData.append('OCREngine', '2'); // Engine 2 自动检测多语种并支持西文/数字/常用符号
  formData.append('isOverlayRequired', 'true');

  if (imageUrl && !imageUrl.startsWith('data:') && imageUrl.startsWith('http')) {
    formData.append('url', imageUrl);
  } else {
    formData.append('base64Image', imgData.dataUrl);
  }

  const res = await fetchWithTimeout(
    'https://api.ocr.space/parse/image',
    {
      method: 'POST',
      body: formData
    },
    6000
  );
  if (!res.ok) {
    throw new Error(`免费 OCR 服务请求失败 (HTTP ${res.status})`);
  }
  const data = await res.json();
  if (data.IsErroredOnProcessing) {
    const errMsg = Array.isArray(data.ErrorMessage) ? data.ErrorMessage.join('; ') : data.ErrorMessage;
    throw new Error(`图片文字识别失败：${errMsg || '请尝试配置 Gemini / GPT-4o-mini 视觉模型'}`);
  }
  const parsedResults = Array.isArray(data.ParsedResults) ? data.ParsedResults : [];
  const text = parsedResults
    .map(r => r.ParsedText || '')
    .join('\n')
    .replace(/\r/g, '')
    .trim();

  // 提取逐行像素级边界框，用于将中文译文直接覆盖替换在图片原文位置
  const lineBoxes = [];
  for (const pr of parsedResults) {
    const lines = pr?.TextOverlay?.Lines;
    if (!Array.isArray(lines)) continue;
    for (const line of lines) {
      const lineText = String(line?.LineText || '').replace(/\s+/g, ' ').trim();
      const words = Array.isArray(line?.Words) ? line.Words : [];
      if (!lineText || words.length === 0) continue;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const w of words) {
        const l = Number(w.Left);
        const t = Number(w.Top);
        const wd = Number(w.Width);
        const ht = Number(w.Height);
        if (!Number.isFinite(l) || !Number.isFinite(t) || !Number.isFinite(wd) || !Number.isFinite(ht)) continue;
        minX = Math.min(minX, l);
        minY = Math.min(minY, t);
        maxX = Math.max(maxX, l + wd);
        maxY = Math.max(maxY, t + ht);
      }
      if (Number.isFinite(minX) && maxX > minX && maxY > minY) {
        lineBoxes.push({
          original: lineText,
          left: minX,
          top: minY,
          width: maxX - minX,
          height: maxY - minY
        });
      }
    }
  }
  return { text, lineBoxes };
}

async function translateImageWithIndexTranslateVision(imgData, settings) {
  const url = (settings.translateApiUrl || 'http://127.0.0.1:8000/v1/chat/completions').trim();
  const headers = { 'Content-Type': 'application/json' };
  const apiKey = (settings.translateApiKey || '').trim();
  if (apiKey && apiKey.toUpperCase() !== 'EMPTY') {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }
  const res = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: (settings.translateModel || 'IndexTeam/Index-Translate-2B').trim(),
        temperature: 0,
        max_tokens: 512,
        repeat_penalty: 1.18,
        frequency_penalty: 0.35,
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image_url',
                image_url: { url: imgData.dataUrl }
              },
              {
                type: 'text',
                text: '仅识别并翻译图片中实际出现的文字为简体中文。严禁描述图片画面、人物、物体或场景！只逐行输出文字对应的中文译文，不要重复，不要输出 JSON 或任何解释。'
              }
            ]
          }
        ]
      })
    },
    30000
  );
  if (!res.ok) {
    throw new Error(`INDEX_VISION_UNAVAILABLE:${res.status}`);
  }
  const data = await res.json();
  const raw = stripThinkingBlocks(data?.choices?.[0]?.message?.content || '');
  // 清洗 2B 小模型偶发尾行重复
  const dedupLines = [];
  for (const line of raw.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean) continue;
    if (dedupLines.length > 0 && dedupLines[dedupLines.length - 1] === clean) continue;
    dedupLines.push(clean);
  }
  const translated = dedupLines.join('\n').trim();
  return { original: '', translated, blocks: [] };
}

let localMacOcrAliveCache = { checkedAt: 0, alive: false };

async function isLocalMacOcrAlive() {
  const now = Date.now();
  if (now - localMacOcrAliveCache.checkedAt < 30000) {
    return localMacOcrAliveCache.alive;
  }
  try {
    const res = await fetchWithTimeout('http://127.0.0.1:8766/health', {}, 500);
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      localMacOcrAliveCache = { checkedAt: now, alive: Boolean(data?.mac_ocr) };
      return localMacOcrAliveCache.alive;
    }
  } catch (_) {}
  localMacOcrAliveCache = { checkedAt: now, alive: false };
  return false;
}

async function ocrWithLocalMacVision(imgData) {
  if (!imgData?.base64) return null;
  const res = await fetchWithTimeout(
    'http://127.0.0.1:8766/v1/ocr',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        base64: imgData.base64,
        mime_type: imgData.mimeType || 'image/jpeg'
      })
    },
    8000
  );
  if (!res.ok) return null;
  const data = await res.json();
  if (!data?.ok) return null;
  return {
    text: String(data.text || '').trim(),
    lineBoxes: Array.isArray(data.lineBoxes) ? data.lineBoxes : [],
    width: Number(data.width) || 0,
    height: Number(data.height) || 0
  };
}

function isNonTranslatableOcrLine(str) {
  const s = String(str || '').trim();
  if (!s || s.length <= 1) return true;
  // 纯数字、时间码、价格、百分比、@用户名、纯符号或 URL 无需送大模型翻译
  if (/^[\d\s.,:%$€£¥+\-*/=<>()[\]{}|•·!?@#&_~]+$/.test(s)) return true;
  if (/^@[\w.-]+$/.test(s)) return true;
  if (/^https?:\/\/\S+$/i.test(s)) return true;
  const zhCount = (s.match(/[\u4e00-\u9fa5]/g) || []).length;
  if (zhCount / s.length > 0.65) return true;
  return false;
}

async function translateOcrLinesFast(lineTexts, settings) {
  const resultMap = {};
  const toTranslate = [];
  const seen = new Set();

  for (const raw of lineTexts) {
    const clean = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    if (isNonTranslatableOcrLine(clean)) {
      resultMap[clean] = clean;
      continue;
    }
    const cacheKey = `${settings.translateProvider}:${settings.translateModel}:${clean}`;
    if (translationCache.has(cacheKey)) {
      resultMap[clean] = translationCache.get(cacheKey);
      continue;
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      toTranslate.push(clean);
    }
  }

  if (toTranslate.length === 0) return resultMap;

  // 本地 Index-Translate 2B (4 槽位 Metal 并发)：直接 4 路并发翻译短行，免去 JSON 批量解析失败重试，提速 3-5 倍
  if (settings.translateProvider === 'index_translate_2b') {
    const CONCURRENCY = 4;
    let idx = 0;
    const worker = async () => {
      while (idx < toTranslate.length) {
        const cur = toTranslate[idx++];
        try {
          const zh = await translateWithIndexTranslate(cur, settings);
          if (zh) {
            const cacheKey = `${settings.translateProvider}:${settings.translateModel}:${cur}`;
            setCache(cacheKey, zh);
            resultMap[cur] = zh;
          }
        } catch (_) {}
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, toTranslate.length) }, worker));
    return resultMap;
  }

  const batchMap = await translateBatch(toTranslate);
  Object.assign(resultMap, batchMap);
  return resultMap;
}

async function translateImage(imageUrl) {
  if (!imageUrl) throw new Error('无效的图片地址');
  const settings = await getSettings();

  const imgCacheKey = !imageUrl.startsWith('data:')
    ? `${settings.translateProvider}:${settings.translateModel}:${imageUrl}`
    : '';
  if (imgCacheKey && imageResultCache.has(imgCacheKey)) {
    return imageResultCache.get(imgCacheKey);
  }
  const cacheAndReturn = (result) => {
    if (imgCacheKey && result && (result.translated || result.blocks?.length)) {
      if (imageResultCache.size >= MAX_IMAGE_CACHE_SIZE) {
        imageResultCache.delete(imageResultCache.keys().next().value);
      }
      imageResultCache.set(imgCacheKey, result);
    }
    return result;
  };

  // 1. 若用户配置了 Gemini API，优先用多模态直翻（速度快、支持中英日韩任意排版与原位坐标）
  if (settings.translateProvider === 'gemini' && settings.translateApiKey) {
    const imgData = await fetchImageAsBase64(imageUrl);
    const res = await translateImageWithGemini(imgData, settings);
    if (!res.original && !res.translated) {
      throw new Error('未在图片中识别到文字');
    }
    return { ...res, engine: `Gemini Vision (${settings.translateModel})` };
  }

  // 2. 若用户配置了 OpenAI 兼容多模态模型（如 gpt-4o / gpt-4o-mini / qwen-vl），尝试视觉直翻；纯文本模型自动降级到 OCR + 翻译
  if (settings.translateProvider === 'openai_compat' && settings.translateApiKey) {
    const modelLower = (settings.translateModel || '').toLowerCase();
    const likelyVision = /gpt-4o|gpt-4\.1|vision|vl|claude-3|gemini|llava/.test(modelLower);
    if (likelyVision) {
      try {
        const imgData = await fetchImageAsBase64(imageUrl);
        const res = await translateImageWithOpenAIVision(imgData, settings);
        if (res.original || res.translated) {
          return { ...res, engine: `Vision API (${settings.translateModel})` };
        }
      } catch (_) {
        // 若接口不支持多模态，平滑回退到免费 OCR + 当前翻译引擎
      }
    }
  }

  // 3. 优先本机 macOS 原生 Vision.framework 离线多语种 OCR（毫秒级 + 全语种精准像素框）；不可用时回退云端 ocr.space 与 Index-Translate 离线视觉
  let imgData = null;
  if (imageUrl.startsWith('data:')) {
    imgData = await fetchImageAsBase64(imageUrl);
  }
  let ocrResult = { text: '', lineBoxes: [], width: 0, height: 0 };
  let usedMacVision = false;

  if (await isLocalMacOcrAlive()) {
    try {
      if (!imgData) imgData = await fetchImageAsBase64(imageUrl);
      const macRes = await ocrWithLocalMacVision(imgData);
      if (macRes && (macRes.text || macRes.lineBoxes.length > 0)) {
        ocrResult = macRes;
        usedMacVision = true;
      }
    } catch (_) {}
  }

  const tryLocalIndexVision = async () => {
    const targetSettings =
      settings.translateProvider === 'index_translate_2b'
        ? settings
        : (await isLocalIndexTranslateAlive())
          ? {
              ...settings,
              translateApiUrl: 'http://127.0.0.1:8000/v1/chat/completions',
              translateModel: 'IndexTeam/Index-Translate-2B',
              translateApiKey: ''
            }
          : null;
    if (!targetSettings) return null;
    try {
      if (!imgData) imgData = await fetchImageAsBase64(imageUrl);
      const offlineRes = await translateImageWithIndexTranslateVision(imgData, targetSettings);
      if (offlineRes.translated) {
        return { ...offlineRes, engine: 'Index-Translate 2B 本地离线视觉' };
      }
    } catch (_) {}
    return null;
  };

  if (!usedMacVision) {
    try {
      ocrResult = await ocrWithFreeSpace(imageUrl, imgData);
    } catch (err) {
      // 断网或 ocr.space 不可达时：自动交由本机 Index-Translate 2B 离线视觉直译
      const offlineFallback = await tryLocalIndexVision();
      if (offlineFallback) return offlineFallback;

      // 若远端 URL 无法被 OCR 服务器直连（例如带鉴权的 X 图片），改为本地拉取 Base64 上传
      if (!imgData) {
        imgData = await fetchImageAsBase64(imageUrl);
        ocrResult = await ocrWithFreeSpace('', imgData);
      } else {
        throw err;
      }
    }
  }

  const original = ocrResult.text || '';
  if (!original) {
    const offlineFallback = await tryLocalIndexVision();
    if (offlineFallback) return offlineFallback;
    throw new Error('未在图片中检测到可识别文字（复杂艺术字或日韩竖排建议启用本地 Index-Translate 视觉或 Gemini）');
  }

  // 若 OCR 返回了逐行坐标，过滤纯数字/@句柄后并发极速翻译，原位覆盖替换
  if (Array.isArray(ocrResult.lineBoxes) && ocrResult.lineBoxes.length > 0) {
    const lineTexts = ocrResult.lineBoxes.map((b) => b.original);
    const transMap = await translateOcrLinesFast(lineTexts, settings);
    const blocks = [];
    for (const lb of ocrResult.lineBoxes) {
      const cleanOrig = String(lb.original || '').replace(/\s+/g, ' ').trim();
      const zh = (transMap[cleanOrig] || '').trim();
      if (!zh) continue;
      // 如果原文就是纯数字/纯中文且未发生变化，不需要盖一层多余遮罩
      if (zh === cleanOrig && isNonTranslatableOcrLine(cleanOrig)) continue;
      blocks.push({
        original: cleanOrig,
        translated: zh,
        coordSpace: 'pixel',
        rect: { left: lb.left, top: lb.top, width: lb.width, height: lb.height }
      });
    }
    const joinedOrig = lineTexts.join('\n');
    const joinedZh = blocks.map((b) => b.translated).join('\n') || (await translateText(joinedOrig));
    return cacheAndReturn({
      original: joinedOrig,
      translated: joinedZh,
      blocks,
      srcWidth: ocrResult.width || 0,
      srcHeight: ocrResult.height || 0,
      engine: usedMacVision ? 'macOS Vision 本地极速 OCR + 翻译' : 'OCR 坐标定位 + 翻译'
    });
  }

  // 保留换行分段翻译
  const lines = original.split('\n').map(l => l.trim()).filter(Boolean);
  const joined = lines.join('\n');
  const translated = await translateText(joined);

  return cacheAndReturn({
    original: joined,
    translated,
    blocks: [],
    engine: '免费 OCR + 翻译'
  });
}

// ================= 直接音频分片 ASR（供 content.js 无权限弹窗一键捕获使用） =================

// ================= 统一弹性 ASR 客户端（Groq 429 双模型自动切换 + 本地 Whisper 兜底 + 冷却退避） =================

const LOCAL_WHISPER_HEALTH_URL = 'http://127.0.0.1:8765/health';
const LOCAL_WHISPER_ASR_URL = 'http://127.0.0.1:8765/v1/audio/transcriptions';
const asrModelCooldownUntil = new Map(); // modelKey -> timestamp ms
let localWhisperHealthCache = { checkedAt: 0, alive: false };
let lastRateLimitNoticeAt = 0;

function isGroqAsrUrl(url) {
  return typeof url === 'string' && url.toLowerCase().includes('api.groq.com');
}

function parseRetryAfterSeconds(res, errBody) {
  const headerVal = Number(res?.headers?.get?.('retry-after'));
  if (Number.isFinite(headerVal) && headerVal > 0) {
    return Math.max(5, Math.ceil(headerVal));
  }
  const text = String(errBody || '');
  // 匹配 Groq 返回的 "Please try again in 1m23.4s" / "12.5s" / "1h2m3s"
  const compound = text.match(/try again in\s+(?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s/i);
  if (compound) {
    const h = Number(compound[1] || 0);
    const m = Number(compound[2] || 0);
    const s = Number(compound[3] || 0);
    const total = Math.ceil(h * 3600 + m * 60 + s);
    if (total > 0) return Math.max(5, total);
  }
  return 20;
}

function formatWaitDuration(seconds) {
  const sec = Math.max(1, Math.ceil(seconds));
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${min} 分 ${rem} 秒` : `${min} 分钟`;
}

async function isLocalWhisperAlive() {
  const now = Date.now();
  if (now - localWhisperHealthCache.checkedAt < 15000) {
    return localWhisperHealthCache.alive;
  }
  try {
    const res = await fetchWithTimeout(LOCAL_WHISPER_HEALTH_URL, {}, 450);
    const alive = Boolean(res && res.ok);
    localWhisperHealthCache = { checkedAt: now, alive };
    return alive;
  } catch (_) {
    localWhisperHealthCache = { checkedAt: now, alive: false };
    return false;
  }
}

function getAsrCandidateModels(settings) {
  const primary = (settings.asrModel || 'whisper-large-v3-turbo').trim();
  if (!isGroqAsrUrl(settings.asrApiUrl)) return [primary];
  // Groq 的 turbo 与 v3 拥有独立 RPM/配额桶，限流时自动互切可立刻翻倍免费额度
  const fallback = primary === 'whisper-large-v3-turbo' ? 'whisper-large-v3' : 'whisper-large-v3-turbo';
  return [primary, fallback];
}

async function postAsrSingle({ url, apiKey, model, blob, filename, language, responseFormat, timeoutMs }) {
  const formData = new FormData();
  formData.append('file', blob, filename || 'segment.webm');
  formData.append('model', model);
  if (responseFormat) {
    formData.append('response_format', responseFormat);
  }
  if (language && language !== 'auto') {
    formData.append('language', language);
  }

  const headers = {};
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  return fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers,
      body: formData
    },
    timeoutMs || 20000
  );
}

async function blobToBase64InWorker(blob) {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

async function transcribeViaBrowserTinyAsr({ base64, blob, sourceLang }) {
  await ensureOffscreenDocument();
  const payloadBase64 = base64 || (blob ? await blobToBase64InWorker(blob) : '');
  if (!payloadBase64) return { text: '', segments: [] };
  const res = await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'TINYASR_TRANSCRIBE',
    base64: payloadBase64,
    sourceLang: sourceLang || 'en'
  });
  if (!res?.ok) {
    throw new Error(res?.error || 'TinyASR 浏览器离线识别失败');
  }
  return {
    text: res.text || '',
    segments: Array.isArray(res.segments) ? res.segments : [],
    rtf: res.rtf || 0,
    modelFile: res.modelFile || ''
  };
}

async function requestAsrWithFailover({ blob, base64 = '', filename, responseFormat = '', timeoutMs = 20000, settings, allowSilentCooldown = false }) {
  if (settings.asrProvider === 'browser_tinyasr') {
    return await transcribeViaBrowserTinyAsr({
      base64,
      blob,
      sourceLang: settings.sourceLang
    });
  }

  const now = Date.now();
  const candidates = getAsrCandidateModels(settings);
  let minCooldownRemainingSec = Infinity;
  let lastError = null;

  for (const model of candidates) {
    const cooldownKey = `${settings.asrApiUrl}|${model}`;
    const until = asrModelCooldownUntil.get(cooldownKey) || 0;
    if (until > now) {
      minCooldownRemainingSec = Math.min(minCooldownRemainingSec, (until - now) / 1000);
      continue;
    }

    const res = await postAsrSingle({
      url: settings.asrApiUrl,
      apiKey: settings.asrApiKey,
      model,
      blob,
      filename,
      language: settings.sourceLang,
      responseFormat,
      timeoutMs
    });

    if (res.ok) {
      return await res.json();
    }

    const errBody = await res.text().catch(() => '');
    if (res.status === 429) {
      const waitSec = parseRetryAfterSeconds(res, errBody);
      asrModelCooldownUntil.set(cooldownKey, Date.now() + waitSec * 1000);
      minCooldownRemainingSec = Math.min(minCooldownRemainingSec, waitSec);
      lastError = new Error(`Groq 语音识别触发限流，约 ${formatWaitDuration(waitSec)}后自动恢复（可启动本地 Whisper 或稍候）`);
      continue;
    }

    throw new Error(`ASR HTTP ${res.status}: ${errBody.slice(0, 120)}`);
  }

  // 所有云端候选模型均在 429 冷却中：若本机运行了本地 Whisper 服务，自动无缝接管
  if (!settings.asrApiUrl.includes('127.0.0.1') && !settings.asrApiUrl.includes('localhost')) {
    if (await isLocalWhisperAlive()) {
      const localRes = await postAsrSingle({
        url: LOCAL_WHISPER_ASR_URL,
        apiKey: '',
        model: 'base',
        blob,
        filename,
        language: settings.sourceLang,
        responseFormat,
        timeoutMs: Math.max(timeoutMs, 30000)
      });
      if (localRes.ok) {
        return await localRes.json();
      }
    }
  }

  const remainSec = Number.isFinite(minCooldownRemainingSec) ? Math.max(1, Math.ceil(minCooldownRemainingSec)) : 15;
  const friendlyMsg = `Groq 语音识别触发限流，约 ${formatWaitDuration(remainSec)}后自动恢复（可启动本地 Whisper 或稍候）`;
  if (allowSilentCooldown) {
    const shouldNotify = Date.now() - lastRateLimitNoticeAt >= 12000;
    if (shouldNotify) {
      lastRateLimitNoticeAt = Date.now();
      throw new Error(friendlyMsg);
    }
    return { __rateLimitedSilent: true };
  }
  throw lastError || new Error(friendlyMsg);
}

async function checkAsrConfig() {
  const settings = await getSettings();
  if (settings.asrProvider === 'browser_tinyasr') {
    return settings;
  }
  const isLocalAsr =
    settings.asrApiUrl.includes('localhost') || settings.asrApiUrl.includes('127.0.0.1');
  if (!settings.asrApiKey && !isLocalAsr) {
    throw new Error('音频识别模式需要配置语音识别 API Key（推荐切换「浏览器离线 TinyASR」免 Key，或填免费 Groq Key）');
  }
  return settings;
}

async function transcribeAudioChunk(base64, mimeType, tabId) {
  const settings = await checkAsrConfig();
  if (!base64) return { ok: true, original: '', translated: '' };

  let data;
  if (settings.asrProvider === 'browser_tinyasr') {
    data = await transcribeViaBrowserTinyAsr({
      base64,
      sourceLang: settings.sourceLang
    });
  } else {
    const binaryStr = atob(base64);
    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: mimeType || 'audio/webm' });
    if (blob.size < 1500) return { ok: true, original: '', translated: '' };

    data = await requestAsrWithFailover({
      blob,
      filename: 'segment.webm',
      timeoutMs: 20000,
      settings,
      allowSilentCooldown: true
    });
  }
  if (data?.__rateLimitedSilent) {
    return { ok: true, original: '', translated: '', rateLimited: true };
  }

  const text = (data?.text || '').trim();
  const hallucinations = ['Thank you.', 'Thanks for watching.', 'you', '字幕由', '请不吝点赞'];
  if (!text || text.length <= 1 || hallucinations.includes(text)) {
    return { ok: true, original: '', translated: '' };
  }

  const translated = await translateText(text);
  if (tabId) {
    chrome.tabs.sendMessage(tabId, {
      type: 'AUDIO_SUBTITLE',
      original: text,
      translated
    }).catch(() => {});
  }
  return { ok: true, original: text, translated };
}

// ================= 短视频整段预转写（方案二：带精确时间戳，实现 0 延迟音画同步） =================

const MAX_PRETRANSCRIBE_BYTES = 23 * 1024 * 1024; // Groq Whisper 单文件上限 25MB，留 2MB 余量

async function fetchDirectMediaBlob(url) {
  const res = await fetchWithTimeout(url, {}, 30000);
  if (!res.ok) throw new Error(`媒体拉取失败 (HTTP ${res.status})`);
  const contentLen = Number(res.headers.get('content-length') || 0);
  if (contentLen > MAX_PRETRANSCRIBE_BYTES) {
    throw new Error('MEDIA_TOO_LARGE');
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength < 2000) throw new Error('媒体文件为空');
  if (buf.byteLength > MAX_PRETRANSCRIBE_BYTES) {
    throw new Error('MEDIA_TOO_LARGE');
  }
  const ct = (res.headers.get('content-type') || 'video/mp4').split(';')[0].trim();
  let ext = 'mp4';
  if (ct.includes('webm') || /\.webm(\?|$)/i.test(url)) ext = 'webm';
  else if (ct.includes('m4a') || /\.m4a(\?|$)/i.test(url)) ext = 'm4a';
  else if (ct.includes('mpeg') || /\.mp3(\?|$)/i.test(url)) ext = 'mp3';
  else if (ct.includes('ogg') || /\.ogg(\?|$)/i.test(url)) ext = 'ogg';
  else if (ct.includes('wav') || /\.wav(\?|$)/i.test(url)) ext = 'wav';
  return { blob: new Blob([buf], { type: ct }), filename: `video.${ext}` };
}

async function fetchHlsAudioBlob(hlsUrl) {
  const masterRes = await fetchWithTimeout(hlsUrl, {}, 15000);
  if (!masterRes.ok) throw new Error(`HLS 列表拉取失败 (HTTP ${masterRes.status})`);
  const masterText = await masterRes.text();

  let mediaPlaylistUrl = hlsUrl;
  let mediaPlaylistText = masterText;

  // 若是 Master Playlist，优先挑选独立的 AUDIO-ONLY 音轨（体积远小于视频流）
  if (!masterText.includes('#EXTINF')) {
    const audioMatch = masterText.match(/#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*URI="([^"]+)"/i);
    if (audioMatch && audioMatch[1]) {
      mediaPlaylistUrl = new URL(audioMatch[1], hlsUrl).href;
    } else {
      // 无独立音轨时，选带宽最低的变体流
      const lines = masterText.split(/\r?\n/);
      let lowestBw = Infinity;
      let chosenUri = '';
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
          const bwMatch = lines[i].match(/BANDWIDTH=(\d+)/i);
          const bw = bwMatch ? Number(bwMatch[1]) : Infinity;
          const nextUri = (lines[i + 1] || '').trim();
          if (nextUri && !nextUri.startsWith('#') && bw < lowestBw) {
            lowestBw = bw;
            chosenUri = nextUri;
          }
        }
      }
      if (!chosenUri) throw new Error('HLS 未找到可用媒体流');
      mediaPlaylistUrl = new URL(chosenUri, hlsUrl).href;
    }

    const plRes = await fetchWithTimeout(mediaPlaylistUrl, {}, 15000);
    if (!plRes.ok) throw new Error(`HLS 音轨拉取失败 (HTTP ${plRes.status})`);
    mediaPlaylistText = await plRes.text();
  }

  const segmentUrls = [];
  const mapMatch = mediaPlaylistText.match(/#EXT-X-MAP:[^\n]*URI="([^"]+)"/i);
  const hasInitMap = Boolean(mapMatch && mapMatch[1]);
  if (hasInitMap) {
    segmentUrls.push(new URL(mapMatch[1], mediaPlaylistUrl).href);
  }

  for (const rawLine of mediaPlaylistText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    segmentUrls.push(new URL(line, mediaPlaylistUrl).href);
  }

  if (segmentUrls.length === 0 || segmentUrls.length > 160) {
    throw new Error('HLS 分片数量超出预转写范围');
  }

  const buffers = new Array(segmentUrls.length);
  let totalBytes = 0;
  const CONCURRENCY = 6;
  for (let i = 0; i < segmentUrls.length; i += CONCURRENCY) {
    const batch = segmentUrls.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (segUrl) => {
        const r = await fetchWithTimeout(segUrl, {}, 15000);
        if (!r.ok) throw new Error(`HLS 分片失败 (${r.status})`);
        return r.arrayBuffer();
      })
    );
    for (let j = 0; j < results.length; j++) {
      totalBytes += results[j].byteLength;
      if (totalBytes > MAX_PRETRANSCRIBE_BYTES) {
        throw new Error('MEDIA_TOO_LARGE');
      }
      buffers[i + j] = results[j];
    }
  }

  const lastUrl = segmentUrls[segmentUrls.length - 1] || '';
  if (hasInitMap || /\.(m4s|mp4|m4a)(\?|$)/i.test(lastUrl)) {
    return { blob: new Blob(buffers, { type: 'audio/mp4' }), filename: 'audio.m4a' };
  }
  if (/\.aac(\?|$)/i.test(lastUrl)) {
    return { blob: new Blob(buffers, { type: 'audio/aac' }), filename: 'audio.aac' };
  }
  return { blob: new Blob(buffers, { type: 'video/mp2t' }), filename: 'audio.ts' };
}

function createSilentWavBlob(durationSec = 0.35, sampleRate = 16000) {
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * 2; // 16-bit mono PCM
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  return new Blob([buf], { type: 'audio/wav' });
}

async function testAsrConnection() {
  const settings = await checkAsrConfig();
  const startedAt = Date.now();

  if (settings.asrProvider === 'browser_tinyasr') {
    await ensureOffscreenDocument();
    const res = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'TINYASR_PREFETCH',
      sourceLang: settings.sourceLang || 'en'
    });
    if (!res?.ok) {
      throw new Error(res?.error || 'TinyASR 离线模型加载失败');
    }
    const ms = Date.now() - startedAt;
    const label = res.model?.file || 'en-ru-uk.tzf';
    return {
      ok: true,
      latencyMs: ms,
      detail: `TinyASR 浏览器离线就绪（${label}，耗时 ${ms}ms）`
    };
  }

  const isLocal = settings.asrApiUrl.includes('localhost') || settings.asrApiUrl.includes('127.0.0.1');

  if (isLocal && settings.asrApiUrl.includes('/v1/audio/transcriptions')) {
    try {
      const healthUrl = settings.asrApiUrl.replace('/v1/audio/transcriptions', '/health');
      const healthRes = await fetchWithTimeout(healthUrl, {}, 5000);
      if (healthRes.ok) {
        const hData = await healthRes.json().catch(() => ({}));
        const ms = Date.now() - startedAt;
        return {
          ok: true,
          latencyMs: ms,
          detail: `本地 Whisper 就绪（模型 ${hData.model || settings.asrModel}，耗时 ${ms}ms）`
        };
      }
    } catch (_) {}
  }

  const wavBlob = createSilentWavBlob(0.35, 16000);
  const formData = new FormData();
  formData.append('file', wavBlob, 'ping.wav');
  formData.append('model', settings.asrModel || 'whisper-large-v3-turbo');

  const headers = {};
  if (settings.asrApiKey) {
    headers['Authorization'] = `Bearer ${settings.asrApiKey}`;
  }

  const res = await fetchWithTimeout(
    settings.asrApiUrl,
    {
      method: 'POST',
      headers,
      body: formData
    },
    15000
  );

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`语音识别连接失败 (HTTP ${res.status}): ${errBody.slice(0, 120)}`);
  }

  const ms = Date.now() - startedAt;
  return {
    ok: true,
    latencyMs: ms,
    detail: `语音识别连通（模型 ${settings.asrModel}，耗时 ${ms}ms）`
  };
}

async function pretranscribeVideo({ mp4Url, hlsUrl, cacheKey = '', currentTime = 0 }) {
  const effectiveKey = cacheKey || mp4Url || hlsUrl;

  // 优先检查 IndexedDB 持久化缓存：命中则 0ms 秒出，零下载、零 API 消耗
  if (effectiveKey) {
    const cached = await idbGetVideoSubs(effectiveKey);
    if (cached && Array.isArray(cached.cues) && cached.cues.length > 0) {
      const translations = { ...(cached.translations || {}) };
      let startIdx = cached.cues.findIndex((c) => c.end >= currentTime - 0.5);
      if (startIdx < 0) startIdx = 0;
      const missingSlice = cached.cues
        .slice(startIdx, startIdx + 12)
        .map((c) => c.text)
        .filter((t) => !translations[t]);
      if (missingSlice.length > 0) {
        try {
          const fresh = await translateBatch(missingSlice);
          Object.assign(translations, fresh);
          idbPutVideoSubs(effectiveKey, cached.cues, fresh);
        } catch (_) {}
      }
      return { ok: true, cues: cached.cues, translations, fromCache: true };
    }
  }

  const settings = await checkAsrConfig();
  if (!mp4Url && !hlsUrl) {
    throw new Error('未发现可预拉取的视频源');
  }

  let media = null;
  // 优先用 HLS 纯音轨（如果可用，体积比带画面的 MP4 小 4-5 倍），失败再试最低码率 MP4
  if (hlsUrl) {
    try {
      media = await fetchHlsAudioBlob(hlsUrl);
    } catch (_) {
      media = null;
    }
  }
  if (!media && mp4Url) {
    media = await fetchDirectMediaBlob(mp4Url);
  }
  if (!media) {
    throw new Error('视频源无法预下载');
  }

  const data = await requestAsrWithFailover({
    blob: media.blob,
    filename: media.filename,
    responseFormat: 'verbose_json',
    timeoutMs: 45000,
    settings,
    allowSilentCooldown: false
  });
  const rawSegments = Array.isArray(data?.segments) ? data.segments : [];
  const hallucinations = new Set(['Thank you.', 'Thanks for watching.', 'you', '字幕由', '请不吝点赞']);

  const cues = [];
  for (const seg of rawSegments) {
    const text = (seg?.text || '').replace(/\s+/g, ' ').trim();
    const start = Number(seg?.start);
    const end = Number(seg?.end);
    if (!text || text.length <= 1 || hallucinations.has(text)) continue;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    cues.push({ start, end, text });
  }

  if (cues.length === 0) {
    throw new Error('预转写未返回带时间戳的字幕段');
  }

  // 使用上下文批量翻译当前播放位置附近的 12 句，兼顾连贯性与零延迟首帧出字
  let startIdx = cues.findIndex((c) => c.end >= currentTime - 0.5);
  if (startIdx < 0) startIdx = 0;
  const priorityTexts = cues.slice(startIdx, startIdx + 12).map((c) => c.text);
  let translations = {};
  try {
    translations = await translateBatch(priorityTexts);
  } catch (_) {}

  if (effectiveKey) {
    idbPutVideoSubs(effectiveKey, cues, translations);
  }

  return { ok: true, cues, translations, fromCache: false };
}

async function synthesizeCustomTts({ text, rate, voice }) {
  const settings = await getSettings();
  const cleanText = String(text || '').trim();
  if (!cleanText) throw new Error('朗读文本为空');

  const url = (settings.ttsApiUrl || 'http://127.0.0.1:8766/v1/audio/speech').trim();
  if (!url) throw new Error('请先配置 TTS 接口地址');

  const isLocal = url.includes('127.0.0.1') || url.includes('localhost');
  if (!settings.ttsApiKey && !isLocal) {
    throw new Error('云端 TTS 接口需要填写 API Key');
  }

  const headers = { 'Content-Type': 'application/json' };
  if (settings.ttsApiKey) {
    headers['Authorization'] = `Bearer ${settings.ttsApiKey}`;
  }

  const payload = {
    model: (settings.ttsModel || 'neutts-mini-1').trim(),
    input: cleanText,
    voice: (voice || settings.ttsApiVoice || 'mei').trim(),
    language: 'zh',
    speed: 1.0,
    response_format: 'wav'
  };

  const res = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload)
    },
    20000
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`TTS HTTP ${res.status}: ${errText.slice(0, 120)}`);
  }

  const blob = await res.blob();
  if (!blob || blob.size < 100) {
    throw new Error('TTS 返回音频为空');
  }
  const base64 = await blobToBase64InWorker(blob);
  const mimeType = blob.type || res.headers.get('content-type') || 'audio/wav';
  return { ok: true, base64, mimeType };
}

// ================= Offscreen 音频捕获管理 =================

async function ensureOffscreenDocument() {
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT']
  });
  if (existingContexts.length > 0) return;

  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA', 'AUDIO_PLAYBACK'],
    justification: '捕获当前标签页视频音频流以进行实时语音识别与字幕翻译'
  });
}

async function startTabAudioCapture(tabId) {
  const settings = await checkAsrConfig();

  if (activeCaptureTabId !== null && activeCaptureTabId !== tabId) {
    await stopTabAudioCapture();
  }

  await ensureOffscreenDocument();

  const streamId = await new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (id) => {
      if (chrome.runtime.lastError || !id) {
        reject(new Error(chrome.runtime.lastError?.message || '无法获取标签页音频流'));
      } else {
        resolve(id);
      }
    });
  });

  activeCaptureTabId = tabId;

  const response = await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'START_CAPTURE',
    streamId,
    tabId,
    settings
  });

  if (response && !response.ok) {
    activeCaptureTabId = null;
    throw new Error(response.error || '启动音频捕获失败');
  }

  chrome.tabs.sendMessage(tabId, {
    type: 'AUDIO_CAPTURE_STATE',
    capturing: true
  }).catch(() => {});

  return { ok: true, tabId };
}

async function stopTabAudioCapture() {
  const prevTabId = activeCaptureTabId;
  activeCaptureTabId = null;

  try {
    await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'STOP_CAPTURE'
    });
  } catch (_) {}

  if (prevTabId !== null) {
    chrome.tabs.sendMessage(prevTabId, {
      type: 'AUDIO_CAPTURE_STATE',
      capturing: false
    }).catch(() => {});
  }
  return { ok: true };
}

// ================= TinyASR 原生流式字幕翻译调度（<500ms 逐词更新） =================

const streamStateByTab = new Map();

function getTabStreamState(tabId) {
  let st = streamStateByTab.get(tabId);
  if (!st) {
    st = { lastCommitted: '', lastPartial: '', lastPartialAt: 0, partialInFlight: false };
    streamStateByTab.set(tabId, st);
  }
  return st;
}

async function handleTinyAsrStreamResult(tabId, result) {
  if (!tabId || !result) return;
  const st = getTabStreamState(tabId);
  const commits = Array.isArray(result.commits) ? result.commits : [];

  for (const item of commits) {
    const text = (item?.text || '').trim();
    if (!text || text.length <= 1 || text === st.lastCommitted) continue;
    st.lastCommitted = text;
    st.lastPartial = '';
    const translated = await translateText(text);
    chrome.tabs.sendMessage(tabId, {
      type: 'AUDIO_SUBTITLE',
      original: text,
      translated,
      isPartial: false,
      engineLabel: 'TinyASR 离线流式'
    }).catch(() => {});
  }

  const partial = (result.partial || '').trim();
  if (partial && partial.length >= 3 && partial !== st.lastPartial && partial !== st.lastCommitted) {
    const now = Date.now();
    const diffLen = Math.abs(partial.length - st.lastPartial.length);
    if (!st.partialInFlight && (now - st.lastPartialAt >= 450 || diffLen >= 16)) {
      st.partialInFlight = true;
      st.lastPartialAt = now;
      st.lastPartial = partial;
      translateText(partial)
        .then((translated) => {
          // 若翻译返回时已被更晚的定稿覆盖，则丢弃旧 partial
          if (st.lastPartial !== partial) return;
          chrome.tabs.sendMessage(tabId, {
            type: 'AUDIO_SUBTITLE',
            original: partial,
            translated,
            isPartial: true,
            engineLabel: 'TinyASR 离线流式 · 实时'
          }).catch(() => {});
        })
        .catch(() => {})
        .finally(() => {
          st.partialInFlight = false;
        });
    }
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  streamStateByTab.delete(tabId);
  if (tabId === activeCaptureTabId) {
    stopTabAudioCapture();
  }
});

// ================= 消息路由 =================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target === 'offscreen') return false;

  (async () => {
    try {
      switch (message.type) {
        case 'TRANSLATE_TEXT': {
          const translated = await translateText(message.text);
          sendResponse({ ok: true, translated });
          break;
        }

        case 'TRANSLATE_BATCH': {
          const translations = await translateBatch(message.texts);
          sendResponse({ ok: true, translations });
          break;
        }

        case 'TRANSLATE_IMAGE': {
          const result = await translateImage(message.srcUrl);
          sendResponse({ ok: true, ...result });
          break;
        }

        case 'CAPTURE_VISIBLE_TAB': {
          const winId = sender.tab?.windowId;
          const dataUrl = await new Promise((resolve, reject) => {
            chrome.tabs.captureVisibleTab(winId, { format: 'jpeg', quality: 88 }, (url) => {
              if (chrome.runtime.lastError || !url) {
                reject(new Error(chrome.runtime.lastError?.message || '截取当前视频画面失败'));
              } else {
                resolve(url);
              }
            });
          });
          sendResponse({ ok: true, dataUrl });
          break;
        }

        case 'TEST_TRANSLATE': {
          const translated = await translateText('Hello, welcome to VideoTrans bilingual subtitle extension.', {
            allowChromeFallback: false
          });
          sendResponse({ ok: true, translated });
          break;
        }

        case 'TEST_ASR': {
          const result = await testAsrConnection();
          sendResponse(result);
          break;
        }

        case 'SYNTHESIZE_TTS': {
          const result = await synthesizeCustomTts({
            text: message.text,
            rate: message.rate,
            voice: message.voice
          });
          sendResponse(result);
          break;
        }

        case 'CACHE_GET_VIDEO_SUBS': {
          const entry = await idbGetVideoSubs(message.key);
          sendResponse({ ok: true, entry });
          break;
        }

        case 'CACHE_SET_VIDEO_SUBS': {
          await idbPutVideoSubs(message.key, message.cues, message.translations);
          sendResponse({ ok: true });
          break;
        }

        case 'CHECK_ASR_CONFIG': {
          const settings = await checkAsrConfig();
          sendResponse({
            ok: true,
            asrProvider: settings.asrProvider,
            sourceLang: settings.sourceLang
          });
          break;
        }

        case 'TINYASR_STREAM_START': {
          await ensureOffscreenDocument();
          const settings = await getSettings();
          const tabId = message.tabId || sender.tab?.id;
          if (tabId) streamStateByTab.delete(tabId);
          const res = await chrome.runtime.sendMessage({
            target: 'offscreen',
            type: 'TINYASR_STREAM_START',
            sourceLang: message.sourceLang || settings.sourceLang || 'en'
          });
          sendResponse(res || { ok: false, error: '启动 TinyASR 流式会话失败' });
          break;
        }

        case 'TINYASR_STREAM_PUSH': {
          const tabId = message.tabId || sender.tab?.id;
          const res = await chrome.runtime.sendMessage({
            target: 'offscreen',
            type: 'TINYASR_STREAM_PUSH',
            base64: message.base64
          });
          if (res?.ok && tabId) {
            handleTinyAsrStreamResult(tabId, res).catch(() => {});
          }
          sendResponse({ ok: Boolean(res?.ok) });
          break;
        }

        case 'TINYASR_STREAM_STOP': {
          const tabId = message.tabId || sender.tab?.id;
          const res = await chrome.runtime.sendMessage({
            target: 'offscreen',
            type: 'TINYASR_STREAM_STOP'
          }).catch(() => null);
          if (res?.ok && tabId && res.commits?.length > 0) {
            await handleTinyAsrStreamResult(tabId, res).catch(() => {});
          }
          if (tabId) streamStateByTab.delete(tabId);
          sendResponse({ ok: true });
          break;
        }

        case 'TINYASR_STREAM_RESULT': {
          const tabId = message.tabId || sender.tab?.id;
          if (tabId) {
            handleTinyAsrStreamResult(tabId, message).catch(() => {});
          }
          sendResponse({ ok: true });
          break;
        }

        case 'ASR_AUDIO_CHUNK': {
          const tabId = message.tabId || sender.tab?.id;
          const result = await transcribeAudioChunk(message.base64, message.mimeType, tabId);
          sendResponse(result);
          break;
        }

        case 'PRETRANSCRIBE_VIDEO': {
          const result = await pretranscribeVideo({
            mp4Url: message.mp4Url || '',
            hlsUrl: message.hlsUrl || '',
            cacheKey: message.cacheKey || '',
            currentTime: Number(message.currentTime) || 0
          });
          sendResponse(result);
          break;
        }

        case 'START_AUDIO_CAPTURE': {
          const tabId = message.tabId || sender.tab?.id;
          if (!tabId) throw new Error('未找到目标标签页');
          const result = await startTabAudioCapture(tabId);
          sendResponse(result);
          break;
        }

        case 'STOP_AUDIO_CAPTURE': {
          const result = await stopTabAudioCapture();
          sendResponse(result);
          break;
        }

        case 'GET_CAPTURE_STATUS': {
          sendResponse({ ok: true, activeCaptureTabId });
          break;
        }

        case 'ASR_TRANSCRIPT': {
          const { tabId, text } = message;
          if (!tabId || !text) {
            sendResponse({ ok: true });
            break;
          }
          const translated = await translateText(text);
          chrome.tabs.sendMessage(tabId, {
            type: 'AUDIO_SUBTITLE',
            original: text,
            translated
          }).catch(() => {});
          sendResponse({ ok: true });
          break;
        }

        case 'TINYASR_STATUS': {
          await ensureOffscreenDocument();
          const settings = await getSettings();
          const res = await chrome.runtime.sendMessage({
            target: 'offscreen',
            type: 'TINYASR_STATUS',
            sourceLang: message.sourceLang || settings.sourceLang || 'en'
          });
          sendResponse(res || { ok: false, error: '无法读取 TinyASR 状态' });
          break;
        }

        case 'TINYASR_PREFETCH': {
          await ensureOffscreenDocument();
          const settings = await getSettings();
          const res = await chrome.runtime.sendMessage({
            target: 'offscreen',
            type: 'TINYASR_PREFETCH',
            sourceLang: message.sourceLang || settings.sourceLang || 'en'
          });
          sendResponse(res || { ok: false, error: '离线模型预下载失败' });
          break;
        }

        case 'TINYASR_CLEAR_CACHE': {
          await ensureOffscreenDocument();
          const res = await chrome.runtime.sendMessage({
            target: 'offscreen',
            type: 'TINYASR_CLEAR_CACHE'
          });
          sendResponse(res || { ok: false, error: '清理模型缓存失败' });
          break;
        }

        case 'TINYASR_DELETE_FILE': {
          await ensureOffscreenDocument();
          const res = await chrome.runtime.sendMessage({
            target: 'offscreen',
            type: 'TINYASR_DELETE_FILE',
            filename: message.filename
          });
          sendResponse(res || { ok: false, error: '删除模型文件失败' });
          break;
        }

        case 'TINYASR_PROGRESS': {
          // 转发给正在播放的当前活动标签页，在视频字幕栏实时展示首次下载进度
          const prog = message.progress;
          if (prog && (prog.stage === 'downloading' || prog.stage === 'loading')) {
            chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
              const activeId = tabs?.[0]?.id;
              if (activeId) {
                chrome.tabs.sendMessage(activeId, {
                  type: 'TINYASR_PROGRESS',
                  progress: prog
                }).catch(() => {});
              }
            });
          }
          sendResponse({ ok: true });
          break;
        }

        case 'ASR_ERROR': {
          const { tabId, error } = message;
          if (tabId) {
            chrome.tabs.sendMessage(tabId, {
              type: 'AUDIO_ERROR',
              error
            }).catch(() => {});
          }
          sendResponse({ ok: true });
          break;
        }

        default:
          sendResponse({ ok: false, error: '未知消息类型' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err.message || String(err) });
    }
  })();

  return true;
});
