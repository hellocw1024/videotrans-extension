// VideoTrans TinyASR WebAssembly Worker
// 在独立线程运行 tinyasr (Rust + Zipformer INT4 + Silero VAD)，避免阻塞 offscreen 音频捕获主线程

let x = null;
let MEM = null;
let vadBytes = null;
let lidHandle = 0;
let lidLangs = [];
const loadedModels = {}; // file -> tinyasr_models ptr
let activeSession = 0;
const BEAM = 1; // 1 = greedy（WASM 速度最快，~65x 实时）

const mem = () => new Uint8Array(MEM.buffer);

function readCStr(ptr) {
  if (!ptr) return '';
  const m = mem();
  let end = ptr;
  while (m[end]) end++;
  return new TextDecoder().decode(m.slice(ptr, end));
}

function putBytes(bytes) {
  const ptr = x.tinyasr_alloc(bytes.length);
  mem().set(bytes, ptr);
  return [ptr, bytes.length];
}

function putCStr(str) {
  return putBytes(new TextEncoder().encode(`${str}\0`));
}

function freeBuf([ptr, len]) {
  if (ptr) x.tinyasr_dealloc(ptr, len);
}

function withPcm(float32, fn) {
  const byteLen = float32.length * 4;
  const ptr = x.tinyasr_alloc(byteLen);
  new Float32Array(MEM.buffer, ptr, float32.length).set(float32);
  try {
    return fn(ptr);
  } finally {
    x.tinyasr_dealloc(ptr, byteLen);
  }
}

function createHandle(factory, lang) {
  const lBuf = putCStr(lang || 'en');
  const errPtr = x.tinyasr_alloc(512);
  mem()[errPtr] = 0;
  try {
    const ptr = factory(lBuf[0], errPtr, 512);
    const errMsg = readCStr(errPtr);
    if (!ptr) {
      throw new Error(errMsg || `TinyASR 初始化识别会话失败 (${lang})`);
    }
    return ptr;
  } finally {
    freeBuf(lBuf);
    x.tinyasr_dealloc(errPtr, 512);
  }
}

function loadModel(file, arrayBuffer) {
  if (loadedModels[file]) return;
  if (!x || !vadBytes) {
    throw new Error('TinyASR WASM 尚未初始化');
  }
  const mBuf = putBytes(new Uint8Array(arrayBuffer));
  const vBuf = putBytes(vadBytes);
  const errPtr = x.tinyasr_alloc(256);
  mem()[errPtr] = 0;
  try {
    const ptr = x.tinyasr_load(mBuf[0], mBuf[1], vBuf[0], vBuf[1], errPtr, 256);
    const errMsg = readCStr(errPtr);
    if (!ptr) {
      throw new Error(errMsg || `无法加载语音模型 ${file}`);
    }
    loadedModels[file] = ptr;
  } finally {
    freeBuf(mBuf);
    freeBuf(vBuf);
    x.tinyasr_dealloc(errPtr, 256);
  }
}

function wordsToSegments(words) {
  if (!Array.isArray(words) || words.length === 0) return [];
  const SENTENCE_END_RE = /[.?!。？！…\]]$/;
  const segments = [];
  let curText = '';
  let curStart = 0;
  let curEnd = 0;
  let hasCur = false;

  const flush = () => {
    const clean = curText.replace(/\s+/g, ' ').trim();
    if (clean) {
      const start = Number.isFinite(curStart) ? Number(curStart.toFixed(2)) : 0;
      const end = Number.isFinite(curEnd) && curEnd > start ? Number(curEnd.toFixed(2)) : Number((start + 1.5).toFixed(2));
      segments.push({ start, end, text: clean });
    }
    curText = '';
    curStart = 0;
    curEnd = 0;
    hasCur = false;
  };

  for (const w of words) {
    const raw = typeof w?.text === 'string' ? w.text : '';
    if (!raw) continue;
    if (raw === '\n' || raw === '\n\n') {
      flush();
      continue;
    }
    const wStart = Number(w.start);
    const wEnd = Number(w.end);
    const safeStart = Number.isFinite(wStart) ? wStart : curEnd;
    const safeEnd = Number.isFinite(wEnd) && wEnd >= safeStart ? wEnd : safeStart + 0.25;

    if (!hasCur) {
      curStart = safeStart;
      curEnd = safeEnd;
      curText = raw;
      hasCur = true;
    } else {
      const gap = safeStart - curEnd;
      const dur = safeEnd - curStart;
      const endsPrev = SENTENCE_END_RE.test(curText.trim());
      if (endsPrev || gap > 0.85 || dur > 5.5 || curText.length + raw.length > 95) {
        flush();
        curStart = safeStart;
        curEnd = safeEnd;
        curText = raw;
        hasCur = true;
      } else {
        curText += (w.join ? '' : ' ') + raw;
        curEnd = Math.max(curEnd, safeEnd);
      }
    }
  }
  flush();
  return segments;
}

