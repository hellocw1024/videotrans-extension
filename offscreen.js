// Manifest V3 Offscreen Document：负责标签页音频捕获、防静音直通、VAD 静音切分与语音识别上传

let mediaStream = null;
let audioContext = null;
let analyser = null;
let mediaRecorder = null;
let vadTimer = null;
let streamProcessor = null;
let streamSilentGain = null;
let streamPcmBuffer = [];
let streamPcmLength = 0;
let streamPushInFlight = false;
let isStreamingTinyAsr = false;
let isCapturing = false;

let currentTabId = null;
let currentSettings = null;
let audioChunks = [];
let speechDetectedInChunk = false;
let chunkStartTime = 0;
let lastSpeechTime = 0;

// VAD 能量与分段参数（平衡低延迟与 Groq 20 RPM 限流保护）
const RMS_THRESHOLD = 0.014;      // 人声能量阈值
const SILENCE_CUT_MS = 750;       // 停顿超过 0.75 秒切句送审
const MAX_CHUNK_MS = 4500;        // 单段最长 4.5 秒，稳控在 Groq 20 RPM 限额内
const MIN_SPEECH_MS = 650;        // 过短噪声忽略

function computeRms(timeDomainData) {
  let sum = 0;
  for (let i = 0; i < timeDomainData.length; i++) {
    const normalized = (timeDomainData[i] - 128) / 128;
    sum += normalized * normalized;
  }
  return Math.sqrt(sum / timeDomainData.length);
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : '');
    };
    reader.onerror = () => reject(new Error('音频编码失败'));
    reader.readAsDataURL(blob);
  });
}

async function sendBlobToAsr(blob) {
  if (!blob || blob.size < 1500 || !currentSettings) return;

  try {
    // 统一交由 background.js 弹性 ASR 客户端执行（共享 Groq 429 双模型互切、本地 Whisper 兜底与冷却退避）
    const base64 = await blobToBase64(blob);
    if (!base64) return;
    const res = await chrome.runtime.sendMessage({
      type: 'ASR_AUDIO_CHUNK',
      tabId: currentTabId,
      base64,
      mimeType: blob.type || 'audio/webm'
    });
    if (res && !res.ok && res.error) {
      chrome.runtime.sendMessage({
        type: 'ASR_ERROR',
        tabId: currentTabId,
        error: res.error
      });
    }
  } catch (err) {
    chrome.runtime.sendMessage({
      type: 'ASR_ERROR',
      tabId: currentTabId,
      error: err.message || String(err)
    });
  }
}

function startNewSegmentRecorder() {
  if (!isCapturing || !mediaStream) return;
  const liveTracks = mediaStream.getAudioTracks().filter((t) => t.readyState === 'live');
  if (liveTracks.length === 0) {
    stopCapture();
    return;
  }

  audioChunks = [];
  speechDetectedInChunk = false;
  chunkStartTime = Date.now();
  lastSpeechTime = 0;

  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : 'audio/webm';

  try {
    mediaRecorder = new MediaRecorder(mediaStream, { mimeType });
  } catch (_) {
    try {
      mediaRecorder = new MediaRecorder(mediaStream);
    } catch (err) {
      stopCapture();
      return;
    }
  }
  const actualMime = mediaRecorder.mimeType || mimeType;

  mediaRecorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) {
      audioChunks.push(ev.data);
    }
  };

  mediaRecorder.onstop = () => {
    const hadSpeech = speechDetectedInChunk;
    const duration = Date.now() - chunkStartTime;
    const blob = new Blob(audioChunks, { type: actualMime });

    if (hadSpeech && duration >= MIN_SPEECH_MS) {
      sendBlobToAsr(blob);
    }
    if (isCapturing) {
      startNewSegmentRecorder();
    }
  };

  try {
    mediaRecorder.start(200);
  } catch (_) {
    mediaRecorder.onstop = null;
    stopCapture();
  }
}

