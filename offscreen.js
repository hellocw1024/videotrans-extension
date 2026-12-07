// Manifest V3 Offscreen Document：负责标签页音频捕获、防静音直通、VAD 静音切分与语音识别上传

let mediaStream = null;
let audioContext = null;
let analyser = null;
let mediaRecorder = null;
let vadTimer = null;
let isCapturing = false;

let currentTabId = null;
let currentSettings = null;
let audioChunks = [];
let speechDetectedInChunk = false;
let chunkStartTime = 0;
let lastSpeechTime = 0;

// VAD 能量与分段参数（低延迟优化：短停顿快速切分，减少画面与字幕滞后）
const RMS_THRESHOLD = 0.014;      // 人声能量阈值
const SILENCE_CUT_MS = 500;       // 停顿超过 0.5 秒立即切句送审
const MAX_CHUNK_MS = 3200;        // 单段最长 3.2 秒强制切分以大幅降低延迟
const MIN_SPEECH_MS = 450;        // 过短噪声忽略

function computeRms(timeDomainData) {
  let sum = 0;
  for (let i = 0; i < timeDomainData.length; i++) {
    const normalized = (timeDomainData[i] - 128) / 128;
    sum += normalized * normalized;
  }
  return Math.sqrt(sum / timeDomainData.length);
}

async function sendBlobToAsr(blob) {
  if (!blob || blob.size < 1500 || !currentSettings) return;

  try {
    const formData = new FormData();
    formData.append('file', blob, 'segment.webm');
    formData.append('model', currentSettings.asrModel || 'whisper-large-v3-turbo');
    if (currentSettings.sourceLang && currentSettings.sourceLang !== 'auto') {
      formData.append('language', currentSettings.sourceLang);
    }

    const headers = {};
    if (currentSettings.asrApiKey) {
      headers['Authorization'] = `Bearer ${currentSettings.asrApiKey}`;
    }

    const res = await fetch(currentSettings.asrApiUrl, {
      method: 'POST',
      headers,
      body: formData
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`ASR HTTP ${res.status}: ${errBody.slice(0, 120)}`);
    }

    const data = await res.json();
    const text = (data?.text || '').trim();
    // 过滤常见 Whisper 静音幻觉短语
    const hallucinations = ['Thank you.', 'Thanks for watching.', 'you', '字幕由', '请不吝点赞'];
    if (text && text.length > 1 && !hallucinations.includes(text)) {
      chrome.runtime.sendMessage({
        type: 'ASR_TRANSCRIPT',
        tabId: currentTabId,
        text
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
  analyser = audioContext.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  source.connect(audioContext.destination);

  isCapturing = true;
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
      } else {
        sendResponse({ ok: false, error: '未知 offscreen 指令' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err.message || String(err) });
    }
  })();

  return true;
});
