const DEFAULT_SETTINGS = {
  enabled: true,
  mode: 'hybrid',
  displayMode: 'bilingual',
  subtitleTheme: 'netflix',
  fontSize: 18,
  targetLang: 'zh-CN',
  sourceLang: 'auto',
  ttsEnabled: false,
  ttsProvider: 'browser',
  ttsVoice: 'auto',
  ttsApiUrl: 'http://127.0.0.1:8766/v1/audio/speech',
  ttsApiKey: '',
  ttsModel: 'neutts-mini-1',
  ttsApiVoice: 'mei',
  ttsRate: 1.15,
  duckVolume: 18,
  imageTranslateHover: true,
  translateProvider: 'free_google',
  translateApiUrl: 'https://api.deepseek.com/v1/chat/completions',
  translateApiKey: '',
  translateModel: 'deepseek-chat',
  asrProvider: 'browser_tinyasr',
  asrApiUrl: 'https://api.groq.com/openai/v1/audio/transcriptions',
  asrApiKey: '',
  asrModel: 'whisper-large-v3-turbo'
};

const els = {
  siteStatus: document.getElementById('siteStatus'),
  enabledToggle: document.getElementById('enabledToggle'),
  audioCaptureBtn: document.getElementById('audioCaptureBtn'),
  audioDesc: document.getElementById('audioDesc'),
  modeSelect: document.getElementById('modeSelect'),
  displayModeSelect: document.getElementById('displayModeSelect'),
  subtitleThemeSelect: document.getElementById('subtitleThemeSelect'),
  fontSizeRange: document.getElementById('fontSizeRange'),
  fontSizeValue: document.getElementById('fontSizeValue'),
  ttsEnabledToggle: document.getElementById('ttsEnabledToggle'),
  ttsControls: document.getElementById('ttsControls'),
  ttsProviderSelect: document.getElementById('ttsProviderSelect'),
  ttsBrowserVoiceField: document.getElementById('ttsBrowserVoiceField'),
  ttsApiFields: document.getElementById('ttsApiFields'),
  ttsApiUrl: document.getElementById('ttsApiUrl'),
  ttsModel: document.getElementById('ttsModel'),
  ttsApiVoice: document.getElementById('ttsApiVoice'),
  ttsApiKey: document.getElementById('ttsApiKey'),
  ttsVoiceSelect: document.getElementById('ttsVoiceSelect'),
  ttsRateRange: document.getElementById('ttsRateRange'),
  ttsRateValue: document.getElementById('ttsRateValue'),
  duckVolumeRange: document.getElementById('duckVolumeRange'),
  duckVolumeValue: document.getElementById('duckVolumeValue'),
  testTtsBtn: document.getElementById('testTtsBtn'),
  imageHoverToggle: document.getElementById('imageHoverToggle'),
  translateProvider: document.getElementById('translateProvider'),
  chromeTranslatorHint: document.getElementById('chromeTranslatorHint'),
  translateApiFields: document.getElementById('translateApiFields'),
  translateUrlField: document.getElementById('translateUrlField'),
  translateApiUrl: document.getElementById('translateApiUrl'),
  translateModel: document.getElementById('translateModel'),
  translateApiKey: document.getElementById('translateApiKey'),
  asrProvider: document.getElementById('asrProvider'),
  tinyAsrPanel: document.getElementById('tinyAsrPanel'),
  tinyAsrStatus: document.getElementById('tinyAsrStatus'),
  tinyAsrCacheSummary: document.getElementById('tinyAsrCacheSummary'),
  tinyAsrCacheList: document.getElementById('tinyAsrCacheList'),
  prefetchTinyAsrBtn: document.getElementById('prefetchTinyAsrBtn'),
  clearTinyAsrBtn: document.getElementById('clearTinyAsrBtn'),
  asrApiFields: document.getElementById('asrApiFields'),
  asrApiUrl: document.getElementById('asrApiUrl'),
  asrModel: document.getElementById('asrModel'),
  sourceLang: document.getElementById('sourceLang'),
  asrApiKey: document.getElementById('asrApiKey'),
  testTranslateBtn: document.getElementById('testTranslateBtn'),
  testAsrBtn: document.getElementById('testAsrBtn'),
  saveSettingsBtn: document.getElementById('saveSettingsBtn'),
  statusMsg: document.getElementById('statusMsg')
};

let currentTabId = null;
let isCapturingCurrentTab = false;
let savedTtsVoice = 'auto';
let cachedZhVoices = [];

