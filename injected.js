// 运行在页面 MAIN world，仅在 YouTube / X / Bilibili 拦截字幕与视频源网络请求，并进行断句重组
(function () {
  const HOST = location.hostname;
  const IS_YOUTUBE_HOST = HOST.includes('youtube.com') || HOST.includes('youtube-nocookie.com');
  const IS_X_HOST = HOST === 'x.com' || HOST.endsWith('.x.com') || HOST.includes('twitter.com');
  const IS_BILIBILI_HOST = HOST === 'bilibili.com' || HOST.endsWith('.bilibili.com');
  if (!IS_YOUTUBE_HOST && !IS_X_HOST && !IS_BILIBILI_HOST) return;

  if (window.__VIDEOTRANS_HOOKED__) return;
  window.__VIDEOTRANS_HOOKED__ = true;

  const CAPTURED_BUFFER = (window.__VIDEOTRANS_CAPTURED_TRACKS__ = []);
  const MAX_BUFFERED_TRACKS = 30;

  function isSubtitleUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const lower = url.toLowerCase();
    return (
      lower.includes('/api/timedtext') ||
      lower.includes('aisubtitle.hdslb.com') ||
      lower.includes('/bfs/subtitle/') ||
      lower.includes('/bfs/ai_subtitle/') ||
      /\.vtt(\?|$|#)/.test(lower) ||
      /\.srt(\?|$|#)/.test(lower) ||
      /\.ttml(\?|$|#)/.test(lower) ||
      /\.dfxp(\?|$|#)/.test(lower) ||
      ((lower.includes('subtitle') || lower.includes('caption')) &&
        (lower.includes('json') || lower.includes('vtt') || lower.includes('srt') || lower.includes('xml') || lower.includes('ttml')))
    );
  }

  function isSubtitleContentType(contentType) {
    if (!contentType || typeof contentType !== 'string') return false;
    const lower = contentType.toLowerCase();
    return (
      lower.includes('text/vtt') ||
      lower.includes('x-subrip') ||
      lower.includes('ttml+xml') ||
      lower.includes('dfxp')
    );
  }

  function parseTimestamp(str) {
    const parts = str.trim().replace(',', '.').split(':').map(Number);
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return 0;
  }

  function parseVttOrSrt(raw) {
    const cues = [];
    const blocks = raw.replace(/\r/g, '').split(/\n\n+/);
    for (const block of blocks) {
      const lines = block.trim().split('\n');
      const timeLineIdx = lines.findIndex(l => l.includes('-->'));
      if (timeLineIdx === -1) continue;
      const [startStr, endStr] = lines[timeLineIdx].split('-->');
      const start = parseTimestamp(startStr);
      const end = parseTimestamp(endStr.trim().split(/\s+/)[0]);
      const text = lines
        .slice(timeLineIdx + 1)
        .join(' ')
        .replace(/<[^>]+>/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (text) cues.push({ start, end, text });
    }
    return cues;
  }

  function parseYouTubeJson3(json) {
    if (!json || !Array.isArray(json.events)) return [];
    const cues = [];
    for (const ev of json.events) {
      if (!Array.isArray(ev.segs)) continue;
      const text = ev.segs.map(s => s.utf8 || '').join('').replace(/\n/g, ' ').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const start = (ev.tStartMs || 0) / 1000;
      const dur = (ev.dDurationMs || 2500) / 1000;
      cues.push({ start, end: start + dur, text });
    }
    return cues;
  }

  function parseBilibiliJson(json) {
    if (!json || !Array.isArray(json.body)) return [];
    const cues = [];
    for (const item of json.body) {
      const text = String(item?.content || '').replace(/\n/g, ' ').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const start = Number(item.from);
      const end = Number(item.to);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
      cues.push({ start, end, text });
    }
    return cues;
  }

  function parseYouTubeXml(xmlText) {
    try {
      const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
      const nodes = doc.querySelectorAll('text, p');
      const cues = [];
      nodes.forEach(node => {
        const start = parseFloat(node.getAttribute('start') || (node.getAttribute('t') ? Number(node.getAttribute('t')) / 1000 : 0));
        const dur = parseFloat(node.getAttribute('dur') || (node.getAttribute('d') ? Number(node.getAttribute('d')) / 1000 : 2.5));
        const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
        if (text) cues.push({ start, end: start + dur, text });
      });
      return cues;
    } catch (_) {
      return [];
    }
  }

  // 智能断句重组：将碎片化自动字幕（如 YouTube ASR 1-2 秒短句）合并为语义完整的句子再翻译
  function mergeFragmentedCues(rawCues) {
    if (!rawCues || rawCues.length === 0) return [];
    const merged = [];
    let buffer = null;
    const SENTENCE_END_RE = /[.?!。？！…"”\]]$/;

    for (const cue of rawCues) {
      if (!buffer) {
        buffer = { start: cue.start, end: cue.end, text: cue.text };
        continue;
      }

      const gap = cue.start - buffer.end;
      const combinedLen = buffer.text.length + 1 + cue.text.length;
      const duration = cue.end - buffer.start;
      const endsSentence = SENTENCE_END_RE.test(buffer.text);

      // 若前一句已结束、停顿超过 1.1 秒、总长超过 110 字符或时长超过 7 秒，则切分新句
      if (endsSentence || gap > 1.1 || combinedLen > 110 || duration > 7.0) {
        merged.push(buffer);
        buffer = { start: cue.start, end: cue.end, text: cue.text };
      } else {
        // 去除重叠前缀（部分自动字幕会重复上一条尾部词）
        const needsSpace = /[A-Za-z0-9]$/.test(buffer.text) && /^[A-Za-z0-9]/.test(cue.text);
        buffer.text = buffer.text + (needsSpace ? ' ' : '') + cue.text;
        buffer.end = Math.max(buffer.end, cue.end);
      }
    }
    if (buffer) merged.push(buffer);
    return merged;
  }

  const VIDEO_SOURCE_BUFFER = (window.__VIDEOTRANS_VIDEO_SOURCES__ = []);
  const MAX_BUFFERED_VIDEO_SOURCES = 60;

  function stripUrlQuery(u) {
    if (!u || typeof u !== 'string') return '';
    const idx = u.indexOf('?');
    return idx >= 0 ? u.slice(0, idx) : u;
  }

  function isXApiUrl(url) {
    if (!IS_X_HOST || !url || typeof url !== 'string') return false;
    return (
      url.includes('/i/api/graphql/') ||
      url.includes('/i/api/2/') ||
      url.includes('/i/api/1.1/') ||
      url.includes('/graphql/')
    );
  }

  function isXHlsMasterUrl(url) {
    if (!IS_X_HOST || !url || typeof url !== 'string') return false;
    return url.includes('video.twimg.com') && /\.m3u8(\?|$|#)/i.test(url);
  }

  function emitVideoSources(items) {
    if (!Array.isArray(items) || items.length === 0) return;
    for (const item of items) {
      VIDEO_SOURCE_BUFFER.push(item);
      if (VIDEO_SOURCE_BUFFER.length > MAX_BUFFERED_VIDEO_SOURCES) {
        VIDEO_SOURCE_BUFFER.shift();
      }
    }
    window.postMessage(
      {
        source: 'VIDEOTRANS_INJECTED',
        type: 'VIDEO_SOURCES_DISCOVERED',
        items
      },
      '*'
    );
  }

  function extractXVideoSourcesFromJson(rawText) {
    if (!rawText || rawText.length < 50 || !rawText.includes('"video_info"')) return;
    let root = null;
    try {
      root = JSON.parse(rawText);
    } catch (_) {
      return;
    }

    const discovered = [];
    const seen = new Set();

    function walk(node, currentTweetId, depth) {
      if (!node || typeof node !== 'object' || depth > 28) return;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
          walk(node[i], currentTweetId, depth + 1);
        }
        return;
      }

      const nextTweetId =
        (typeof node.rest_id === 'string' && /^\d{6,}$/.test(node.rest_id) && node.legacy ? node.rest_id : null) ||
        (typeof node.id_str === 'string' && /^\d{6,}$/.test(node.id_str) && node.full_text !== undefined ? node.id_str : null) ||
        currentTweetId;

      if (node.video_info && Array.isArray(node.video_info.variants)) {
        const variants = node.video_info.variants;
        const mp4s = variants
          .filter((v) => v && v.content_type === 'video/mp4' && typeof v.url === 'string')
          .sort((a, b) => (Number(a.bitrate) || Infinity) - (Number(b.bitrate) || Infinity));
        const hls = variants.find(
          (v) => v && typeof v.url === 'string' && (v.content_type === 'application/x-mpegURL' || /\.m3u8(\?|$)/i.test(v.url))
        );

        const mp4Url = mp4s.length > 0 ? mp4s[0].url : '';
        const hlsUrl = hls ? hls.url : '';
        if (mp4Url || hlsUrl) {
          const posterBase = stripUrlQuery(node.media_url_https || '');
          const key = `${nextTweetId || ''}|${posterBase}|${mp4Url || hlsUrl}`;
          if (!seen.has(key)) {
            seen.add(key);
            discovered.push({
              tweetId: nextTweetId || '',
              posterBase,
              mp4Url,
              hlsUrl,
              durationMs: Number(node.video_info.duration_millis) || 0
            });
          }
        }
      }

      const keys = Object.keys(node);
      for (let i = 0; i < keys.length; i++) {
        const val = node[keys[i]];
        if (val && typeof val === 'object') {
          walk(val, nextTweetId, depth + 1);
        }
      }
    }

    walk(root, '', 0);
    if (discovered.length > 0) {
      emitVideoSources(discovered);
    }
  }

  function emitCapturedTrack(payload) {
    CAPTURED_BUFFER.push(payload);
    if (CAPTURED_BUFFER.length > MAX_BUFFERED_TRACKS) {
      CAPTURED_BUFFER.shift();
    }
    window.postMessage(payload, '*');
  }

  function dispatchCues(url, rawText) {
    if (!rawText || rawText.length < 10) return;
    let cues = [];
    const trimmed = rawText.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        cues = parseYouTubeJson3(parsed);
        if (cues.length === 0) {
          cues = parseBilibiliJson(parsed);
        }
      } catch (_) {}
    } else if (trimmed.startsWith('WEBVTT') || trimmed.includes('-->')) {
      cues = parseVttOrSrt(trimmed);
    } else if (trimmed.startsWith('<')) {
      cues = parseYouTubeXml(trimmed);
    }

    const normalized = mergeFragmentedCues(cues);
    if (normalized.length > 0) {
      const isYouTubeTrack = typeof url === 'string' && url.includes('/api/timedtext');
      const isBilibiliTrack =
        typeof url === 'string' &&
        (url.includes('hdslb.com') || url.includes('/bfs/subtitle/') || url.includes('/bfs/ai_subtitle/'));
      emitCapturedTrack({
        source: 'VIDEOTRANS_INJECTED',
        type: 'SUBTITLE_TRACK_CAPTURED',
        url: url || '',
        replace: isYouTubeTrack || isBilibiliTrack,
        cues: normalized
      });
    }
  }

  // 当 content.js (document_idle) 加载完成后，回放此前在 document_start 阶段已捕获的字幕轨与视频源
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.source !== 'VIDEOTRANS_CONTENT') return;
    if (event.data.type === 'REQUEST_BUFFERED_TRACKS') {
      for (const payload of CAPTURED_BUFFER) {
        window.postMessage(payload, '*');
      }
      if (VIDEO_SOURCE_BUFFER.length > 0) {
        window.postMessage(
          {
            source: 'VIDEOTRANS_INJECTED',
            type: 'VIDEO_SOURCES_DISCOVERED',
            items: VIDEO_SOURCE_BUFFER.slice()
          },
          '*'
        );
      }
    }
  });

  // Hook fetch
  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const response = await origFetch.apply(this, args);
    try {
      const url = typeof args[0] === 'string' ? args[0] : args[0]?.url;
      const contentType = response?.headers?.get?.('content-type') || '';
      if (isSubtitleUrl(url) || isSubtitleContentType(contentType)) {
        const clone = response.clone();
        clone.text().then(text => dispatchCues(url, text)).catch(() => {});
      } else if (isXApiUrl(url)) {
        const clone = response.clone();
        clone.text().then(text => extractXVideoSourcesFromJson(text)).catch(() => {});
      } else if (isXHlsMasterUrl(url)) {
        emitVideoSources([{ tweetId: '', posterBase: '', mp4Url: '', hlsUrl: url, durationMs: 0 }]);
      }
    } catch (_) {}
    return response;
  };

  // Hook XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__vtUrl = typeof url === 'string' ? url : String(url || '');
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('load', function () {
      try {
        const url = this.__vtUrl || this.responseURL || '';
        const contentType = this.getResponseHeader ? (this.getResponseHeader('content-type') || '') : '';
        if ((isSubtitleUrl(url) || isSubtitleContentType(contentType)) && typeof this.responseText === 'string') {
          dispatchCues(url, this.responseText);
        } else if (isXApiUrl(url) && typeof this.responseText === 'string') {
          extractXVideoSourcesFromJson(this.responseText);
        } else if (isXHlsMasterUrl(url)) {
          emitVideoSources([{ tweetId: '', posterBase: '', mp4Url: '', hlsUrl: url, durationMs: 0 }]);
        }
      } catch (_) {}
    });
    return origSend.apply(this, args);
  };
})();
