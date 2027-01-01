(() => {
  if (window.__VIDEOTRANS_CONTENT_LOADED__) return;
  window.__VIDEOTRANS_CONTENT_LOADED__ = true;

  const HOST = location.hostname;
  const IS_YOUTUBE = HOST.includes('youtube.com') || HOST.includes('youtube-nocookie.com');
  const IS_X = HOST === 'x.com' || HOST.endsWith('.x.com') || HOST.includes('twitter.com');
  const IS_BILIBILI = HOST === 'bilibili.com' || HOST.endsWith('.bilibili.com');

  // ================= 注入 MAIN world 拦截器（仅限需要网络字幕/视频源拦截的平台） =================
  function injectHookScript() {
    try {
      const script = document.createElement('script');
      script.src = chrome.runtime.getURL('injected.js');
      script.onload = () => script.remove();
      (document.head || document.documentElement).appendChild(script);
    } catch (_) {}
  }
  if (IS_YOUTUBE || IS_X || IS_BILIBILI) {
    injectHookScript();
  }

  // ================= 状态管理 =================
  let settings = {
    enabled: true,
    mode: 'hybrid', // 'hybrid' | 'subtitle' | 'audio'
    displayMode: 'bilingual', // 'bilingual' | 'zh_only'
    subtitleTheme: 'netflix', // 'netflix' | 'cinema' | 'glass' | 'yellow'
    fontSize: 18,
    ttsEnabled: false,
    ttsProvider: 'browser',
    ttsVoice: 'auto',
    ttsApiUrl: 'http://127.0.0.1:8766/v1/audio/speech',
    ttsApiKey: '',
    ttsModel: 'neutts-mini-1',
    ttsApiVoice: 'mei',
    ttsRate: 1.15,
    duckVolume: 18,
    imageTranslateHover: true
  };

  const SITE_POS_KEY = IS_YOUTUBE ? 'youtube' : IS_X ? 'x' : IS_BILIBILI ? 'bilibili' : 'default';
  const SUBTITLE_THEMES = ['netflix', 'cinema', 'glass', 'yellow'];
  const SUBTITLE_THEME_LABELS = {
    netflix: '胶囊',
    cinema: '电影',
    glass: '磨砂',
    yellow: '黄字'
  };
  let savedOverlayPos = null; // { leftPct, topPct }
  let currentVideoCacheKey = '';

  let interceptedCues = [];
  let interceptedCuesVideo = null;
  let activeVideo = null;
  let autoAsrSuppressedVideo = null;
  const autoAsrAttemptedVideos = new WeakSet();
  let autoAsrCandidateVideo = null;
  let autoAsrCandidateSince = 0;
  let audioCapturing = false;
  let directCaptureActive = false;
  let directCaptureState = {
    stream: null,
    audioCtx: null,
    analyser: null,
    recorder: null,
    vadTimer: null,
    chunks: [],
    speechDetected: false,
    chunkStartTime: 0,
    lastSpeechTime: 0
  };
  const SUBTITLE_LINGER_MAX_MS = 2800;   // 句间空档最长额外停留 2.8 秒，下一句到来时立即无缝切换
  const SUBTITLE_MIN_VISIBLE_MS = 2200;  // 每条中文字幕至少清晰保留 2.2 秒再因空档隐藏
  const CUE_BRIDGE_MAX_SEC = 2.8;        // 时间轴字幕轨在下一句出现前最多延展 2.8 秒
  const AUDIO_SUBTITLE_HOLD_MS = 10000;  // 实时音频识别字幕在下一句到来前最长停留 10 秒

  let lastRenderedOrig = '';
  let lastDisplayedZh = '';
  let lastSubtitleShownAt = 0;
  let subtitleEmptySince = 0;
  let hideTimer = null;
  const localTranslationCache = new Map();
  const pendingTranslations = new Map();

  // ================= 中文语音配音 + 平滑原声压低 + 完整顺序朗读队列 =================
  const TTS_MAX_QUEUE_SIZE = 12;
  let isDucked = false;
  let duckedVideo = null;
  let savedVolume = 1.0;
  let restoreVolumeTimer = null;
  let volumeRampRaf = null;
  let lastSpokenText = '';
  let ttsQueue = []; // [{ text, cueDurationSec }]
  let ttsIsSpeaking = false;
  let ttsWatchdogTimer = null;
  let cachedZhVoice = null;

  function pickBestChineseVoice() {
    if (!('speechSynthesis' in window)) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    if (voices.length === 0) return cachedZhVoice;

    // 1. 优先使用用户在插件中指定的音色
    const selectedKey = settings.ttsVoice;
    if (selectedKey && selectedKey !== 'auto') {
      const exact = voices.find((v) => v.voiceURI === selectedKey || v.name === selectedKey);
      if (exact) {
        cachedZhVoice = exact;
        return exact;
      }
    }

    // 2. 自动推荐：优先系统高清/自然中文音色，再回退到标准普通话
    const zhVoices = voices.filter(
      (v) =>
        /^zh\b|^zh[-_]|^cmn|^yue/i.test(v.lang || '') ||
        /普通话|國語|粤語|中文|Chinese|Mandarin|Cantonese/i.test(v.name || '')
    );
    if (zhVoices.length === 0) return null;

    const zhCn = zhVoices.filter((v) => /^zh(-|_)?(CN|Hans|SG)/i.test(v.lang || '') || v.lang === 'zh');
    const pool = zhCn.length > 0 ? zhCn : zhVoices;
    const preferred =
      pool.find((v) => /Premium|Natural|Neural/i.test(v.name)) ||
      pool.find((v) => /Google\s*普通话|Enhanced|Tingting|Xiaoxiao|Yunjian|Yunxi|Meijia/i.test(v.name));
    cachedZhVoice = preferred || pool[0];
    return cachedZhVoice;
  }

  if ('speechSynthesis' in window) {
    window.speechSynthesis.onvoiceschanged = () => pickBestChineseVoice();
    pickBestChineseVoice();
  }

  function cancelVolumeRamp() {
    if (volumeRampRaf !== null) {
      cancelAnimationFrame(volumeRampRaf);
      volumeRampRaf = null;
    }
  }

  function rampVideoVolume(video, targetVol, durationMs = 220, onDone = null) {
    if (!video) {
      if (onDone) onDone();
      return;
    }
    cancelVolumeRamp();
    const clampedTarget = Math.max(0, Math.min(1, targetVol));
    const startVol = typeof video.volume === 'number' ? video.volume : clampedTarget;
    if (durationMs <= 16 || Math.abs(startVol - clampedTarget) < 0.01) {
      try { video.volume = clampedTarget; } catch (_) {}
      if (onDone) onDone();
      return;
    }

    const startTime = performance.now();
    const step = (now) => {
      const progress = Math.min(1, (now - startTime) / durationMs);
      // easeOutCubic 平滑淡入淡出，避免音量突变生硬
      const eased = 1 - Math.pow(1 - progress, 3);
      try {
        video.volume = Math.max(0, Math.min(1, startVol + (clampedTarget - startVol) * eased));
      } catch (_) {}
      if (progress < 1) {
        volumeRampRaf = requestAnimationFrame(step);
      } else {
        volumeRampRaf = null;
        if (onDone) onDone();
      }
    };
    volumeRampRaf = requestAnimationFrame(step);
  }

  function duckVideoVolume(video) {
    if (!video) return;
    if (restoreVolumeTimer) {
      clearTimeout(restoreVolumeTimer);
      restoreVolumeTimer = null;
    }
    if (isDucked && duckedVideo && duckedVideo !== video) {
      cancelVolumeRamp();
      try {
        duckedVideo.volume = savedVolume;
      } catch (_) {}
      isDucked = false;
    }
    if (!isDucked) {
      savedVolume = typeof video.volume === 'number' ? video.volume : 1.0;
      duckedVideo = video;
      isDucked = true;
    }
    const ratio = Math.max(0, Math.min(0.6, (Number(settings.duckVolume) || 0) / 100));
    rampVideoVolume(video, savedVolume * ratio, 200);
  }

  function restoreVideoVolume(immediate = false) {
    if (!isDucked || !duckedVideo) return;
    if (restoreVolumeTimer) {
      clearTimeout(restoreVolumeTimer);
      restoreVolumeTimer = null;
    }
    const targetVideo = duckedVideo;
    const targetVol = Math.max(0, Math.min(1, savedVolume));

    if (immediate) {
      cancelVolumeRamp();
      try { targetVideo.volume = targetVol; } catch (_) {}
      isDucked = false;
      duckedVideo = null;
      return;
    }

    restoreVolumeTimer = setTimeout(() => {
      restoreVolumeTimer = null;
      if (!isDucked || duckedVideo !== targetVideo) return;
      rampVideoVolume(targetVideo, targetVol, 260, () => {
        if (duckedVideo === targetVideo) {
          isDucked = false;
          duckedVideo = null;
        }
      });
    }, 320);
  }

  function clearTtsWatchdog() {
    if (ttsWatchdogTimer) {
      clearTimeout(ttsWatchdogTimer);
      ttsWatchdogTimer = null;
    }
  }

  let activeTtsAudio = null;
  let activeTtsAudioUrl = '';
  let ttsSessionToken = 0;

  function releaseActiveTtsAudio() {
    if (activeTtsAudio) {
      try {
        activeTtsAudio.onended = null;
        activeTtsAudio.onerror = null;
        activeTtsAudio.pause();
        activeTtsAudio.src = '';
      } catch (_) {}
      activeTtsAudio = null;
    }
    if (activeTtsAudioUrl) {
      try { URL.revokeObjectURL(activeTtsAudioUrl); } catch (_) {}
      activeTtsAudioUrl = '';
    }
  }

  function stopDubbing(immediateRestore = true) {
    ttsSessionToken += 1;
    clearTtsWatchdog();
    ttsQueue = [];
    ttsIsSpeaking = false;
    lastSpokenText = '';
    releaseActiveTtsAudio();
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (_) {}
    }
    restoreVideoVolume(immediateRestore);
  }

  function computeAdaptiveTtsRate(cleanText, cueDurationSec, backlogCount = 0) {
    const baseRate = Math.max(0.8, Math.min(1.8, Number(settings.ttsRate) || 1.15));
    let rate = baseRate;

    if (cueDurationSec && cueDurationSec > 0.4 && cueDurationSec <= 15) {
      // 中文自然语速在 1.0x 约 4.6 字/秒；字多时间紧时微调提速
      const charCount = cleanText.replace(/[\s，。！？、；：,.!?;:]/g, '').length;
      if (charCount > 2) {
        const availableSec = Math.max(0.85, cueDurationSec - 0.15);
        const neededRate = (charCount / 4.6) / availableSec;
        if (neededRate > rate) {
          rate = Math.min(Math.max(baseRate, 1.55), Math.round(neededRate * 20) / 20);
        }
      }
    }

    // 若队列有积压，温和提速以自然追赶进度，绝不掐断任何句子
    if (backlogCount >= 2) {
      rate = Math.min(1.85, rate + Math.min(0.25, backlogCount * 0.06));
    }
    return Math.max(0.8, Math.min(1.85, Math.round(rate * 20) / 20));
  }

  function speakViaBrowserSynth(text, rate, video, onFinish) {
    if (!('speechSynthesis' in window)) {
      onFinish();
      return;
    }
    const utter = new SpeechSynthesisUtterance(text);
    const voice = pickBestChineseVoice();
    utter.lang = voice?.lang || 'zh-CN';
    if (voice) utter.voice = voice;
    utter.rate = rate;
    utter.volume = 1.0;

    const estDurationMs = Math.max(1500, ((text.length / 4.0) / rate) * 1000);
    utter.onstart = () => duckVideoVolume(video || activeVideo);
    utter.onend = onFinish;
    utter.onerror = onFinish;

    clearTtsWatchdog();
    ttsWatchdogTimer = setTimeout(() => {
      if (ttsIsSpeaking && !window.speechSynthesis.speaking) {
        onFinish();
      }
    }, estDurationMs + 4500);

    duckVideoVolume(video || activeVideo);
    try {
      window.speechSynthesis.speak(utter);
    } catch (_) {
      onFinish();
    }
  }

  function prefetchNextTtsItem() {
    if (settings.ttsProvider !== 'openai_compat' || !settings.enabled || !settings.ttsEnabled) return;
    if (!ttsIsSpeaking || ttsQueue.length === 0) return;
    const next = ttsQueue[0];
    if (!next || !next.text || next.prefetchPromise) return;
    const token = ttsSessionToken;
    const rate = computeAdaptiveTtsRate(next.text, next.cueDurationSec, Math.max(0, ttsQueue.length - 1));
    next.prefetchToken = token;
    next.prefetchRate = rate;
    next.prefetchPromise = safeSendMessage({
      type: 'SYNTHESIZE_TTS',
      text: next.text,
      rate
    }).catch(() => ({ ok: false }));
  }

  function drainTtsQueue() {
    if (ttsIsSpeaking || ttsQueue.length === 0) return;
    if (!settings.enabled || !settings.ttsEnabled) {
      ttsQueue = [];
      restoreVideoVolume(false);
      return;
    }

    const useCustomApi = settings.ttsProvider === 'openai_compat';
    if (!useCustomApi && !('speechSynthesis' in window)) {
      ttsQueue = [];
      return;
    }

    const video = activeVideo || pickBestVideo();
    if (video && video.paused) {
      ttsQueue = [];
      restoreVideoVolume(true);
      return;
    }

    const item = ttsQueue.shift();
    if (!item || !item.text) {
      drainTtsQueue();
      return;
    }

    ttsIsSpeaking = true;
    const myToken = ttsSessionToken;
    const rate = computeAdaptiveTtsRate(item.text, item.cueDurationSec, ttsQueue.length);

    let finished = false;
    const onFinish = () => {
      if (finished) return;
      finished = true;
      clearTtsWatchdog();
      releaseActiveTtsAudio();
      ttsIsSpeaking = false;
      if (myToken !== ttsSessionToken) return;
      if (ttsQueue.length > 0 && settings.enabled && settings.ttsEnabled) {
        // 连续朗读期间保持原声压低，不来回抖动音量
        drainTtsQueue();
      } else {
        restoreVideoVolume(false);
      }
    };

    if (useCustomApi) {
      // 复用预合成音频（0ms 衔接）；若未预合成则现场发起请求
      const synthPromise =
        item.prefetchPromise && item.prefetchToken === myToken
          ? item.prefetchPromise
          : safeSendMessage({
              type: 'SYNTHESIZE_TTS',
              text: item.text,
              rate
            });

      // 当前句进入合成/播放期间，并行预合成队首下一句
      prefetchNextTtsItem();

      synthPromise
        .then((res) => {
          if (finished || myToken !== ttsSessionToken || !settings.enabled || !settings.ttsEnabled) {
            onFinish();
            return;
          }
          if (!res?.ok || !res.base64) {
            // 本地 NeuTTS 未启动或接口异常时自动平滑降级为浏览器系统音色，避免静音断档
            speakViaBrowserSynth(item.text, rate, video, onFinish);
            return;
          }
          const binary = atob(res.base64);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          const blob = new Blob([bytes], { type: res.mimeType || 'audio/wav' });
          const url = URL.createObjectURL(blob);
          const audio = new Audio(url);
          activeTtsAudio = audio;
          activeTtsAudioUrl = url;
          audio.volume = 1.0;
          audio.preservesPitch = true;
          audio.playbackRate = Math.max(0.75, Math.min(2.0, Number(rate) || 1.15));
          audio.onended = onFinish;
          audio.onerror = onFinish;
          duckVideoVolume(video || activeVideo);

          clearTtsWatchdog();
          const estDurationMs = Math.max(2500, ((item.text.length / 3.5) / rate) * 1000);
          ttsWatchdogTimer = setTimeout(() => {
            if (!finished && activeTtsAudio && activeTtsAudio.paused) {
              onFinish();
            }
          }, estDurationMs + 6000);

          audio.play().catch(() => {
            speakViaBrowserSynth(item.text, rate, video, onFinish);
          });
        })
        .catch(() => {
          if (!finished && myToken === ttsSessionToken) {
            speakViaBrowserSynth(item.text, rate, video, onFinish);
          } else {
            onFinish();
          }
        });
      return;
    }

    speakViaBrowserSynth(item.text, rate, video, onFinish);
  }

  function speakChinese(text, cueDurationSec = 0) {
    if (!settings.enabled || !settings.ttsEnabled) return;
    if (settings.ttsProvider !== 'openai_compat' && !('speechSynthesis' in window)) return;
    const clean = (text || '').trim();
    if (!clean || clean === lastSpokenText) return;

    const video = activeVideo || pickBestVideo();
    if (video && video.paused) return;

    lastSpokenText = clean;

    // 滚动字幕若扩展了队尾尚未朗读的同一句话，直接更新队尾避免重复读半句
    const tail = ttsQueue[ttsQueue.length - 1];
    if (tail && (clean.startsWith(tail.text) || tail.text.startsWith(clean))) {
      const nextText = clean.length >= tail.text.length ? clean : tail.text;
      if (nextText !== tail.text) {
        tail.text = nextText;
        tail.prefetchPromise = null;
        tail.prefetchToken = 0;
      }
      tail.cueDurationSec = Math.max(tail.cueDurationSec, cueDurationSec);
    } else {
      ttsQueue.push({ text: clean, cueDurationSec });
      // 超长队列保护：只丢弃最旧的未朗读项，绝不打断正在朗读的当前句
      while (ttsQueue.length > TTS_MAX_QUEUE_SIZE) {
        ttsQueue.shift();
      }
    }

    if (ttsIsSpeaking) {
      prefetchNextTtsItem();
    } else {
      drainTtsQueue();
    }
  }

  function bindVideoPauseGuard(video) {
    if (!video || video.__vtPauseBound) return;
    video.__vtPauseBound = true;
    video.addEventListener('pause', () => stopDubbing(true));
    video.addEventListener('seeking', () => {
      stopDubbing(true);
      lastSubtitleShownAt = 0;
      subtitleEmptySince = 0;
    });
    video.addEventListener('ended', () => stopDubbing(true));
  }

  // ================= 字幕浮层（嵌入视频 + 悬浮微控条 + 主题 + 位置记忆） =================
  let overlayEl = null;
  let badgeEl = null;
  let zhEl = null;
  let origEl = null;
  let miniBarEls = null;
  let hiddenCueVideo = null;
  const hiddenNativeCapEls = new Set();

  function loadSavedOverlayPosition() {
    try {
      chrome.storage.local.get(['vt_overlay_pos'], (res) => {
        const all = res?.vt_overlay_pos || {};
        if (all[SITE_POS_KEY] && typeof all[SITE_POS_KEY].leftPct === 'number') {
          savedOverlayPos = all[SITE_POS_KEY];
          if (overlayEl) applySavedOverlayPosition(overlayEl);
        }
      });
    } catch (_) {}
  }

  function persistOverlayPosition(posObj) {
    savedOverlayPos = posObj;
    try {
      chrome.storage.local.get(['vt_overlay_pos'], (res) => {
        const all = { ...(res?.vt_overlay_pos || {}) };
        if (posObj) {
          all[SITE_POS_KEY] = posObj;
        } else {
          delete all[SITE_POS_KEY];
        }
        chrome.storage.local.set({ vt_overlay_pos: all }).catch?.(() => {});
      });
    } catch (_) {}
  }

  function applySavedOverlayPosition(el) {
    if (!el || !savedOverlayPos) return;
    el.classList.add('vt-user-dragged');
    el.style.transform = 'none';
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    el.style.left = `${Math.max(1, Math.min(92, savedOverlayPos.leftPct))}%`;
    el.style.top = `${Math.max(2, Math.min(92, savedOverlayPos.topPct))}%`;
  }

  loadSavedOverlayPosition();

  function getVideoOverlayHost(video) {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl && fsEl.tagName !== 'VIDEO') {
      return { host: fsEl, inVideo: true };
    }

    const v = video || activeVideo || pickBestVideo();
    if (v) {
      let host = null;
      if (IS_YOUTUBE) {
        host = v.closest('.html5-video-player') || document.querySelector('#movie_player') || v.parentElement;
      } else if (IS_X) {
        host = getXPlayerRoot(v) || v.parentElement;
      } else if (IS_BILIBILI) {
        host =
          v.closest('.bpx-player-video-area') ||
          v.closest('.bilibili-player-video-wrap') ||
          document.querySelector('.bpx-player-video-area, .bilibili-player-video-wrap') ||
          v.parentElement;
      } else {
        let cur = v.parentElement;
        while (cur && cur !== document.body && cur !== document.documentElement) {
          const r = cur.getBoundingClientRect();
          if (r.width >= 160 && r.height >= 90) {
            host = cur;
            break;
          }
          cur = cur.parentElement;
        }
      }

      if (host && host !== document.body && host !== document.documentElement) {
        if (window.getComputedStyle(host).position === 'static') {
          host.style.position = 'relative';
        }
        return { host, inVideo: true };
      }
    }

    return { host: document.body, inVideo: false };
  }

  function resetOverlayPosition(el, clearPersisted = false) {
    if (!el) return;
    el.classList.remove('vt-user-dragged');
    el.style.left = '';
    el.style.top = '';
    el.style.right = '';
    el.style.bottom = '';
    el.style.transform = '';
    if (clearPersisted) {
      persistOverlayPosition(null);
    }
  }

  function refreshMiniBarState() {
    if (!miniBarEls) return;
    miniBarEls.modeBtn.textContent = settings.displayMode === 'zh_only' ? '纯中' : '双语';
    miniBarEls.modeBtn.title = settings.displayMode === 'zh_only' ? '切换为双语对照' : '切换为仅显示中文';
    const curTheme = settings.subtitleTheme || 'netflix';
    miniBarEls.themeBtn.textContent = SUBTITLE_THEME_LABELS[curTheme] || '胶囊';
    miniBarEls.themeBtn.title = `当前主题：${SUBTITLE_THEME_LABELS[curTheme] || '胶囊'}（点击切换）`;
    miniBarEls.ttsBtn.classList.toggle('vt-mini-on', Boolean(settings.ttsEnabled));
    miniBarEls.ttsBtn.title = settings.ttsEnabled ? '关闭中文语音配音' : '开启中文语音配音';
  }

  function buildMiniToolbar() {
    const wrap = document.createElement('div');
    wrap.className = 'vt-mini-bar-wrap';

    const bar = document.createElement('div');
    bar.className = 'vt-mini-bar';

    const mkBtn = (label, title, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'vt-mini-btn';
      b.textContent = label;
      b.title = title;
      b.addEventListener('mousedown', (e) => e.stopPropagation());
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick(b);
      });
      return b;
    };

    const mkSep = () => {
      const s = document.createElement('span');
      s.className = 'vt-mini-sep';
      return s;
    };

    const modeBtn = mkBtn('双语', '切换双语 / 仅中文', () => {
      settings.displayMode = settings.displayMode === 'zh_only' ? 'bilingual' : 'zh_only';
      safeStorageSet({ displayMode: settings.displayMode });
      applyOverlayStyle();
    });

    const fontDownBtn = mkBtn('A-', '缩小字号', () => {
      settings.fontSize = Math.max(14, (Number(settings.fontSize) || 18) - 2);
      safeStorageSet({ fontSize: settings.fontSize });
      applyOverlayStyle();
    });

    const fontUpBtn = mkBtn('A+', '放大字号', () => {
      settings.fontSize = Math.min(30, (Number(settings.fontSize) || 18) + 2);
      safeStorageSet({ fontSize: settings.fontSize });
      applyOverlayStyle();
    });

    const themeBtn = mkBtn('胶囊', '切换字幕视觉主题', () => {
      const curIdx = SUBTITLE_THEMES.indexOf(settings.subtitleTheme || 'netflix');
      const nextTheme = SUBTITLE_THEMES[(curIdx + 1) % SUBTITLE_THEMES.length];
      settings.subtitleTheme = nextTheme;
      safeStorageSet({ subtitleTheme: nextTheme });
      applyOverlayStyle();
    });

    const ttsBtn = mkBtn('配音', '开关中文配音', () => {
      settings.ttsEnabled = !settings.ttsEnabled;
      safeStorageSet({ ttsEnabled: settings.ttsEnabled });
      applyOverlayStyle();
    });

    const copyBtn = mkBtn('复制', '复制当前字幕', (btn) => {
      const zh = (zhEl?.textContent || '').trim();
      const orig = (origEl?.textContent || '').trim();
      const text = orig && settings.displayMode !== 'zh_only' ? `${zh}\n${orig}` : zh;
      if (text) {
        navigator.clipboard?.writeText(text).catch(() => {});
        const prev = btn.textContent;
        btn.textContent = '已复制';
        setTimeout(() => { btn.textContent = prev; }, 1100);
      }
    });

    const resetBtn = mkBtn('复位', '复位字幕位置到底部居中', () => {
      resetOverlayPosition(overlayEl, true);
    });

    bar.append(modeBtn, mkSep(), fontDownBtn, fontUpBtn, mkSep(), themeBtn, ttsBtn, mkSep(), copyBtn, resetBtn);
    wrap.appendChild(bar);
    miniBarEls = { modeBtn, fontDownBtn, fontUpBtn, themeBtn, ttsBtn, copyBtn, resetBtn };
    return wrap;
  }

  function ensureOverlay(video = null) {
    if (!overlayEl) {
      overlayEl = document.createElement('div');
      overlayEl.id = 'videotrans-overlay';
      overlayEl.className = 'vt-hidden';

      badgeEl = document.createElement('div');
      badgeEl.className = 'vt-badge';
      badgeEl.textContent = 'VideoTrans 双语字幕';

      zhEl = document.createElement('div');
      zhEl.className = 'vt-zh';

      origEl = document.createElement('div');
      origEl.className = 'vt-orig';

      overlayEl.appendChild(buildMiniToolbar());
      overlayEl.appendChild(badgeEl);
      overlayEl.appendChild(zhEl);
      overlayEl.appendChild(origEl);

      // 防止点击/拖拽字幕时触发 X/YouTube 暂停或跳转推文详情页
      overlayEl.addEventListener('click', (e) => e.stopPropagation());
      overlayEl.addEventListener('pointerdown', (e) => e.stopPropagation());

      enableDragging(overlayEl);
      applyOverlayStyle();
    }

    const { host, inVideo } = getVideoOverlayHost(video);
    overlayEl.classList.toggle('vt-in-video', inVideo);
    if (host && overlayEl.parentElement !== host) {
      resetOverlayPosition(overlayEl, false);
      overlayEl.style.removeProperty('--vt-native-bottom');
      host.appendChild(overlayEl);
      if (savedOverlayPos) {
        applySavedOverlayPosition(overlayEl);
      }
    }
    return overlayEl;
  }

  function applyOverlayStyle() {
    if (!overlayEl) return;
    overlayEl.style.setProperty('--vt-font-size', `${settings.fontSize || 18}px`);
    overlayEl.classList.toggle('vt-zh-only', settings.displayMode === 'zh_only');
    const theme = SUBTITLE_THEMES.includes(settings.subtitleTheme) ? settings.subtitleTheme : 'netflix';
    SUBTITLE_THEMES.forEach((t) => {
      overlayEl.classList.toggle(`vt-theme-${t}`, t === theme);
    });
    refreshMiniBarState();
    if (!settings.enabled) {
      overlayEl.classList.add('vt-hidden');
      toggleNativeCaptionsHidden(false);
      stopDubbing(true);
    }
    if (!settings.ttsEnabled) {
      stopDubbing(true);
    }
    if (!settings.imageTranslateHover && imgHoverBtn) {
      imgHoverBtn.style.display = 'none';
    }
  }

  function findXNativeCaptionElements(video, origText) {
    if (!IS_X) return [];
    const root = getXPlayerRoot(video);
    if (!root) return [];

    const matched = new Set();
    const explicit = root.querySelectorAll(
      '[data-testid*="caption"], [data-testid*="subtitle"], [aria-live="polite"], [aria-live="assertive"]'
    );
    for (const el of explicit) {
      if (el.closest('#videotrans-overlay') || el.closest('button') || el.closest('[role="slider"]')) continue;
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && !/^\d+:\d+(\s*\/\s*\d+:\d+)?$/.test(t)) {
        matched.add(el);
      }
    }

    // 若 X 使用混淆类名渲染自定义 DOM 字幕，通过当前英文字幕文本精准定位其节点
    const cleanOrig = (origText || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (matched.size === 0 && cleanOrig.length >= 4) {
      const rootRect = root.getBoundingClientRect();
      const nodes = root.querySelectorAll('div, span, p');
      let bestEl = null;
      let bestLen = Infinity;
      for (const el of nodes) {
        if (
          el.id === 'videotrans-overlay' ||
          el.closest('#videotrans-overlay') ||
          el.closest('button') ||
          el.closest('[role="slider"]')
        ) {
          continue;
        }
        // 只匹配叶子或紧凑的字幕包裹层，避免误选整个播放器容器
        if (el.querySelector('video, button, [role="slider"]')) continue;
        const t = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (!t || t.length > cleanOrig.length * 2 + 40) continue;
        const isMatch = t === cleanOrig || t.includes(cleanOrig) || (t.length >= 6 && cleanOrig.includes(t));
        if (!isMatch) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (rootRect.height > 0 && r.bottom < rootRect.top + rootRect.height * 0.45) continue;
        if (t.length < bestLen) {
          bestLen = t.length;
          bestEl = el;
        }
      }
      if (bestEl) {
        // 如果外层紧邻是一个只包裹该字幕文本的胶囊背景 div，一起隐藏避免留下空黑框
        let target = bestEl;
        while (
          target.parentElement &&
          target.parentElement !== root &&
          !target.parentElement.querySelector('video, button, [role="slider"]') &&
          (target.parentElement.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase() ===
            (bestEl.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase()
        ) {
          target = target.parentElement;
        }
        matched.add(target);
      }
    }

    return Array.from(matched);
  }

  function syncOverlayToNativeCaptionRect(capEl) {
    if (!overlayEl || !capEl || overlayEl.classList.contains('vt-user-dragged')) return;
    if (!overlayEl.classList.contains('vt-in-video') || !overlayEl.parentElement) return;
    const hostRect = overlayEl.parentElement.getBoundingClientRect();
    const capRect = capEl.getBoundingClientRect();
    if (hostRect.height <= 0 || capRect.height <= 0 || capRect.width <= 0) return;
    const bottomOffset = Math.round(hostRect.bottom - capRect.bottom);
    if (bottomOffset >= 4 && bottomOffset <= hostRect.height * 0.45) {
      overlayEl.style.setProperty('--vt-native-bottom', `${bottomOffset}px`);
    }
  }

  function restoreHiddenNativeDomCaptions() {
    hiddenNativeCapEls.forEach((el) => {
      try { el.classList.remove('vt-native-cap-hidden'); } catch (_) {}
    });
    hiddenNativeCapEls.clear();
  }

  function toggleNativeCaptionsHidden(hideNative, video = null, origText = '') {
    const v = video || activeVideo || pickBestVideo();

    if (!hideNative) {
      if (IS_YOUTUBE) {
        const ytCap = document.querySelector('.ytp-caption-window-container');
        if (ytCap) {
          ytCap.style.opacity = '';
          ytCap.style.pointerEvents = '';
        }
      }
      if (IS_BILIBILI) {
        document.querySelectorAll('.bpx-player-subtitle-panel-wrap, .bilibili-player-video-subtitle').forEach((el) => {
          el.classList.remove('vt-native-cap-hidden');
        });
      }
      if (hiddenCueVideo) {
        hiddenCueVideo.classList.remove('vt-hide-native-cue');
        hiddenCueVideo = null;
      }
      document.querySelectorAll('video.vt-hide-native-cue').forEach((el) => {
        el.classList.remove('vt-hide-native-cue');
      });
      restoreHiddenNativeDomCaptions();
      if (overlayEl) {
        overlayEl.style.removeProperty('--vt-native-bottom');
      }
      return;
    }

    if (IS_YOUTUBE) {
      const ytCap = document.querySelector('.ytp-caption-window-container');
      const ytWin = document.querySelector('.ytp-caption-window-bottom, .caption-window');
      if (ytWin) {
        syncOverlayToNativeCaptionRect(ytWin);
      }
      if (ytCap) {
        ytCap.style.opacity = '0';
        ytCap.style.pointerEvents = 'none';
      }
    }

    if (IS_BILIBILI) {
      const biliWrap = document.querySelector('.bpx-player-subtitle-panel-wrap, .bilibili-player-video-subtitle');
      if (biliWrap) {
        syncOverlayToNativeCaptionRect(biliWrap);
        biliWrap.classList.add('vt-native-cap-hidden');
        hiddenNativeCapEls.add(biliWrap);
      }
    }

    if (v) {
      if (hiddenCueVideo && hiddenCueVideo !== v) {
        hiddenCueVideo.classList.remove('vt-hide-native-cue');
      }
      v.classList.add('vt-hide-native-cue');
      hiddenCueVideo = v;
    }

    if (IS_X && v) {
      restoreHiddenNativeDomCaptions();
      const capEls = findXNativeCaptionElements(v, origText);
      if (capEls.length > 0) {
        syncOverlayToNativeCaptionRect(capEls[0]);
        capEls.forEach((el) => {
          el.classList.add('vt-native-cap-hidden');
          hiddenNativeCapEls.add(el);
        });
      }
    }
  }

  function toggleYouTubeNativeCaptions(hideNative) {
    toggleNativeCaptionsHidden(hideNative, activeVideo);
  }

  function enableDragging(el, handleEl = el) {
    let dragging = false;
    let isAbsolute = false;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;
    let maxLeft = 0;
    let maxTop = 0;

    handleEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.tagName === 'BUTTON' || e.target.closest?.('.vt-mini-bar')) return;
      dragging = true;
      isAbsolute = window.getComputedStyle(el).position === 'absolute';
      const rect = el.getBoundingClientRect();
      const parentRect =
        isAbsolute && el.offsetParent
          ? el.offsetParent.getBoundingClientRect()
          : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };

      startX = e.clientX;
      startY = e.clientY;
      startLeft = rect.left - parentRect.left;
      startTop = rect.top - parentRect.top;
      maxLeft = Math.max(4, parentRect.width - rect.width - 4);
      maxTop = Math.max(4, parentRect.height - rect.height - 4);

      if (el.id === 'videotrans-overlay') {
        el.classList.add('vt-user-dragged');
      }
      el.style.transform = 'none';
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      el.style.left = `${startLeft}px`;
      el.style.top = `${startTop}px`;
      e.stopPropagation();
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const nx = Math.max(4, Math.min(maxLeft, startLeft + (e.clientX - startX)));
      const ny = Math.max(4, Math.min(maxTop, startTop + (e.clientY - startY)));
      el.style.left = `${nx}px`;
      el.style.top = `${ny}px`;
    });

    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      // 持久化记录用户拖好的相对位置百分比，下次播放自动恢复
      if (el.id === 'videotrans-overlay') {
        const parentRect =
          isAbsolute && el.offsetParent
            ? el.offsetParent.getBoundingClientRect()
            : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
        const rect = el.getBoundingClientRect();
        if (parentRect.width > 0 && parentRect.height > 0) {
          const leftPct = Math.round(((rect.left - parentRect.left) / parentRect.width) * 1000) / 10;
          const topPct = Math.round(((rect.top - parentRect.top) / parentRect.height) * 1000) / 10;
          persistOverlayPosition({ leftPct, topPct });
        }
      }
    });

    if (el.id === 'videotrans-overlay') {
      el.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        resetOverlayPosition(el, true);
      });
    }
  }

  function showSubtitle(zhText, origText, sourceLabel = '字幕翻译', autoHideMs = 0, shouldSpeak = false, cueDurationSec = 0) {
    if (!settings.enabled) return;
    const video = activeVideo || pickBestVideo();
    ensureOverlay(video);
    badgeEl.textContent = settings.ttsEnabled ? `${sourceLabel} · 配音中` : sourceLabel;
    zhEl.className = 'vt-zh';
    zhEl.textContent = zhText || '';
    origEl.textContent = origText || '';
    overlayEl.classList.remove('vt-hidden');

    // 当处于原生字幕翻译状态时隐藏原英文字幕（仅显示中文时直接在原位置替换为中文；双语时避免英文重影）
    if (!audioCapturing && origText) {
      toggleNativeCaptionsHidden(true, video, origText);
    }

    if (shouldSpeak && zhText) {
      speakChinese(zhText, cueDurationSec);
    }

    lastSubtitleShownAt = Date.now();
    subtitleEmptySince = 0;

    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
    if (autoHideMs > 0) {
      hideTimer = setTimeout(() => {
        if (overlayEl) overlayEl.classList.add('vt-hidden');
      }, autoHideMs);
    }
  }

  function showError(msg) {
    if (!settings.enabled) return;
    ensureOverlay(activeVideo || pickBestVideo());
    badgeEl.textContent = 'VideoTrans 提示';
    zhEl.className = 'vt-error';
    zhEl.textContent = msg;
    origEl.textContent = '';
    overlayEl.classList.remove('vt-hidden');
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (overlayEl) overlayEl.classList.add('vt-hidden');
    }, 5500);
  }

  function hideSubtitle() {
    if (overlayEl) overlayEl.classList.add('vt-hidden');
    lastDisplayedZh = '';
    lastSubtitleShownAt = 0;
    subtitleEmptySince = 0;
    toggleNativeCaptionsHidden(false);
  }

  document.addEventListener('fullscreenchange', () => ensureOverlay(activeVideo || pickBestVideo()));
  document.addEventListener('webkitfullscreenchange', () => ensureOverlay(activeVideo || pickBestVideo()));

  // ================= 翻译请求与上下文批量预加载 =================
  function getCurrentVideoPersistentKey(video) {
    if (currentVideoCacheKey) return currentVideoCacheKey;
    if (IS_YOUTUBE) {
      const vid = new URLSearchParams(location.search).get('v');
      if (vid) return `yt:${vid}`;
    }
    const src = resolvePretranscribeSource(video || activeVideo);
    if (src?.cacheKey) return src.cacheKey;
    return '';
  }

  async function requestTranslation(text) {
    const clean = (text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    if (localTranslationCache.has(clean)) return localTranslationCache.get(clean);
    if (pendingTranslations.has(clean)) return pendingTranslations.get(clean);

    const promise = (async () => {
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'TRANSLATE_TEXT',
          text: clean
        });
        if (res?.ok && res.translated) {
          localTranslationCache.set(clean, res.translated);
          const vKey = getCurrentVideoPersistentKey(activeVideo);
          if (vKey) {
            safeSendMessage({
              type: 'CACHE_SET_VIDEO_SUBS',
              key: vKey,
              cues: null,
              translations: { [clean]: res.translated }
            });
          }
          return res.translated;
        }
        if (res?.error) {
          showError(res.error);
        }
        return null;
      } catch (err) {
        const msg = err?.message || String(err);
        if (/context invalidated/i.test(msg)) {
          showError('插件已更新，请刷新当前页面后重试');
        } else {
          showError(`翻译通信失败：${msg}`);
        }
        return null;
      } finally {
        pendingTranslations.delete(clean);
      }
    })();

    pendingTranslations.set(clean, promise);
    return promise;
  }

  async function requestBatchTranslation(rawTexts) {
    const toFetch = [];
    const seen = new Set();
    for (const raw of rawTexts || []) {
      const clean = (raw || '').replace(/\s+/g, ' ').trim();
      if (!clean || seen.has(clean)) continue;
      if (localTranslationCache.has(clean) || pendingTranslations.has(clean)) continue;
      seen.add(clean);
      toFetch.push(clean);
    }
    if (toFetch.length === 0) return {};

    // 为批内每条字幕注册共享 Promise，若播放刚好追上该句，直接复用本次批量请求不重复发包
    const resolvers = new Map();
    for (const text of toFetch) {
      let resolveFn;
      const p = new Promise((r) => { resolveFn = r; });
      pendingTranslations.set(text, p);
      resolvers.set(text, resolveFn);
    }

    try {
      const res = await safeSendMessage({
        type: 'TRANSLATE_BATCH',
        texts: toFetch
      });
      const map = res?.ok && res.translations ? res.translations : {};
      const persistedPatch = {};
      for (const text of toFetch) {
        const zh = map[text] || null;
        if (zh) {
          localTranslationCache.set(text, zh);
          persistedPatch[text] = zh;
        }
        pendingTranslations.delete(text);
        resolvers.get(text)?.(zh);
      }
      if (Object.keys(persistedPatch).length > 0) {
        const vKey = getCurrentVideoPersistentKey(activeVideo);
        if (vKey) {
          safeSendMessage({
            type: 'CACHE_SET_VIDEO_SUBS',
            key: vKey,
            cues: null,
            translations: persistedPatch
          });
        }
      }
      return map;
    } catch (_) {
      for (const text of toFetch) {
        pendingTranslations.delete(text);
        resolvers.get(text)?.(null);
      }
      return {};
    }
  }

  function prefetchUpcomingCues(currentIdx) {
    const batch = [];
    for (let i = 0; i <= 12 && batch.length < 12; i++) {
      const next = interceptedCues[currentIdx + i];
      if (!next || !next.text) continue;
      const clean = next.text.replace(/\s+/g, ' ').trim();
      if (clean && !localTranslationCache.has(clean) && !pendingTranslations.has(clean)) {
        batch.push(clean);
      }
    }
    if (batch.length >= 2) {
      requestBatchTranslation(batch);
    } else if (batch.length === 1) {
      requestTranslation(batch[0]);
    }
  }

  // ================= 活跃视频检测（适配 YouTube / Shorts / X 信息流） =================
  function pickBestVideo() {
    const videos = Array.from(document.querySelectorAll('video'));
    if (videos.length === 0) return null;

    const vh = window.innerHeight;
    const vw = window.innerWidth;
    let best = null;
    let bestScore = -1;

    for (const v of videos) {
      const rect = v.getBoundingClientRect();
      const visW = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
      const visH = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
      const visibleArea = visW * visH;
      if (visibleArea === 0) continue;

      const playingBoost = !v.paused && !v.ended ? 4 : 1;
      const unmutedBoost = !v.muted ? 3 : 1;
      const score = visibleArea * playingBoost * unmutedBoost;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best || videos[0];
  }

  function ensureNativeTracksReadable(video) {
    if (!video || !video.textTracks || video.textTracks.length === 0) return;
    let hasActiveMode = false;
    for (let i = 0; i < video.textTracks.length; i++) {
      if (video.textTracks[i].mode === 'showing' || video.textTracks[i].mode === 'hidden') {
        hasActiveMode = true;
        break;
      }
    }
    if (!hasActiveMode) {
      for (let i = 0; i < video.textTracks.length; i++) {
        const track = video.textTracks[i];
        if (!track.kind || track.kind === 'captions' || track.kind === 'subtitles') {
          try {
            track.mode = 'hidden';
          } catch (_) {}
          break;
        }
      }
    }
  }

  function getNativeTrackText(video) {
    if (!video || !video.textTracks) return '';
    for (let i = 0; i < video.textTracks.length; i++) {
      const track = video.textTracks[i];
      if (track.mode === 'disabled') continue;
      if (track.activeCues && track.activeCues.length > 0) {
        const texts = [];
        for (let j = 0; j < track.activeCues.length; j++) {
          const t = (track.activeCues[j].text || '').replace(/<[^>]+>/g, '').trim();
          if (t) texts.push(t);
        }
        if (texts.length > 0) return texts.join(' ');
      }
    }
    return '';
  }

  const X_PLAYER_CONTROL_SELECTOR =
    'button[aria-label*="Settings"], button[aria-label*="设置"], button[aria-label*="Playback settings"], button[aria-label*="播放设置"], button[aria-label*="Full screen"], button[aria-label*="Fullscreen"], button[aria-label*="全屏"], button[aria-label*="Picture"], button[aria-label*="画中画"]';

  function getXPlayerRoot(video) {
    if (!IS_X) return null;
    if (video && typeof video.closest === 'function') {
      const legacy = video.closest('[data-testid="videoComponent"], [data-testid="videoPlayer"]');
      if (legacy) return legacy;

      // 兼容 X 新版 Tailwind 播放器（已移除 videoComponent/videoPlayer data-testid）
      let cur = video.parentElement;
      for (let depth = 0; cur && depth < 6; depth++, cur = cur.parentElement) {
        if (cur === document.body || cur === document.documentElement || cur.tagName === 'ARTICLE' || cur.tagName === 'MAIN') {
          break;
        }
        if (cur.querySelectorAll('video').length === 1 && cur.querySelector(X_PLAYER_CONTROL_SELECTOR)) {
          return cur;
        }
      }
      return video.parentElement || null;
    }
    const legacy = document.querySelector('[data-testid="videoComponent"], [data-testid="videoPlayer"]');
    if (legacy) return legacy;
    const firstVideo = document.querySelector('video');
    return firstVideo ? getXPlayerRoot(firstVideo) : null;
  }

  function getAllXPlayerRoots() {
    if (!IS_X) return [];
    const roots = new Set();
    document.querySelectorAll('[data-testid="videoComponent"], [data-testid="videoPlayer"]').forEach((el) => roots.add(el));
    document.querySelectorAll('video').forEach((v) => {
      const root = getXPlayerRoot(v);
      if (root) roots.add(root);
    });
    return Array.from(roots);
  }

  function findXCaptionButton(videoOrPlayer) {
    if (!IS_X) return null;
    const root =
      videoOrPlayer?.tagName === 'VIDEO'
        ? getXPlayerRoot(videoOrPlayer)
        : videoOrPlayer || getXPlayerRoot(pickBestVideo());
    if (!root) return null;

    const buttons = root.querySelectorAll('button:not([data-vt-player-btn="1"])');
    for (const btn of buttons) {
      if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
      const label = `${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''} ${btn.getAttribute('data-testid') || ''}`.trim();
      const text = (btn.textContent || '').trim();
      if (/closed\s*caption|captions?|subtitles?|隐藏式字幕|字幕/i.test(label) || /^cc$/i.test(text)) {
        return btn;
      }
    }
    return null;
  }

  function isXCaptionButtonOn(ccBtn) {
    if (!ccBtn) return false;
    if (ccBtn.getAttribute('aria-pressed') === 'true') return true;
    const label = `${ccBtn.getAttribute('aria-label') || ''} ${ccBtn.getAttribute('title') || ''}`;
    return /turn\s*off|hide|disable|关闭|隐藏/i.test(label);
  }

  function getXDomCaptionText(video) {
    if (!IS_X) return '';
    const root = getXPlayerRoot(video);
    if (!root) return '';
    const candidates = root.querySelectorAll(
      '[data-testid*="caption"], [data-testid*="subtitle"], [aria-live="polite"], [aria-live="assertive"]'
    );
    const parts = [];
    for (const el of candidates) {
      if (el.closest('#videotrans-overlay') || el.closest('button') || el.closest('[role="slider"]')) continue;
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t || /^\d+:\d+(\s*\/\s*\d+:\d+)?$/.test(t)) continue;
      if (!parts.includes(t)) parts.push(t);
    }
    return parts.join(' ').trim();
  }

  function hasReadableCaptionTrack(video) {
    if (!video || !video.textTracks || video.textTracks.length === 0) return false;
    for (let i = 0; i < video.textTracks.length; i++) {
      const t = video.textTracks[i];
      if (!t.kind || t.kind === 'captions' || t.kind === 'subtitles') {
        return true;
      }
    }
    return false;
  }

  function hasXNativeSubtitles(video) {
    if (!IS_X) return false;
    const v = video || pickBestVideo();
    const hasOwnIntercepted =
      interceptedCues.length > 0 && (!interceptedCuesVideo || interceptedCuesVideo === v);
    return (
      hasOwnIntercepted ||
      hasReadableCaptionTrack(v) ||
      Boolean(findXCaptionButton(v)) ||
      Boolean(getXDomCaptionText(v))
    );
  }

  function getBilibiliDomCaptionText() {
    if (!IS_BILIBILI) return '';
    const nodes = document.querySelectorAll('.bpx-player-subtitle-panel-text, .bilibili-player-video-subtitle-item-text');
    if (!nodes || nodes.length === 0) return '';
    return Array.from(nodes)
      .map((el) => (el.textContent || '').trim())
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function hasBilibiliNativeSubtitles(video) {
    if (!IS_BILIBILI) return false;
    const v = video || pickBestVideo();
    return (
      interceptedCues.length > 0 ||
      hasReadableCaptionTrack(v) ||
      Boolean(getBilibiliDomCaptionText())
    );
  }

  function getYouTubeDomCaptionText() {
    if (!IS_YOUTUBE) return '';
    const segments = document.querySelectorAll('.ytp-caption-segment');
    if (!segments || segments.length === 0) return '';
    return Array.from(segments)
      .map(el => (el.textContent || '').trim())
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  async function syncSubtitles() {
    if (!settings.enabled || audioCapturing) return;

    const video = pickBestVideo();
    if (!video) return;
    bindVideoPauseGuard(video);

    if (activeVideo && activeVideo !== video) {
      toggleNativeCaptionsHidden(false, activeVideo);
      lastRenderedOrig = '';
      lastDisplayedZh = '';
      currentVideoCacheKey = '';
      stopDubbing(true);
      if (IS_X) {
        const src = resolvePretranscribeSource(video);
        if (src && pretranscribedCache.has(src.cacheKey)) {
          interceptedCues = pretranscribedCache.get(src.cacheKey) || [];
          interceptedCuesVideo = video;
          currentVideoCacheKey = src.cacheKey;
        } else {
          interceptedCues = [];
          interceptedCuesVideo = null;
        }
      }
    }
    activeVideo = video;

    if (IS_X) {
      ensureNativeTracksReadable(video);

      // X 无字幕视频自动启用语音识别：在用户有声播放（非静音自动滚动）且未手动关闭时自动触发
      if (
        settings.mode !== 'subtitle' &&
        !directCaptureActive &&
        !isPretranscribing &&
        !video.paused &&
        !video.ended &&
        !video.muted &&
        video.volume > 0 &&
        video.readyState >= 2 &&
        autoAsrSuppressedVideo !== video &&
        !autoAsrAttemptedVideos.has(video) &&
        (settings.mode === 'audio' || !hasXNativeSubtitles(video))
      ) {
        if (autoAsrCandidateVideo !== video) {
          autoAsrCandidateVideo = video;
          autoAsrCandidateSince = Date.now();
        } else if (Date.now() - autoAsrCandidateSince >= 800) {
          autoAsrAttemptedVideos.add(video);
          startAutoAudioCapture(video).catch(() => {});
          return;
        }
      } else if (autoAsrCandidateVideo === video && (video.paused || video.muted || hasXNativeSubtitles(video))) {
        autoAsrCandidateVideo = null;
        autoAsrCandidateSince = 0;
      }
    }

    if (settings.mode === 'audio') return;

    const now = video.currentTime;
    let currentText = '';
    let matchedIdx = -1;
    let remainingCueSec = 0;
    let sourceLabel = IS_YOUTUBE ? 'YouTube 原生字幕 · 双语' : IS_X ? 'X 原生字幕 · 双语' : '原生字幕 · 双语';

    if (interceptedCues.length > 0) {
      let bridgedIdx = -1;
      for (let i = 0; i < interceptedCues.length; i++) {
        const cue = interceptedCues[i];
        if (now >= cue.start - 0.15 && now <= cue.end + 0.15) {
          currentText = cue.text;
          matchedIdx = i;
          remainingCueSec = Math.max(0.8, cue.end - now);
          break;
        }
        // 在下一条字幕出现前的空档里，允许上一条字幕平滑延展停留最多 CUE_BRIDGE_MAX_SEC 秒
        const nextCue = interceptedCues[i + 1];
        const bridgeEnd = nextCue
          ? Math.min(cue.end + CUE_BRIDGE_MAX_SEC, nextCue.start - 0.08)
          : cue.end + CUE_BRIDGE_MAX_SEC;
        if (now > cue.end + 0.15 && now <= bridgeEnd) {
          bridgedIdx = i;
        }
      }
      if (!currentText && bridgedIdx >= 0) {
        const cue = interceptedCues[bridgedIdx];
        currentText = cue.text;
        matchedIdx = bridgedIdx;
        remainingCueSec = Math.max(0.8, cue.end + CUE_BRIDGE_MAX_SEC - now);
      }
    }

    if (!currentText) {
      currentText = getNativeTrackText(video);
    }

    if (!currentText && IS_YOUTUBE) {
      currentText = getYouTubeDomCaptionText();
      if (currentText) sourceLabel = 'YouTube 实时字幕 · 双语';
    }

    if (!currentText && IS_X) {
      currentText = getXDomCaptionText(video);
      if (currentText) sourceLabel = 'X 实时字幕 · 双语';
    }

    if (!currentText && IS_BILIBILI) {
      currentText = getBilibiliDomCaptionText();
      if (currentText) sourceLabel = 'B站原生字幕 · 双语';
    }

    if (!currentText) {
      // 视频暂停时保留当前字幕，方便慢慢阅读
      if (video.paused) return;
      if (lastRenderedOrig) {
        const nowMs = Date.now();
        if (!subtitleEmptySince) {
          subtitleEmptySince = nowMs;
        }
        const emptyElapsed = nowMs - subtitleEmptySince;
        const visibleElapsed = lastSubtitleShownAt ? nowMs - lastSubtitleShownAt : SUBTITLE_MIN_VISIBLE_MS;
        if (emptyElapsed >= SUBTITLE_LINGER_MAX_MS && visibleElapsed >= SUBTITLE_MIN_VISIBLE_MS) {
          lastRenderedOrig = '';
          hideSubtitle();
        }
      }
      return;
    }

    subtitleEmptySince = 0;

    currentText = currentText.replace(/\s+/g, ' ').trim();
    if (!currentText) return;

    if (currentText === lastRenderedOrig) return;
    lastRenderedOrig = currentText;

    if (matchedIdx >= 0) {
      prefetchUpcomingCues(matchedIdx);
    }

    const cached = localTranslationCache.get(currentText);
    if (cached) {
      lastDisplayedZh = cached;
      showSubtitle(cached, currentText, sourceLabel, 0, true, remainingCueSec);
      return;
    }

    // 等待译文期间不显示任何“翻译中”占位字样，避免干扰阅读；已有译文时先保持上一句显示，双语模式同步更新原文
    if (lastDisplayedZh && origEl && settings.displayMode !== 'zh_only') {
      origEl.textContent = currentText;
    }

    const translated = await requestTranslation(currentText);
    if (translated) {
      const needsImmediateDisplay = !lastDisplayedZh || !zhEl || !zhEl.textContent;
      if (lastRenderedOrig === currentText || needsImmediateDisplay) {
        lastDisplayedZh = translated;
        showSubtitle(translated, currentText, sourceLabel, 0, lastRenderedOrig === currentText, remainingCueSec);
      }
    }
  }

  setInterval(syncSubtitles, 200);

  // ================= 网页图片翻译（悬停「译图」按钮 + 右键菜单 + 结果浮窗） =================
  let imgHoverBtn = null;
  let imgCardEl = null;
  let hoveredImgSrc = '';
  let hoveredImgEl = null;
  let hideImgBtnTimer = null;
  let inPlaceLayerEl = null;
  let inPlaceTargetEl = null;

  function removeInPlaceLayer() {
    if (inPlaceLayerEl) {
      inPlaceLayerEl.remove();
      inPlaceLayerEl = null;
    }
    inPlaceTargetEl = null;
  }

  // 计算 <video> / <img> 在 object-fit: contain 下的真实画面内容矩形（扣除左右/上下黑边）
  function getMediaContentRect(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') {
      return { left: 0, top: 0, width: 0, height: 0 };
    }
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return r;

    const natW = el.tagName === 'VIDEO' ? el.videoWidth : el.naturalWidth;
    const natH = el.tagName === 'VIDEO' ? el.videoHeight : el.naturalHeight;
    if (!natW || !natH) return r;

    const fit = (window.getComputedStyle(el).objectFit || 'contain').toLowerCase();
    // <video> 默认渲染为 contain，即使 computedStyle 为 fill 但实际画面仍按比例居中留黑边
    const isContain = fit === 'contain' || fit === 'scale-down' || (el.tagName === 'VIDEO' && fit !== 'cover');
    if (!isContain) return r;

    const elRatio = r.width / r.height;
    const natRatio = natW / natH;
    if (Math.abs(elRatio - natRatio) < 0.015) return r;

    let contentW = r.width;
    let contentH = r.height;
    if (natRatio < elRatio) {
      contentH = r.height;
      contentW = r.height * natRatio;
    } else {
      contentW = r.width;
      contentH = r.width / natRatio;
    }
    return {
      left: r.left + (r.width - contentW) / 2,
      top: r.top + (r.height - contentH) / 2,
      width: contentW,
      height: contentH
    };
  }

  function syncInPlaceLayerRect() {
    if (!inPlaceLayerEl || !inPlaceTargetEl) return;
    if (!document.contains(inPlaceTargetEl)) {
      removeInPlaceLayer();
      return;
    }
    const r = getMediaContentRect(inPlaceTargetEl);
    if (r.width < 40 || r.height < 40) {
      inPlaceLayerEl.style.display = 'none';
      return;
    }
    inPlaceLayerEl.style.display = 'block';
    inPlaceLayerEl.style.left = `${r.left}px`;
    inPlaceLayerEl.style.top = `${r.top}px`;
    inPlaceLayerEl.style.width = `${r.width}px`;
    inPlaceLayerEl.style.height = `${r.height}px`;
  }

  window.addEventListener('scroll', syncInPlaceLayerRect, true);
  window.addEventListener('resize', syncInPlaceLayerRect);

  function positionImageCardNearTarget(targetEl) {
    if (!imgCardEl || !targetEl) return;
    const r = targetEl.getBoundingClientRect();
    if (r.width < 20 || r.height < 20) return;
    const cardW = 360;
    const margin = 12;
    let left = r.right + margin;
    if (left + cardW > window.innerWidth - 10) {
      left = Math.max(10, r.left - cardW - margin);
    }
    const top = Math.max(12, Math.min(window.innerHeight - 260, r.top));
    imgCardEl.style.left = `${Math.round(left)}px`;
    imgCardEl.style.top = `${Math.round(top)}px`;
    imgCardEl.style.right = 'auto';
  }

  // 离线采样目标图/截帧的 Canvas 像素，供原位译文块吸取周边真实底色
  function buildColorSamplerCanvas(targetEl, dataUrl) {
    return new Promise((resolve) => {
      const sampleFromSource = (imgOrVideo, w, h) => {
        try {
          const maxDim = 320;
          const scale = Math.min(1, maxDim / Math.max(w, h));
          const cw = Math.max(8, Math.round(w * scale));
          const ch = Math.max(8, Math.round(h * scale));
          const canvas = document.createElement('canvas');
          canvas.width = cw;
          canvas.height = ch;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(imgOrVideo, 0, 0, cw, ch);
          // 触发一次 getImageData 验证未受跨域污染
          const imgData = ctx.getImageData(0, 0, cw, ch);
          resolve({ data: imgData.data, width: cw, height: ch });
        } catch (_) {
          resolve(null);
        }
      };

      if (dataUrl && dataUrl.startsWith('data:')) {
        const img = new Image();
        img.onload = () => sampleFromSource(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
        img.onerror = () => resolve(null);
        img.src = dataUrl;
        return;
      }

      if (targetEl && targetEl.tagName === 'VIDEO' && targetEl.videoWidth > 0) {
        sampleFromSource(targetEl, targetEl.videoWidth, targetEl.videoHeight);
        return;
      }
      if (targetEl && targetEl.tagName === 'IMG' && targetEl.naturalWidth > 0) {
        sampleFromSource(targetEl, targetEl.naturalWidth, targetEl.naturalHeight);
        return;
      }
      resolve(null);
    });
  }

  // 采样文字块四条边缘像素的中位底色，自动匹配高对比文字色（深底白字 / 浅底黑字）
  function sampleBoxAdaptiveColors(sampler, leftPct, topPct, widthPct, heightPct) {
    if (!sampler) return null;
    const { data, width, height } = sampler;
    const x0 = Math.max(0, Math.min(width - 1, Math.floor((leftPct / 100) * width)));
    const y0 = Math.max(0, Math.min(height - 1, Math.floor((topPct / 100) * height)));
    const x1 = Math.max(x0, Math.min(width - 1, Math.ceil(((leftPct + widthPct) / 100) * width)));
    const y1 = Math.max(y0, Math.min(height - 1, Math.ceil(((topPct + heightPct) / 100) * height)));

    const rs = [], gs = [], bs = [];
    const pushPx = (x, y) => {
      const idx = (y * width + x) * 4;
      if (data[idx + 3] < 40) return;
      rs.push(data[idx]);
      gs.push(data[idx + 1]);
      bs.push(data[idx + 2]);
    };

    const stepX = Math.max(1, Math.floor((x1 - x0) / 12));
    const stepY = Math.max(1, Math.floor((y1 - y0) / 6));
    for (let x = x0; x <= x1; x += stepX) {
      pushPx(x, y0);
      pushPx(x, y1);
    }
    for (let y = y0; y <= y1; y += stepY) {
      pushPx(x0, y);
      pushPx(x1, y);
    }
    if (rs.length === 0) return null;

    const median = (arr) => {
      arr.sort((a, b) => a - b);
      return arr[Math.floor(arr.length / 2)];
    };
    const r = median(rs);
    const g = median(gs);
    const b = median(bs);
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    const isLight = luma >= 145;
    return {
      bg: `rgba(${r}, ${g}, ${b}, ${isLight ? 0.94 : 0.91})`,
      fg: isLight ? '#0f172a' : '#f8fafc',
      border: isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(255, 255, 255, 0.2)'
    };
  }

  function enableInPlaceBlockDrag(boxEl, layerEl) {
    let dragging = false;
    let startX = 0, startY = 0, origLeftPx = 0, origTopPx = 0;
    boxEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const lr = layerEl.getBoundingClientRect();
      const br = boxEl.getBoundingClientRect();
      origLeftPx = br.left - lr.left;
      origTopPx = br.top - lr.top;
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const lr = layerEl.getBoundingClientRect();
      if (lr.width <= 0 || lr.height <= 0) return;
      const nx = Math.max(0, Math.min(lr.width - boxEl.offsetWidth, origLeftPx + (e.clientX - startX)));
      const ny = Math.max(0, Math.min(lr.height - boxEl.offsetHeight, origTopPx + (e.clientY - startY)));
      boxEl.style.left = `${(nx / lr.width) * 100}%`;
      boxEl.style.top = `${(ny / lr.height) * 100}%`;
    });
    window.addEventListener('mouseup', () => {
      dragging = false;
    });
  }

  async function renderInPlaceTranslation(targetEl, res, captureMeta = null) {
    removeInPlaceLayer();
    const blocks = Array.isArray(res?.blocks) ? res.blocks : [];
    if (!targetEl || blocks.length === 0) return false;
    const rect = getMediaContentRect(targetEl);
    if (rect.width < 80 || rect.height < 50) return false;

    const sampler = await buildColorSamplerCanvas(targetEl, captureMeta?.dataUrl || '');

    const srcW =
      res?.srcWidth ||
      captureMeta?.width ||
      targetEl.naturalWidth ||
      targetEl.videoWidth ||
      rect.width;
    const srcH =
      res?.srcHeight ||
      captureMeta?.height ||
      targetEl.naturalHeight ||
      targetEl.videoHeight ||
      rect.height;

    const layer = document.createElement('div');
    layer.className = 'vt-inplace-layer';
    layer.style.left = `${rect.left}px`;
    layer.style.top = `${rect.top}px`;
    layer.style.width = `${rect.width}px`;
    layer.style.height = `${rect.height}px`;

    let renderedCount = 0;
    for (const b of blocks) {
      const zh = String(b?.translated || '').trim();
      if (!zh) continue;
      let leftPct = 0, topPct = 0, widthPct = 0, heightPct = 0;
      if (b.coordSpace === 'norm1000' && Array.isArray(b.bbox) && b.bbox.length === 4) {
        const [ymin, xmin, ymax, xmax] = b.bbox;
        topPct = ymin / 10;
        leftPct = xmin / 10;
        widthPct = Math.max(4, (xmax - xmin) / 10);
        heightPct = Math.max(2.5, (ymax - ymin) / 10);
      } else if (b.coordSpace === 'pixel' && b.rect && srcW > 0 && srcH > 0) {
        leftPct = (b.rect.left / srcW) * 100;
        topPct = (b.rect.top / srcH) * 100;
        widthPct = Math.max(4, (b.rect.width / srcW) * 100);
        heightPct = Math.max(2.5, (b.rect.height / srcH) * 100);
      } else {
        continue;
      }

      // 严格约束在真实画面边界 [0%, 100%] 内，绝不溢出截图边界
      const clampedLeft = Math.max(0, Math.min(96, leftPct));
      const clampedTop = Math.max(0, Math.min(96, topPct));
      const clampedWidth = Math.max(4, Math.min(100 - clampedLeft, widthPct));
      const clampedHeight = Math.max(2.5, Math.min(100 - clampedTop, heightPct));

      const boxEl = document.createElement('div');
      boxEl.className = 'vt-inplace-block';
      boxEl.style.left = `${clampedLeft}%`;
      boxEl.style.top = `${clampedTop}%`;
      boxEl.style.width = `${clampedWidth}%`;
      boxEl.style.minHeight = `${clampedHeight}%`;

      const boxPxW = (clampedWidth / 100) * rect.width;
      const boxPxH = (clampedHeight / 100) * rect.height;
      // 结合框高与框宽自适应字号，确保译文完整贴合原文字区域
      const byHeight = Math.round(boxPxH * 0.64);
      const byWidth = zh.length > 0 ? Math.floor((boxPxW - 10) / Math.max(1, zh.length * 0.92)) : byHeight;
      const fontSize = Math.max(10, Math.min(20, Math.min(byHeight, Math.max(11, byWidth))));
      boxEl.style.fontSize = `${fontSize}px`;
      const adaptive = sampleBoxAdaptiveColors(sampler, clampedLeft, clampedTop, clampedWidth, clampedHeight);
      if (adaptive) {
        boxEl.style.background = adaptive.bg;
        boxEl.style.color = adaptive.fg;
        boxEl.style.borderColor = adaptive.border;
      }
      boxEl.textContent = zh;
      if (b.original) {
        boxEl.title = `原文：${b.original}（可拖动微调位置）`;
      }
      enableInPlaceBlockDrag(boxEl, layer);
      boxEl.addEventListener('click', (e) => e.stopPropagation());
      layer.appendChild(boxEl);
      renderedCount++;
    }

    if (renderedCount === 0) return false;

    const toolbar = document.createElement('div');
    toolbar.className = 'vt-inplace-toolbar';
    toolbar.addEventListener('mousedown', (e) => e.stopPropagation());
    toolbar.addEventListener('click', (e) => e.stopPropagation());

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.textContent = '对比原文';
    toggleBtn.addEventListener('click', () => {
      const showingOrig = layer.classList.toggle('vt-show-orig');
      toggleBtn.textContent = showingOrig ? '显示译文' : '对比原文';
    });

    const cardBtn = document.createElement('button');
    cardBtn.type = 'button';
    cardBtn.textContent = '详情卡片';
    cardBtn.addEventListener('click', () => {
      ensureImageUI();
      positionImageCardNearTarget(targetEl);
      imgCardEl.classList.add('vt-open');
    });

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.textContent = '复制';
    copyBtn.addEventListener('click', () => {
      if (res.translated) {
        navigator.clipboard.writeText(res.translated).catch(() => {});
        copyBtn.textContent = '已复制';
        setTimeout(() => { copyBtn.textContent = '复制'; }, 1200);
      }
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '关闭';
    closeBtn.addEventListener('click', () => removeInPlaceLayer());

    toolbar.append(toggleBtn, cardBtn, copyBtn, closeBtn);
    layer.appendChild(toolbar);

    const mountRoot = document.fullscreenElement || document.webkitFullscreenElement || document.body;
    mountRoot.appendChild(layer);
    inPlaceLayerEl = layer;
    inPlaceTargetEl = targetEl;
    return true;
  }

  function ensureImageUI() {
    if (!imgHoverBtn) {
      imgHoverBtn = document.createElement('button');
      imgHoverBtn.id = 'videotrans-img-btn';
      imgHoverBtn.textContent = '译图';
      imgHoverBtn.title = '使用 VideoTrans 翻译图片中的文字';
      document.body.appendChild(imgHoverBtn);

      imgHoverBtn.addEventListener('mouseenter', () => {
        if (hideImgBtnTimer) clearTimeout(hideImgBtnTimer);
      });
      imgHoverBtn.addEventListener('mouseleave', () => {
        hideImgBtnTimer = setTimeout(() => {
          imgHoverBtn.style.display = 'none';
        }, 250);
      });
      imgHoverBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (hoveredImgSrc) {
          runImageTranslation(hoveredImgSrc, hoveredImgEl);
        }
      });
    }

    if (!imgCardEl) {
      imgCardEl = document.createElement('div');
      imgCardEl.id = 'videotrans-img-card';
      imgCardEl.innerHTML = `
        <div class="vt-card-header">
          <span class="vt-card-title">VideoTrans 图片翻译</span>
          <div class="vt-card-actions">
            <button class="vt-card-btn" id="vt-img-copy">复制译文</button>
            <button class="vt-card-btn" id="vt-img-close">关闭</button>
          </div>
        </div>
        <div class="vt-card-body" id="vt-img-body"></div>
      `;
      document.body.appendChild(imgCardEl);

      enableDragging(imgCardEl, imgCardEl.querySelector('.vt-card-header'));
      imgCardEl.querySelector('#vt-img-close').addEventListener('click', () => {
        imgCardEl.classList.remove('vt-open');
      });
      imgCardEl.querySelector('#vt-img-copy').addEventListener('click', () => {
        const zhNode = imgCardEl.querySelector('.vt-card-zh');
        if (zhNode && zhNode.textContent) {
          navigator.clipboard.writeText(zhNode.textContent).catch(() => {});
          const btn = imgCardEl.querySelector('#vt-img-copy');
          btn.textContent = '已复制';
          setTimeout(() => { btn.textContent = '复制译文'; }, 1400);
        }
      });
    }
  }

  function escapeHtml(str) {
    return (str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function tryGrabImgDataUrlFast(imgEl) {
    if (!imgEl || imgEl.tagName !== 'IMG' || !imgEl.complete || !imgEl.naturalWidth) return null;
    try {
      const maxDim = 1024;
      const scale = Math.min(1, maxDim / Math.max(imgEl.naturalWidth, imgEl.naturalHeight));
      const w = Math.max(1, Math.round(imgEl.naturalWidth * scale));
      const h = Math.max(1, Math.round(imgEl.naturalHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(imgEl, 0, 0, w, h);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
      if (dataUrl && dataUrl.length > 200) return { dataUrl, width: w, height: h };
    } catch (_) {}
    return null;
  }

  async function runImageTranslation(srcUrl, targetEl = null, captureMeta = null) {
    ensureImageUI();
    if (targetEl) {
      positionImageCardNearTarget(targetEl);
    }
    const bodyEl = imgCardEl.querySelector('#vt-img-body');
    bodyEl.innerHTML = '<div class="vt-card-zh">正在极速识别并翻译画面文字…</div>';
    imgCardEl.classList.add('vt-open');

    // 网页大图若同源未污染，直接从已渲染 DOM 秒抓压缩图，省去后台二次网络下载
    let effectiveSrc = srcUrl;
    let effectiveMeta = captureMeta;
    if (!srcUrl.startsWith('data:') && targetEl?.tagName === 'IMG') {
      const fastGrab = tryGrabImgDataUrlFast(targetEl);
      if (fastGrab) {
        effectiveSrc = fastGrab.dataUrl;
        effectiveMeta = { ...(captureMeta || {}), width: fastGrab.width, height: fastGrab.height, dataUrl: fastGrab.dataUrl };
      }
    }

    try {
      const res = await chrome.runtime.sendMessage({
        type: 'TRANSLATE_IMAGE',
        srcUrl: effectiveSrc
      });
      if (!res?.ok) {
        bodyEl.innerHTML = `<div class="vt-card-error">${escapeHtml(res?.error || '图片翻译失败')}</div>`;
        return;
      }
      const origBlock = res.original
        ? `<div class="vt-card-section-title">识别原文</div><div class="vt-card-orig">${escapeHtml(res.original)}</div>`
        : '';
      bodyEl.innerHTML = `
        <div class="vt-card-section-title">中文译文</div>
        <div class="vt-card-zh">${escapeHtml(res.translated || '无译文')}</div>
        ${origBlock}
        <div class="vt-card-engine">引擎：${escapeHtml(res.engine || '默认')}</div>
      `;

      // 若返回了逐块坐标，直接将译文原位覆盖在图片/视频原文位置并自动收起侧边卡片；无坐标则保留在原文旁边的卡片
      if (targetEl && Array.isArray(res.blocks) && res.blocks.length > 0) {
        const applied = await renderInPlaceTranslation(targetEl, res, {
          ...(effectiveMeta || {}),
          dataUrl: effectiveMeta?.dataUrl || (effectiveSrc.startsWith('data:') ? effectiveSrc : '')
        });
        if (applied) {
          imgCardEl.classList.remove('vt-open');
        }
      }
    } catch (err) {
      const msg = err?.message || String(err);
      const friendly = /context invalidated/i.test(msg)
        ? '插件刚刚已更新，请按 ⌘+R 刷新当前页面后再点击「译屏 / 译图」'
        : `请求异常：${msg}`;
      bodyEl.innerHTML = `<div class="vt-card-error">${escapeHtml(friendly)}</div>`;
    }
  }

  // 鼠标悬停在大图上时，在右上角显示轻量「译图」按钮
  document.addEventListener('mouseover', (e) => {
    if (!settings.imageTranslateHover) return;
    const img = e.target?.tagName === 'IMG' ? e.target : null;
    if (!img) return;
    const rect = img.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 120) return;
    const src = img.currentSrc || img.src;
    if (!src) return;

    ensureImageUI();
    if (hideImgBtnTimer) clearTimeout(hideImgBtnTimer);
    hoveredImgSrc = src;
    hoveredImgEl = img;
    imgHoverBtn.style.left = `${Math.min(window.innerWidth - 68, Math.max(8, rect.right - 56))}px`;
    imgHoverBtn.style.top = `${Math.min(window.innerHeight - 36, Math.max(8, rect.top + 8))}px`;
    imgHoverBtn.style.display = 'block';
  });

  document.addEventListener('mouseout', (e) => {
    if (!imgHoverBtn || e.target?.tagName !== 'IMG') return;
    hideImgBtnTimer = setTimeout(() => {
      imgHoverBtn.style.display = 'none';
    }, 350);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (imgCardEl?.classList.contains('vt-open')) {
        imgCardEl.classList.remove('vt-open');
      }
      removeInPlaceLayer();
    }
  });

  // ================= 暂停视频画面文字翻译（YouTube / X / B站） =================
  let frameBtnEl = null;
  let frameBtnVideo = null;

  function cropDataUrlToRect(dataUrl, rect, dpr) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        try {
          const sx = Math.max(0, Math.round(rect.left * dpr));
          const sy = Math.max(0, Math.round(rect.top * dpr));
          const sw = Math.min(img.width - sx, Math.round(rect.width * dpr));
          const sh = Math.min(img.height - sy, Math.round(rect.height * dpr));
          if (sw < 20 || sh < 20) {
            reject(new Error('视频画面区域过小'));
            return;
          }
          const scale = Math.min(1, 1280 / Math.max(sw, sh));
          const cw = Math.max(1, Math.round(sw * scale));
          const ch = Math.max(1, Math.round(sh * scale));
          const canvas = document.createElement('canvas');
          canvas.width = cw;
          canvas.height = ch;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);
          resolve({ dataUrl: canvas.toDataURL('image/jpeg', 0.86), width: cw, height: ch });
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => reject(new Error('截屏解码失败'));
      img.src = dataUrl;
    });
  }

  async function captureVideoFrameDataUrl(video) {
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      throw new Error('视频画面尚未加载完成');
    }

    // 1. 优先直接通过 Canvas 抓取当前视频帧（零闪烁、不依赖视口）
    try {
      const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
      const w = Math.max(1, Math.round(video.videoWidth * scale));
      const h = Math.max(1, Math.round(video.videoHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(video, 0, 0, w, h);
      const url = canvas.toDataURL('image/jpeg', 0.86);
      if (url && url.length > 200) return { dataUrl: url, width: w, height: h };
    } catch (_) {
      // 跨域受限视频（tainted canvas）自动回退到扩展标签页截屏并精确裁剪视频区域
    }

    const rect = getMediaContentRect(video);
    if (rect.width < 40 || rect.height < 40) {
      throw new Error('当前视频未在可见区域内');
    }

    // 截屏瞬间隐藏悬浮按钮与字幕层，避免遮挡画面文字
    const prevBtnHidden = frameBtnEl?.classList.contains('vt-hidden');
    const prevOverlayHidden = overlayEl?.classList.contains('vt-hidden');
    if (frameBtnEl) frameBtnEl.classList.add('vt-hidden');
    if (overlayEl) overlayEl.classList.add('vt-hidden');
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    let tabRes = null;
    try {
      tabRes = await safeSendMessage({ type: 'CAPTURE_VISIBLE_TAB' });
    } finally {
      if (frameBtnEl && !prevBtnHidden) frameBtnEl.classList.remove('vt-hidden');
      if (overlayEl && !prevOverlayHidden) overlayEl.classList.remove('vt-hidden');
    }

    if (!tabRes?.ok || !tabRes.dataUrl) {
      throw new Error(tabRes?.error || '无法截取当前视频画面');
    }
    return await cropDataUrlToRect(tabRes.dataUrl, rect, window.devicePixelRatio || 1);
  }

  function hideFrameTranslateButton() {
    if (frameBtnEl) {
      frameBtnEl.classList.add('vt-hidden');
    }
  }

  function showFrameTranslateButton(video) {
    if (!IS_YOUTUBE && !IS_X && !IS_BILIBILI) return;
    if (!video || !video.paused || video.readyState < 2 || !video.videoWidth) return;
    const rect = video.getBoundingClientRect();
    if (rect.width < 180 || rect.height < 100) return;

    const { host } = getVideoOverlayHost(video);
    if (!host || host === document.body || host === document.documentElement) return;

    if (!frameBtnEl) {
      frameBtnEl = document.createElement('button');
      frameBtnEl.id = 'vt-frame-btn';
      frameBtnEl.type = 'button';
      frameBtnEl.className = 'vt-hidden';
      frameBtnEl.title = '识别并翻译当前暂停画面中的文字';
      frameBtnEl.innerHTML = '<span class="vt-frame-dot"></span><span>译屏</span>';
      frameBtnEl.addEventListener('mousedown', (e) => e.stopPropagation());
      frameBtnEl.addEventListener('pointerdown', (e) => e.stopPropagation());
      frameBtnEl.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const targetVideo = frameBtnVideo || activeVideo || pickBestVideo();
        if (!targetVideo) return;
        const labelSpan = frameBtnEl.querySelector('span:last-child');
        if (labelSpan) labelSpan.textContent = '截屏中…';
        frameBtnEl.disabled = true;
        try {
          const captured = await captureVideoFrameDataUrl(targetVideo);
          await runImageTranslation(captured.dataUrl, targetVideo, {
            width: captured.width,
            height: captured.height
          });
        } catch (err) {
          ensureImageUI();
          const bodyEl = imgCardEl.querySelector('#vt-img-body');
          bodyEl.innerHTML = `<div class="vt-card-error">${escapeHtml(err?.message || '画面文字翻译失败')}</div>`;
          imgCardEl.classList.add('vt-open');
        } finally {
          frameBtnEl.disabled = false;
          if (labelSpan) labelSpan.textContent = '译屏';
        }
      });
    }

    if (frameBtnEl.parentElement !== host) {
      host.appendChild(frameBtnEl);
    }
    frameBtnVideo = video;
    frameBtnEl.classList.remove('vt-hidden');
  }

  // 全局捕获态监听任意视频暂停/播放事件，无需先开启字幕也能在暂停时立刻弹出「译屏」
  if (IS_YOUTUBE || IS_X || IS_BILIBILI) {
    document.addEventListener(
      'pause',
      (e) => {
        const v = e.target;
        if (v && v.tagName === 'VIDEO' && !v.ended) {
          setTimeout(() => {
            if (v.paused && !v.ended) {
              showFrameTranslateButton(v);
            }
          }, 120);
        }
      },
      true
    );
    document.addEventListener(
      'play',
      (e) => {
        if (e.target && e.target.tagName === 'VIDEO') {
          hideFrameTranslateButton();
          if (inPlaceTargetEl === e.target) {
            removeInPlaceLayer();
          }
        }
      },
      true
    );
    document.addEventListener(
      'seeking',
      (e) => {
        if (e.target && e.target.tagName === 'VIDEO' && !e.target.paused) {
          hideFrameTranslateButton();
        }
      },
      true
    );
  }

  // ================= 事件与消息监听 =================

  const discoveredVideosByPoster = new Map();
  const discoveredVideosByTweetId = new Map();
  const recentXHlsUrls = [];
  const pretranscribedCache = new Map();
  let isPretranscribing = false;
  let pretranscribeSeq = 0;

  function stripQuery(u) {
    if (!u || typeof u !== 'string') return '';
    const idx = u.indexOf('?');
    return idx >= 0 ? u.slice(0, idx) : u;
  }

  function recordDiscoveredVideoSources(items) {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item || (!item.mp4Url && !item.hlsUrl)) continue;
      if (item.posterBase) {
        discoveredVideosByPoster.set(item.posterBase, item);
      }
      if (item.tweetId) {
        discoveredVideosByTweetId.set(item.tweetId, item);
      }
      if (item.hlsUrl && !item.posterBase && !item.tweetId) {
        if (!recentXHlsUrls.includes(item.hlsUrl)) {
          recentXHlsUrls.push(item.hlsUrl);
          if (recentXHlsUrls.length > 10) recentXHlsUrls.shift();
        }
      }
    }
  }

  function resolvePretranscribeSource(video) {
    if (!video) return null;
    const dur = Number(video.duration);
    // 直播（Infinity）或超过 4 分钟的长视频不走整段预转写，直接走低延迟实时切分
    if (dur === Infinity || (Number.isFinite(dur) && dur > 240)) {
      return null;
    }

    const directSrc = video.currentSrc || video.src || '';
    if (
      directSrc &&
      /^https?:\/\//i.test(directSrc) &&
      !directSrc.startsWith('blob:') &&
      /\.(mp4|m4a|webm|mp3|ogg|wav|mov)(\?|$|#)/i.test(directSrc)
    ) {
      return {
        cacheKey: stripQuery(directSrc),
        mp4Url: directSrc,
        hlsUrl: '',
        durationSec: Number.isFinite(dur) ? dur : 0
      };
    }

    if (IS_X) {
      // 1. 通过 video.poster 或播放器内封面图匹配 GraphQL 拦截到的视频源
      const posterCandidates = [];
      if (video.poster) posterCandidates.push(stripQuery(video.poster));
      const playerRoot = getXPlayerRoot(video);
      if (playerRoot) {
        playerRoot.querySelectorAll('img[src]').forEach((img) => {
          const s = stripQuery(img.currentSrc || img.src || '');
          if (s.includes('twimg.com')) posterCandidates.push(s);
        });
      }
      for (const p of posterCandidates) {
        const hit = discoveredVideosByPoster.get(p);
        if (hit) {
          if (hit.durationMs && hit.durationMs > 240000) return null;
          return {
            cacheKey: hit.mp4Url || hit.hlsUrl,
            mp4Url: hit.mp4Url || '',
            hlsUrl: hit.hlsUrl || '',
            durationSec: hit.durationMs ? hit.durationMs / 1000 : (Number.isFinite(dur) ? dur : 0)
          };
        }
      }

      // 2. 通过所在推文的 /status/<tweetId> 匹配
      const article = video.closest('article');
      if (article) {
        const links = article.querySelectorAll('a[href*="/status/"]');
        for (const a of links) {
          const m = (a.getAttribute('href') || '').match(/\/status\/(\d{6,})/);
          if (m && discoveredVideosByTweetId.has(m[1])) {
            const hit = discoveredVideosByTweetId.get(m[1]);
            if (hit.durationMs && hit.durationMs > 240000) return null;
            return {
              cacheKey: hit.mp4Url || hit.hlsUrl,
              mp4Url: hit.mp4Url || '',
              hlsUrl: hit.hlsUrl || '',
              durationSec: hit.durationMs ? hit.durationMs / 1000 : (Number.isFinite(dur) ? dur : 0)
            };
          }
        }
      }

      // 3. 推文详情页直接从 URL 提取 status ID
      const pageMatch = location.pathname.match(/\/status\/(\d{6,})/);
      if (pageMatch && discoveredVideosByTweetId.has(pageMatch[1])) {
        const hit = discoveredVideosByTweetId.get(pageMatch[1]);
        if (hit.durationMs && hit.durationMs > 240000) return null;
        return {
          cacheKey: hit.mp4Url || hit.hlsUrl,
          mp4Url: hit.mp4Url || '',
          hlsUrl: hit.hlsUrl || '',
          durationSec: hit.durationMs ? hit.durationMs / 1000 : (Number.isFinite(dur) ? dur : 0)
        };
      }
    }

    return null;
  }

  function mergeInterceptedCues(existing, incoming) {
    const map = new Map();
    for (const c of existing) {
      map.set(`${Math.round(c.start * 10)}|${c.text}`, c);
    }
    for (const c of incoming) {
      const key = `${Math.round(c.start * 10)}|${c.text}`;
      const prev = map.get(key);
      if (!prev || c.end > prev.end) {
        map.set(key, c);
      }
    }
    return Array.from(map.values()).sort((a, b) => a.start - b.start);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.source !== 'VIDEOTRANS_INJECTED') return;
    if (event.data.type === 'SUBTITLE_TRACK_CAPTURED' && Array.isArray(event.data.cues)) {
      if (event.data.replace || IS_YOUTUBE) {
        interceptedCues = event.data.cues;
      } else {
        interceptedCues = mergeInterceptedCues(interceptedCues, event.data.cues);
      }
      lastRenderedOrig = '';
      refreshPlayerButtonsState();

      // 捕获完整字幕轨后，优先恢复 IndexedDB 历史译文并批量上下文预翻当前附近 12 句
      const v = activeVideo || pickBestVideo();
      const vKey = getCurrentVideoPersistentKey(v);
      const kickOffPrefetch = () => {
        if (!settings.enabled || interceptedCues.length === 0) return;
        const now = Number(v?.currentTime) || 0;
        let idx = interceptedCues.findIndex((c) => c.end >= now - 0.5);
        if (idx < 0) idx = 0;
        prefetchUpcomingCues(idx);
      };
      if (vKey) {
        safeSendMessage({ type: 'CACHE_GET_VIDEO_SUBS', key: vKey }).then((res) => {
          const cachedMap = res?.entry?.translations;
          if (cachedMap && typeof cachedMap === 'object') {
            Object.entries(cachedMap).forEach(([orig, zh]) => {
              if (orig && zh) localTranslationCache.set(orig, zh);
            });
          }
          kickOffPrefetch();
        });
      } else {
        kickOffPrefetch();
      }
    } else if (event.data.type === 'VIDEO_SOURCES_DISCOVERED' && Array.isArray(event.data.items)) {
      recordDiscoveredVideoSources(event.data.items);
    }
  });

  // 回放 document_start 阶段已拦截的字幕轨，避免错过首屏请求
  window.postMessage({ source: 'VIDEOTRANS_CONTENT', type: 'REQUEST_BUFFERED_TRACKS' }, '*');

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    switch (message.type) {
      case 'SETTINGS_UPDATED': {
        const prevVoice = settings.ttsVoice;
        settings = { ...settings, ...message.settings };
        if (settings.ttsVoice !== prevVoice) {
          cachedZhVoice = null;
          lastSpokenText = '';
          pickBestChineseVoice();
        }
        if (activeTtsAudio && !activeTtsAudio.paused) {
          activeTtsAudio.preservesPitch = true;
          activeTtsAudio.playbackRate = Math.max(0.75, Math.min(2.0, Number(settings.ttsRate) || 1.15));
        }
        applyOverlayStyle();
        sendResponse({ ok: true });
        break;
      }

      case 'AUDIO_CAPTURE_STATE':
        audioCapturing = Boolean(message.capturing);
        if (audioCapturing) {
          toggleYouTubeNativeCaptions(false);
          showSubtitle('正在监听视频音频，检测到人声后自动翻译…', '', '音频实时识别中', 4000, false);
        } else {
          stopDubbing(true);
          hideSubtitle();
        }
        sendResponse({ ok: true });
        break;

      case 'AUDIO_SUBTITLE':
        if (settings.enabled) {
          const isPartial = Boolean(message.isPartial);
          const label = message.engineLabel || (IS_X ? 'X 音频实时识别 · 双语' : '音频实时识别 · 双语');
          showSubtitle(message.translated, message.original, label, AUDIO_SUBTITLE_HOLD_MS, !isPartial);
        }
        sendResponse({ ok: true });
        break;

      case 'AUDIO_ERROR':
        showError(`音频识别提示：${message.error}`);
        sendResponse({ ok: true });
        break;

      case 'TINYASR_PROGRESS':
        if (message.progress?.message) {
          showSubtitle(message.progress.message, '', 'TinyASR 离线引擎', 6000, false);
        }
        sendResponse({ ok: true });
        break;

      case 'STOP_DIRECT_AUDIO_CAPTURE':
        stopDirectAudioCapture(true);
        sendResponse({ ok: true });
        break;

      case 'TRIGGER_IMAGE_TRANSLATE':
        if (message.srcUrl) {
          runImageTranslation(message.srcUrl);
        }
        sendResponse({ ok: true });
        break;

      case 'GET_PAGE_STATUS': {
        const video = pickBestVideo();
        const hasNativeTrack = Boolean(video?.textTracks && video.textTracks.length > 0);
        const hasYtDomCap = Boolean(getYouTubeDomCaptionText());
        const hasXCap = IS_X && hasXNativeSubtitles(video);
        const hasBiliCap = IS_BILIBILI && hasBilibiliNativeSubtitles(video);
        sendResponse({
          ok: true,
          site: IS_YOUTUBE ? 'YouTube' : IS_X ? 'X (Twitter)' : IS_BILIBILI ? 'Bilibili (B站)' : HOST,
          hasVideo: Boolean(video),
          hasSubtitles: interceptedCues.length > 0 || hasNativeTrack || hasYtDomCap || hasXCap || hasBiliCap,
          cueCount: interceptedCues.length,
          audioCapturing
        });
        break;
      }

      default:
        break;
    }
    return false;
  });

  chrome.storage.sync.get(settings, (stored) => {
    settings = { ...settings, ...stored };
    cachedZhVoice = null;
    pickBestChineseVoice();
    applyOverlayStyle();
    refreshPlayerButtonsState();
  });

  // ================= YouTube & X 播放器控制栏翻译按钮注入 =================
  function buildPlayerIconBadge() {
    const badge = document.createElement('span');
    badge.className = 'vt-icon-badge';
    const img = document.createElement('img');
    img.className = 'vt-icon-img';
    img.src = chrome.runtime.getURL('icons/icon48.png');
    img.alt = '译';
    img.draggable = false;
    badge.appendChild(img);
    return badge;
  }

  function refreshPlayerButtonsState() {
    const btns = document.querySelectorAll('[data-vt-player-btn="1"]');
    const capturingNow = audioCapturing || directCaptureActive || isPretranscribing;
    btns.forEach((btn) => {
      const btnVideo = btn.__vtVideoEl || pickBestVideo();
      const isOn = IS_X
        ? (capturingNow || (settings.enabled && hasXNativeSubtitles(btnVideo)))
        : IS_BILIBILI
          ? (capturingNow || (settings.enabled && hasBilibiliNativeSubtitles(btnVideo)))
          : (settings.enabled || capturingNow);
      btn.classList.toggle('vt-player-active', isOn);
      btn.classList.toggle('vt-player-capturing', capturingNow);
      btn.title = isPretranscribing
        ? 'VideoTrans：极速预转写中（点击取消）'
        : capturingNow
          ? 'VideoTrans：音频实时翻译中（点击停止）'
          : isOn
            ? 'VideoTrans：双语字幕翻译已开启（点击关闭）'
            : 'VideoTrans：点击启动视频翻译';
    });
  }

  // ================= 页面内直接音频捕获（方案一：平衡低延迟与 Groq 20 RPM 限流保护） =================
  const DIRECT_RMS_THRESHOLD = 0.014;
  const DIRECT_SILENCE_CUT_MS = 750;
  const DIRECT_MAX_CHUNK_MS = 4500;
  const DIRECT_MIN_SPEECH_MS = 650;

  function computeDirectRms(dataArray) {
    let sum = 0;
    for (let i = 0; i < dataArray.length; i++) {
      const normalized = (dataArray[i] - 128) / 128;
      sum += normalized * normalized;
    }
    return Math.sqrt(sum / dataArray.length);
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

  async function uploadDirectAudioChunk(blob, mimeType) {
    if (!directCaptureActive || !blob || blob.size < 1500) return;
    try {
      const base64 = await blobToBase64(blob);
      if (!base64 || !directCaptureActive) return;
      const res = await chrome.runtime.sendMessage({
        type: 'ASR_AUDIO_CHUNK',
        base64,
        mimeType
      });
      if (res && !res.ok && res.error) {
        showError(`音频识别提示：${res.error}`);
      }
    } catch (err) {
      if (directCaptureActive) {
        const msg = err?.message || String(err);
        if (/context invalidated/i.test(msg)) {
          stopDirectAudioCapture(false);
          showError('插件已更新，请刷新当前页面后再点击翻译图标');
        } else {
          showError(`音频识别提示：${msg}`);
        }
      }
    }
  }

  function startDirectSegmentRecorder() {
    if (!directCaptureActive || !directCaptureState.stream) return false;
    const liveTracks = directCaptureState.stream
      .getAudioTracks()
      .filter((t) => t.readyState === 'live');
    if (liveTracks.length === 0) {
      stopDirectAudioCapture(false);
      return false;
    }

    directCaptureState.chunks = [];
    directCaptureState.speechDetected = false;
    directCaptureState.chunkStartTime = Date.now();
    directCaptureState.lastSpeechTime = 0;

    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      ''
    ].filter((t) => !t || MediaRecorder.isTypeSupported(t));

    let recorder = null;
    let chosenMime = 'audio/webm';
    for (const mime of candidates) {
      try {
        recorder = mime
          ? new MediaRecorder(directCaptureState.stream, { mimeType: mime })
          : new MediaRecorder(directCaptureState.stream);
        chosenMime = recorder.mimeType || mime || 'audio/webm';
        break;
      } catch (_) {
        recorder = null;
      }
    }
    if (!recorder) {
      stopDirectAudioCapture(false);
      return false;
    }

    directCaptureState.recorder = recorder;

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        directCaptureState.chunks.push(ev.data);
      }
    };

    recorder.onerror = () => {
      if (directCaptureActive) {
        stopDirectAudioCapture(false);
      }
    };

    recorder.onstop = () => {
      const hadSpeech = directCaptureState.speechDetected;
      const duration = Date.now() - directCaptureState.chunkStartTime;
      const blob = new Blob(directCaptureState.chunks, { type: chosenMime });
      if (hadSpeech && duration >= DIRECT_MIN_SPEECH_MS) {
        uploadDirectAudioChunk(blob, chosenMime);
      }
      if (directCaptureActive) {
        startDirectSegmentRecorder();
      }
    };

    try {
      recorder.start(200);
      return true;
    } catch (_) {
      recorder.onstop = null;
      directCaptureState.recorder = null;
      stopDirectAudioCapture(false);
      return false;
    }
  }

  function stopDirectAudioCapture(clearUi = false) {
    const wasActive = directCaptureActive;
    const wasTinyStream = Boolean(directCaptureState.tinyAsrStreaming);
    directCaptureActive = false;
    directCaptureState.tinyAsrStreaming = false;
    directCaptureState.pcmChunks = [];
    directCaptureState.pcmLen = 0;

    if (directCaptureState.scriptNode) {
      try {
        directCaptureState.scriptNode.onaudioprocess = null;
        directCaptureState.scriptNode.disconnect();
      } catch (_) {}
      directCaptureState.scriptNode = null;
    }
    if (directCaptureState.silentGain) {
      try { directCaptureState.silentGain.disconnect(); } catch (_) {}
      directCaptureState.silentGain = null;
    }
    if (wasTinyStream) {
      safeSendMessage({ type: 'TINYASR_STREAM_STOP' });
    }

    if (directCaptureState.vadTimer) {
      clearInterval(directCaptureState.vadTimer);
      directCaptureState.vadTimer = null;
    }

    if (directCaptureState.recorder && directCaptureState.recorder.state !== 'inactive') {
      try {
        directCaptureState.recorder.onstop = null;
        directCaptureState.recorder.stop();
      } catch (_) {}
    }
    directCaptureState.recorder = null;

    if (directCaptureState.stream) {
      directCaptureState.stream.getTracks().forEach((t) => {
        try { t.stop(); } catch (_) {}
      });
      directCaptureState.stream = null;
    }

    if (directCaptureState.rawStream) {
      directCaptureState.rawStream.getTracks().forEach((t) => {
        try { t.stop(); } catch (_) {}
      });
      directCaptureState.rawStream = null;
    }

    if (directCaptureState.audioCtx) {
      try { directCaptureState.audioCtx.close(); } catch (_) {}
      directCaptureState.audioCtx = null;
    }
    directCaptureState.analyser = null;

    if (wasActive) {
      audioCapturing = false;
      if (clearUi) {
        stopDubbing(true);
        hideSubtitle();
      }
      refreshPlayerButtonsState();
    }
  }

  async function safeSendMessage(payload) {
    try {
      return await chrome.runtime.sendMessage(payload);
    } catch (err) {
      const msg = err?.message || String(err);
      return { ok: false, error: msg, invalidated: /context invalidated/i.test(msg) };
    }
  }

  function downsampleDirectTo16k(float32, inputRate) {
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

  function float32ToInt16Base64(float32) {
    const int16 = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      int16[i] = s < 0 ? s * 32768 : s * 32767;
    }
    const bytes = new Uint8Array(int16.buffer);
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
  }

  async function startDirectAudioCapture(video) {
    if (!video) throw new Error('未检测到视频元素');

    const checkRes = await safeSendMessage({ type: 'CHECK_ASR_CONFIG' });
    if (checkRes && !checkRes.ok) {
      const rawErr = checkRes.error || '请先配置语音识别 API Key 或本地 Whisper 服务';
      const friendly = checkRes.invalidated || /context invalidated/i.test(rawErr)
        ? '插件已更新，请刷新当前页面后再点击翻译图标'
        : rawErr;
      const cfgErr = new Error(friendly);
      cfgErr.isConfigError = true;
      throw cfgErr;
    }

    const captureFn = video.captureStream || video.mozCaptureStream;
    if (typeof captureFn !== 'function') {
      throw new Error('当前浏览器不支持直接捕获视频音频');
    }

    // 先取消静音并确保播放，否则 MSE 视频可能尚未挂载音频轨
    if (video.muted) {
      try { video.muted = false; } catch (_) {}
    }
    if (video.paused) {
      try { await video.play(); } catch (_) {}
    }

    let rawStream = captureFn.call(video);
    let audioTracks = rawStream ? rawStream.getAudioTracks() : [];
    for (let i = 0; i < 5 && audioTracks.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 80));
      rawStream = captureFn.call(video);
      audioTracks = rawStream ? rawStream.getAudioTracks() : [];
    }

    if (audioTracks.length === 0) {
      throw new Error('未能从视频元素获取音频轨');
    }

    stopDirectAudioCapture(false);

    const audioOnlyStream = new MediaStream(audioTracks);
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume().catch(() => {});
    }
    const source = audioCtx.createMediaStreamSource(audioOnlyStream);

    // C1：TinyASR 浏览器纯离线模式直走原生流式 PCM 通道（<500ms 逐词流式输出）
    if (checkRes?.asrProvider === 'browser_tinyasr') {
      const startRes = await safeSendMessage({
        type: 'TINYASR_STREAM_START',
        sourceLang: checkRes.sourceLang || 'en'
      });
      if (!startRes?.ok) {
        try { audioCtx.close(); } catch (_) {}
        const cfgErr = new Error(startRes?.error || 'TinyASR 离线流式引擎启动失败');
        cfgErr.isConfigError = true;
        throw cfgErr;
      }

      const scriptNode = audioCtx.createScriptProcessor(4096, 1, 1);
      const silentGain = audioCtx.createGain();
      silentGain.gain.value = 0;

      directCaptureState.rawStream = audioOnlyStream;
      directCaptureState.stream = null;
      directCaptureState.audioCtx = audioCtx;
      directCaptureState.analyser = null;
      directCaptureState.scriptNode = scriptNode;
      directCaptureState.silentGain = silentGain;
      directCaptureState.tinyAsrStreaming = true;
      directCaptureState.pcmChunks = [];
      directCaptureState.pcmLen = 0;
      directCaptureState.pushInFlight = false;
      directCaptureActive = true;
      audioCapturing = true;

      const flushPcm = () => {
        if (!directCaptureActive || !directCaptureState.tinyAsrStreaming || directCaptureState.pushInFlight || directCaptureState.pcmLen < 4480) {
          return;
        }
        const merged = new Float32Array(directCaptureState.pcmLen);
        let off = 0;
        for (const c of directCaptureState.pcmChunks) {
          merged.set(c, off);
          off += c.length;
        }
        directCaptureState.pcmChunks = [];
        directCaptureState.pcmLen = 0;
        directCaptureState.pushInFlight = true;

        const base64 = float32ToInt16Base64(merged);
        safeSendMessage({ type: 'TINYASR_STREAM_PUSH', base64 }).finally(() => {
          directCaptureState.pushInFlight = false;
          if (directCaptureActive && directCaptureState.pcmLen >= 4480) {
            flushPcm();
          }
        });
      };

      scriptNode.onaudioprocess = (ev) => {
        if (!directCaptureActive || !directCaptureState.tinyAsrStreaming) return;
        const input = ev.inputBuffer.getChannelData(0);
        const pcm16 = downsampleDirectTo16k(input, audioCtx.sampleRate);
        directCaptureState.pcmChunks.push(pcm16);
        directCaptureState.pcmLen += pcm16.length;
        if (directCaptureState.pcmLen >= 4480) {
          flushPcm();
        }
      };

      // 注意：captureStream 不静音原视频，通过 gain=0 静音节点触发 onaudioprocess 防止回声
      source.connect(scriptNode);
      scriptNode.connect(silentGain);
      silentGain.connect(audioCtx.destination);

      toggleYouTubeNativeCaptions(false);
      showSubtitle('TinyASR 离线流式识别已开启，正在实时转写…', '', 'TinyASR 离线流式', 3500, false);
      refreshPlayerButtonsState();
      return;
    }

    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    // 通过 WebAudio MediaStreamDestination 输出稳定恒定采样率音轨给 MediaRecorder，
    // 避免 MSE/HLS 视频切换码率或暂停时 MediaRecorder 抛出 NotSupportedError
    const dest = audioCtx.createMediaStreamDestination();
    // 注意：captureStream 不静音原视频，切勿连接到 audioCtx.destination 以免回声
    source.connect(analyser);
    source.connect(dest);

    directCaptureState.rawStream = audioOnlyStream;
    directCaptureState.stream = dest.stream;
    directCaptureState.audioCtx = audioCtx;
    directCaptureState.analyser = analyser;
    directCaptureActive = true;
    audioCapturing = true;

    const started = startDirectSegmentRecorder();
    if (!started) {
      throw new Error('音频录制器启动失败');
    }

    const dataArray = new Uint8Array(analyser.fftSize);
    directCaptureState.vadTimer = setInterval(() => {
      if (
        !directCaptureActive ||
        !directCaptureState.analyser ||
        !directCaptureState.recorder ||
        directCaptureState.recorder.state !== 'recording'
      ) {
        return;
      }

      directCaptureState.analyser.getByteTimeDomainData(dataArray);
      const rms = computeDirectRms(dataArray);
      const now = Date.now();

      if (rms >= DIRECT_RMS_THRESHOLD) {
        directCaptureState.speechDetected = true;
        directCaptureState.lastSpeechTime = now;
      }

      const elapsed = now - directCaptureState.chunkStartTime;
      const silenceAfterSpeech = directCaptureState.lastSpeechTime > 0 ? now - directCaptureState.lastSpeechTime : 0;

      if (
        (directCaptureState.speechDetected && silenceAfterSpeech >= DIRECT_SILENCE_CUT_MS) ||
        elapsed >= DIRECT_MAX_CHUNK_MS
      ) {
        try {
          directCaptureState.recorder.stop();
        } catch (_) {}
      }
    }, 100);

    toggleYouTubeNativeCaptions(false);
    showSubtitle('已自动开启音频实时识别，检测到人声后自动翻译…', '', '音频实时识别中', 4000, false);
    refreshPlayerButtonsState();
  }

  async function safeStorageSet(patch) {
    try {
      await chrome.storage.sync.set(patch);
      return true;
    } catch (err) {
      const msg = err?.message || String(err);
      if (/context invalidated/i.test(msg)) {
        showError('插件已更新，请刷新当前页面后重试');
      }
      return false;
    }
  }

  async function tryPretranscribeVideo(video) {
    const source = resolvePretranscribeSource(video);
    if (!source) return false;

    // 若本视频已预转写过，直接秒级复用缓存字幕轨
    const cachedCues = pretranscribedCache.get(source.cacheKey);
    if (cachedCues && cachedCues.length > 0) {
      activeVideo = video;
      interceptedCues = cachedCues;
      interceptedCuesVideo = video;
      lastRenderedOrig = '';
      lastDisplayedZh = '';
      refreshPlayerButtonsState();
      syncSubtitles();
      return true;
    }

    if (isPretranscribing) return true;
    const seq = ++pretranscribeSeq;
    isPretranscribing = true;
    activeVideo = video;
    currentVideoCacheKey = source.cacheKey;
    refreshPlayerButtonsState();
    showSubtitle('正在预转写整段视频以实现零延迟同步…', '', '极速预转写', 8000, false);

    try {
      const res = await safeSendMessage({
        type: 'PRETRANSCRIBE_VIDEO',
        mp4Url: source.mp4Url,
        hlsUrl: source.hlsUrl,
        cacheKey: source.cacheKey,
        currentTime: Number(video.currentTime) || 0
      });

      // 若用户在预转写完成前已手动点击关闭，则丢弃结果
      if (seq !== pretranscribeSeq || !settings.enabled) {
        return true;
      }

      if (res?.ok && Array.isArray(res.cues) && res.cues.length > 0) {
        if (res.translations && typeof res.translations === 'object') {
          Object.entries(res.translations).forEach(([orig, zh]) => {
            if (orig && zh) localTranslationCache.set(orig, zh);
          });
        }
        pretranscribedCache.set(source.cacheKey, res.cues);
        activeVideo = video;
        currentVideoCacheKey = source.cacheKey;
        interceptedCues = res.cues;
        interceptedCuesVideo = video;
        lastRenderedOrig = '';
        lastDisplayedZh = '';
        if (video.muted) {
          try { video.muted = false; } catch (_) {}
        }
        if (video.paused) {
          try { video.play(); } catch (_) {}
        }
        refreshPlayerButtonsState();
        syncSubtitles();
        return true;
      }

      if (res?.invalidated || /context invalidated/i.test(res?.error || '')) {
        showError('插件已更新，请刷新当前页面后再点击翻译图标');
        return true;
      }
      if (/API Key/i.test(res?.error || '')) {
        showError(res.error);
        return true;
      }
      return false;
    } finally {
      if (seq === pretranscribeSeq) {
        isPretranscribing = false;
        refreshPlayerButtonsState();
      }
    }
  }

  async function startAutoAudioCapture(video) {
    if (!settings.enabled) {
      settings.enabled = true;
      await safeStorageSet({ enabled: true });
      applyOverlayStyle();
    }

    // 方案二优先：点播短视频先尝试后台预转写带精确时间戳，实现 0 延迟音画同步
    const preOk = await tryPretranscribeVideo(video);
    if (preOk) {
      return;
    }

    // 方案一兜底：长视频、直播或无法预拉取的流，自动启用低延迟短切分实时音频识别
    showSubtitle('正在启动低延迟音频实时翻译…', '', 'VideoTrans', 3000, false);

    // 优先使用页面内 video.captureStream() 直接捕获（无需点击右上角图标授权）
    try {
      await startDirectAudioCapture(video);
      return;
    } catch (directErr) {
      if (directErr?.isConfigError) {
        showError(directErr.message);
        refreshPlayerButtonsState();
        return;
      }
    }

    // 兜底：若遇到非 MSE 跨域直链视频无法 captureStream，则尝试 tabCapture
    if (video && video.muted) {
      try { video.muted = false; } catch (_) {}
    }
    if (video && video.paused) {
      try { video.play(); } catch (_) {}
    }

    const res = await safeSendMessage({ type: 'START_AUDIO_CAPTURE' });
    if (res?.ok) {
      audioCapturing = true;
    } else {
      const errMsg = res?.error || '';
      if (res?.invalidated || /context invalidated/i.test(errMsg)) {
        showError('插件已更新，请刷新当前页面后再点击翻译图标');
      } else if (/invoked|activeTab|permission/i.test(errMsg)) {
        showError('该视频为跨域受限源，请点一次右上角 VideoTrans 图标开启标签页音频识别');
      } else {
        showError(errMsg || '启动音频识别失败，请检查语音识别 API 或本地 Whisper 服务');
      }
    }
    refreshPlayerButtonsState();
  }

  function hasYouTubeNativeSubtitles(video) {
    if (!IS_YOUTUBE) return false;
    const ccBtn = document.querySelector('.ytp-subtitles-button');
    const ccAvailable =
      Boolean(ccBtn) &&
      window.getComputedStyle(ccBtn).display !== 'none' &&
      !ccBtn.disabled &&
      ccBtn.getAttribute('aria-disabled') !== 'true';
    return (
      interceptedCues.length > 0 ||
      Boolean(video?.textTracks && video.textTracks.length > 0) ||
      Boolean(getYouTubeDomCaptionText()) ||
      ccAvailable
    );
  }

  async function handlePlayerButtonClick(e, videoEl) {
    e.preventDefault();
    e.stopPropagation();

    if (videoEl) {
      if (interceptedCuesVideo && interceptedCuesVideo !== videoEl) {
        interceptedCues = [];
        interceptedCuesVideo = null;
      }
      activeVideo = videoEl;
    }

    // 如果正在音频识别或极速预转写，点击即彻底停止并熄灭图标
    if (audioCapturing || directCaptureActive || isPretranscribing) {
      autoAsrSuppressedVideo = videoEl || activeVideo || pickBestVideo();
      pretranscribeSeq += 1;
      isPretranscribing = false;
      stopDirectAudioCapture(false);
      await safeSendMessage({ type: 'STOP_AUDIO_CAPTURE' });
      audioCapturing = false;
      settings.enabled = false;
      await safeStorageSet({ enabled: false });
      applyOverlayStyle();
      stopDubbing(true);
      hideSubtitle();
      refreshPlayerButtonsState();
      return;
    }

    // YouTube：有原生字幕时一键开关双语字幕并自动打开 CC；无字幕时自动启动音频识别
    if (IS_YOUTUBE) {
      const v = videoEl || pickBestVideo();
      if (!hasYouTubeNativeSubtitles(v)) {
        await startAutoAudioCapture(v);
        return;
      }

      settings.enabled = !settings.enabled;
      await safeStorageSet({ enabled: settings.enabled });
      applyOverlayStyle();

      if (settings.enabled) {
        const ccBtn = document.querySelector('.ytp-subtitles-button');
        if (ccBtn && ccBtn.getAttribute('aria-pressed') === 'false') {
          ccBtn.click();
        }
        showSubtitle('已开启 YouTube 双语字幕翻译', '', 'VideoTrans', 2000, false);
      } else {
        stopDubbing(true);
        hideSubtitle();
      }
      refreshPlayerButtonsState();
      return;
    }

    // X (Twitter)：优先检查是否有 CC 软字幕或已预转写字幕，有则一键开关；无字幕则自动启动音频实时识别
    if (IS_X) {
      const v = videoEl || pickBestVideo();
      const hasNative = hasXNativeSubtitles(v);
      if (hasNative) {
        const ccBtn = findXCaptionButton(v);
        const ccOn = isXCaptionButtonOn(ccBtn);

        settings.enabled = !settings.enabled;
        await safeStorageSet({ enabled: settings.enabled });
        applyOverlayStyle();

        if (settings.enabled) {
          if (ccBtn && !ccOn) {
            ccBtn.click();
          }
          ensureNativeTracksReadable(v);
          syncSubtitles();
          showSubtitle('已开启 X 双语字幕翻译', '', 'VideoTrans', 2000, false);
        } else {
          stopDubbing(true);
          hideSubtitle();
        }
        refreshPlayerButtonsState();
        return;
      }

      // 无字幕 X 视频：手动点击译字图标时解除自动识别抑制并立即启动音频识别
      autoAsrSuppressedVideo = null;
      autoAsrAttemptedVideos.add(v);
      await startAutoAudioCapture(v);
      return;
    }

    // B站 (Bilibili)：有软字幕时一键开关双语翻译，无字幕（生肉外语视频/直播）自动启动音频实时识别
    if (IS_BILIBILI) {
      const v = videoEl || pickBestVideo();
      if (hasBilibiliNativeSubtitles(v)) {
        settings.enabled = !settings.enabled;
        await safeStorageSet({ enabled: settings.enabled });
        applyOverlayStyle();
        if (settings.enabled) {
          syncSubtitles();
          showSubtitle('已开启 B站双语字幕翻译', '', 'VideoTrans', 2000, false);
        } else {
          stopDubbing(true);
          hideSubtitle();
        }
        refreshPlayerButtonsState();
        return;
      }

      autoAsrSuppressedVideo = null;
      autoAsrAttemptedVideos.add(v);
      await startAutoAudioCapture(v);
    }
  }

  function createPlayerButton(className, videoEl) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.__vtVideoEl = videoEl || null;
    btn.setAttribute('data-vt-player-btn', '1');
    btn.setAttribute('aria-label', 'VideoTrans 视频翻译');
    btn.appendChild(buildPlayerIconBadge());

    // 阻止点击事件冒泡导致 X 暂停视频或跳转推文详情页
    btn.addEventListener('mousedown', (e) => e.stopPropagation());
    btn.addEventListener('pointerdown', (e) => e.stopPropagation());
    btn.addEventListener('click', (e) => handlePlayerButtonClick(e, videoEl));
    return btn;
  }

  function injectYouTubePlayerButton() {
    if (!IS_YOUTUBE) return;
    const rightControls = document.querySelector('.ytp-right-controls');
    if (!rightControls || rightControls.querySelector('[data-vt-player-btn="1"]')) return;

    const btn = createPlayerButton('ytp-button vt-yt-btn', document.querySelector('video'));
    const settingsBtn = rightControls.querySelector('.ytp-settings-button');
    if (settingsBtn && settingsBtn.parentElement === rightControls) {
      rightControls.insertBefore(btn, settingsBtn);
    } else {
      rightControls.prepend(btn);
    }
    refreshPlayerButtonsState();
  }

  function findHorizontalInsertionTarget(anchorBtn, boundaryEl) {
    let child = anchorBtn;
    let parent = anchorBtn.parentElement;
    while (parent && parent !== boundaryEl) {
      const style = window.getComputedStyle(parent);
      const isHorizontal =
        (style.display.includes('flex') && style.flexDirection.startsWith('row')) ||
        style.display.includes('grid');
      if (isHorizontal && parent.children.length >= 2) {
        return { container: parent, beforeNode: child };
      }
      child = parent;
      parent = parent.parentElement;
    }
    return { container: anchorBtn.parentElement, beforeNode: anchorBtn };
  }

  function injectXPlayerButtons() {
    if (!IS_X || !chrome.runtime?.id) return;
    const players = getAllXPlayerRoots();
    players.forEach((player) => {
      if (player.querySelector('[data-vt-player-btn="1"]')) return;

      // 在控制栏中定位设置齿轮、全屏或画中画按钮（兼容新旧版 X 与中英文界面）
      const anchorBtn =
        player.querySelector('button[aria-label*="Settings"], button[aria-label*="设置"], button[aria-label*="Playback settings"], button[aria-label*="播放设置"]') ||
        player.querySelector('button[aria-label*="Full screen"], button[aria-label*="Fullscreen"], button[aria-label*="全屏"]') ||
        player.querySelector('button[aria-label*="Picture"], button[aria-label*="画中画"]');

      if (!anchorBtn || !anchorBtn.parentElement) return;

      const { container, beforeNode } = findHorizontalInsertionTarget(anchorBtn, player);
      if (!container) return;

      const videoEl = player.querySelector('video');
      const btn = createPlayerButton('vt-x-player-btn', videoEl);
      container.insertBefore(btn, beforeNode);
      refreshPlayerButtonsState();
    });
  }

  function injectBilibiliPlayerButton() {
    if (!IS_BILIBILI || !chrome.runtime?.id) return;
    const rightControls = document.querySelector(
      '.bpx-player-control-bottom-right, .bilibili-player-video-control-bottom-right'
    );
    if (!rightControls || rightControls.querySelector('[data-vt-player-btn="1"]')) return;

    const videoEl =
      document.querySelector('.bpx-player-video-wrap video, .bilibili-player-video video') ||
      document.querySelector('video');
    const btn = createPlayerButton('bpx-player-ctrl-btn vt-bili-btn', videoEl);
    const anchor =
      rightControls.querySelector('.bpx-player-ctrl-subtitle, .bpx-player-ctrl-setting, .bpx-player-ctrl-full') ||
      rightControls.querySelector('.bilibili-player-video-btn-subtitle, .bilibili-player-video-btn-setting, .bilibili-player-video-btn-fullscreen');

    if (anchor && anchor.parentElement === rightControls) {
      rightControls.insertBefore(btn, anchor);
    } else {
      rightControls.prepend(btn);
    }
    refreshPlayerButtonsState();
  }

  function scanAndInjectPlayerButtons() {
    if (!chrome.runtime?.id) return;
    if (IS_YOUTUBE) injectYouTubePlayerButton();
    if (IS_X) injectXPlayerButtons();
    if (IS_BILIBILI) injectBilibiliPlayerButton();
  }

  const playerObserver = new MutationObserver(() => {
    scanAndInjectPlayerButtons();
  });
  if (document.body) {
    playerObserver.observe(document.body, { childList: true, subtree: true });
  }
  setInterval(scanAndInjectPlayerButtons, 900);
  scanAndInjectPlayerButtons();

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'SETTINGS_UPDATED' || message.type === 'AUDIO_CAPTURE_STATE') {
      setTimeout(refreshPlayerButtonsState, 30);
    }
  });

  let lastHref = location.href;
  setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      stopDirectAudioCapture(false);
      interceptedCues = [];
      currentVideoCacheKey = '';
      lastRenderedOrig = '';
      lastDisplayedZh = '';
      stopDubbing(true);
      hideSubtitle();
      refreshPlayerButtonsState();
    }
  }, 800);
})();
