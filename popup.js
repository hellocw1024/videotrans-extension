const DEFAULT_SETTINGS = {
  enabled: true,
  mode: 'hybrid',
  displayMode: 'bilingual',
  subtitleTheme: 'netflix',
  fontSize: 18,
  targetLang: 'zh-CN',
  sourceLang: 'auto',
  ttsEnabled: false,
  ttsVoice: 'auto',
  ttsRate: 1.15,
  duckVolume: 18,
  imageTranslateHover: true,
  translateProvider: 'free_google',
  translateApiUrl: 'https://api.deepseek.com/v1/chat/completions',
  translateApiKey: '',
  translateModel: 'deepseek-chat',
  asrProvider: 'openai_compat',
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
  ttsVoiceSelect: document.getElementById('ttsVoiceSelect'),
  ttsRateRange: document.getElementById('ttsRateRange'),
  ttsRateValue: document.getElementById('ttsRateValue'),
  duckVolumeRange: document.getElementById('duckVolumeRange'),
  duckVolumeValue: document.getElementById('duckVolumeValue'),
  testTtsBtn: document.getElementById('testTtsBtn'),
  imageHoverToggle: document.getElementById('imageHoverToggle'),
  translateProvider: document.getElementById('translateProvider'),
  translateApiFields: document.getElementById('translateApiFields'),
  translateUrlField: document.getElementById('translateUrlField'),
  translateApiUrl: document.getElementById('translateApiUrl'),
  translateModel: document.getElementById('translateModel'),
  translateApiKey: document.getElementById('translateApiKey'),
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
  if (provider === 'free_google') {
    els.translateApiFields.classList.add('hidden');
  } else {
    els.translateApiFields.classList.remove('hidden');
    els.translateUrlField.classList.toggle('hidden', provider === 'gemini');
    if (provider === 'gemini' && (!els.translateModel.value || els.translateModel.value === 'deepseek-chat')) {
      els.translateModel.value = 'gemini-2.0-flash';
    }
  }
}

function updateTtsVisibility() {
  els.ttsControls.classList.toggle('hidden', !els.ttsEnabledToggle.checked);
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
  groq: {
    url: 'https://api.groq.com/openai/v1/audio/transcriptions',
    model: 'whisper-large-v3-turbo'
  },
  openai: {
    url: 'https://api.openai.com/v1/audio/transcriptions',
    model: 'whisper-1'
  },
  local: {
    url: 'http://127.0.0.1:8765/v1/audio/transcriptions',
    model: 'base'
  }
};

function syncPresetHighlights() {
  const tp = els.translateProvider.value;
  const tUrl = (els.translateApiUrl.value || '').toLowerCase();
  document.querySelectorAll('[data-translate-preset]').forEach((btn) => {
    const key = btn.dataset.translatePreset;
    const isActive =
      (key === 'free_google' && tp === 'free_google') ||
      (key === 'gemini' && tp === 'gemini') ||
      (key === 'deepseek' && tp === 'openai_compat' && tUrl.includes('deepseek')) ||
      (key === 'openai' && tp === 'openai_compat' && tUrl.includes('api.openai.com')) ||
      (key === 'ollama' && tp === 'openai_compat' && (tUrl.includes('11434') || tUrl.includes('localhost')));
    btn.classList.toggle('active', isActive);
  });

  const aUrl = (els.asrApiUrl.value || '').toLowerCase();
  document.querySelectorAll('[data-asr-preset]').forEach((btn) => {
    const key = btn.dataset.asrPreset;
    const isActive =
      (key === 'groq' && aUrl.includes('groq.com')) ||
      (key === 'openai' && aUrl.includes('api.openai.com')) ||
      (key === 'local' && (aUrl.includes('127.0.0.1') || aUrl.includes('localhost')));
    btn.classList.toggle('active', isActive);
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
    ttsVoice: els.ttsVoiceSelect.value || 'auto',
    ttsRate: Number(els.ttsRateRange.value) || 1.15,
    duckVolume: Number(els.duckVolumeRange.value),
    imageTranslateHover: els.imageHoverToggle.checked,
    sourceLang: els.sourceLang.value,
    translateProvider: els.translateProvider.value,
    translateApiUrl: els.translateApiUrl.value.trim(),
    translateModel: els.translateModel.value.trim(),
    translateApiKey: els.translateApiKey.value.trim(),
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

els.testTtsBtn.addEventListener('click', () => {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance('你好，这是 VideoTrans 中文语音配音试听效果，播放时会自动压低原视频音量。');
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
    showStatus(`已应用「${btn.textContent}」翻译预设${preset.provider !== 'free_google' && !els.translateApiKey.value && btn.dataset.translatePreset !== 'ollama' ? '，请填入 API Key 后点击保存' : ''}`);
    if (preset.provider !== 'free_google' && btn.dataset.translatePreset !== 'ollama') {
      els.translateApiKey.focus();
    }
  });
});

document.querySelectorAll('[data-asr-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const preset = ASR_PRESETS[btn.dataset.asrPreset];
    if (!preset) return;
    els.asrApiUrl.value = preset.url;
    els.asrModel.value = preset.model;
    syncPresetHighlights();
    saveAndBroadcast(false);
    showStatus(`已应用「${btn.textContent}」语音识别预设`);
    if (btn.dataset.asrPreset !== 'local' && !els.asrApiKey.value) {
      els.asrApiKey.focus();
    }
  });
});

els.saveSettingsBtn.addEventListener('click', () => saveAndBroadcast(true));

els.testTranslateBtn.addEventListener('click', async () => {
  await saveAndBroadcast(false);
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
  const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  const s = { ...DEFAULT_SETTINGS, ...stored };

  els.enabledToggle.checked = s.enabled;
  els.modeSelect.value = s.mode;
  els.displayModeSelect.value = s.displayMode;
  els.subtitleThemeSelect.value = s.subtitleTheme || 'netflix';
  els.fontSizeRange.value = s.fontSize;
  els.fontSizeValue.textContent = `${s.fontSize}px`;
  els.ttsEnabledToggle.checked = Boolean(s.ttsEnabled);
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
  els.asrApiUrl.value = s.asrApiUrl;
  els.asrModel.value = s.asrModel;
  els.sourceLang.value = s.sourceLang;
  els.asrApiKey.value = s.asrApiKey;

  updateProviderVisibility();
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