const VOICE_PROFILE_HINTS = [
  { re: /^Lili\b/i, tag: '莉莉 · 高清女声' },
  { re: /^Lilian\b/i, tag: '黎潋 · 高清女声' },
  { re: /^Tingting\b/i, tag: '婷婷 · 标准女声' },
  { re: /^Meijia\b/i, tag: '美佳 · 温柔女声' },
  { re: /^Sinji\b/i, tag: '善怡 · 粤语女声' },
  { re: /^Google\s*普通话/i, tag: 'Google 云端 · 标准女声' },
  { re: /^Google\s*國語/i, tag: 'Google 云端 · 台湾女声' },
  { re: /^Google\s*粤語/i, tag: 'Google 云端 · 粤语女声' },
  { re: /Xiaoxiao/i, tag: '晓晓 · 温暖女声' },
  { re: /Xiaoyi/i, tag: '晓伊 · 活泼女声' },
  { re: /Yunxi/i, tag: '云希 · 阳光男声' },
  { re: /Yunjian/i, tag: '云健 · 沉稳男声' },
  { re: /Yunyang/i, tag: '云扬 · 播音男声' },
  { re: /Kangkang/i, tag: '康康 · 标准男声' },
  { re: /Huihui/i, tag: '慧慧 · 标准女声' },
  { re: /Yaoyao/i, tag: '瑶瑶 · 轻快女声' },
  { re: /^Eddy\b/i, tag: 'Eddy · 沉稳男声' },
  { re: /^Reed\b/i, tag: 'Reed · 清朗男声' },
  { re: /^Rocko\b/i, tag: 'Rocko · 磁性男声' },
  { re: /^Grandpa\b/i, tag: 'Grandpa · 长辈男声' },
  { re: /^Flo\b/i, tag: 'Flo · 柔和女声' },
  { re: /^Sandy\b/i, tag: 'Sandy · 明快女声' },
  { re: /^Shelley\b/i, tag: 'Shelley · 知性女声' },
  { re: /^Grandma\b/i, tag: 'Grandma · 长辈女声' }
];

function getRegionTag(lang) {
  const l = (lang || '').toLowerCase();
  if (l.includes('tw') || l.includes('hant')) return '台湾';
  if (l.includes('hk') || l.includes('yue')) return '粤语';
  if (l.includes('sg')) return '新加坡';
  return '普通话';
}

function getVoicePriority(v) {
  const name = v.name || '';
  const lang = (v.lang || '').toLowerCase();
  let score = 0;
  if (/premium|natural|neural/i.test(name)) score += 60;
  else if (/enhanced/i.test(name)) score += 45;
  else if (/google\s*普通话/i.test(name)) score += 50;
  else if (/tingting|xiaoxiao|yunxi|yunjian|meijia|sinji|google/i.test(name)) score += 35;
  else if (/eddy|reed|rocko|flo|sandy|shelley/i.test(name)) score += 20;
  if (lang === 'zh-cn' || lang === 'zh_cn' || lang === 'zh-hans') score += 15;
  else if (lang.includes('tw')) score += 6;
  else if (lang.includes('hk')) score += 4;
  return score;
}

function formatVoiceLabel(v) {
  const name = (v.name || '').trim();
  const region = getRegionTag(v.lang);
  const hint = VOICE_PROFILE_HINTS.find((h) => h.re.test(name));
  if (hint) {
    const quality = /premium|natural|neural/i.test(name) && !hint.tag.includes('高清') ? ' · 高清' : '';
    return `${hint.tag}${quality}（${region}）`;
  }
  return `${name}（${region}）`;
}

