// Orden de intentos del reproductor: distingue archivos directos, HLS ofuscados (.woff / Vidara) y TV vs web.

export function isHlsUrl(url) {
  return !/\.(mp4|m4v|webm|mkv|mov|mp3|aac|ogg)(\?|$)/i.test(url);
}

export function attemptsFor(urls, opts) {
  const primary = [];
  const fallback = [];
  const tv = opts && opts.isTV !== undefined ? !!opts.isTV : false;
  const preferHls = !!(opts && opts.preferHls);
  (urls || []).forEach(url => {
    if (!url) return;
    if (!isHlsUrl(url)) {
      primary.push({ url, engine: 'native' });
      return;
    }
    const forceHls = preferHls ||
      url.indexOf('97bf1') >= 0 ||
      url.indexOf('s1q2105') >= 0 ||
      url.indexOf('virelios') >= 0 ||
      url.indexOf('streamix') >= 0 ||
      url.indexOf('.woff') >= 0 ||
      url.indexOf('vidara') >= 0 ||
      /\/hls2?\/[A-Za-z0-9_-]+\/master\.m3u8\?token=/i.test(url);
    if (forceHls || !tv) {
      primary.push({ url, engine: 'hls' });
      fallback.push({ url, engine: 'native' });
    } else {
      primary.push({ url, engine: 'native' });
      fallback.push({ url, engine: 'hls' });
    }
  });
  return primary.concat(fallback);
}

export function buildHlsConfig(opts) {
  const q = (opts && opts.qualityMode) || 'auto';
  const lite = !!(opts && opts.isLiteTV);
  const isLive = opts && opts.mode === 'live';
  const cfg = {
    enableWorker: true,
    manifestLoadingTimeOut: 15000,
    fragLoadingTimeOut: q === 'saver' ? 14000 : 16000,
    fragLoadingMaxRetry: 3,
    fragLoadingRetryDelay: 500,
    lowLatencyMode: false,
    capLevelToPlayerSize: q !== 'hd',
    capLevelOnFPSDrop: q !== 'hd' || lite,
    startLevel: q === 'saver' ? 0 : -1,
    abrEwmaDefaultEstimate: q === 'saver' ? 350000 : (q === 'hd' ? 2500000 : (lite ? 500000 : 650000)),
    abrBandWidthFactor: 0.72,
    abrBandWidthUpFactor: 0.55,
    abrEwmaFastVoD: 2.5,
    abrEwmaSlowVoD: 8,
    abrMaxWithRealBitrate: true,
    maxStarvationDelay: 4,
    maxLoadingDelay: 4,
    maxBufferHole: 0.6,
    nudgeMaxRetry: 5,
    nudgeOffset: 0.15,
    backBufferLength: q === 'saver' ? 8 : (lite ? 10 : 12),
    maxBufferLength: q === 'saver' ? 16 : (q === 'hd' ? (lite ? 24 : 45) : (lite ? 20 : 40)),
    maxMaxBufferLength: q === 'saver' ? 28 : (q === 'hd' ? (lite ? 45 : 90) : (lite ? 40 : 80)),
    maxBufferSize: (q === 'saver' ? 14 : (q === 'hd' ? (lite ? 20 : 36) : (lite ? 16 : 30))) * 1000 * 1000
  };
  if (isLive) {
    cfg.liveSyncDurationCount = 3;
    cfg.liveMaxLatencyDurationCount = 8;
  }
  return cfg;
}

export function capLevelForSaver(levels) {
  if (!Array.isArray(levels) || levels.length <= 1) return -1;
  let best = -1;
  for (let i = 0; i < levels.length; i++) {
    const h = levels[i] && levels[i].height;
    if (h > 0 && h <= 480) best = i;
  }
  if (best >= 0) return best;
  for (let i = 0; i < levels.length; i++) {
    const h = levels[i] && levels[i].height;
    if (h > 0 && h <= 720) best = i;
  }
  return best >= 0 ? best : 0;
}

