// Orden de intentos del reproductor: distingue archivos directos, HLS ofuscados (.woff / Vidara) y TV vs web.

export const PROVIDER_ATTEMPT_ORDER = ['poseidon', 'cuevanas3', 'repelisplus'];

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
      url.indexOf('.woff2') >= 0 ||
      url.indexOf('vidara') >= 0 ||
      url.indexOf('ibra.lat') >= 0 ||
      url.indexOf('nupload') >= 0 ||
      url.indexOf('vimeos') >= 0 ||
      /\/hls2?\/pg\//i.test(url) ||
      /[?&]s=[A-Za-z0-9_-]{32,}/.test(url) ||
      /\/master\.txt(?:\?|$)/i.test(url) ||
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

// opts.bandwidth: último ancho de banda medido en esta TV (bps); opts.startAt: segundo desde el que se retoma.
export function buildHlsConfig(opts) {
  const q = (opts && opts.qualityMode) || 'auto';
  const lite = !!(opts && opts.isLiteTV);
  const isLive = opts && opts.mode === 'live';
  const measured = (opts && opts.bandwidth) || 0;
  const startAt = (opts && opts.startAt) || 0;
  // Calidad del primer trozo: lo que esta TV aguantó la última vez (con margen) o un valor prudente si no se sabe.
  const autoStart = measured > 0 ? Math.round(Math.max(350000, Math.min(6000000, measured * 0.8))) : (lite ? 800000 : 1000000);
  const cfg = {
    enableWorker: true,
    lowLatencyMode: false,
    // Red lenta no es servidor caído: un trozo que sigue bajando no se corta a los 16 s (cortarlo obliga a empezarlo de
    // cero, no termina nunca y la app acababa diciendo "error de servidor"). De los servidores muertos se encarga
    // el vigilante (playback-guard.js), que mira si llegan datos o no.
    manifestLoadPolicy: { default: {
      maxTimeToFirstByteMs: 12000, maxLoadTimeMs: 20000,
      timeoutRetry: { maxNumRetry: 1, retryDelayMs: 0, maxRetryDelayMs: 0 },
      errorRetry: { maxNumRetry: 2, retryDelayMs: 700, maxRetryDelayMs: 4000 }
    } },
    playlistLoadPolicy: { default: {
      maxTimeToFirstByteMs: 8000, maxLoadTimeMs: 16000,
      timeoutRetry: { maxNumRetry: 1, retryDelayMs: 0, maxRetryDelayMs: 0 },
      errorRetry: { maxNumRetry: isLive ? 6 : 3, retryDelayMs: 800, maxRetryDelayMs: 6000 }
    } },
    fragLoadPolicy: { default: {
      maxTimeToFirstByteMs: isLive ? 10000 : (startAt > 30 ? 22000 : 14000), maxLoadTimeMs: 60000,
      timeoutRetry: { maxNumRetry: 2, retryDelayMs: 300, maxRetryDelayMs: 1500 },
      errorRetry: { maxNumRetry: 3, retryDelayMs: 500, maxRetryDelayMs: 2500 }
    } },
    // El tope de calidad tiene un solo dueño (createQualityGovernor). hls.js, al toparlo por su cuenta, vacía el búfer.
    capLevelToPlayerSize: false,
    capLevelOnFPSDrop: false,
    startLevel: q === 'saver' ? 0 : -1,
    // Sin trozo de prueba: ese primer trozo se descargaba dos veces y retrasaba el arranque varios segundos.
    testBandwidth: false,
    abrEwmaDefaultEstimate: q === 'saver' ? 350000 : (q === 'hd' ? 2500000 : autoStart),
    abrBandWidthFactor: 0.72,
    abrBandWidthUpFactor: 0.55,
    abrEwmaFastVoD: 4,
    abrEwmaSlowVoD: 12,
    abrMaxWithRealBitrate: true,
    maxStarvationDelay: 4,
    maxLoadingDelay: 4,
    maxBufferHole: 0.5,
    nudgeMaxRetry: 8,
    nudgeOffset: 0.1,
    highBufferWatchdogPeriod: 1,
    frontBufferFlushThreshold: isLive ? 60 : Infinity,
    // La app no usa estos metadatos: no gastar CPU ni memoria de la TV en ellos.
    enableID3MetadataCues: false,
    enableEmsgMetadataCues: false,
    enableDateRangeMetadataCues: false,
    enableInterstitialPlayback: false,
    backBufferLength: q === 'saver' ? 8 : (lite ? 10 : 20),
    maxBufferLength: q === 'saver' ? 20 : (q === 'hd' ? (lite ? 24 : 75) : (lite ? 24 : 60)),
    maxMaxBufferLength: q === 'saver' ? 40 : (q === 'hd' ? (lite ? 48 : 150) : (lite ? 48 : 120)),
    maxBufferSize: (q === 'saver' ? 18 : (q === 'hd' ? (lite ? 22 : 70) : (lite ? 20 : 60))) * 1000 * 1000
  };
  if (isLive) {
    cfg.liveSyncDurationCount = 3;
    cfg.liveMaxLatencyDurationCount = 8;
  } else if (startAt > 0) {
    // Retomar: se baja directamente el trozo donde quedó (antes bajaba el del minuto 0 y después saltaba).
    cfg.startPosition = startAt;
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

// El menor nivel que ya llena la pantalla: por encima solo se gasta red y memoria sin que se vea mejor.
export function capLevelForScreen(levels, width, height) {
  if (!Array.isArray(levels) || levels.length < 2 || !(width > 0) || !(height > 0)) return -1;
  for (let i = 0; i < levels.length; i++) {
    const lv = levels[i];
    if (!lv || !(lv.width > 0) || !(lv.height > 0)) return -1;
    if (lv.width >= width || lv.height >= height) {
      while (i + 1 < levels.length && levels[i + 1].width === lv.width && levels[i + 1].height === lv.height) i++;
      return i >= levels.length - 1 ? -1 : i;
    }
  }
  return -1;
}

/**
 * Gobernador de calidad. hls.js ya sube y baja la calidad según la red, trozo a trozo y sin vaciar el búfer; aquí solo se
 * decide el TECHO (autoLevelCapping) que no debe pasar. Nunca se fuerza un nivel: forzarlo (currentLevel / nextLevel)
 * vacía lo descargado y era la causa de los congelamientos, los saltos y la voz desfasada.
 */
export function createQualityGovernor() {
  let levels = [];
  let mode = 'auto';
  let sizeCap = -1;
  let saverCap = -1;
  let netCap = -1;
  let fpsCap = -1;
  let cuts = [];
  let calm = 0;
  let calmNeeded = 45;
  let badFps = 0;

  function currentCap() {
    let cap = -1;
    [sizeCap, saverCap, netCap, fpsCap].forEach(c => { if (c >= 0 && (cap < 0 || c < cap)) cap = c; });
    return cap >= levels.length - 1 ? -1 : cap;
  }

  return {
    cap: currentCap,
    // screen: { width, height } en píxeles reales. Devuelve el techo inicial.
    reset(qualityMode, lv, screen) {
      levels = Array.isArray(lv) ? lv : [];
      mode = qualityMode || 'auto';
      cuts = [];
      calm = 0;
      badFps = 0;
      netCap = -1;
      fpsCap = -1;
      saverCap = mode === 'saver' && levels.length > 1 ? capLevelForSaver(levels) : -1;
      sizeCap = mode !== 'hd' && screen ? capLevelForScreen(levels, screen.width, screen.height) : -1;
      return currentCap();
    },
    // Un congelamiento de verdad. El primero se lo deja a hls.js; si se repite en 3 minutos, se baja el techo un escalón.
    onCut(level, now) {
      cuts = cuts.filter(t => now - t < 180000);
      cuts.push(now);
      calm = 0;
      if (mode === 'hd' || levels.length < 2 || cuts.length < 2) return false;
      const top = levels.length - 1;
      const from = level >= 0 ? Math.min(level, top) : top;
      const next = Math.max(0, from - 1);
      calmNeeded = Math.min(150, 45 + (cuts.length - 2) * 30);
      if (netCap >= 0 && next >= netCap) return false;
      netCap = next;
      return true;
    },
    // Con la red tranquila un buen rato, el techo sube de a un escalón.
    onTick(dtSec, info) {
      if (netCap < 0 || !(dtSec > 0) || !info) return false;
      calm = (info.bufferAheadSec || 0) >= (info.enough || 14) ? calm + dtSec : Math.max(0, calm - dtSec * 0.5);
      if (calm < calmNeeded) return false;
      const next = netCap + 1;
      const bitrate = (levels[next] && levels[next].bitrate) || 0;
      if (bitrate > 0 && !((info.bandwidthEstimate || 0) >= bitrate * 1.65)) return false;
      calm = 0;
      netCap = next >= levels.length - 1 ? -1 : next;
      return true;
    },
    // La TV no da abasto para pintar esa resolución (cuadros perdidos en los últimos segundos).
    onFrames(dropped, decoded, level) {
      if (mode === 'hd' || levels.length < 2 || !(decoded >= 60)) return false;
      badFps = dropped / decoded > 0.25 ? badFps + 1 : 0;
      if (badFps < 2 || !(level > 0)) return false;
      badFps = 0;
      const next = Math.min(level, levels.length - 1) - 1;
      if (fpsCap >= 0 && next >= fpsCap) return false;
      fpsCap = next;
      return true;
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