function transcribePcm(file, lang, pcmFloat32) {
  const modelPtr = loadedModels[file];
  if (!modelPtr) {
    throw new Error(`模型 ${file} 尚未加载`);
  }
  if (!pcmFloat32 || pcmFloat32.length < 1600) {
    return { text: '', segments: [], rtf: 0 };
  }

  const t0 = performance.now();
  const totalSec = pcmFloat32.length / 16000;
  const fPtr = createHandle((lPtr, errPtr, errLen) => x.tinyasr_file_new(modelPtr, lPtr, BEAM, errPtr, errLen), lang);
  const allWords = [];

  const drain = () => {
    for (let resPtr; (resPtr = x.tinyasr_file_next(fPtr)); ) {
      const jsonStr = readCStr(resPtr);
      if (!jsonStr) continue;
      try {
        const parsed = JSON.parse(jsonStr);
        if (Array.isArray(parsed)) {
          for (const item of parsed) allWords.push(item);
        }
      } catch (_) {}
    }
  };

  try {
    const CHUNK = 80000; // 5 秒一片，内存恒定
    for (let off = 0; off < pcmFloat32.length; off += CHUNK) {
      const slice = pcmFloat32.subarray(off, Math.min(off + CHUNK, pcmFloat32.length));
      withPcm(slice, (p) => x.tinyasr_file_push(fPtr, p, slice.length));
      drain();
    }
    x.tinyasr_file_finish(fPtr);
    drain();
  } finally {
    x.tinyasr_file_free(fPtr);
  }

  const segments = wordsToSegments(allWords);
  const text = segments.map((s) => s.text).join(' ').trim();
  const elapsedSec = (performance.now() - t0) / 1000;
  const rtf = totalSec > 0 ? Number((elapsedSec / totalSec).toFixed(4)) : 0;
  return { text, segments, rtf };
}

