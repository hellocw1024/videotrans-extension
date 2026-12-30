// VideoTrans TinyASR 浏览器端离线语音识别引擎管理器
// 负责 WASM Worker 初始化、模型按需下载与 CacheStorage 持久化、音频重采样至 16kHz PCM 与转写调度

(() => {
  const CACHE_NAME = 'videotrans-tinyasr-models-v1';
  const MODEL_CDN_BASES = [
    'https://dkaraush.github.io/tinyasr/models/',
    'https://raw.githubusercontent.com/dkaraush/tinyasr/main/models/'
  ];
  const VAD_FILE = 'silero_vad.onnx';
  const LID_FILE = 'tinylid.bin';

  // 语种 -> TinyASR INT4 模型包映射（31–38 MiB/包，首次按需下载并永久缓存）
  const LANG_MODEL_MAP = {
    en: { file: 'en-ru-uk.tzf', lang: 'en', label: '英语', mb: 33.4 },
    ru: { file: 'en-ru-uk.tzf', lang: 'ru', label: '俄语', mb: 33.4 },
    uk: { file: 'en-ru-uk.tzf', lang: 'uk', label: '乌克兰语', mb: 33.4 },
    es: { file: 'en-es-it-pt.tzf', lang: 'es', label: '西班牙语', mb: 32.2 },
    it: { file: 'en-es-it-pt.tzf', lang: 'it', label: '意大利语', mb: 32.2 },
    pt: { file: 'en-es-it-pt.tzf', lang: 'pt', label: '葡萄牙语', mb: 32.2 },
    fr: { file: 'fr-de.tzf', lang: 'fr', label: '法语', mb: 32.3 },
    de: { file: 'fr-de.tzf', lang: 'de', label: '德语', mb: 32.3 },
    ja: { file: 'ja.tzf', lang: 'ja', label: '日语', mb: 38.8 },
    ko: { file: 'ko.tzf', lang: 'ko', label: '韩语', mb: 37.8 },
    zh: { file: 'zh.tzf', lang: 'zh-Hans', label: '中文普通话', mb: 37.2 },
    vi: { file: 'vi.tzf', lang: 'vi', label: '越南语', mb: 35.1 },
    th: { file: 'th-lo.tzf', lang: 'th', label: '泰语', mb: 35.1 },
    id: { file: 'id-ms.tzf', lang: 'id', label: '印尼语', mb: 31.3 },
    ms: { file: 'id-ms.tzf', lang: 'ms', label: '马来语', mb: 31.3 },
    tr: { file: 'tr-az.tzf', lang: 'tr', label: '土耳其语', mb: 31.3 },
    hi: { file: 'hi-mr-ur.tzf', lang: 'hi', label: '印地语', mb: 31.8 },
    pl: { file: 'pl-cs-sk.tzf', lang: 'pl', label: '波兰语', mb: 31.8 },
    nl: { file: 'nl-sv-no-da-is-af.tzf', lang: 'nl', label: '荷兰语', mb: 36.5 },
    sv: { file: 'nl-sv-no-da-is-af.tzf', lang: 'sv', label: '瑞典语', mb: 36.5 },
    ar: { file: 'ar.tzf', lang: 'ar', label: '阿拉伯语', mb: 31.3 },
    fa: { file: 'fa.tzf', lang: 'fa', label: '波斯语', mb: 35.8 },
    he: { file: 'he.tzf', lang: 'he', label: '希伯来语', mb: 36.1 },
    el: { file: 'el.tzf', lang: 'el', label: '希腊语', mb: 34.2 },
    ro: { file: 'ro-sq.tzf', lang: 'ro', label: '罗马尼亚语', mb: 35.1 },
    hu: { file: 'hu-fi-et.tzf', lang: 'hu', label: '匈牙利语', mb: 36.2 },
    fi: { file: 'hu-fi-et.tzf', lang: 'fi', label: '芬兰语', mb: 36.2 }
  };

  let lastDetectedLang = 'en';

  function resolveModelSpec(sourceLang) {
    const raw = String(sourceLang || 'auto').toLowerCase().trim();
    if (!raw || raw === 'auto') {
      return LANG_MODEL_MAP[lastDetectedLang] || LANG_MODEL_MAP.en;
    }
    const key = raw.split('-')[0];
    return LANG_MODEL_MAP[key] || LANG_MODEL_MAP.en;
  }

  function hasSupportedLang(langCode) {
    const key = String(langCode || '').toLowerCase().split('-')[0];
    return Boolean(LANG_MODEL_MAP[key]);
  }

  // 与 tinyasr 官方一致：提取超过本底噪声 +12dB（至少 -55 dBFS）的人声片段喂给 tinylid，过滤 BGM 与静音
  function extractSpeechOnly(pcm) {
    const hop = 480; // 30ms @ 16kHz
    const nf = Math.floor(pcm.length / hop);
    if (nf <= 0) return new Float32Array(0);
    const db = new Float32Array(nf);
    for (let f = 0; f < nf; f++) {
      let e = 0;
      const start = f * hop;
      for (let i = start; i < start + hop; i++) e += pcm[i] * pcm[i];
      db[f] = 10 * Math.log10(e / hop + 1e-12);
    }
    const sorted = Array.from(db).sort((a, b) => a - b);
    const floor = sorted[Math.floor(nf * 0.1)];
    const thr = Math.max(floor + 12, -55);
    const pad = 7; // 210ms padding
    const keep = new Uint8Array(nf);
    for (let f = 0; f < nf; f++) {
      if (db[f] > thr) {
        const lo = Math.max(0, f - pad);
        const hi = Math.min(nf - 1, f + pad);
        for (let g = lo; g <= hi; g++) keep[g] = 1;
      }
    }
    let keptFrames = 0;
    for (let f = 0; f < nf; f++) if (keep[f]) keptFrames++;
    const out = new Float32Array(keptFrames * hop);
    let offset = 0;
    for (let f = 0; f < nf; f++) {
      if (keep[f]) {
        out.set(pcm.subarray(f * hop, (f + 1) * hop), offset);
        offset += hop;
      }
    }
    return out;
  }

  let worker = null;
  let workerInitPromise = null;
  let reqSeq = 0;
  const pendingReqs = new Map();
  const loadedInWorker = new Set();
  const modelLoadPromises = new Map();
  let lastProgressState = { stage: 'idle', file: '', percent: 0, message: '' };

  function emitProgress(state) {
    lastProgressState = { ...state, updatedAt: Date.now() };
    try {
      chrome.runtime.sendMessage({
        type: 'TINYASR_PROGRESS',
        progress: lastProgressState
      }).catch(() => {});
    } catch (_) {}
  }

  async function gunzipIfNeeded(buf) {
    const head = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
    if (head[0] !== 0x1f || head[1] !== 0x8b) return buf;
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).arrayBuffer();
  }

  async function fetchAndCacheBinary(filename, approxMb, labelForUi) {
    const cacheKey = `https://tinyasr.local/models/${filename}.gz`;
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(cacheKey);
    if (cached) {
      const gzBuf = await cached.arrayBuffer();
      return await gunzipIfNeeded(gzBuf);
    }

    let lastErr = null;
    for (const base of MODEL_CDN_BASES) {
      const url = `${base}${filename}.gz`;
      try {
        emitProgress({
          stage: 'downloading',
          file: filename,
          percent: 0,
          message: `首次下载离线模型 ${labelForUi || filename}…`
        });

        const res = await fetch(url, { mode: 'cors', credentials: 'omit' });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        const total = Number(res.headers.get('content-length')) || Math.round((approxMb || 33) * 1e6);
        const reader = res.body?.getReader?.();
        let gzBytes = null;

        if (reader) {
          const chunks = [];
          let received = 0;
          let lastReportAt = 0;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            received += value.length;
            const now = Date.now();
            if (now - lastReportAt >= 200 || received >= total) {
              lastReportAt = now;
              const pct = Math.min(99, Math.round((received / Math.max(1, total)) * 100));
              emitProgress({
                stage: 'downloading',
                file: filename,
                loaded: received,
                total,
                percent: pct,
                message: `下载离线模型 ${labelForUi || filename}：${(received / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB (${pct}%)`
              });
            }
          }
          gzBytes = await new Blob(chunks).arrayBuffer();
        } else {
          gzBytes = await res.arrayBuffer();
        }

        await cache.put(
          cacheKey,
          new Response(gzBytes.slice(0), {
            headers: { 'Content-Type': 'application/gzip' }
          })
        );

        emitProgress({
          stage: 'loading',
          file: filename,
          percent: 100,
          message: `正在解压并装载 ${labelForUi || filename}…`
        });
        return await gunzipIfNeeded(gzBytes);
      } catch (err) {
        lastErr = err;
      }
    }

    emitProgress({
      stage: 'error',
      file: filename,
      percent: 0,
      message: `离线模型下载失败（${lastErr?.message || '网络异常'}）`
    });
    throw new Error(`离线语音模型 ${filename} 下载失败，请检查网络或代理后重试：${lastErr?.message || '未知错误'}`);
  }

  function callWorker(payload, transferables = []) {
    return new Promise((resolve, reject) => {
      const id = ++reqSeq;
      pendingReqs.set(id, { resolve, reject });
      worker.postMessage({ ...payload, id }, transferables);
    });
  }

  async function pickWasmBytes() {
    const relaxedUrl = chrome.runtime.getURL('vendor/tinyasr/tinyasr-relaxed.wasm');
    try {
      const r = await fetch(relaxedUrl);
      if (r.ok) {
        const buf = await r.arrayBuffer();
        if (WebAssembly.validate(buf)) {
          return buf;
        }
      }
    } catch (_) {}

    const plainUrl = chrome.runtime.getURL('vendor/tinyasr/tinyasr.wasm');
    const r2 = await fetch(plainUrl);
    if (!r2.ok) {
      throw new Error(`无法加载 TinyASR WASM (${r2.status})`);
    }
    return await r2.arrayBuffer();
  }

  async function ensureWorkerReady() {
    if (worker && workerInitPromise) {
      return await workerInitPromise;
    }
    workerInitPromise = (async () => {
      const [wasmBuf, vadBuf, lidBuf] = await Promise.all([
        pickWasmBytes(),
        fetchAndCacheBinary(VAD_FILE, 1.94, 'Silero VAD'),
        fetchAndCacheBinary(LID_FILE, 4.1, '语种自动检测 (tinylid)').catch(() => null)
      ]);

      worker = new Worker(chrome.runtime.getURL('tinyasr-worker.js'));
      worker.onmessage = (ev) => {
        const msg = ev.data || {};
        const req = pendingReqs.get(msg.id);
        if (!req) return;
        pendingReqs.delete(msg.id);
        if (msg.ok) req.resolve(msg);
        else req.reject(new Error(msg.error || 'TinyASR Worker 执行失败'));
      };
      worker.onerror = (err) => {
        const error = new Error(err?.message || 'TinyASR Worker 崩溃');
        pendingReqs.forEach((req) => req.reject(error));
        pendingReqs.clear();
        worker = null;
        workerInitPromise = null;
        loadedInWorker.clear();
      };

      const transfer = [wasmBuf, vadBuf].concat(lidBuf ? [lidBuf] : []);
      await callWorker({ type: 'init', wasm: wasmBuf, vad: vadBuf, lid: lidBuf }, transfer);
      return true;
    })().catch((err) => {
      workerInitPromise = null;
      throw err;
    });
    return await workerInitPromise;
  }

  async function ensureModelLoaded(sourceLang) {
    const spec = resolveModelSpec(sourceLang);
    await ensureWorkerReady();
    if (loadedInWorker.has(spec.file)) {
      return spec;
    }
    if (modelLoadPromises.has(spec.file)) {
      await modelLoadPromises.get(spec.file);
      return spec;
    }

    const p = (async () => {
      const buf = await fetchAndCacheBinary(spec.file, spec.mb, spec.label);
      await callWorker({ type: 'load_model', file: spec.file, buf }, [buf]);
      loadedInWorker.add(spec.file);
      emitProgress({
        stage: 'ready',
        file: spec.file,
        percent: 100,
        message: `离线模型已就绪（${spec.label}）`
      });
    })().finally(() => {
      modelLoadPromises.delete(spec.file);
    });

    modelLoadPromises.set(spec.file, p);
    await p;
    return spec;
  }

  async function decodeAudioBufferTo16kPcm(arrayBuffer) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx({ sampleRate: 16000 });
    try {
      const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
      if (decoded.sampleRate === 16000 && decoded.numberOfChannels === 1) {
        return new Float32Array(decoded.getChannelData(0));
      }
      const targetLen = Math.max(1, Math.ceil(decoded.duration * 16000));
      const offline = new OfflineAudioContext(1, targetLen, 16000);
      const src = offline.createBufferSource();
      src.buffer = decoded;
      src.connect(offline.destination);
      src.start(0);
      const rendered = await offline.startRendering();
      return new Float32Array(rendered.getChannelData(0));
    } finally {
      try {
        await ctx.close();
      } catch (_) {}
    }
  }

  function base64ToArrayBuffer(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }

  async function detectLanguageFromPcm(pcmFloat32, maxSpeechSec = 10) {
    await ensureWorkerReady();
    const speech = extractSpeechOnly(pcmFloat32);
    if (speech.length < 16000) {
      return { lang: '', prob: 0, speechSec: speech.length / 16000 };
    }
    const maxSamples = Math.min(speech.length, Math.floor(maxSpeechSec * 16000));
    const slice = speech.slice(0, maxSamples);
    const res = await callWorker({ type: 'detect_lang', pcm: slice }, [slice.buffer]);
    return {
      lang: res.lang || '',
      prob: Number(res.prob) || 0,
      speechSec: speech.length / 16000
    };
  }

  async function transcribeAudioBase64({ base64, sourceLang }) {
    if (!base64) return { ok: true, text: '', segments: [], rtf: 0 };
    const audioBuf = base64ToArrayBuffer(base64);
    const pcm = await decodeAudioBufferTo16kPcm(audioBuf);

    let effectiveLang = sourceLang || 'auto';
    if (!effectiveLang || effectiveLang === 'auto') {
      try {
        const lidRes = await detectLanguageFromPcm(pcm, 10);
        if (lidRes.lang && lidRes.lang !== 'other' && lidRes.prob >= 0.55 && hasSupportedLang(lidRes.lang)) {
          effectiveLang = lidRes.lang;
          lastDetectedLang = lidRes.lang;
          const targetSpec = resolveModelSpec(effectiveLang);
          emitProgress({
            stage: 'loading',
            file: targetSpec.file,
            percent: 100,
            message: `自动识别到${targetSpec.label}语音，正在准备${targetSpec.label}离线包…`
          });
        }
      } catch (_) {}
    }

    const spec = await ensureModelLoaded(effectiveLang);
    const res = await callWorker(
      { type: 'transcribe', file: spec.file, lang: spec.lang, pcm },
      [pcm.buffer]
    );
    return {
      ok: true,
      text: res.text || '',
      segments: Array.isArray(res.segments) ? res.segments : [],
      rtf: res.rtf || 0,
      modelFile: spec.file,
      lang: spec.lang
    };
  }

  function getFriendlyModelLabel(file) {
    if (file === VAD_FILE) return '人声检测 (Silero VAD)';
    if (file === LID_FILE) return '自动语种识别 (tinylid)';
    const matched = Object.values(LANG_MODEL_MAP).filter((m) => m.file === file);
    if (matched.length > 0) {
      const names = Array.from(new Set(matched.map((m) => m.label)));
      return `${names.slice(0, 3).join(' / ')}${names.length > 3 ? '等' : ''}`;
    }
    return file;
  }

  async function getCacheStatus(sourceLang) {
    const spec = resolveModelSpec(sourceLang);
    const cache = await caches.open(CACHE_NAME);
    const keys = await cache.keys();
    const cachedFiles = [];
    const cachedItems = [];
    let totalBytes = 0;

    for (const req of keys) {
      const m = req.url.match(/\/models\/([^/]+)\.gz$/);
      if (!m) continue;
      const file = m[1];
      cachedFiles.push(file);
      let sizeBytes = 0;
      try {
        const res = await cache.match(req);
        if (res) {
          const blob = await res.blob();
          sizeBytes = blob.size || 0;
        }
      } catch (_) {}
      totalBytes += sizeBytes;
      cachedItems.push({
        file,
        label: getFriendlyModelLabel(file),
        sizeBytes,
        isCore: file === VAD_FILE || file === LID_FILE,
        isLoaded: loadedInWorker.has(file)
      });
    }

    cachedItems.sort((a, b) => Number(a.isCore) - Number(b.isCore) || b.sizeBytes - a.sizeBytes);

    return {
      ok: true,
      currentModel: spec,
      isCurrentCached: cachedFiles.includes(spec.file) && cachedFiles.includes(VAD_FILE),
      isLoadedInMemory: loadedInWorker.has(spec.file),
      cachedFiles,
      cachedItems,
      totalBytes,
      lastProgress: lastProgressState
    };
  }

  async function deleteCachedFile(filename) {
    if (!filename) return { ok: false, error: '未指定要删除的模型文件' };
    if (streamCurrentSpec?.file === filename) {
      await stopStream();
    }
    const cache = await caches.open(CACHE_NAME);
    const cacheKey = `https://tinyasr.local/models/${filename}.gz`;
    await cache.delete(cacheKey);
    loadedInWorker.delete(filename);
    emitProgress({ stage: 'idle', file: '', percent: 0, message: `已删除离线模型 ${filename}` });
    return { ok: true, deleted: filename };
  }

  function int16Base64ToFloat32(base64) {
    const buf = base64ToArrayBuffer(base64);
    const int16 = new Int16Array(buf);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      float32[i] = int16[i] / 32768;
    }
    return float32;
  }

  let streamReady = false;
  let streamAutoDetect = false;
  let streamCurrentSpec = null;
  let streamLidLocked = false;
  let streamLidStep = 0;
  let streamSwitching = false;
  let streamPcmHistory = [];
  let streamPcmHistoryLen = 0;
  const STREAM_LID_MILESTONES = [
    { sec: 1.5, minProb: 0.8 },
    { sec: 3.0, minProb: 0.7 },
    { sec: 6.0, minProb: 0.6 }
  ];
  const MAX_STREAM_HISTORY_SAMPLES = 16000 * 12; // 最多保留 12 秒用于切换语种时无缝重放

  function concatPcmHistory() {
    const merged = new Float32Array(streamPcmHistoryLen);
    let offset = 0;
    for (const chunk of streamPcmHistory) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    return merged;
  }

  async function startStream(sourceLang) {
    const isAuto = !sourceLang || sourceLang === 'auto';
    const spec = await ensureModelLoaded(isAuto ? lastDetectedLang : sourceLang);
    await callWorker({ type: 'stream_start', file: spec.file, lang: spec.lang });
    streamReady = true;
    streamAutoDetect = isAuto;
    streamCurrentSpec = spec;
    streamLidLocked = !isAuto;
    streamLidStep = 0;
    streamSwitching = false;
    streamPcmHistory = [];
    streamPcmHistoryLen = 0;
    return { ok: true, modelFile: spec.file, lang: spec.lang };
  }

  async function maybeAutoSwitchStreamLanguage() {
    if (!streamAutoDetect || streamLidLocked || streamSwitching || streamLidStep >= STREAM_LID_MILESTONES.length) {
      return null;
    }
    const milestone = STREAM_LID_MILESTONES[streamLidStep];
    const fullPcm = concatPcmHistory();
    const speech = extractSpeechOnly(fullPcm);
    if (speech.length < milestone.sec * 16000) {
      return null;
    }

    streamLidStep += 1;
    const slice = speech.slice(0, Math.min(speech.length, Math.floor(milestone.sec * 16000)));
    const lid = await callWorker({ type: 'detect_lang', pcm: slice }, [slice.buffer]).catch(() => null);
    if (!lid?.ok || !lid.lang || lid.lang === 'other') return null;

    if (lid.prob >= milestone.minProb && hasSupportedLang(lid.lang)) {
      const targetSpec = resolveModelSpec(lid.lang);
      lastDetectedLang = lid.lang;
      streamLidLocked = true;

      if (streamCurrentSpec && targetSpec.file === streamCurrentSpec.file && targetSpec.lang === streamCurrentSpec.lang) {
        return null;
      }

      streamSwitching = true;
      try {
        emitProgress({
          stage: 'downloading',
          file: targetSpec.file,
          percent: 0,
          message: `检测到${targetSpec.label}语音，正在自动切换${targetSpec.label}离线包…`
        });
        await ensureModelLoaded(lid.lang);
        if (!streamReady) return null;

        const replayPcm = concatPcmHistory();
        const replayRes = await callWorker(
          { type: 'stream_replay', file: targetSpec.file, lang: targetSpec.lang, pcm: replayPcm },
          [replayPcm.buffer]
        );
        streamCurrentSpec = targetSpec;
        streamPcmHistory = [];
        streamPcmHistoryLen = 0;
        return {
          ok: true,
          commits: Array.isArray(replayRes.commits) ? replayRes.commits : [],
          partial: replayRes.partial || '',
          hasPartial: Boolean(replayRes.hasPartial),
          switchedTo: targetSpec.label
        };
      } finally {
        streamSwitching = false;
      }
    }
    return null;
  }

  async function pushStreamPcm(pcmFloat32) {
    if (!streamReady || !pcmFloat32 || pcmFloat32.length === 0) {
      return { ok: true, commits: [], partial: '', hasPartial: false };
    }

    // 自动语种检测阶段：缓存最近 12 秒 PCM，供检测到新语种后自动下载并无缝重放
    if (streamAutoDetect && !streamLidLocked) {
      const histCopy = new Float32Array(pcmFloat32);
      streamPcmHistory.push(histCopy);
      streamPcmHistoryLen += histCopy.length;
      while (streamPcmHistoryLen > MAX_STREAM_HISTORY_SAMPLES && streamPcmHistory.length > 1) {
        const dropped = streamPcmHistory.shift();
        streamPcmHistoryLen -= dropped.length;
      }
      const switchedRes = await maybeAutoSwitchStreamLanguage();
      if (switchedRes) return switchedRes;
    }

    if (streamSwitching) {
      return { ok: true, commits: [], partial: '', hasPartial: false };
    }

    const copy = new Float32Array(pcmFloat32);
    const res = await callWorker({ type: 'stream_push', pcm: copy }, [copy.buffer]);
    return {
      ok: true,
      commits: Array.isArray(res.commits) ? res.commits : [],
      partial: res.partial || '',
      hasPartial: Boolean(res.hasPartial)
    };
  }

  async function pushStreamInt16Base64(base64) {
    if (!streamReady || !base64) {
      return { ok: true, commits: [], partial: '', hasPartial: false };
    }
    const pcm = int16Base64ToFloat32(base64);
    return await pushStreamPcm(pcm);
  }

  async function stopStream() {
    streamAutoDetect = false;
    streamLidLocked = true;
    streamSwitching = false;
    streamPcmHistory = [];
    streamPcmHistoryLen = 0;
    if (!streamReady || !worker) {
      streamReady = false;
      return { ok: true, commits: [], partial: '', hasPartial: false };
    }
    streamReady = false;
    const res = await callWorker({ type: 'stream_stop' }).catch(() => ({
      commits: [],
      partial: '',
      hasPartial: false
    }));
    return {
      ok: true,
      commits: Array.isArray(res.commits) ? res.commits : [],
      partial: res.partial || '',
      hasPartial: Boolean(res.hasPartial)
    };
  }

  async function clearCache() {
    await stopStream();
    await caches.delete(CACHE_NAME);
    loadedInWorker.clear();
    emitProgress({ stage: 'idle', file: '', percent: 0, message: '已清理本地离线模型缓存' });
    return { ok: true };
  }

  window.VideoTransTinyAsr = {
    resolveModelSpec,
    ensureModelLoaded,
    transcribeAudioBase64,
    startStream,
    pushStreamPcm,
    pushStreamInt16Base64,
    stopStream,
    getCacheStatus,
    deleteCachedFile,
    clearCache
  };
})();