/** Controlador ABR bidireccional: baja rápido antes de congelarse si cae el búfer y vuelve a subir solo con margen real. */
export function createAbrController() {
  let capLevel = -1;
  let stallCount = 0;
  let smoothSec = 0;
  let lowBufSec = 0;
  let saverCap = -1;

  function cooldownFor(stalls) {
    if (stalls <= 1) return 35;
    if (stalls === 2) return 60;
    return 90;
  }

  return {
    reset(qualityMode, levels) {
      stallCount = 0;
      smoothSec = 0;
      lowBufSec = 0;
      saverCap = (qualityMode === 'saver' && Array.isArray(levels) && levels.length > 1)
        ? capLevelForSaver(levels)
        : -1;
      capLevel = saverCap;
      return capLevel;
    },
    onStall(levels, currentLevel, qualityMode) {
      smoothSec = 0;
      lowBufSec = 0;
      stallCount++;
      if (!Array.isArray(levels) || levels.length <= 1 || qualityMode === 'hd') {
        return { action: 'switch', capLevel, height: 0 };
      }
      const hasCur = typeof currentLevel === 'number' && currentLevel >= 0;
      const base = capLevel >= 0
        ? (hasCur ? Math.min(capLevel, currentLevel) : capLevel)
        : (hasCur ? currentLevel : levels.length - 1);
      if (base <= 0) {
        return {
          action: 'switch',
          capLevel: 0,
          height: (levels[0] && levels[0].height) || 0
        };
      }
      capLevel = base - 1;
      return {
        action: 'stepDown',
        capLevel,
        height: (levels[capLevel] && levels[capLevel].height) || 0
      };
    },
    onTick(dtSec, info) {
      if (!dtSec || dtSec <= 0 || !info) return null;
      const levels = info.levels;
      if (!Array.isArray(levels) || levels.length <= 1) return null;

      if (info.qualityMode !== 'hd') {
        const curIdx = (typeof info.currentLevel === 'number' && info.currentLevel >= 0)
          ? info.currentLevel
          : (capLevel >= 0 ? capLevel : -1);
        if (curIdx > 0) {
          const buf = info.bufferAheadSec || 0;
          const bwNow = info.bandwidthEstimate || 0;
          const curBitrate = (levels[curIdx] && levels[curIdx].bitrate) || 0;
          const bufLow = buf < 5;
          const bwLow = bwNow > 0 && curBitrate > 0 && bwNow < curBitrate * 0.92 && buf < 12;
          if (bufLow || bwLow) {
            lowBufSec += dtSec;
            if (lowBufSec >= (bufLow ? 2 : 2.5)) {
              capLevel = curIdx - 1;
              smoothSec = 0;
              lowBufSec = 0;
              stallCount++;
              return {
                action: 'stepDown',
                capLevel,
                height: (levels[capLevel] && levels[capLevel].height) || 0,
                proactive: true
              };
            }
            return null;
          }
        }
      }
      lowBufSec = Math.max(0, lowBufSec - dtSec);

      if (capLevel < 0 || info.qualityMode === 'saver') return null;

      if ((info.bufferAheadSec || 0) >= 14) {
        smoothSec += dtSec;
      } else {
        smoothSec = Math.max(0, smoothSec - dtSec * 0.5);
      }
      if (smoothSec < cooldownFor(stallCount)) return null;

      const bw = info.bandwidthEstimate || 0;
      const nextIdx = capLevel + 1;
      if (nextIdx >= levels.length) {
        const topLv = levels[levels.length - 1];
        const topBitrate = (topLv && topLv.bitrate) || 0;
        if (topBitrate > 0 && (bw <= 0 || bw < topBitrate * 1.65)) return null;
        capLevel = -1;
        smoothSec = 0;
        return { action: 'stepUp', capLevel: -1, height: (topLv && topLv.height) || 0 };
      }
      const nextLv = levels[nextIdx];
      const nextBitrate = (nextLv && nextLv.bitrate) || 0;
      if (nextBitrate > 0 && (bw <= 0 || bw < nextBitrate * 1.65)) return null;

      capLevel = nextIdx >= levels.length - 1 ? -1 : nextIdx;
      smoothSec = 0;
      return {
        action: 'stepUp',
        capLevel,
        height: (nextLv && nextLv.height) || 0
      };
    },
    getState() {
      return { capLevel, stallCount, smoothSec };
    }
  };
}

/** Decide cuándo mostrar la píldora de "Omitir intro" o "Siguiente episodio" en créditos de series. */
export function computeSkipPrompt(opts) {
  if (!opts || opts.mode !== 'movie' || !opts.isEpisode) return null;
  const d = opts.duration;
  const t = opts.currentTime;
  if (!isFinite(d) || d < 480 || !isFinite(t) || t < 0) return null;

  if (opts.hasNext && !opts.nextDismissed) {
    const tail = d >= 600 ? 95 : 45;
    const rem = d - t;
    if (rem <= tail && rem > 2) {
      return { kind: 'credits', remainingSec: Math.max(0, Math.round(rem)) };
    }
  }

  if (!opts.introDismissed && t >= 5 && t <= 210 && (opts.introShownSec == null || opts.introShownSec < 14)) {
    return { kind: 'intro', jumpSec: 85 };
  }

  return null;
}