function downsampleTo16k(float32, inputRate) {
  if (!inputRate || inputRate === 16000) return new Float32Array(float32);
  const ratio = inputRate / 16000;
  const outLen = Math.max(1, Math.floor(float32.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = float32[idx] || 0;
    const b = float32[Math.min(idx + 1, float32.length - 1)] || a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

function flushStreamPcmBuffer() {
  if (!isStreamingTinyAsr || streamPushInFlight || streamPcmLength < 4000) return;
  const merged = new Float32Array(streamPcmLength);
  let offset = 0;
  for (const chunk of streamPcmBuffer) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  streamPcmBuffer = [];
  streamPcmLength = 0;
  streamPushInFlight = true;

  window.VideoTransTinyAsr.pushStreamPcm(merged)
    .then((res) => {
      if (res?.ok && (res.commits?.length > 0 || res.hasPartial)) {
        chrome.runtime.sendMessage({
          type: 'TINYASR_STREAM_RESULT',
          tabId: currentTabId,
          commits: res.commits || [],
          partial: res.partial || '',
          hasPartial: Boolean(res.hasPartial)
        }).catch(() => {});
      }
    })
    .catch((err) => {
      chrome.runtime.sendMessage({
        type: 'ASR_ERROR',
        tabId: currentTabId,
        error: err?.message || String(err)
      }).catch(() => {});
    })
    .finally(() => {
      streamPushInFlight = false;
      if (isStreamingTinyAsr && streamPcmLength >= 4000) {
        flushStreamPcmBuffer();
      }
    });
}

async function startCapture(streamId, tabId, settings) {
  await stopCapture();

  currentTabId = tabId;
  currentSettings = settings;

  mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId
      }
    },
    video: false
  });

  // 关键：将捕获的音频流直通回系统扬声器，防止原视频静音
  audioContext = new AudioContext();
  const source = audioContext.createMediaStreamSource(mediaStream);
  source.connect(audioContext.destination);

  isCapturing = true;

  // C1：TinyASR 原生流式会话通道（<500ms 逐词流式输出 + 内置 Silero VAD，无需切段录音）
  if (settings?.asrProvider === 'browser_tinyasr' && window.VideoTransTinyAsr) {
    await window.VideoTransTinyAsr.startStream(settings.sourceLang || 'en');
    isStreamingTinyAsr = true;
    streamPcmBuffer = [];
    streamPcmLength = 0;
    streamPushInFlight = false;

    streamProcessor = audioContext.createScriptProcessor(4096, 1, 1);
    streamSilentGain = audioContext.createGain();
    streamSilentGain.gain.value = 0;
    streamProcessor.onaudioprocess = (ev) => {
      if (!isCapturing || !isStreamingTinyAsr) return;
      const input = ev.inputBuffer.getChannelData(0);
      const pcm16 = downsampleTo16k(input, audioContext.sampleRate);
      streamPcmBuffer.push(pcm16);
      streamPcmLength += pcm16.length;
      if (streamPcmLength >= 4000) {
        flushStreamPcmBuffer();
      }
    };
    source.connect(streamProcessor);
    streamProcessor.connect(streamSilentGain);
    streamSilentGain.connect(audioContext.destination);
    return;
  }

  analyser = audioContext.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);

  startNewSegmentRecorder();

  const dataArray = new Uint8Array(analyser.fftSize);
  vadTimer = setInterval(() => {
    if (!isCapturing || !analyser || !mediaRecorder || mediaRecorder.state !== 'recording') return;

    analyser.getByteTimeDomainData(dataArray);
    const rms = computeRms(dataArray);
    const now = Date.now();

    if (rms >= RMS_THRESHOLD) {
      speechDetectedInChunk = true;
      lastSpeechTime = now;
    }

    const elapsed = now - chunkStartTime;
    const silenceAfterSpeech = lastSpeechTime > 0 ? now - lastSpeechTime : 0;

    // 检测到有效人声后停顿超过阈值，或单段已达最大时长，立即切分送出识别
    if (
      (speechDetectedInChunk && silenceAfterSpeech >= SILENCE_CUT_MS) ||
      elapsed >= MAX_CHUNK_MS
    ) {
      try {
        mediaRecorder.stop();
      } catch (_) {}
    }
  }, 100);
}