function getAvailableChineseVoices() {
  if (!('speechSynthesis' in window)) return [];
  const all = window.speechSynthesis.getVoices() || [];
  const zh = all.filter(
    (v) =>
      /^zh\b|^zh[-_]|^cmn|^yue/i.test(v.lang || '') ||
      /普通话|國語|粤語|中文|Chinese|Mandarin|Cantonese/i.test(v.name || '')
  );

  // 按 name + lang 去重（macOS 部分系统音色会重复返回）
  const seen = new Set();
  const unique = [];
  for (const v of zh) {
    const key = `${v.name}|${v.lang}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(v);
  }

  unique.sort((a, b) => getVoicePriority(b) - getVoicePriority(a) || a.name.localeCompare(b.name));
  cachedZhVoices = unique;
  return unique;
}

function resolvePopupVoice(voiceKey) {
  const voices = cachedZhVoices.length > 0 ? cachedZhVoices : getAvailableChineseVoices();
  if (voices.length === 0) return null;
  if (voiceKey && voiceKey !== 'auto') {
    const exact = voices.find((v) => v.voiceURI === voiceKey || v.name === voiceKey);
    if (exact) return exact;
  }
  return voices[0];
}

function populateVoiceSelect(preferredVoice) {
  if (preferredVoice !== undefined) {
    savedTtsVoice = preferredVoice || 'auto';
  }
  const voices = getAvailableChineseVoices();
  const select = els.ttsVoiceSelect;
  if (!select) return;

  select.innerHTML = '';
  const autoOpt = document.createElement('option');
  autoOpt.value = 'auto';
  autoOpt.textContent = voices.length > 0
    ? `自动推荐（当前：${formatVoiceLabel(voices[0])}）`
    : '自动推荐（系统默认中文）';
  select.appendChild(autoOpt);

  for (const v of voices) {
    const opt = document.createElement('option');
    opt.value = v.voiceURI || v.name;
    opt.textContent = formatVoiceLabel(v);
    select.appendChild(opt);
  }

  const matched = Array.from(select.options).some((o) => o.value === savedTtsVoice);
  select.value = matched ? savedTtsVoice : 'auto';
}

function showStatus(msg, isError = false) {
  els.statusMsg.textContent = msg;
  els.statusMsg.classList.toggle('error', isError);
}

function updateProviderVisibility() {
  const provider = els.translateProvider.value;
  if (els.chromeTranslatorHint) {
    els.chromeTranslatorHint.classList.toggle('hidden', provider !== 'chrome_builtin');
  }
  if (provider === 'free_google' || provider === 'chrome_builtin') {
    els.translateApiFields.classList.add('hidden');
  } else {
    els.translateApiFields.classList.remove('hidden');
    els.translateUrlField.classList.toggle('hidden', provider === 'gemini');
    if (provider === 'gemini' && (!els.translateModel.value || els.translateModel.value === 'deepseek-chat')) {
      els.translateModel.value = 'gemini-2.0-flash';
    } else if (provider === 'index_translate_2b') {
      const curUrl = (els.translateApiUrl.value || '').trim();
      if (!curUrl || curUrl.includes(':11434') || (!curUrl.includes('127.0.0.1') && !curUrl.includes('localhost'))) {
        els.translateApiUrl.value = 'http://127.0.0.1:8000/v1/chat/completions';
      }
      if (!els.translateModel.value || !els.translateModel.value.toLowerCase().includes('index-translate')) {
        els.translateModel.value = 'IndexTeam/Index-Translate-2B';
      }
    }
  }
}

function updateAsrVisibility() {
  const isTinyAsr = els.asrProvider.value === 'browser_tinyasr';
  els.tinyAsrPanel.classList.toggle('hidden', !isTinyAsr);
  els.asrApiFields.classList.toggle('hidden', isTinyAsr);
  if (isTinyAsr) {
    refreshTinyAsrStatus();
  }
}

function formatBytesMb(bytes) {
  if (!bytes || bytes <= 0) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderTinyAsrCacheList(items, totalBytes) {
  if (!els.tinyAsrCacheSummary || !els.tinyAsrCacheList) return;
  if (!Array.isArray(items) || items.length === 0) {
    els.tinyAsrCacheSummary.classList.add('hidden');
    els.tinyAsrCacheList.classList.add('hidden');
    els.tinyAsrCacheList.innerHTML = '';
    return;
  }

  els.tinyAsrCacheSummary.classList.remove('hidden');
  els.tinyAsrCacheSummary.textContent = `已缓存 ${items.length} 个离线组件 · 共占用 ${formatBytesMb(totalBytes)}`;
  els.tinyAsrCacheList.classList.remove('hidden');
  els.tinyAsrCacheList.innerHTML = '';

  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'tinyasr-cache-item';

    const meta = document.createElement('div');
    meta.className = 'tinyasr-cache-meta';
    const nameEl = document.createElement('div');
    nameEl.className = 'tinyasr-cache-name';
    nameEl.textContent = item.label;
    const subEl = document.createElement('div');
    subEl.className = 'tinyasr-cache-sub';
    subEl.textContent = item.file;
    meta.appendChild(nameEl);
    meta.appendChild(subEl);

    const sizeEl = document.createElement('span');
    sizeEl.className = 'tinyasr-cache-size';
    sizeEl.textContent = formatBytesMb(item.sizeBytes);

    row.appendChild(meta);
    row.appendChild(sizeEl);

    if (item.isCore) {
      const tag = document.createElement('span');
      tag.className = 'tinyasr-cache-tag';
      tag.textContent = '核心';
      row.appendChild(tag);
    } else {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'tinyasr-cache-del';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', async () => {
        delBtn.disabled = true;
        delBtn.textContent = '…';
        const res = await chrome.runtime.sendMessage({
          type: 'TINYASR_DELETE_FILE',
          filename: item.file
        }).catch((err) => ({ ok: false, error: err?.message }));
        if (res?.ok) {
          showStatus(`已删除 ${item.label}（${item.file}）`);
          refreshTinyAsrStatus();
        } else {
          delBtn.disabled = false;
          delBtn.textContent = '删除';
          showStatus(`删除失败：${res?.error || '未知错误'}`, true);
        }
      });
      row.appendChild(delBtn);
    }

    els.tinyAsrCacheList.appendChild(row);
  }
}

async function refreshTinyAsrStatus() {
  if (!els.tinyAsrStatus) return;
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'TINYASR_STATUS',
      sourceLang: els.sourceLang.value
    });
    if (res?.ok && res.currentModel) {
      const m = res.currentModel;
      if (res.isCurrentCached) {
        els.tinyAsrStatus.textContent = `当前语种已就绪：${m.label}（${m.file}），零延迟离线开箱即用。`;
      } else {
        els.tinyAsrStatus.textContent = `当前语种模型：${m.label}（约 ${m.mb} MB），首次识别或点下方按钮自动下载。`;
      }
      renderTinyAsrCacheList(res.cachedItems || [], res.totalBytes || 0);
    }
  } catch (_) {}
}

function updateTtsVisibility() {
  els.ttsControls.classList.toggle('hidden', !els.ttsEnabledToggle.checked);
  const isCustomTts = els.ttsProviderSelect?.value === 'openai_compat';
  els.ttsBrowserVoiceField?.classList.toggle('hidden', isCustomTts);
  els.ttsApiFields?.classList.toggle('hidden', !isCustomTts);
}

function updateAudioButtonUI() {
  if (isCapturingCurrentTab) {
    els.audioCaptureBtn.textContent = '停止音频识别';
    els.audioCaptureBtn.classList.remove('btn-primary');
    els.audioCaptureBtn.classList.add('btn-danger');
    els.audioDesc.textContent = '正在实时捕获本标签页音频并翻译…';
  } else {
    els.audioCaptureBtn.textContent = '开启音频识别';
    els.audioCaptureBtn.classList.remove('btn-danger');
    els.audioCaptureBtn.classList.add('btn-primary');
    els.audioDesc.textContent = '适用于 X 无字幕视频、直播或未开 CC 的视频';
  }
}

const TRANSLATE_PRESETS = {
  chrome_builtin: { provider: 'chrome_builtin', url: '', model: '' },
  index_translate_2b: {
    provider: 'index_translate_2b',
    url: 'http://127.0.0.1:8000/v1/chat/completions',
    model: 'IndexTeam/Index-Translate-2B'
  },
  free_google: { provider: 'free_google', url: '', model: '' },
  deepseek: {
    provider: 'openai_compat',
    url: 'https://api.deepseek.com/v1/chat/completions',
    model: 'deepseek-chat'
  },
  gemini: {
    provider: 'gemini',
    url: '',
    model: 'gemini-2.0-flash'
  },
  openai: {
    provider: 'openai_compat',
    url: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4o-mini'
  },
  ollama: {
    provider: 'openai_compat',
    url: 'http://127.0.0.1:11434/v1/chat/completions',
    model: 'qwen2.5:7b'
  }
};

const ASR_PRESETS = {
  tinyasr: {
    provider: 'browser_tinyasr',
    url: '',
    model: 'tinyasr-int4'
  },
  groq: {
    provider: 'openai_compat',
    url: 'https://api.groq.com/openai/v1/audio/transcriptions',
    model: 'whisper-large-v3-turbo'
  },
  openai: {
    provider: 'openai_compat',
    url: 'https://api.openai.com/v1/audio/transcriptions',
    model: 'whisper-1'
  },
  local: {
    provider: 'openai_compat',
    url: 'http://127.0.0.1:8765/v1/audio/transcriptions',
    model: 'base'
  }
};

const TTS_PRESETS = {
  neutts_local: {
    url: 'http://127.0.0.1:8766/v1/audio/speech',
    model: 'neutts-mini-1',
    voice: 'mei'
  },
  openai_tts: {
    url: 'https://api.openai.com/v1/audio/speech',
    model: 'gpt-4o-mini-tts',
    voice: 'nova'
  }
};

function syncPresetHighlights() {
  const tp = els.translateProvider.value;
  const tUrl = (els.translateApiUrl.value || '').toLowerCase();
  document.querySelectorAll('[data-translate-preset]').forEach((btn) => {
    const key = btn.dataset.translatePreset;
    const isActive =
      (key === 'chrome_builtin' && tp === 'chrome_builtin') ||
      (key === 'index_translate_2b' && tp === 'index_translate_2b') ||
      (key === 'free_google' && tp === 'free_google') ||
      (key === 'gemini' && tp === 'gemini') ||
      (key === 'deepseek' && tp === 'openai_compat' && tUrl.includes('deepseek')) ||
      (key === 'openai' && tp === 'openai_compat' && tUrl.includes('api.openai.com')) ||
      (key === 'ollama' && tp === 'openai_compat' && (tUrl.includes('11434') || tUrl.includes('localhost')));
    btn.classList.toggle('active', isActive);
  });

  const ap = els.asrProvider.value;
  const aUrl = (els.asrApiUrl.value || '').toLowerCase();
  document.querySelectorAll('[data-asr-preset]').forEach((btn) => {
    const key = btn.dataset.asrPreset;
    const isActive =
      (key === 'tinyasr' && ap === 'browser_tinyasr') ||
      (key === 'groq' && ap !== 'browser_tinyasr' && aUrl.includes('groq.com')) ||
      (key === 'openai' && ap !== 'browser_tinyasr' && aUrl.includes('api.openai.com')) ||
      (key === 'local' && ap !== 'browser_tinyasr' && (aUrl.includes('127.0.0.1') || aUrl.includes('localhost')));
    btn.classList.toggle('active', isActive);
  });
  const tApiUrl = (els.ttsApiUrl?.value || '').toLowerCase();
  document.querySelectorAll('[data-tts-preset]').forEach((btn) => {
    const key = btn.dataset.ttsPreset;
    const isActive =
      (key === 'neutts_local' && (tApiUrl.includes('127.0.0.1') || tApiUrl.includes('localhost'))) ||
      (key === 'openai_tts' && tApiUrl.includes('api.openai.com'));
    btn.classList.toggle('active', isActive);
  });

  const curApiVoice = (els.ttsApiVoice?.value || '').trim().toLowerCase();
  document.querySelectorAll('[data-tts-voice]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.ttsVoice === curApiVoice);
  });
}

function collectSettings() {
  return {
    enabled: els.enabledToggle.checked,
    mode: els.modeSelect.value,
    displayMode: els.displayModeSelect.value,
    subtitleTheme: els.subtitleThemeSelect.value || 'netflix',
    fontSize: Number(els.fontSizeRange.value) || 18,
    ttsEnabled: els.ttsEnabledToggle.checked,
    ttsProvider: els.ttsProviderSelect?.value || 'browser',
    ttsVoice: els.ttsVoiceSelect.value || 'auto',
    ttsApiUrl: (els.ttsApiUrl?.value || '').trim(),
    ttsModel: (els.ttsModel?.value || '').trim(),
    ttsApiVoice: (els.ttsApiVoice?.value || '').trim(),
    ttsApiKey: (els.ttsApiKey?.value || '').trim(),
    ttsRate: Number(els.ttsRateRange.value) || 1.15,
    duckVolume: Number(els.duckVolumeRange.value),
    imageTranslateHover: els.imageHoverToggle.checked,
    sourceLang: els.sourceLang.value,
    translateProvider: els.translateProvider.value,
    translateApiUrl: els.translateApiUrl.value.trim(),
    translateModel: els.translateModel.value.trim(),
    translateApiKey: els.translateApiKey.value.trim(),
    asrProvider: els.asrProvider.value,
    asrApiUrl: els.asrApiUrl.value.trim(),
    asrModel: els.asrModel.value.trim(),
    asrApiKey: els.asrApiKey.value.trim()
  };
}

async function saveAndBroadcast(showNotice = false) {
  const settings = collectSettings();
  await chrome.storage.sync.set(settings);
  if (currentTabId !== null) {
    chrome.tabs.sendMessage(currentTabId, {
      type: 'SETTINGS_UPDATED',
      settings
    }).catch(() => {});
  }
  if (showNotice) {
    showStatus('配置已保存并立即生效');
  }
}

// Tab 切换
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
  });
});

// 控件即时保存
els.enabledToggle.addEventListener('change', () => saveAndBroadcast(false));
els.modeSelect.addEventListener('change', () => saveAndBroadcast(false));
els.displayModeSelect.addEventListener('change', () => saveAndBroadcast(false));
els.subtitleThemeSelect.addEventListener('change', () => saveAndBroadcast(false));
els.imageHoverToggle.addEventListener('change', () => saveAndBroadcast(false));

els.fontSizeRange.addEventListener('input', () => {
  els.fontSizeValue.textContent = `${els.fontSizeRange.value}px`;
  saveAndBroadcast(false);
});

els.ttsEnabledToggle.addEventListener('change', () => {
  updateTtsVisibility();
  saveAndBroadcast(false);
});

els.ttsProviderSelect?.addEventListener('change', () => {
  updateTtsVisibility();
  syncPresetHighlights();
  saveAndBroadcast(false);
});

els.ttsApiUrl?.addEventListener('change', () => {
  syncPresetHighlights();
  saveAndBroadcast(false);
});
els.ttsModel?.addEventListener('change', () => saveAndBroadcast(false));
els.ttsApiVoice?.addEventListener('input', syncPresetHighlights);
els.ttsApiVoice?.addEventListener('change', () => {
  syncPresetHighlights();
  saveAndBroadcast(false);
});
els.ttsApiKey?.addEventListener('change', () => saveAndBroadcast(false));

document.querySelectorAll('[data-tts-voice]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const v = btn.dataset.ttsVoice;
    if (!v || !els.ttsApiVoice) return;
    els.ttsApiVoice.value = v;
    syncPresetHighlights();
    saveAndBroadcast(false);
    showStatus(`已切换 NeuTTS 音色为「${btn.textContent}」`);
  });
});

document.querySelectorAll('[data-tts-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const preset = TTS_PRESETS[btn.dataset.ttsPreset];
    if (!preset) return;
    els.ttsProviderSelect.value = 'openai_compat';
    els.ttsApiUrl.value = preset.url;
    els.ttsModel.value = preset.model;
    els.ttsApiVoice.value = preset.voice;
    updateTtsVisibility();
    syncPresetHighlights();
    saveAndBroadcast(false);
  });
});

els.ttsVoiceSelect.addEventListener('change', () => {
  savedTtsVoice = els.ttsVoiceSelect.value || 'auto';
  saveAndBroadcast(false);
});

els.ttsRateRange.addEventListener('input', () => {
  els.ttsRateValue.textContent = `${Number(els.ttsRateRange.value).toFixed(2)}x`;
  saveAndBroadcast(false);
});

els.duckVolumeRange.addEventListener('input', () => {
  els.duckVolumeValue.textContent = `${els.duckVolumeRange.value}%`;
  saveAndBroadcast(false);
});

els.testTtsBtn.addEventListener('click', async () => {
  await saveAndBroadcast(false);
  const sample = '你好，这是 VideoTrans 中文语音配音试听效果，播放时会自动压低原视频音量。';
  if (els.ttsProviderSelect?.value === 'openai_compat') {
    els.testTtsBtn.disabled = true;
    els.testTtsBtn.textContent = '合成试听中…';
    const res = await chrome.runtime.sendMessage({
      type: 'SYNTHESIZE_TTS',
      text: sample,
      rate: Number(els.ttsRateRange.value) || 1.15,
      voice: els.ttsApiVoice?.value || 'mei'
    }).catch((err) => ({ ok: false, error: err?.message }));
    els.testTtsBtn.disabled = false;
    els.testTtsBtn.textContent = '试听中文配音';
    if (res?.ok && res.base64) {
      const bin = atob(res.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: res.mimeType || 'audio/wav' });
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.preservesPitch = true;
      audio.playbackRate = Math.max(0.75, Math.min(2.0, Number(els.ttsRateRange.value) || 1.15));
      audio.onended = () => URL.revokeObjectURL(url);
      audio.onerror = () => URL.revokeObjectURL(url);
      audio.play().catch(() => {});
      showStatus('本地/自定义 TTS 试听成功');
    } else {
      showStatus(`TTS 试听失败：${res?.error || '请确认本机 local_tts/server.py 已启动'}`, true);
    }
    return;
  }

  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(sample);
  const voice = resolvePopupVoice(els.ttsVoiceSelect.value);
  utter.lang = voice?.lang || 'zh-CN';
  if (voice) utter.voice = voice;
  utter.rate = Number(els.ttsRateRange.value) || 1.15;
  window.speechSynthesis.speak(utter);
});

els.translateProvider.addEventListener('change', () => {
  updateProviderVisibility();
  syncPresetHighlights();
});

els.translateApiUrl.addEventListener('input', syncPresetHighlights);
els.asrApiUrl.addEventListener('input', syncPresetHighlights);

els.asrProvider.addEventListener('change', () => {
  updateAsrVisibility();
  syncPresetHighlights();
  saveAndBroadcast(false);
});

els.sourceLang.addEventListener('change', () => {
  saveAndBroadcast(false);
  if (els.asrProvider.value === 'browser_tinyasr') {
    refreshTinyAsrStatus();
  }
});

els.prefetchTinyAsrBtn.addEventListener('click', async () => {
  await saveAndBroadcast(false);
  els.prefetchTinyAsrBtn.disabled = true;
  els.tinyAsrStatus.textContent = '正在准备并下载离线语音模型…';
  showStatus('正在下载 TinyASR 离线模型，请稍候…');
  const res = await chrome.runtime.sendMessage({
    type: 'TINYASR_PREFETCH',
    sourceLang: els.sourceLang.value
  }).catch((err) => ({ ok: false, error: err?.message }));
  els.prefetchTinyAsrBtn.disabled = false;
  if (res?.ok) {
    showStatus(`离线模型已就绪（${res.model?.file || 'en-ru-uk.tzf'}）`);
    refreshTinyAsrStatus();
  } else {
    showStatus(`模型下载失败：${res?.error || '未知错误'}`, true);
  }
});

els.clearTinyAsrBtn.addEventListener('click', async () => {
  els.clearTinyAsrBtn.disabled = true;
  const res = await chrome.runtime.sendMessage({ type: 'TINYASR_CLEAR_CACHE' }).catch((err) => ({
    ok: false,
    error: err?.message
  }));
  els.clearTinyAsrBtn.disabled = false;
  if (res?.ok) {
    showStatus('已清理本地离线模型缓存');
    refreshTinyAsrStatus();
  } else {
    showStatus(`清理失败：${res?.error || '未知错误'}`, true);
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'TINYASR_PROGRESS' && msg.progress?.message && els.tinyAsrStatus) {
    els.tinyAsrStatus.textContent = msg.progress.message;
  }
});

document.querySelectorAll('[data-translate-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const preset = TRANSLATE_PRESETS[btn.dataset.translatePreset];
    if (!preset) return;
    els.translateProvider.value = preset.provider;
    if (preset.url) els.translateApiUrl.value = preset.url;
    if (preset.model) els.translateModel.value = preset.model;
    updateProviderVisibility();
    syncPresetHighlights();
    saveAndBroadcast(false);
    const needsKey =
      preset.provider !== 'free_google' &&
      preset.provider !== 'chrome_builtin' &&
      preset.provider !== 'index_translate_2b' &&
      btn.dataset.translatePreset !== 'ollama';
    showStatus(`已应用「${btn.textContent}」翻译预设${needsKey && !els.translateApiKey.value ? '，请填入 API Key 后点击保存' : ''}`);
    if (needsKey) {
      els.translateApiKey.focus();
    }
  });
});

document.querySelectorAll('[data-asr-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const preset = ASR_PRESETS[btn.dataset.asrPreset];
    if (!preset) return;
    els.asrProvider.value = preset.provider || 'openai_compat';
    if (preset.url) els.asrApiUrl.value = preset.url;
    if (preset.model) els.asrModel.value = preset.model;
    updateAsrVisibility();
    syncPresetHighlights();
    saveAndBroadcast(false);
    showStatus(`已应用「${btn.textContent}」语音识别预设`);
    if (preset.provider !== 'browser_tinyasr' && btn.dataset.asrPreset !== 'local' && !els.asrApiKey.value) {
      els.asrApiKey.focus();
    }
  });
});

els.saveSettingsBtn.addEventListener('click', () => saveAndBroadcast(true));

els.testTranslateBtn.addEventListener('click', async () => {
  await saveAndBroadcast(false);
  // Chrome 原生 Translator 首次下载语言包需在用户点击手势内预热
  if (els.translateProvider.value === 'chrome_builtin' && 'Translator' in self && typeof self.Translator?.create === 'function') {
    try {
      showStatus('正在检查/预热 Chrome 原生离线翻译语言包…');
      const t = await self.Translator.create({
        sourceLanguage: 'en',
        targetLanguage: 'zh',
        monitor(m) {
          m.addEventListener('downloadprogress', (e) => {
            const pct = Math.round((e.loaded || 0) * 100);
            showStatus(`正在下载 Chrome 离线翻译包：${pct}%`);
          });
        }
      });
      const sample = await t.translate('Hello, welcome to VideoTrans bilingual subtitle extension.');
      showStatus(`Chrome 原生离线翻译就绪：${sample}`);
      return;
    } catch (err) {
      showStatus(`Chrome 原生翻译不可用：${err?.message || '请确认 Chrome 138+ 或开启 chrome://flags/#translation-api'}`, true);
      return;
    }
  }
  showStatus('正在测试翻译连接…');
  const res = await chrome.runtime.sendMessage({ type: 'TEST_TRANSLATE' });
  if (res?.ok) {
    showStatus(`翻译连通：${res.translated}`);
  } else {
    showStatus(`翻译测试失败：${res?.error || '未知错误'}`, true);
  }
});

els.testAsrBtn.addEventListener('click', async () => {
  await saveAndBroadcast(false);
  showStatus('正在发送测试音频验证语音识别连接…');
  els.testAsrBtn.disabled = true;
  const res = await chrome.runtime.sendMessage({ type: 'TEST_ASR' }).catch((err) => ({
    ok: false,
    error: err?.message
  }));
  els.testAsrBtn.disabled = false;
  if (res?.ok) {
    showStatus(res.detail || `语音识别连通（耗时 ${res.latencyMs || 0}ms）`);
  } else {
    showStatus(`语音识别测试失败：${res?.error || '未知错误'}`, true);
  }
});

els.audioCaptureBtn.addEventListener('click', async () => {
  if (currentTabId === null) return;
  await saveAndBroadcast(false);

  if (isCapturingCurrentTab) {
    await chrome.runtime.sendMessage({ type: 'STOP_AUDIO_CAPTURE' }).catch(() => {});
    chrome.tabs.sendMessage(currentTabId, { type: 'STOP_DIRECT_AUDIO_CAPTURE' }).catch(() => {});
    isCapturingCurrentTab = false;
    updateAudioButtonUI();
    return;
  }

  els.audioCaptureBtn.disabled = true;
  els.audioCaptureBtn.textContent = '启动中…';
  const res = await chrome.runtime.sendMessage({
    type: 'START_AUDIO_CAPTURE',
    tabId: currentTabId
  });
  els.audioCaptureBtn.disabled = false;

  if (res?.ok) {
    isCapturingCurrentTab = true;
    updateAudioButtonUI();
  } else {
    updateAudioButtonUI();
    document.querySelector('.tab[data-tab="engines"]').click();
    showStatus(res?.error || '启动音频识别失败', true);
  }
});

async function init() {
  const rawStored = await chrome.storage.sync.get(null);
  const s = { ...DEFAULT_SETTINGS, ...rawStored };
  if (rawStored.asrProvider === undefined) {
    const hasCustomKey = Boolean((rawStored.asrApiKey || '').trim());
    const hasLocalUrl =
      typeof rawStored.asrApiUrl === 'string' &&
      (rawStored.asrApiUrl.includes('127.0.0.1') || rawStored.asrApiUrl.includes('localhost'));
    if (hasCustomKey || hasLocalUrl) {
      s.asrProvider = 'openai_compat';
    }
  }

  els.enabledToggle.checked = s.enabled;
  els.modeSelect.value = s.mode;
  els.displayModeSelect.value = s.displayMode;
  els.subtitleThemeSelect.value = s.subtitleTheme || 'netflix';
  els.fontSizeRange.value = s.fontSize;
  els.fontSizeValue.textContent = `${s.fontSize}px`;
  els.ttsEnabledToggle.checked = Boolean(s.ttsEnabled);
  if (els.ttsProviderSelect) els.ttsProviderSelect.value = s.ttsProvider || 'browser';
  if (els.ttsApiUrl) els.ttsApiUrl.value = s.ttsApiUrl || DEFAULT_SETTINGS.ttsApiUrl;
  if (els.ttsModel) els.ttsModel.value = s.ttsModel || DEFAULT_SETTINGS.ttsModel;
  if (els.ttsApiVoice) els.ttsApiVoice.value = s.ttsApiVoice || DEFAULT_SETTINGS.ttsApiVoice;
  if (els.ttsApiKey) els.ttsApiKey.value = s.ttsApiKey || '';
  savedTtsVoice = s.ttsVoice || 'auto';
  populateVoiceSelect(savedTtsVoice);
  if ('speechSynthesis' in window) {
    window.speechSynthesis.onvoiceschanged = () => populateVoiceSelect(savedTtsVoice);
    setTimeout(() => populateVoiceSelect(savedTtsVoice), 200);
  }
  els.ttsRateRange.value = s.ttsRate;
  els.ttsRateValue.textContent = `${Number(s.ttsRate).toFixed(2)}x`;
  els.duckVolumeRange.value = s.duckVolume;
  els.duckVolumeValue.textContent = `${s.duckVolume}%`;
  els.imageHoverToggle.checked = s.imageTranslateHover !== false;
  els.translateProvider.value = s.translateProvider;
  els.translateApiUrl.value = s.translateApiUrl;
  els.translateModel.value = s.translateModel;
  els.translateApiKey.value = s.translateApiKey;
  els.asrProvider.value = s.asrProvider || 'openai_compat';
  els.asrApiUrl.value = s.asrApiUrl;
  els.asrModel.value = s.asrModel;
  els.sourceLang.value = s.sourceLang;
  els.asrApiKey.value = s.asrApiKey;

  updateProviderVisibility();
  updateAsrVisibility();
  updateTtsVisibility();
  syncPresetHighlights();

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  currentTabId = tab.id;

  const capStatus = await chrome.runtime.sendMessage({ type: 'GET_CAPTURE_STATUS' });
  isCapturingCurrentTab = capStatus?.activeCaptureTabId === currentTabId;
  updateAudioButtonUI();

  try {
    const pageStatus = await chrome.tabs.sendMessage(currentTabId, { type: 'GET_PAGE_STATUS' });
    if (pageStatus?.ok) {
      if (pageStatus.audioCapturing) {
        isCapturingCurrentTab = true;
        updateAudioButtonUI();
        els.siteStatus.textContent = `${pageStatus.site} · 音频实时识别中`;
      } else if (pageStatus.hasSubtitles) {
        els.siteStatus.textContent = `${pageStatus.site} · 已检测到字幕轨`;
      } else if (pageStatus.hasVideo) {
        els.siteStatus.textContent = `${pageStatus.site} · 检测到视频（无原生字幕可点右侧音频识别）`;
      } else {
        els.siteStatus.textContent = `${pageStatus.site} · 未检测到视频`;
      }
    }
  } catch (_) {
    els.siteStatus.textContent = '当前页面不支持注入（请打开 YouTube 或 X）';
  }
}

init();