function joinWords(words) {
  if (!Array.isArray(words) || words.length === 0) return '';
  let out = '';
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const t = typeof w?.text === 'string' ? w.text : '';
    if (!t || t === '\n' || t === '\n\n') continue;
    out += (out && !w.join ? ' ' : '') + t;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function parseStreamEvents(jsonStr) {
  const commits = [];
  let partial = '';
  let hasPartial = false;
  if (!jsonStr) return { commits, partial, hasPartial };
  let evs = [];
  try {
    evs = JSON.parse(jsonStr);
  } catch (_) {
    return { commits, partial, hasPartial };
  }
  if (!Array.isArray(evs)) return { commits, partial, hasPartial };

  for (const e of evs) {
    if (!e || typeof e !== 'object') continue;
    if (e.type === 'commit' || e.type === 'replace') {
      const text = joinWords(e.words);
      if (text) commits.push({ type: e.type, text });
    } else if (e.type === 'partial') {
      const merged = [...(Array.isArray(e.open) ? e.open : []), ...(Array.isArray(e.tail) ? e.tail : [])];
      partial = joinWords(merged);
      hasPartial = true;
    }
  }
  return { commits, partial, hasPartial };
}

function stopStreamSession() {
  if (!activeSession) return { commits: [], partial: '', hasPartial: false };
  let parsed = { commits: [], partial: '', hasPartial: false };
  try {
    const resPtr = x.tinyasr_session_finish(activeSession);
    parsed = parseStreamEvents(readCStr(resPtr));
  } catch (_) {}
  try {
    x.tinyasr_session_free(activeSession);
  } catch (_) {}
  activeSession = 0;
  return parsed;
}

function startStreamSession(file, lang) {
  stopStreamSession();
  const modelPtr = loadedModels[file];
  if (!modelPtr) {
    throw new Error(`模型 ${file} 尚未加载`);
  }
  activeSession = createHandle(
    (lPtr, errPtr, errLen) => x.tinyasr_session_new(modelPtr, lPtr, x.tinyasr_clock(), BEAM, 0, errPtr, errLen),
    lang
  );
  return { started: true };
}

function pushStreamPcm(pcmFloat32) {
  if (!activeSession || !pcmFloat32 || pcmFloat32.length === 0) {
    return { commits: [], partial: '', hasPartial: false };
  }
  const resPtr = withPcm(pcmFloat32, (p) => x.tinyasr_session_push(activeSession, p, pcmFloat32.length));
  return parseStreamEvents(readCStr(resPtr));
}

function initLid(lidArrayBuffer) {
  if (!lidArrayBuffer || !x?.tinylid_load) return [];
  const bytes = new Uint8Array(lidArrayBuffer);
  const ptr = x.tinylid_alloc(bytes.length);
  mem().set(bytes, ptr);
  try {
    lidHandle = x.tinylid_load(ptr, bytes.length);
  } finally {
    x.tinylid_dealloc(ptr, bytes.length);
  }
  lidLangs = [];
  if (lidHandle) {
    const n = x.tinylid_num_languages(lidHandle);
    for (let i = 0; i < n; i++) {
      lidLangs.push(readCStr(x.tinylid_language(lidHandle, i)));
    }
  }
  return lidLangs;
}

function detectLanguagePcm(pcmFloat32) {
  if (!lidHandle || !lidLangs.length || !pcmFloat32 || pcmFloat32.length < 4000) {
    return { lang: '', prob: 0, top: [] };
  }
  const n = lidLangs.length;
  const aPtr = x.tinylid_alloc(pcmFloat32.length * 4);
  const oPtr = x.tinylid_alloc(n * 4);
  new Float32Array(MEM.buffer, aPtr, pcmFloat32.length).set(pcmFloat32);
  let rc = -1;
  let probs = null;
  try {
    rc = x.tinylid_predict(lidHandle, aPtr, pcmFloat32.length, 16000, 0, oPtr);
    if (rc === 0) {
      probs = new Float32Array(MEM.buffer, oPtr, n).slice();
    }
  } finally {
    x.tinylid_dealloc(aPtr, pcmFloat32.length * 4);
    x.tinylid_dealloc(oPtr, n * 4);
  }
  if (!probs) return { lang: '', prob: 0, top: [] };
  const top = Array.from(probs)
    .map((p, i) => ({ lang: lidLangs[i], prob: p }))
    .sort((a, b) => b.prob - a.prob)
    .slice(0, 5);
  return {
    lang: top[0]?.lang || '',
    prob: top[0]?.prob || 0,
    top
  };
}

function replayStreamSession(file, lang, pcmFloat32) {
  if (activeSession) {
    try { x.tinyasr_session_free(activeSession); } catch (_) {}
    activeSession = 0;
  }
  const modelPtr = loadedModels[file];
  if (!modelPtr) {
    throw new Error(`模型 ${file} 尚未加载`);
  }
  activeSession = createHandle(
    (lPtr, errPtr, errLen) => x.tinyasr_session_new(modelPtr, lPtr, x.tinyasr_clock(), BEAM, 0, errPtr, errLen),
    lang
  );
  if (!pcmFloat32 || pcmFloat32.length === 0) {
    return { commits: [], partial: '', hasPartial: false };
  }
  const allCommits = [];
  let lastPartial = '';
  let hasPartial = false;
  const CHUNK = 16000; // 1 秒一片重放，避免单次分配过大
  for (let off = 0; off < pcmFloat32.length; off += CHUNK) {
    const slice = pcmFloat32.subarray(off, Math.min(off + CHUNK, pcmFloat32.length));
    const resPtr = withPcm(slice, (p) => x.tinyasr_session_push(activeSession, p, slice.length));
    const parsed = parseStreamEvents(readCStr(resPtr));
    if (parsed.commits.length > 0) allCommits.push(...parsed.commits);
    if (parsed.hasPartial) {
      lastPartial = parsed.partial;
      hasPartial = true;
    }
  }
  return { commits: allCommits, partial: lastPartial, hasPartial };
}

self.onmessage = (ev) => {
  const msg = ev.data || {};
  const id = msg.id;
  try {
    if (msg.type === 'init') {
      const now = () => performance.now() / 1000;
      const mod = new WebAssembly.Module(msg.wasm);
      const inst = new WebAssembly.Instance(mod, { env: { now } });
      x = inst.exports;
      MEM = x.memory;
      vadBytes = new Uint8Array(msg.vad);
      const langs = msg.lid ? initLid(msg.lid) : [];
      self.postMessage({ id, ok: true, type: 'ready', lidLangsCount: langs.length });
    } else if (msg.type === 'load_model') {
      const t0 = performance.now();
      loadModel(msg.file, msg.buf);
      self.postMessage({ id, ok: true, file: msg.file, loadMs: Math.round(performance.now() - t0) });
    } else if (msg.type === 'detect_lang') {
      const result = detectLanguagePcm(msg.pcm);
      self.postMessage({ id, ok: true, ...result });
    } else if (msg.type === 'transcribe') {
      const result = transcribePcm(msg.file, msg.lang, msg.pcm);
      self.postMessage({ id, ok: true, ...result });
    } else if (msg.type === 'stream_start') {
      const result = startStreamSession(msg.file, msg.lang);
      self.postMessage({ id, ok: true, ...result });
    } else if (msg.type === 'stream_replay') {
      const result = replayStreamSession(msg.file, msg.lang, msg.pcm);
      self.postMessage({ id, ok: true, ...result });
    } else if (msg.type === 'stream_push') {
      const result = pushStreamPcm(msg.pcm);
      self.postMessage({ id, ok: true, ...result });
    } else if (msg.type === 'stream_stop') {
      const result = stopStreamSession();
      self.postMessage({ id, ok: true, ...result });
    } else {
      self.postMessage({ id, ok: false, error: `未知 Worker 指令: ${msg.type}` });
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