async function stopCapture() {
  isCapturing = false;
  const wasStreaming = isStreamingTinyAsr;
  isStreamingTinyAsr = false;
  streamPcmBuffer = [];
  streamPcmLength = 0;

  if (streamProcessor) {
    try {
      streamProcessor.onaudioprocess = null;
      streamProcessor.disconnect();
    } catch (_) {}
    streamProcessor = null;
  }
  if (streamSilentGain) {
    try { streamSilentGain.disconnect(); } catch (_) {}
    streamSilentGain = null;
  }
  if (wasStreaming && window.VideoTransTinyAsr) {
    const finalRes = await window.VideoTransTinyAsr.stopStream().catch(() => null);
    if (finalRes?.ok && finalRes.commits?.length > 0 && currentTabId) {
      chrome.runtime.sendMessage({
        type: 'TINYASR_STREAM_RESULT',
        tabId: currentTabId,
        commits: finalRes.commits,
        partial: '',
        hasPartial: false
      }).catch(() => {});
    }
  }

  if (vadTimer) {
    clearInterval(vadTimer);
    vadTimer = null;
  }

  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    try {
      mediaRecorder.onstop = null;
      mediaRecorder.stop();
    } catch (_) {}
  }
  mediaRecorder = null;

  if (mediaStream) {
    mediaStream.getTracks().forEach(t => t.stop());
    mediaStream = null;
  }

  if (audioContext) {
    try {
      await audioContext.close();
    } catch (_) {}
    audioContext = null;
  }
  analyser = null;
}

// ================= Chrome 原生离线 Translator / LanguageDetector API =================

const chromeTranslatorCache = new Map(); // `${src}->${tgt}` -> Translator instance
let chromeLangDetectorPromise = null;

function heuristicDetectLang(text) {
  const s = String(text || '');
  if (/[\u3040-\u30ff]/.test(s)) return 'ja';
  if (/[\uac00-\ud7af]/.test(s)) return 'ko';
  if (/[\u0400-\u04ff]/.test(s)) return 'ru';
  if (/[\u0600-\u06ff]/.test(s)) return 'ar';
  return 'en';
}

async function detectSourceLangWithChrome(text, hintLang) {
  const rawHint = String(hintLang || 'auto').toLowerCase().trim();
  if (rawHint && rawHint !== 'auto') {
    return rawHint.split('-')[0];
  }
  if ('LanguageDetector' in self && typeof self.LanguageDetector?.create === 'function') {
    try {
      if (!chromeLangDetectorPromise) {
        chromeLangDetectorPromise = self.LanguageDetector.create();
      }
      const detector = await chromeLangDetectorPromise;
      const results = await detector.detect(text);
      const top = Array.isArray(results) ? results[0] : null;
      if (top?.detectedLanguage && top.detectedLanguage !== 'und' && (top.confidence || 0) >= 0.45) {
        return top.detectedLanguage.split('-')[0].toLowerCase();
      }
    } catch (_) {
      chromeLangDetectorPromise = null;
    }
  }
  return heuristicDetectLang(text);
}

async function getChromeTranslatorInstance(sourceLanguage, targetLanguage) {
  if (!('Translator' in self) || typeof self.Translator?.create !== 'function') {
    throw new Error('当前 Chrome 未开启原生 Translator API（需 Chrome 138+ 或开启 chrome://flags/#translation-api）');
  }
  const src = String(sourceLanguage || 'en').toLowerCase().split('-')[0];
  const tgt = String(targetLanguage || 'zh').toLowerCase().startsWith('zh') ? 'zh' : String(targetLanguage).toLowerCase().split('-')[0];
  if (src === tgt) return null;

  const key = `${src}->${tgt}`;
  if (chromeTranslatorCache.has(key)) {
    return chromeTranslatorCache.get(key);
  }

  if (typeof self.Translator.availability === 'function') {
    const avail = await self.Translator.availability({ sourceLanguage: src, targetLanguage: tgt });
    if (avail === 'unavailable') {
      throw new Error(`Chrome 原生离线翻译暂不支持语言对 ${src} → ${tgt}`);
    }
  }

  const translator = await self.Translator.create({
    sourceLanguage: src,
    targetLanguage: tgt
  });
  chromeTranslatorCache.set(key, translator);
  return translator;
}

