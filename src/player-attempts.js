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
    fragLoadingTimeOut: q === 'saver' ? 22000 : 25000,
    lowLatencyMode: false,
    capLevelToPlayerSize: q !== 'hd',
    capLevelOnFPSDrop: q !== 'hd' || lite,
    startLevel: q === 'saver' ? 0 : -1,
    abrEwmaDefaultEstimate: q === 'saver' ? 350000 : (q === 'hd' ? 2500000 : (lite ? 600000 : 1000000)),
    backBufferLength: q === 'saver' ? 8 : (lite ? 10 : 12),
    maxBufferLength: q === 'saver' ? 14 : (q === 'hd' ? (lite ? 24 : 40) : (lite ? 18 : 30)),
    maxMaxBufferLength: q === 'saver' ? 24 : (q === 'hd' ? (lite ? 45 : 80) : (lite ? 36 : 60)),
    maxBufferSize: (q === 'saver' ? 12 : (q === 'hd' ? (lite ? 20 : 32) : (lite ? 16 : 24))) * 1000 * 1000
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