async function translateWithChromeApi({ text, texts, sourceLang, targetLang }) {
  const tgt = targetLang || 'zh';
  if (Array.isArray(texts) && texts.length > 0) {
    const sample = texts.slice(0, 5).join(' ');
    const src = await detectSourceLangWithChrome(sample, sourceLang);
    const translator = await getChromeTranslatorInstance(src, tgt);
    if (!translator) {
      return { ok: true, translations: texts.slice(), sourceLanguage: src };
    }
    const translations = [];
    for (const line of texts) {
      const clean = String(line || '').trim();
      translations.push(clean ? (await translator.translate(clean)).trim() : '');
    }
    return { ok: true, translations, sourceLanguage: src };
  }

  const clean = String(text || '').trim();
  if (!clean) return { ok: true, translated: '', sourceLanguage: 'en' };
  const src = await detectSourceLangWithChrome(clean, sourceLang);
  const translator = await getChromeTranslatorInstance(src, tgt);
  if (!translator) return { ok: true, translated: clean, sourceLanguage: src };
  const translated = (await translator.translate(clean)).trim();
  return { ok: true, translated, sourceLanguage: src };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.target !== 'offscreen') return false;

  (async () => {
    try {
      if (message.type === 'START_CAPTURE') {
        await startCapture(message.streamId, message.tabId, message.settings);
        sendResponse({ ok: true });
      } else if (message.type === 'STOP_CAPTURE') {
        await stopCapture();
        sendResponse({ ok: true });
      } else if (message.type === 'TINYASR_TRANSCRIBE') {
        if (!window.VideoTransTinyAsr) throw new Error('TinyASR 引擎未加载');
        const result = await window.VideoTransTinyAsr.transcribeAudioBase64({
          base64: message.base64,
          sourceLang: message.sourceLang
        });
        sendResponse(result);
      } else if (message.type === 'TINYASR_PREFETCH') {
        if (!window.VideoTransTinyAsr) throw new Error('TinyASR 引擎未加载');
        const spec = await window.VideoTransTinyAsr.ensureModelLoaded(message.sourceLang);
        sendResponse({ ok: true, model: spec });
      } else if (message.type === 'TINYASR_STATUS') {
        if (!window.VideoTransTinyAsr) throw new Error('TinyASR 引擎未加载');
        const status = await window.VideoTransTinyAsr.getCacheStatus(message.sourceLang);
        sendResponse(status);
      } else if (message.type === 'TINYASR_CLEAR_CACHE') {
        if (!window.VideoTransTinyAsr) throw new Error('TinyASR 引擎未加载');
        const res = await window.VideoTransTinyAsr.clearCache();
        sendResponse(res);
      } else if (message.type === 'TINYASR_DELETE_FILE') {
        if (!window.VideoTransTinyAsr) throw new Error('TinyASR 引擎未加载');
        const res = await window.VideoTransTinyAsr.deleteCachedFile(message.filename);
        sendResponse(res);
      } else if (message.type === 'TINYASR_STREAM_START') {
        if (!window.VideoTransTinyAsr) throw new Error('TinyASR 引擎未加载');
        const res = await window.VideoTransTinyAsr.startStream(message.sourceLang);
        sendResponse(res);
      } else if (message.type === 'TINYASR_STREAM_PUSH') {
        if (!window.VideoTransTinyAsr) throw new Error('TinyASR 引擎未加载');
        const res = await window.VideoTransTinyAsr.pushStreamInt16Base64(message.base64);
        sendResponse(res);
      } else if (message.type === 'TINYASR_STREAM_STOP') {
        if (!window.VideoTransTinyAsr) throw new Error('TinyASR 引擎未加载');
        const res = await window.VideoTransTinyAsr.stopStream();
        sendResponse(res);
      } else if (message.type === 'CHROME_TRANSLATE') {
        const res = await translateWithChromeApi({
          text: message.text,
          texts: message.texts,
          sourceLang: message.sourceLang,
          targetLang: message.targetLang
        });
        sendResponse(res);
      } else {
        sendResponse({ ok: false, error: '未知 offscreen 指令' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err.message || String(err) });
    }
  })();

  return true;
});
