// Reproductor a pantalla completa para canales en vivo (HLS) y películas (MP4).
import { h, clear } from './dom.js';
import { icon } from './icons.js';
import { isTV, isLiteTV } from '../platform.js';
import { pushRecent, saveProgress, saveHeartbeat, toggleFavorite, isFavorite, isWatched, state, saveSettings, load, save } from '../store.js';
import { formatTime, formatClock, formatDuration, formatAudioLabel, itemTags } from './format.js';
import { recordPlayback, isDead, learnFrom } from '../smart.js';
import { nowNext } from '../epg.js';
import { refreshPoseidonUrls, isResolvableServer, reportStreamStall, deriveQualityForLang, isCamQualityTag, canUseRepelisPlus, canUseCuevanaS3 } from '../resolvers.js';
import { attemptsFor, buildHlsConfig, createQualityGovernor, computeSkipPrompt } from '../player-attempts.js';
import { rebufferGoal, createStallWatch, createCutCounter, createJumpGuard, createSyncWatch, skipTargetForFrag, findBufferGapTarget, createVideoFreezeWatch, createFmp4FixLoader } from '../playback-guard.js';
import { inspectMediaStatus } from '../engine.js';
import { recordError, recordTrace } from '../diag.js';
import { isOnline } from '../net.js';

export { attemptsFor };

const OSD_HIDE = 5000;
const SUPERVISE_EVERY = 500;
// Con la TV apagada más de esto, el enlace de la película probablemente venció: al darle OK se vuelve a pedir.
const STALE_AFTER = 20 * 60 * 1000;
const SAVE_EVERY = 5000;

let hlsModule = null;
function loadHls() {
  if (!hlsModule) {
    hlsModule = import('hls.js').then(m => m.default || m).catch(err => {
      hlsModule = null;
      throw err;
    });
  }
  return hlsModule;
}

export function createPlayer(app) {
  const video = h('video', { class: 'video', preload: 'auto' });
  const spinner = h('div', { class: 'spinner' });
  const loadInfo = h('div', { class: 'load-info' });
  const errorBox = h('div', { class: 'player-error' });
  const stateIcon = h('div', { class: 'state-icon' });
  const logo = h('img', { class: 'osd-logo', alt: '' });
  const title = h('div', { class: 'osd-title' });
  const resBadge = h('span', { class: 'osd-res' });
  resBadge.style.display = 'none';
  const sub = h('div', { class: 'osd-sub' });
  const clock = h('div', { class: 'osd-clock' });
  const bufFill = h('div', { class: 'seek-buf' });
  const fill = h('div', { class: 'seek-fill' });
  const knob = h('div', { class: 'seek-knob' });
  const tCur = h('span', { class: 't-cur' });
  const tDur = h('span', { class: 't-dur' });
  const seekDelta = h('div', { class: 'seek-delta' });
  const osdEpBtn = h('div', { class: 'osd-ep-btn', text: '📺 Episodios y temporadas (▼)' });
  const timeline = h('div', { class: 'timeline' }, [tCur, h('div', { class: 'seek' }, [bufFill, fill, knob]), tDur]);
  const liveBar = h('div', { class: 'live-bar' });
  const hints = h('div', { class: 'osd-hints' });
  const osd = h('div', { class: 'osd' }, [
    h('div', { class: 'osd-top' }, [logo, h('div', { class: 'osd-heading' }, [h('div', { class: 'osd-title-row' }, [title, resBadge]), sub]), clock]),
    h('div', { class: 'osd-bottom' }, [seekDelta, osdEpBtn, timeline, liveBar, hints])
  ]);
  // Tarjeta de "siguiente episodio" al terminar uno.
  const nextTitle = h('div', { class: 'next-title' });
  const nextCount = h('div', { class: 'next-count' });
  const nextUp = h('div', { class: 'next-up' }, [h('div', { class: 'next-kicker', text: 'SIGUIENTE EPISODIO' }), nextTitle, nextCount, h('div', { class: 'next-hint', text: 'OK: verlo ya  ·  Atrás: salir' })]);
  // Píldora Netflix-style: "Omitir intro" al inicio o "Siguiente episodio" en los créditos.
  const skipTitle = h('div', { class: 'skip-title' });
  const skipSub = h('div', { class: 'skip-sub' });
  const skipHint = h('div', { class: 'skip-hint' });
  const skipPill = h('div', { class: 'skip-pill' }, [skipTitle, skipSub, skipHint]);
  // Lista de canales dentro del reproductor (◀ en vivo), como en el cable.
  const chTitle = h('div', { class: 'chlist-title' });
  const chRows = h('div', { class: 'chlist-rows' });
  const chList = h('div', { class: 'chlist' }, [chTitle, chRows, h('div', { class: 'chlist-hint', text: '▲ ▼ elegir · OK ver · ▶ o Atrás cerrar' })]);
  // Panel rápido de temporadas y episodios dentro del reproductor (▼ en series).
  const epTitle = h('div', { class: 'eplist-title' });
  const epSeasonsEl = h('div', { class: 'eplist-seasons' });
  const epRows = h('div', { class: 'eplist-rows' });
  const epListEl = h('div', { class: 'eplist' }, [
    epTitle,
    epSeasonsEl,
    epRows,
    h('div', { class: 'eplist-hint', text: '◀ ▶ temporada · ▲ ▼ episodio · OK ver · Atrás cerrar' })
  ]);
  // Número de canal que se está marcando ("Canal 2_").
  const numBox = h('div', { class: 'num-box' });
  const ui = h('div', { class: 'player-ui' }, [spinner, loadInfo, stateIcon, errorBox, osd, skipPill, nextUp, chList, epListEl, numBox]);
  const el = h('div', { class: 'player' }, [video, ui]);

  let open = false;
  let mode = 'live';
  let list = [];
  let index = 0;
  let item = null;
  let attempts = [];
  let attempt = 0;
  let token = 0;
  let hls = null;
  let osdTimer = null;
  let lastSave = 0;
  let startAt = 0;
  let recoveryCount = 0;
  let lastRecoveryRefreshAt = 0;
  let recovering = false;
  let hasPlayed = false;
  let attemptPlayed = false;
  let subtitlesOn = true;
  let activeHeight = 0;
  let introDismissed = false;
  let nextDismissed = false;
  let introShownSec = 0;
  let activeSkipKind = '';
  let lastSkipRender = '';
  let markFinishedFn = null;
  let openSeriesFn = null;
  let lastPromptTickAt = 0;
  let epSeasons = [];
  let epSeasonIdx = 0;
  let epSelIdx = 0;
  // ---- Vigilancia de la reproducción (ver playback-guard.js) ----
  const governor = createQualityGovernor();
  const stallWatch = createStallWatch();
  const cutCounter = createCutCounter();
  const jumpGuard = createJumpGuard();
  const syncWatch = createSyncWatch();
  const videoFreezeWatch = createVideoFreezeWatch();
  let lastAutoSwitchAt = 0;
  let superviseTimer = null;
  // Tras un corte se acumula video antes de seguir: { goal (s), at, cuts }.
  let hold = null;
  let loadingFrags = {};
  let flowCount = 0;
  let fragsLoaded = 0;
  let lastMoveT = -1;
  let lastMoveAt = 0;
  let lastSeekAt = 0;
  // A dónde se pidió ir la última vez (control, retomar): llegar ahí no es un salto solo.
  let lastSeekTarget = -1;
  let quietPauseUntil = 0;
  let playTries = 0;
  let skipShownAt = 0;
  let zapTimer = null;
  let lastTickAt = 0;
  let stuckStep = 0;
  let mediaRecoveries = 0;
  let lastRecoveryAt = 0;
  let netRetries = 0;
  let netTimer = null;
  let checkingNet = false;
  let resumeTries = 0;
  let cutTimer = null;
  let loadingTimer = null;
  let emptyWaitAt = 0;
  let lastAppendHoleAt = 0;
  // Última posición buena: desde ahí se retoma si hay que cambiar de servidor o recargar.
  let resumeTarget = 0;
  let renewFn = null;
  let renewals = 0;
  let lastRenewAt = 0;
  let liveRounds = 0;
  let liveCounted = false;
  let lastNetToastAt = 0;
  let lastFullSave = 0;
  let hiddenAt = 0;
  let hiddenPlaying = false;
  let stale = false;
  let pausedAt = 0;
  let lastResyncAt = 0;
  let framePending = false;
  let lastFrame = null;
  let lastQuality = null;
  let frameChecks = 0;
  let fragSkips = 0;
  let consecutiveFragSkips = 0;
  let lastSkippedSn = -1;
  let skippedHoleEnd = -1;
  let softStallRetry = 0;
  let seekLockFrags = 0;
  let seekLevelCap = -1;
  let errorLevelCap = -1;
  let lastLevelDropAt = 0;
  // Momento en que empezó a verse el contenido actual (para aprender gustos por tiempo visto).
  let watchedSince = 0;

  function buildAttempts(urls) {
    return attemptsFor(urls, {
      isTV,
      preferHls: mode === 'movie' && !!item && item.src === 'poseidon'
    });
  }

  function qualityModeLabel(q) {
    if (q === 'saver') return 'Ahorro de datos';
    if (q === 'hd') return 'Máxima calidad';
    return 'Inteligente';
  }

  function liveResolutionLabel() {
    if (!activeHeight || activeHeight <= 0) return '';
    return activeHeight >= 2160 ? '4K' : (activeHeight + 'p');
  }

  function bufferedRanges() {
    const out = [];
    try {
      const b = video.buffered;
      for (let i = 0; b && i < b.length; i++) out.push({ start: b.start(i), end: b.end(i) });
    } catch (e) { /* la TV no informa el búfer */ }
    return out;
  }

  function bufferedAhead() {
    try {
      const b = video.buffered;
      const t = video.currentTime || 0;
      for (let i = 0; b && i < b.length; i++) {
        if (t >= b.start(i) - 0.15 && t <= b.end(i)) return Math.max(0, b.end(i) - t);
      }
    } catch (e) { /* la TV no informa el búfer */ }
    // En un hueco no hay nada listo para reproducir, aunque más adelante sí haya video.
    return 0;
  }

  // Hay video más adelante pero falta un pedazo justo aquí: eso lo resuelve hls.js (lo pide otra vez o lo brinca), y solo
  // lo hace con el video andando. Si se esperara en pausa no terminaría nunca.
  function holeAhead() {
    try {
      const b = video.buffered;
      const t = video.currentTime || 0;
      for (let i = 0; b && i < b.length; i++) if (b.start(i) > t + 0.15 && b.start(i) < t + 60) return true;
    } catch (e) { /* la TV no informa el búfer */ }
    return false;
  }

  function cancelPendingCut() {
    clearTimeout(cutTimer);
    cutTimer = null;
  }

  function cancelLoadingTimer() {
    clearTimeout(loadingTimer);
    loadingTimer = null;
  }

  function showLoadingSoon(ms) {
    if (el.classList.contains('loading') || loadingTimer) return;
    const my = token;
    loadingTimer = setTimeout(() => {
      loadingTimer = null;
      if (my !== token || !open || video.paused || el.classList.contains('error')) return;
      el.classList.add('loading');
    }, ms || 400);
  }

  function hlsTargetDuration() {
    if (!hls || !Array.isArray(hls.levels) || !hls.levels.length) return 0;
    const lv = hls.currentLevel >= 0 ? hls.currentLevel : (hls.loadLevel >= 0 ? hls.loadLevel : 0);
    const d = hls.levels[lv] && hls.levels[lv].details;
    const td = d && d.targetduration;
    return isFinite(td) && td > 0 ? td : 0;
  }

  function recordShortEmptyStall(now) {
    if (!emptyWaitAt) return;
    const dur = now - emptyWaitAt;
    emptyWaitAt = 0;
    if (dur < 500 || hold || !attemptPlayed) return;
    const cuts = cutCounter.add(now);
    if (hls && governor.onCut(hls.currentLevel, now)) {
      applyCap();
      if (now - lastNetToastAt > 120000) {
        lastNetToastAt = now;
        app.toast('Ajustando calidad para evitar cortes', 3200);
      }
    }
    maybeAutoSwitchSlowServer(cuts, now);
  }

  // Un número que cambia mientras sigan llegando datos: bytes del trozo en curso, búfer que crece, avisos del navegador.
  function dataSignal() {
    let n = flowCount;
    for (const k in loadingFrags) {
      const stats = loadingFrags[k] && loadingFrags[k].stats;
      if (stats) n += stats.loaded || 0;
    }
    try { const b = video.buffered; if (b && b.length) n += Math.round(b.end(b.length - 1) * 10); } catch (e) { /* sin búfer */ }
    return n;
  }

  function setLoadInfo(text) {
    if (loadInfo.textContent !== text) loadInfo.textContent = text;
  }

  // Se avisa antes de mover la película a propósito, para que el vigilante no lo confunda con un salto solo.
  function expectSeek(ms) {
    lastSeekAt = Date.now();
    jumpGuard.allow(lastSeekAt, ms || 4000);
  }

  function decodedFrameCount() {
    try {
      if (video.getVideoPlaybackQuality) {
        const q = video.getVideoPlaybackQuality();
        if (q && typeof q.totalVideoFrames === 'number') return q.totalVideoFrames;
      }
      if (typeof video.webkitDecodedFrameCount === 'number') return video.webkitDecodedFrameCount;
    } catch (e) {}
    return -1;
  }

  function seekTo(t, opts) {
    const keepStuck = !!(opts && opts.keepStuck);
    cancelPendingCut();
    cancelLoadingTimer();
    emptyWaitAt = 0;
    hold = null;
    videoFreezeWatch.pause();
    expectSeek(6000);
    lastSeekTarget = t;
    startAt = 0;
    if (!keepStuck) {
      lastMoveAt = Date.now();
      stuckStep = 0;
    }
    loadingFrags = {};
    lastFrame = null;
    stallWatch.end();
    const ranges = bufferedRanges();
    const inBuf = ranges.some(r => t >= r.start - 0.15 && t <= r.end);
    if (!inBuf) {
      el.classList.add('loading');
      // Detener primero la descarga del trozo viejo para que no choque en el decodificador al saltar de zona.
      if (hls) {
        if (Array.isArray(hls.levels) && hls.levels.length > 1 && fragsLoaded < 4) {
          const curLv = hls.currentLevel >= 0 ? hls.currentLevel : Math.min(1, hls.levels.length - 1);
          seekLevelCap = (hls.levels.length >= 3 && fragsLoaded < 2) ? Math.min(curLv, hls.levels.length - 2) : curLv;
          seekLockFrags = 2;
          applyCap();
          recordTrace('Salto en frío a ' + Math.round(t) + 's (estabilizando calidad)', playItemLabel());
        }
        try { hls.stopLoad(); } catch (e) { /* hls cerrándose */ }
      }
    }
    try { video.currentTime = t; resumeTarget = t; } catch (e) { /* stream sin seek */ }
    if (!inBuf && hls) {
      try { hls.startLoad(t); } catch (e) { /* hls cerrándose */ }
    }
    if (!el.classList.contains('paused') && video.paused) safePlay();
  }

  // El techo de calidad se aplica a lo que falta por descargar; lo que ya está en el búfer no se toca.
  function applyCap() {
    let eff = governor.cap();
    if (seekLevelCap >= 0 && (eff < 0 || seekLevelCap < eff)) eff = seekLevelCap;
    if (errorLevelCap >= 0 && (eff < 0 || errorLevelCap < eff)) eff = errorLevelCap;
    if (hls && hls.autoLevelCapping !== eff) hls.autoLevelCapping = eff;
  }

  function applyQualityModeToHls(hlsInst) {
    if (!hlsInst) return;
    const dpr = window.devicePixelRatio || 1;
    governor.reset((state.settings && state.settings.qualityMode) || 'auto', hlsInst.levels, {
      width: Math.round(window.innerWidth * dpr),
      height: Math.round(window.innerHeight * dpr)
    });
    applyCap();
  }

  // Ancho de banda que aguantó esta TV: la próxima película arranca directo en la calidad correcta.
  function rememberBandwidth() {
    if (!hls || !attemptPlayed || fragsLoaded < 3) return;
    const bw = Math.round(hls.bandwidthEstimate || 0);
    if (bw > 0) save('net', { bw, at: Date.now() });
  }

  function knownBandwidth() {
    const net = load('net', null);
    return net && net.bw > 0 && Date.now() - net.at < 24 * 3600 * 1000 ? net.bw : 0;
  }

  function learn() {
    if (watchedSince && item) learnFrom(item, (Date.now() - watchedSince) / 1000);
    watchedSince = 0;
  }
  // Adelantar/retroceder acumulado: varias pulsaciones mueven la marca y se aplica al soltar.
  let seekStart = 0;
  let seekTarget = null;
  let seekPresses = 0;
  let seekTimer = null;

  function updateClock() {
    const c = formatClock(new Date());
    if (clock.textContent !== c) clock.textContent = c;
  }

  function hideSkipPill() {
    activeSkipKind = '';
    lastSkipRender = '';
    el.classList.remove('skip-on');
  }

  function updateSkipPill(prompt) {
    if (!prompt) {
      if (activeSkipKind) hideSkipPill();
      return;
    }
    if (activeSkipKind !== prompt.kind) skipShownAt = Date.now();
    activeSkipKind = prompt.kind;
    const key = prompt.kind + '|' + (prompt.kind === 'credits' ? nextLabel : '85');
    if (lastSkipRender !== key) {
      lastSkipRender = key;
      if (prompt.kind === 'intro') {
        skipTitle.textContent = '▶ Omitir intro';
        skipSub.textContent = '+85 s';
        skipHint.textContent = 'OK saltar  ·  Atrás ocultar';
      } else {
        skipTitle.textContent = '⏭ Siguiente episodio';
        skipSub.textContent = nextLabel || 'Continuar serie';
        skipHint.textContent = 'OK verlo ya  ·  Atrás ocultar';
      }
    }
    el.classList.add('skip-on');
  }

  function triggerSkipIntro() {
    if (mode !== 'movie' || el.classList.contains('error')) return;
    const d = duration();
    const t = video.currentTime || 0;
    const target = d > 30 ? Math.min(d - 20, t + 85) : t + 85;
    seekTo(Math.max(t, target));
    introDismissed = true;
    hideSkipPill();
    persist();
    app.toast('Intro omitido (+85 s)', 2200);
  }

  skipPill.addEventListener('click', e => {
    e.stopPropagation();
    if (!open || nextTimer || el.classList.contains('error')) return;
    if (activeSkipKind === 'intro') triggerSkipIntro();
    else if (activeSkipKind === 'credits') goNext();
  });

  osdEpBtn.addEventListener('click', e => {
    e.stopPropagation();
    if (!open || mode !== 'movie' || !item || item.type !== 'episode') return;
    openEpList();
  });

  // Al cambiar de estado (cargando → reproduciendo…) se conservan las capas abiertas y si es episodio.
  function setState(s) {
    const keep = ['osd-on', 'chlist-on', 'eplist-on', 'num-on', 'skip-on'].filter(c => el.classList.contains(c));
    if (mode === 'movie' && item && item.type === 'episode') keep.push('episode-on');
    el.className = 'player open ' + mode + ' ' + s + (keep.length ? ' ' + keep.join(' ') : '');
  }

  function showOsd(sticky) {
    if (mode === 'movie' && seekTarget == null && hasPlayed) updateTimeline(video.currentTime);
    if (mode === 'movie' && item && item.type === 'episode' && !introDismissed && (video.currentTime || 0) <= 210) {
      introShownSec = 0;
    }
    el.classList.add('osd-on');
    updateClock();
    clearTimeout(osdTimer);
    if (!sticky) osdTimer = setTimeout(() => { if (!video.paused || mode === 'live') el.classList.remove('osd-on'); }, OSD_HIDE);
  }

  function renderInfo() {
    const isMovie = mode === 'movie';
    const art = isMovie ? item.poster : item.logo;
    if (art) {
      if (logo.getAttribute('src') !== art) logo.removeAttribute('src');
      logo.src = art;
      logo.style.display = '';
    } else {
      logo.removeAttribute('src');
      logo.style.display = 'none';
    }
    title.textContent = (isFavorite(item.key) ? '★ ' : '') + item.name;
    const liveRes = liveResolutionLabel();
    const qMode = (state.settings && state.settings.qualityMode) || 'auto';
    const shortMode = qMode === 'saver' ? 'Ahorro' : (qMode === 'hd' ? 'Máx' : 'Auto');
    if (liveRes) {
      resBadge.textContent = liveRes + ' · ' + shortMode;
      resBadge.style.display = '';
    } else if (qMode !== 'auto') {
      resBadge.textContent = shortMode;
      resBadge.style.display = '';
    } else {
      resBadge.textContent = '';
      resBadge.style.display = 'none';
    }
    const np = !isMovie && nowNext(item);
    if (np) {
      sub.textContent = 'Ahora: ' + np.now.title + ' (hasta las ' + formatClock(new Date(np.now.stop)) + ')' + (np.next ? ' · Después: ' + np.next.title : '');
    } else if (isMovie && item.type === 'episode') {
      const epAudio = item.src === 'poseidon' ? formatAudioLabel(item._actualLang || item._preferredLang, false) : '';
      const rawQ = item._actualQuality || deriveQualityForLang(item.servers, item._actualLang || item._preferredLang, item.quality);
      const isCamItem = isCamQualityTag(rawQ);
      const qTxt = isCamItem ? 'CAM' : (!liveRes && rawQ ? String(rawQ).toUpperCase() : '');
      sub.textContent = [item.title, qTxt, formatDuration(item.runtime), epAudio].filter(Boolean).join(' · ');
    } else if (isMovie && item.src === 'poseidon') {
      const actualAudio = item._actualLang ? formatAudioLabel(item._actualLang, false) : '';
      const actualQ = item._actualQuality || deriveQualityForLang(item.servers, item._actualLang || item._preferredLang, item.quality);
      const isCamItem = isCamQualityTag(actualQ);
      const qOrig = item.quality ? String(item.quality).toUpperCase() : '';
      let insertedQ = false;
      const baseTags = itemTags(item).map(t => {
        const s = String(t);
        if (qOrig && s === qOrig) {
          insertedQ = true;
          if (isCamItem) return 'CAM';
          return !liveRes && actualQ ? String(actualQ).toUpperCase() : '';
        }
        return s;
      }).filter(s => {
        if (!s) return false;
        return !actualAudio || (s !== 'Latino' && s !== 'Castellano' && s !== 'Subtitulado (Inglés)' && s.indexOf('Latino ·') < 0 && s.indexOf('Castellano ·') < 0);
      });
      if (!insertedQ && (isCamItem || (!liveRes && actualQ))) {
        baseTags.push(isCamItem ? 'CAM' : String(actualQ).toUpperCase());
      }
      if (actualAudio) baseTags.push(actualAudio);
      sub.textContent = baseTags.join(' · ');
    } else {
      sub.textContent = itemTags(item).join(' · ');
    }
    liveBar.textContent = isMovie ? '' : '● EN VIVO · ' + (index + 1) + ' de ' + list.length;
    hints.textContent = !isMovie
      ? '▲ ▼ cambiar canal · ◀ lista de canales · Mantén OK: opciones · Atrás salir'
      : (item && item.type === 'episode'
        ? 'OK pausa · ◀ ▶ adelantar · ▼ episodios y temporadas · Mantén OK: opciones · Atrás salir'
        : 'OK pausa · ◀ ▶ retroceder / adelantar · Mantén OK: opciones · Atrás salir');
  }

  function clearTimers() {
    lastTickAt = 0;
    cancelPendingCut();
    cancelLoadingTimer();
    emptyWaitAt = 0;
    clearTimeout(netTimer);
    netTimer = null;
    clearTimeout(zapTimer);
    zapTimer = null;
    checkingNet = false;
    hold = null;
    stallWatch.end();
    setLoadInfo('');
    clearTimeout(seekTimer);
    seekTarget = null;
    seekDelta.textContent = '';
    el.classList.remove('seeking');
    clearTimeout(numTimer);
    numTimer = null;
    numBuf = '';
    el.classList.remove('num-on');
    hideSkipPill();
  }

  function teardown() {
    clearTimers();
    rememberBandwidth();
    loadingFrags = {};
    seekLockFrags = 0;
    seekLevelCap = -1;
    errorLevelCap = -1;
    lastLevelDropAt = 0;
    if (hls) { try { hls.destroy(); } catch (e) { /* ya destruido */ } hls = null; }
    quietPauseUntil = Date.now() + 400;
    try { video.pause(); } catch (e) { /* sin video */ }
    video.removeAttribute('src');
    while (video.firstChild) video.removeChild(video.firstChild);
    try { video.load(); } catch (e) { /* algunos TV fallan al recargar vacío */ }
  }

  function showTerminalError() {
    if (mode === 'live') recordPlayback(item.key, false);
    teardown();
    setState('error');
    const isEp = mode === 'movie' && item && item.type === 'episode';
    if (mode === 'movie' && hasPlayed) {
      errorBox.textContent = isEp
        ? 'La conexión o el servidor se detuvo mientras veías el episodio. Pulsa OK para continuar donde ibas.'
        : 'La conexión o el servidor se detuvo durante la reproducción. Pulsa OK para continuar donde ibas.';
    } else if (mode === 'movie' && item && item.src === 'poseidon') {
      const diag = inspectMediaStatus(item);
      if (diag.totalCount > 0 && diag.directCount === 0) {
        errorBox.textContent = (isEp ? 'No se pudo reproducir este episodio: ' : 'No se pudo reproducir esta película: ') + diag.reason;
      } else if (item._lastError) {
        errorBox.textContent = (isEp ? 'No se pudo reproducir este episodio: ' : 'No se pudo reproducir esta película: ') + item._lastError;
      } else {
        errorBox.textContent = isEp
          ? 'No se pudo reproducir este episodio: los servidores no respondieron o el enlace venció. Prueba otro episodio.'
          : 'No se pudo reproducir esta película: los servidores no respondieron o el enlace venció. Prueba otra película o intenta más tarde.';
      }
    } else {
      errorBox.textContent = mode === 'movie'
        ? (isEp
          ? 'No se pudo reproducir este episodio ahora. Prueba otro episodio o intenta más tarde.'
          : 'No se pudo reproducir esta película ahora. Prueba más tarde o elige otra.')
        : 'Este canal no está disponible ahora (la emisora lo cambió o lo limita por país). Usa ▲ ▼ para probar otro.';
    }
    hints.textContent = mode === 'movie'
      ? 'OK reintentar · Atrás salir'
      : 'OK reintentar · ▲ ▼ cambiar canal · Atrás salir';
    if (mode === 'movie' && errorBox.textContent) {
      recordTrace('✗ Error final en pantalla: ' + errorBox.textContent, playItemLabel());
    }
    if (app.reportDiagError) app.reportDiagError();
    showOsd(true);
  }

  function streamLabel(u) {
    if (!u || typeof u !== 'string') return 'desconocido';
    const m = u.match(/^https?:\/\/([^/:?#]+)/i);
    const h = m ? m[1].toLowerCase() : 'stream';
    if (h.indexOf('vimeos') >= 0 || (item && item._sourceProvider === 'cuevanas3')) {
      return 'CuevanaS3 (' + h + ')';
    }
    if (h.indexOf('ibra.lat') >= 0 || h.indexOf('nupload') >= 0 || (item && item._sourceProvider === 'repelisplus')) {
      return 'RepelisPlus (' + h + ')';
    }
    return h;
  }

  function isTokenProxyUrl(u) {
    if (!u) return false;
    return u.indexOf('ibra.lat') >= 0 || u.indexOf('nupload') >= 0 || u.indexOf('vimeos') >= 0 ||
      (!!item && (item._sourceProvider === 'repelisplus' || item._sourceProvider === 'cuevanas3'));
  }

  function syncHlsAudioTrack(hlsInst) {
    if (!hlsInst || !item || mode !== 'movie' || !Array.isArray(hlsInst.audioTracks) || hlsInst.audioTracks.length < 2) return;
    const rawLang = String(item._actualLang || item._preferredLang || 'latino').toLowerCase();
    const wantEn = rawLang === 'english' || rawLang === 'subtitulado';
    let targetIdx = -1;
    for (let i = 0; i < hlsInst.audioTracks.length; i++) {
      const tr = hlsInst.audioTracks[i] || {};
      const code = String(tr.lang || '').toLowerCase();
      const name = String(tr.name || '').toLowerCase();
      if (wantEn && (code.indexOf('en') === 0 || name.indexOf('english') >= 0 || name.indexOf('ingl') >= 0)) {
        targetIdx = i;
        break;
      }
      if (!wantEn && (code.indexOf('es') === 0 || name.indexOf('espa') >= 0 || name.indexOf('latino') >= 0 || name.indexOf('castell') >= 0)) {
        targetIdx = i;
        break;
      }
    }
    if (targetIdx >= 0 && hlsInst.audioTrack !== targetIdx) {
      hlsInst.audioTrack = targetIdx;
    }
  }

  function playItemLabel() {
    if (!item) return '';
    const base = item.seriesName || item.name || '';
    return item.season != null && item.number != null ? (base + ' T' + item.season + ':E' + item.number) : base;
  }

  function switchServer(manual) {
    if (mode !== 'movie' || !item || recovering) return;
    markResume();
    const curUrl = attempts[attempt] && attempts[attempt].url;
    if (curUrl && !isTokenProxyUrl(curUrl)) reportStreamStall(curUrl);
    let nextOther = -1;
    for (let i = attempt + 1; i < attempts.length; i++) {
      if (attempts[i].url !== curUrl) { nextOther = i; break; }
    }
    if (manual) {
      recoveryCount = 0;
      lastRecoveryRefreshAt = 0;
    }
    if (nextOther >= 0) {
      attempt = nextOther;
      recordTrace('Cambiando a siguiente servidor desde ' + streamLabel(curUrl), playItemLabel());
      app.toast('Probando servidor alternativo…');
      startAttempt();
      return;
    }
    attempt = attempts.length;
    fail();
  }

  // Deja apuntado desde dónde retomar: un par de segundos antes de la última posición buena, nunca más adelante.
  function markResume() {
    if (mode !== 'movie') return;
    startAt = attemptPlayed && resumeTarget > 3 ? resumeTarget - 2 : resumeTarget;
  }

  // Pide el enlace otra vez (los de Pluto vencen) y sigue en el mismo segundo. false = ya se intentó bastante.
  function renew() {
    if (Date.now() - lastRenewAt > 180000) renewals = 0;
    const same = item._urls || [];
    if (renewals >= (renewFn ? 2 : 1) || (!renewFn && !same.length)) return false;
    renewals++;
    lastRenewAt = Date.now();
    recovering = true;
    const my = ++token;
    teardown();
    setState('loading');
    (renewFn ? renewFn() : Promise.resolve(same)).then(urls => {
      if (my !== token || !open) return;
      recovering = false;
      item._urls = urls;
      attempts = buildAttempts(urls);
      attempt = 0;
      if (attempts.length) startAttempt(); else showTerminalError();
    }, () => {
      if (my !== token || !open) return;
      recovering = false;
      showTerminalError();
    });
    return true;
  }

  function stripUrlFromAttempts(deadUrl) {
    if (!deadUrl) return;
    attempts = attempts.filter((x, i) => i <= attempt || x.url !== deadUrl);
  }

  function hasAnotherHlsAttempt(curUrl) {
    for (let i = attempt + 1; i < attempts.length; i++) {
      if (attempts[i].engine === 'hls' && attempts[i].url !== curUrl) return true;
    }
    return false;
  }

  function fail() {
    if (recovering) return;
    // Se cayó a segundos del final: ya terminó (no volver a empezar por los créditos).
    if (mode === 'movie' && attemptPlayed && duration() > 120 && duration() - resumeTarget < 6) { onEnded(); return; }
    // Un respaldo de URL también debe retomar donde iba la película.
    markResume();
    if (attempt + 1 < attempts.length) { attempt++; startAttempt(); return; }
    if (attemptPlayed && lastRecoveryRefreshAt && Date.now() - lastRecoveryRefreshAt > 90000) {
      recoveryCount = 0;
    }
    if (mode === 'movie' && item && item.src === 'poseidon' && (item.slug || item.name) && recoveryCount < 2) {
      recoveryCount++;
      lastRecoveryRefreshAt = Date.now();
      recovering = true;
      const failedItem = item;
      const resumeAt = Math.max(resumeTarget || 0, startAt || 0, video.currentTime || 0);
      const my = ++token;
      teardown();
      setState('loading');
      app.toast('Buscando otro servidor para continuar…');
      recordTrace('Caída en ' + Math.round(resumeAt) + 's → buscando servidor nuevo', playItemLabel());
      refreshPoseidonUrls(failedItem, failedItem._preferredLang).then(urls => {
        if (!open || item !== failedItem || my !== token) return;
        recovering = false;
        if (app.notifyAudioFallback && failedItem._preferredLang) {
          app.notifyAudioFallback(failedItem, failedItem._preferredLang);
        }
        failedItem._urls = urls;
        startAt = resumeAt;
        attempts = buildAttempts(urls);
        attempt = 0;
        renderInfo();
        if (!attempts.length) { showTerminalError(); return; }
        startAttempt();
      }).catch(() => {
        if (!open || item !== failedItem || my !== token) return;
        recovering = false;
        showTerminalError();
      });
      return;
    }
    if (mode === 'movie' && item && item.src !== 'poseidon' && renew()) return;
    // Un canal que venía funcionando merece otra vuelta por sus direcciones antes de darlo por caído.
    if (mode === 'live' && hasPlayed && liveRounds < 1) { liveRounds++; attempt = 0; startAttempt(); return; }
    showTerminalError();
  }

  function safePlay() {
    if (el.classList.contains('paused')) return;
    try {
      const p = video.play();
      if (p && p.catch) p.catch(() => { /* AbortError al cambiar o cerrar video */ });
    } catch (e) {}
  }

  function startAttempt() {
    teardown();
    attemptPlayed = false;
    activeHeight = 0;
    mediaRecoveries = 0;
    netRetries = 0;
    resumeTries = 0;
    playTries = 0;
    flowCount = 0;
    fragsLoaded = 0;
    lastMoveT = -1;
    lastMoveAt = Date.now();
    stuckStep = 0;
    framePending = false;
    lastFrame = null;
    lastQuality = null;
    fragSkips = 0;
    consecutiveFragSkips = 0;
    lastSkippedSn = -1;
    skippedHoleEnd = -1;
    seekLockFrags = 0;
    seekLevelCap = -1;
    errorLevelCap = -1;
    lastLevelDropAt = 0;
    emptyWaitAt = 0;
    lastAppendHoleAt = 0;
    videoFreezeWatch.reset();
    stale = false;
    if (mode === 'movie') resumeTarget = startAt;
    expectSeek();
    const my = ++token;
    const a = attempts[attempt];
    setState('loading');
    // Cuánto esperar lo decide el vigilante mirando si llegan datos, no un reloj fijo.
    stallWatch.begin(Date.now(), dataSignal());

    if (mode === 'movie' && item._subtitles && item._subtitles.length) {
      // crossorigin solo con subtítulos: muchos streams en vivo no envían CORS y fallarían con él.
      video.setAttribute('crossorigin', 'anonymous');
      item._subtitles.forEach((s, i) => {
        video.appendChild(h('track', { kind: 'subtitles', src: s.url, label: s.label, srclang: s.label === 'English' ? 'en' : 'es', default: i === 0 ? true : null }));
      });
    } else {
      video.removeAttribute('crossorigin');
    }

    if (a.engine === 'native') {
      video.src = a.url;
      safePlay();
      return;
    }
    loadHls().then(Hls => {
      if (my !== token) return;
      if (!Hls.isSupported()) { fail(); return; }
      const hlsConfig = buildHlsConfig({
        mode,
        qualityMode: (state.settings && state.settings.qualityMode) || 'auto',
        isLiteTV,
        startAt: mode === 'movie' ? startAt : 0,
        bandwidth: knownBandwidth()
      });
      if (mode === 'movie' && Hls.DefaultConfig && Hls.DefaultConfig.loader) {
        let fmp4FixLogged = false;
        hlsConfig.fLoader = createFmp4FixLoader(Hls.DefaultConfig.loader, () => {
          if (!fmp4FixLogged) {
            fmp4FixLogged = true;
            recordTrace('✓ Timestamps fMP4 corregidos al vuelo (sin huecos)', playItemLabel());
          }
        });
      }
      hls = new Hls(hlsConfig);
      hls.on(Hls.Events.ERROR, (evt, data) => {
        if (my !== token) return;
        const code = data.response && data.response.code;
        if (mode === 'movie' && data.frag && code === 404 &&
          data.details === Hls.ErrorDetails.FRAG_LOAD_ERROR &&
          Array.isArray(hls.levels) && hls.levels.length > 1) {
          const curLv = (typeof data.frag.level === 'number' && data.frag.level >= 0)
            ? data.frag.level
            : (hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel);
          if (curLv > 0 && curLv < hls.levels.length && Date.now() - lastLevelDropAt > 1500) {
            lastLevelDropAt = Date.now();
            const lowerLv = curLv - 1;
            errorLevelCap = errorLevelCap >= 0 ? Math.min(errorLevelCap, lowerLv) : lowerLv;
            applyCap();
            hls.nextLoadLevel = lowerLv;
            const resumeFrom = isFinite(data.frag.start) ? data.frag.start : -1;
            hls.stopLoad();
            hls.startLoad(resumeFrom);
            recordTrace('↻ Segmento 404 en nivel ' + curLv + ' → bajando a nivel ' + lowerLv, playItemLabel());
            safePlay();
            return;
          }
        }
        if (!data.fatal) {
          if (data.details === Hls.ErrorDetails.BUFFER_SEEK_OVER_HOLE) {
            jumpGuard.allow(Date.now(), 4000);
          } else if (data.details === Hls.ErrorDetails.BUFFER_APPEND_NO_PROGRESS || data.details === 'bufferAppendNoProgress') {
            lastAppendHoleAt = Date.now();
          }
          return;
        }
        if (mode === 'movie' && data.frag &&
          (data.details === Hls.ErrorDetails.FRAG_LOAD_ERROR || data.details === Hls.ErrorDetails.FRAG_LOAD_TIMEOUT || data.details === Hls.ErrorDetails.FRAG_PARSING_ERROR) &&
          ((code === 404 && attemptPlayed) || !code || data.details === Hls.ErrorDetails.FRAG_PARSING_ERROR) &&
          (!hasAnotherHlsAttempt(a.url) || attemptPlayed) &&
          consecutiveFragSkips < 3 && fragSkips < 12 && data.frag.sn !== lastSkippedSn) {
          const target = skipTargetForFrag(data.frag, duration());
          if (target > 0) {
            fragSkips++;
            consecutiveFragSkips++;
            lastSkippedSn = data.frag.sn;
            recordTrace('↻ Hueco 404 en seg #' + data.frag.sn + ' → saltando a ' + Math.round(target) + 's', playItemLabel());
            if (attemptPlayed && isFinite(data.frag.start) && data.frag.start > (video.currentTime || 0) + 3) {
              skippedHoleEnd = Math.max(skippedHoleEnd, target);
              hls.stopLoad();
              hls.startLoad(target);
              safePlay();
            } else {
              expectSeek();
              lastSeekTarget = target;
              if (!attemptPlayed) {
                startAt = resumeTarget = target;
                hls.config.startPosition = target;
              }
              hls.stopLoad();
              hls.startLoad(target);
              try { video.currentTime = target; } catch (e) { /* stream aún no permite seek */ }
              safePlay();
            }
            return;
          }
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          // Un códec que esta TV no soporta no se arregla reintentando.
          const isCodecErr = /codec/i.test(data.details || '');
          if (isCodecErr || !recoverMedia(data)) {
            if (!isCodecErr) {
              reportStreamStall(a.url);
              stripUrlFromAttempts(a.url);
            }
            fail();
          }
          return;
        }
        // 403, 404 y 410: el enlace venció o ya no existe, insistir no sirve. Lo demás casi siempre es la red.
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && code !== 403 && code !== 404 && code !== 410) {
          if (attemptPlayed && netRetries < 4) {
            netRetries++;
            clearTimeout(netTimer);
            netTimer = setTimeout(() => {
              netTimer = null;
              if (my === token && hls) hls.startLoad(-1, true);
            }, 1000 * netRetries);
          } else sourceDead(true);
          return;
        }
        const isToken403 = code === 403 && a && a.url && isTokenProxyUrl(a.url);
        recordTrace('Error HLS ' + (code || data.details || data.type || 'red') + ' en ' + streamLabel(a.url) + (isToken403 ? ' (renovando token)' : ''), playItemLabel());
        if (!isToken403) reportStreamStall(a.url);
        stripUrlFromAttempts(a.url);
        fail();
      });
      hls.loadSource(a.url);
      hls.attachMedia(video);
      safePlay();
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (my !== token) return;
        flowCount++;
        applyQualityModeToHls(hls);
        syncHlsAudioTrack(hls);
        safePlay();
      });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
        if (my !== token) return;
        syncHlsAudioTrack(hls);
      });
      hls.on(Hls.Events.LEVEL_LOADED, (evt, data) => {
        if (my !== token || attemptPlayed) return;
        flowCount++;
        // Lo guardado pasa del final (otra versión más corta): empezar desde el principio en vez de quedarse cargando.
        const d = data.details;
        if (mode === 'movie' && startAt > 0 && d && !d.live && d.totalduration > 0 && startAt > d.totalduration - 10) {
          startAt = resumeTarget = 0;
          hls.config.startPosition = -1;
          hls.stopLoad();
          hls.startLoad(0);
        }
      });
      hls.on(Hls.Events.FRAG_LOADING, (evt, data) => {
        if (my === token && data.frag) loadingFrags[data.frag.type] = data.frag;
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, (evt, data) => {
        if (my !== token || !hls) return;
        const lv = hls.levels && hls.levels[data.level];
        const h = lv && lv.height ? lv.height : 0;
        if (h > 0 && h !== activeHeight) {
          activeHeight = h;
          renderInfo();
        }
      });
      hls.on(Hls.Events.FRAG_LOADED, () => {
        if (my !== token) return;
        flowCount++;
        fragsLoaded++;
        consecutiveFragSkips = 0;
        netRetries = 0;
        if (seekLockFrags > 0) {
          seekLockFrags--;
          if (seekLockFrags === 0 && seekLevelCap >= 0) {
            seekLevelCap = -1;
            applyCap();
          }
        }
      });
    }, () => fail());
  }

  // El video se trabó por dentro: se reinicia el decodificador en el mismo segundo. false = ya se intentó bastante.
  function recoverMedia(data) {
    if (!hls) return false;
    const now = Date.now();
    // El navegador y hls.js avisan los dos del mismo tropiezo: con uno basta.
    if (now - lastRecoveryAt < 1500) return true;
    if (now - lastRecoveryAt > 60000) mediaRecoveries = 0;
    if (mediaRecoveries >= (attemptPlayed ? 3 : 1)) return false;
    mediaRecoveries++;
    lastRecoveryAt = now;
    // Cambiar el códec de audio solo si el problema ES el audio: hacerlo por un tropiezo de la imagen desfasaba la voz.
    if (mediaRecoveries === 2 && data && data.sourceBufferName === 'audio') { try { hls.swapAudioCodec(); } catch (e) { /* sin códec alterno */ } }
    reattach();
    return true;
  }

  // Reinicia el decodificador sin cambiar de segundo. Hay que decirle a hls.js dónde iba: por su cuenta retomaría en el
  // punto en que se abrió la película. Al reiniciarse el video queda en pausa, por eso se arranca.
  function reattach() {
    const at = mode === 'movie' ? (resumeTarget || video.currentTime || 0) : 0;
    videoFreezeWatch.pause();
    expectSeek();
    quietPauseUntil = Date.now() + 400;
    hls.recoverMediaError();
    hls.startLoad(at > 0 ? at : -1);
    safePlay();
  }

  // Pone en hora la imagen y la voz sin perder el punto. Pedido dos veces seguidas (o detectado automático), reinicia el decodificador.
  function resync(manual) {
    if (!hasPlayed || el.classList.contains('error')) return;
    const now = Date.now();
    const again = manual && now - lastResyncAt < 45000;
    lastResyncAt = now;
    if (manual && mode === 'live') {
      // En vivo lo más rápido y seguro es volver a entrar al canal.
      startAttempt();
    } else if ((again || !manual) && hls) {
      reattach();
    } else if (again) {
      markResume();
      startAttempt();
    } else seekTo(Math.max(0, (video.currentTime || 0) - (manual ? 0.3 : 0)));
    if (manual) app.toast(again || mode === 'live' ? 'Reiniciando el video para sincronizar la voz…' : 'Voz e imagen sincronizadas · si sigue igual, repítelo', 3200);
    else recordError('La voz iba desfasada: se reinició el decodificador', 'reproductor');
  }

  function showPaused() {
    pausedAt = Date.now();
    cancelLoadingTimer();
    emptyWaitAt = 0;
    videoFreezeWatch.pause();
    persist();
    if (app.onPlayerPaused) app.onPlayerPaused();
    el.classList.remove('loading');
    setLoadInfo('');
    stateIcon.innerHTML = '';
    stateIcon.appendChild(icon('pause'));
    el.classList.add('paused');
    showOsd(true);
  }

  function maybeAutoSwitchSlowServer(cuts, now) {
    if (mode !== 'movie' || !item || item.src !== 'poseidon') return;
    const canLowerQuality = !!(hls && Array.isArray(hls.levels) && hls.levels.length >= 2 && hls.currentLevel > 0);
    const curUrl = attempts[attempt] && attempts[attempt].url;
    const hasPreResolvedAlt = attempts.some((x, i) => i > attempt && x.url !== curUrl);
    if (!canLowerQuality && now - lastAutoSwitchAt > 90000 && !checkingNet && ((cuts >= 2 && hasPreResolvedAlt) || (cuts >= 3 && recoveryCount < 2))) {
      const my = token;
      isOnline(3000).then(ok => {
        if (!ok || my !== token || !open || recovering || el.classList.contains('error')) return;
        lastAutoSwitchAt = Date.now();
        recordTrace(cuts + ' cortes seguidos → cambiando a servidor más rápido', playItemLabel());
        app.toast('Servidor lento: cambiando a uno más rápido…', 3200);
        switchServer(false);
      });
    }
  }

  // Un corte de verdad (se acabó lo descargado). Se acumula video antes de seguir: mejor una espera que diez tirones.
  function onCut(now) {
    emptyWaitAt = 0;
    cancelLoadingTimer();
    el.classList.add('loading');
    videoFreezeWatch.pause();
    const cuts = cutCounter.add(now);
    if (hls && governor.onCut(hls.currentLevel, now)) {
      applyCap();
      if (now - lastNetToastAt > 120000) {
        lastNetToastAt = now;
        app.toast('Ajustando calidad para evitar cortes', 3200);
      }
    }
    maybeAutoSwitchSlowServer(cuts, now);
    if (!hls || holeAhead()) return;
    hold = {
      at: now,
      cuts,
      goal: rebufferGoal(cuts, {
        live: mode === 'live',
        maxBuffer: hls.config.maxBufferLength,
        remaining: mode === 'movie' ? duration() - (video.currentTime || 0) : 0,
        segDuration: hlsTargetDuration()
      })
    };
    try { video.pause(); } catch (e) { /* sin video */ }
    paintLoad(0);
  }

  function releaseHold() {
    cancelPendingCut();
    cancelLoadingTimer();
    emptyWaitAt = 0;
    hold = null;
    stallWatch.end();
    setLoadInfo('');
    lastMoveAt = Date.now();
    safePlay();
  }

  // Vuelve a pedir el trozo que se quedó colgado, sin tocar lo descargado ni la posición.
  function kick() {
    if (!hls) return;
    try { hls.stopLoad(); hls.startLoad(-1, true); } catch (e) { /* hls cerrándose */ }
  }

  // No llega nada: ¿se cayó el servidor o el internet de la casa? Son dos remedios distintos.
  function sourceDead(force) {
    if (checkingNet) return;
    checkingNet = true;
    const my = token;
    const before = dataSignal();
    isOnline(6000).then(ok => {
      if (my !== token) return;
      checkingNet = false;
      if (!open || el.classList.contains('error')) return;
      if (!ok) {
        if (mode === 'movie') recordTrace('✗ Sin internet en casa → esperando reconexión', playItemLabel());
        waitForNetwork();
        return;
      }
      // Mientras se preguntaba volvió a llegar video: no hacía falta nada (salvo error fatal o goteo prolongado).
      if (!force && attemptPlayed && dataSignal() !== before) return;
      const url = attempts[attempt] && attempts[attempt].url;
      if (mode === 'movie' && attemptPlayed) {
        const hasOtherSrv = attempts.some((x, i) => i > attempt && x.url !== url);
        if (!hasOtherSrv && softStallRetry < 1) {
          softStallRetry++;
          markResume();
          recordTrace('↻ Bache lento en ' + streamLabel(url) + ': reconectando en ' + Math.round(startAt) + 's', playItemLabel());
          app.toast('Conexión lenta: reconectando donde ibas…', 3200);
          startAttempt();
          return;
        }
      }
      if (mode === 'movie') {
        recordTrace('✗ Servidor sin datos (internet OK) → cambiando desde ' + streamLabel(url), playItemLabel());
      }
      if (url) {
        if (!isTokenProxyUrl(url)) reportStreamStall(url);
        stripUrlFromAttempts(url);
      }
      fail();
    });
  }

  function waitForNetwork() {
    const my = token;
    const since = Date.now();
    el.classList.add('loading');
    (function poll() {
      setLoadInfo('Sin conexión a internet · se reanuda sola cuando vuelva');
      netTimer = setTimeout(() => {
        isOnline(5000).then(ok => {
          if (my !== token || !open) return;
          if (!ok && Date.now() - since < 10 * 60000) { poll(); return; }
          netTimer = null;
          setLoadInfo('');
          if (!ok) { fail(); return; }
          if (hls && attemptPlayed) {
            stallWatch.end();
            lastMoveAt = Date.now();
            hls.startLoad(-1, true);
          } else {
            markResume();
            startAttempt();
          }
        });
      }, 3000);
    })();
  }

  function paintLoad(ms) {
    if (hold) {
      const pct = Math.max(1, Math.min(99, Math.round(100 * bufferedAhead() / hold.goal)));
      setLoadInfo('Cargando… ' + pct + ' %' + (hold.cuts > 1 ? '  ·  servidor lento' : ''));
    } else if (ms > 12000) setLoadInfo('El servidor tarda en responder, sigue cargando…');
    else setLoadInfo(ms > 5000 ? 'Cargando…' : '');
  }

  // Cuadros perdidos: si esta TV no da abasto con la resolución, se baja el techo para lo que falta por descargar.
  function watchFrames() {
    if (++frameChecks % 10 || !hls || !video.getVideoPlaybackQuality) return;
    const q = video.getVideoPlaybackQuality();
    const before = lastQuality;
    lastQuality = { d: q.droppedVideoFrames, n: q.totalVideoFrames };
    if (before && governor.onFrames(q.droppedVideoFrames - before.d, q.totalVideoFrames - before.n, hls.currentLevel)) applyCap();
  }

  // Mide el desfase entre la imagen y la voz (solo donde el navegador informa la hora de cada cuadro).
  function watchSync() {
    if (framePending || frameChecks % 2 || !video.requestVideoFrameCallback) return;
    framePending = true;
    const my = token;
    video.requestVideoFrameCallback((when, meta) => {
      if (my !== token) return;
      framePending = false;
      if (video.paused || video.seeking || !attemptPlayed || hold) { lastFrame = null; return; }
      const at = Date.now();
      const fps = lastFrame && at > lastFrame.at ? (meta.presentedFrames - lastFrame.n) * 1000 / (at - lastFrame.at) : 0;
      lastFrame = { n: meta.presentedFrames, at };
      if (syncWatch.push((video.currentTime || 0) - meta.mediaTime, fps, at)) resync(false);
    });
  }

  // Corre dos veces por segundo mientras el reproductor está abierto.
  function supervise() {
    if (!open || recovering || checkingNet || netTimer || el.classList.contains('error')) return;
    const now = Date.now();
    const t = video.currentTime || 0;
    if (el.classList.contains('paused')) {
      stallWatch.end();
      lastMoveAt = now;
      lastTickAt = 0;
      return;
    }
    if (Math.abs(t - lastMoveT) > 0.05) {
      lastMoveT = t;
      lastMoveAt = now;
      stuckStep = 0;
      if (attemptPlayed && !hold && !video.seeking && !video.paused) {
        stallWatch.end();
        setLoadInfo('');
        el.classList.remove('loading');
      }
    }
    // El video está listo pero no arrancó (el navegador a veces rechaza el primer play).
    if (!attemptPlayed && video.paused && video.readyState >= 3) {
      if (playTries++ < 3) safePlay(); else showPaused();
      return;
    }
    const ahead = bufferedAhead();
    const still = now - lastMoveAt;
    const running = attemptPlayed && !hold && !video.paused && !video.seeking;
    if (running && softStallRetry > 0 && now - lastSeekAt > 30000 && ahead > 6 && still < 1000) softStallRetry = 0;

    // Colchón listo (o ya no llega más): seguir viendo.
    if (hold && (ahead >= hold.goal || (ahead > 1 && now - hold.at > 40000) || (ahead < 0.5 && holeAhead()))) { releaseHold(); return; }

    // Si al caer en el nuevo punto (o tras saltar un segmento 404 por delante) queda un hueco delante, cruzar directo al trozo sano.
    if (skippedHoleEnd > 0 && t >= skippedHoleEnd - 0.5) skippedHoleEnd = -1;
    const hasSkippedHole = skippedHoleEnd > t + 0.5;
    const recentAppendHole = lastAppendHoleAt > 0 && now - lastAppendHoleAt < 60000;
    const holeWaitMs = hasSkippedHole ? 900 : (recentAppendHole ? 800 : 950);
    const maxGap = hasSkippedHole
      ? Math.min(35, Math.max(2.0, skippedHoleEnd - t + 4))
      : ((recentAppendHole || still > 1400) ? 4.5 : 2.0);
    if (running && hls && ahead < 0.2 && still > holeWaitMs && now - lastSeekAt > 1200 && stuckStep === 0) {
      const jumpTo = findBufferGapTarget(bufferedRanges(), t, maxGap);
      if (jumpTo != null && jumpTo > t + 0.02) {
        stuckStep = 1;
        if (hasSkippedHole && jumpTo >= skippedHoleEnd - 1) skippedHoleEnd = -1;
        el.classList.add('loading');
        seekTo(jumpTo, { keepStuck: true });
        return;
      }
    }

    // Hay video descargado y aun así la imagen no avanza: se trabó el decodificador del televisor.
    if (running && still > 4000 && now - lastSeekAt > 2500 && (hls ? ahead > 1.5 : mode === 'movie' && video.readyState >= 3)) {
      if (stuckStep === 0) {
        const nudge = findBufferGapTarget(bufferedRanges(), t);
        stuckStep = 1;
        el.classList.add('loading');
        seekTo(nudge != null ? nudge : t, { keepStuck: true });
      } else if (still > 9000) {
        stuckStep = 0;
        lastMoveAt = now;
        if (!recoverMedia()) fail();
      }
      return;
    }

    // Audio andando pero imagen congelada (fallo típico tras salto en MediaCodec): reiniciar decodificador en vivo.
    if (running && hls && now - lastSeekAt > 1200) {
      if (videoFreezeWatch.push(t, decodedFrameCount(), now)) {
        recordError('Imagen congelada con audio andando: se reinició el decodificador', 'reproductor');
        recordTrace('Congelación audio/imagen: reiniciando decodificador', playItemLabel());
        reattach();
        return;
      }
    }

    // Detenido y sin nada descargado (hay TVs que no avisan el corte), o un adelanto que no termina de cargar.
    if (attemptPlayed && !hold && still > 3000 && !stallWatch.isActive() &&
      (video.seeking || (running && ahead < 0.5 && (hls || video.readyState < 3)))) {
      el.classList.add('loading');
      stallWatch.begin(now, dataSignal());
    }

    if (!attemptPlayed || hold || stallWatch.isActive()) {
      stallWatch.begin(now, dataSignal());
      const curAttemptUrl = attempts[attempt] && attempts[attempt].url;
      const hasOtherServer = attempts.some((x, i) => i > attempt && x.url !== curAttemptUrl);
      const hasBackupProvider = mode === 'movie' && !!item && item.src === 'poseidon' && !item.repelisOnly &&
        recoveryCount < 2 &&
        item._sourceProvider !== 'repelisplus' && item._sourceProvider !== 'cuevanas3' &&
        (canUseRepelisPlus() || canUseCuevanaS3());
      const verdict = stallWatch.check(now, {
        bytes: dataSignal(),
        live: mode === 'live',
        starting: !attemptPlayed,
        resuming: !attemptPlayed && startAt > 30,
        seeking: !!(video.seeking || (now - lastSeekAt < 15000)),
        canFailover: hasOtherServer || hasBackupProvider
      });
      if (verdict === 'dead') {
        if (hold && ahead > 1) releaseHold(); else sourceDead(!attemptPlayed || stallWatch.elapsed(now) >= 58000);
        return;
      }
      if (verdict === 'kick') kick();
      paintLoad(stallWatch.elapsed(now));
      return;
    }

    if (!running || seekTarget != null) return;
    const dtSec = lastTickAt > 0 ? Math.min(3, (now - lastTickAt) / 1000) : 0;
    lastTickAt = now;
    if (hls && governor.onTick(dtSec, { bufferAheadSec: ahead, enough: mode === 'live' ? 6 : 14, bandwidthEstimate: hls.bandwidthEstimate || 0 })) applyCap();
    watchFrames();
    watchSync();
  }

  video.addEventListener('playing', () => {
    // El aviso llegó tarde: ya se estaba acumulando video para seguir.
    if (hold && video.paused) return;
    if (!attemptPlayed && mode === 'movie' && attempts[attempt]) {
      recordTrace('Reproduciendo con ' + streamLabel(attempts[attempt].url) + (item && item._actualLang ? ' [' + item._actualLang + ']' : ''), playItemLabel());
    }
    hasPlayed = true;
    attemptPlayed = true;
    // El punto para retomar ya se usó: que hls.js no vuelva a él si tiene que reiniciarse.
    if (hls) hls.config.startPosition = -1;
    if (hls && startAt > 0 && Math.abs((video.currentTime || 0) - startAt) <= 15) startAt = 0;
    if (!watchedSince) watchedSince = Date.now();
    cancelPendingCut();
    cancelLoadingTimer();
    recordShortEmptyStall(Date.now());
    hold = null;
    stallWatch.end();
    setLoadInfo('');
    lastTickAt = lastMoveAt = Date.now();
    lastMoveT = video.currentTime || 0;
    hiddenAt = 0;
    setState('playing');
    if (mode === 'live' && !liveCounted) {
      liveCounted = true;
      pushRecent(item);
      recordPlayback(item.key, true);
    }
  });
  video.addEventListener('seeked', () => {
    if (!open || el.classList.contains('error')) return;
    const now = Date.now();
    cancelPendingCut();
    videoFreezeWatch.pause();
    lastSeekAt = now;
    lastMoveAt = now;
    lastMoveT = video.currentTime || 0;
    lastFrame = null;
    jumpGuard.allow(now, 4500);
    if (!el.classList.contains('paused') && !hold && video.paused) safePlay();
  });
  video.addEventListener('waiting', () => {
    if (!open || el.classList.contains('error')) return;
    if (!attemptPlayed || hold || video.seeking || seekTarget != null) {
      el.classList.add('loading');
      return;
    }
    if (recovering || video.paused) return;
    showLoadingSoon(400);
    const now = Date.now();
    const ahead = bufferedAhead();
    const seekGrace = fragsLoaded < 4 ? 10000 : 6000;
    // Con búfer suficiente por delante es un micro-tropiezo del decodificador, no un corte real.
    if (ahead > 1) return;
    stallWatch.begin(now, dataSignal());
    // Justo después de adelantar o retomar siempre carga un momento: eso no es un corte.
    if (now - lastSeekAt < seekGrace) return;
    if (ahead < 0.8 && !emptyWaitAt) emptyWaitAt = now;
    // Pequeños tropiezos entre segmentos (< 0.9 s) se resuelven solos sin pausar ni reiniciar búfer.
    if (!cutTimer) {
      const my = token;
      cutTimer = setTimeout(() => {
        cutTimer = null;
        const tNow = Date.now();
        if (my !== token || !open || !attemptPlayed || hold || recovering || video.paused || video.seeking || seekTarget != null) return;
        const cutGrace = fragsLoaded < 4 ? 10000 : 6000;
        if (tNow - lastSeekAt < cutGrace || bufferedAhead() > 1) return;
        onCut(tNow);
        stallWatch.begin(tNow, dataSignal());
      }, 900);
    }
  });
  video.addEventListener('pause', () => {
    lastTickAt = 0;
    // Pausas que hace la propia app (acumular video, cambiar de servidor): no son del usuario.
    if (!open || hold || recovering || video.ended || Date.now() < quietPauseUntil) return;
    if (el.classList.contains('error') || el.classList.contains('paused')) return;
    showPaused();
  });
  video.addEventListener('play', () => el.classList.remove('paused'));
  video.addEventListener('progress', () => { flowCount++; });
  video.addEventListener('error', () => {
    if (!open || recovering || checkingNet || !video.getAttribute('src')) return;
    if (mode === 'movie') {
      const codeTxt = video.error ? video.error.code : '?';
      recordTrace('✗ Error video nativo (código ' + codeTxt + ') en ' + streamLabel(attempts[attempt] && attempts[attempt].url), playItemLabel());
    }
    // Código 2 = se cortó la red a mitad de un archivo: primero ver si es el internet de la casa.
    if (!hls && attemptPlayed && video.error && video.error.code === 2) { sourceDead(); return; }
    if (hls && attemptPlayed && recoverMedia()) return;
    fail();
  });

  // Retomar donde quedó: solo al arrancar. Antes se repetía al terminar CADA carga, y si el usuario había adelantado o la
  // TV no caía exacto en el segundo, la película se iba sola para adelante o para atrás.
  function applyResume() {
    if (mode !== 'movie' || !(startAt > 0)) return;
    if (Math.abs((video.currentTime || 0) - startAt) <= 5 || resumeTries >= 3) { startAt = 0; return; }
    if (!(startAt < video.duration - 10)) { startAt = 0; return; }
    resumeTries++;
    expectSeek();
    try { video.currentTime = startAt; } catch (e) { /* la TV aún no permite seek */ }
  }

  video.addEventListener('loadedmetadata', () => {
    if (!hls) applyResume();
    if (!activeHeight && video.videoHeight > 0) activeHeight = video.videoHeight;
    if (video.textTracks) for (let i = 0; i < video.textTracks.length; i++) video.textTracks[i].mode = subtitlesOn && i === 0 ? 'showing' : 'hidden';
    renderInfo();
  });
  video.addEventListener('canplay', applyResume);

  video.addEventListener('timeupdate', () => {
    const now = Date.now();
    const t = video.currentTime || 0;
    if (mode !== 'movie') return;
    if (!attemptPlayed || hold) jumpGuard.allow(now, 3000);
    else if (hls && !video.seeking) {
      const back = jumpGuard.onTime(t, now, video.playbackRate);
      if (back != null && Math.abs(t - lastSeekTarget) > 10) {
        recordError('El video saltó solo de ' + formatTime(back) + ' a ' + formatTime(t) + ': se devolvió', 'reproductor');
        seekTo(back);
        return;
      }
    }
    if (attemptPlayed && !startAt && !video.seeking && t > 0) {
      if (Math.abs(t - lastMoveT) > 0.15) {
        cancelPendingCut();
        if (!hold && !video.paused) {
          cancelLoadingTimer();
          el.classList.remove('loading');
          recordShortEmptyStall(now);
        }
      }
      resumeTarget = t;
    }
    if (el.classList.contains('osd-on') || el.classList.contains('paused')) {
      updateClock();
      if (seekTarget == null) updateTimeline(t);
    }
    const d = duration();
    if (nextPreloadFn && !nextPreloaded && d > 120 && d - t <= 105) {
      nextPreloaded = true;
      try { nextPreloadFn(); } catch (e) { /* se pedirá al empezar el siguiente */ }
    }
    if (hasPlayed && !video.paused && !video.seeking && seekTarget == null && !nextTimer) {
      const dtPrompt = lastPromptTickAt > 0 ? Math.min(2, (now - lastPromptTickAt) / 1000) : 0;
      lastPromptTickAt = now;
      if (activeSkipKind === 'intro' && dtPrompt > 0) introShownSec += dtPrompt;
      updateSkipPill(computeSkipPrompt({
        mode,
        isEpisode: !!(item && item.type === 'episode'),
        currentTime: t,
        duration: d,
        introDismissed,
        introShownSec,
        hasNext: !!nextFn,
        nextDismissed
      }));
    } else {
      lastPromptTickAt = 0;
    }
    if (now - lastSave > SAVE_EVERY) persist(true);
  });
  // nextFn/nextLabel: lo que sigue al terminar (episodios). Cuenta regresiva de 10 s, OK para adelantarla.
  let nextFn = null;
  let nextLabel = '';
  let nextPreloadFn = null;
  let nextPreloaded = false;
  let nextTimer = null;
  let nextLeft = 0;

  function cancelNext() {
    clearInterval(nextTimer);
    nextTimer = null;
    el.classList.remove('next-on');
  }

  function goNext() {
    const fn = nextFn;
    const finishCb = markFinishedFn;
    markFinishedFn = null;
    hideSkipPill();
    cancelNext();
    persist();
    if (finishCb) { try { finishCb(); } catch (e) {} }
    learn();
    if (fn) fn();
  }

  function showNext() {
    hideSkipPill();
    nextLeft = 10;
    nextTitle.textContent = nextLabel;
    nextCount.textContent = 'Empieza en ' + nextLeft + ' s';
    el.classList.add('next-on');
    nextTimer = setInterval(() => {
      nextLeft--;
      nextCount.textContent = 'Empieza en ' + nextLeft + ' s';
      if (nextLeft <= 0) goNext();
    }, 1000);
  }

  function onEnded() {
    if (!open) return;
    // Un canal en vivo no termina: la emisora cerró esa transmisión, hay que volver a entrar.
    if (mode !== 'movie') { fail(); return; }
    const finishCb = markFinishedFn;
    markFinishedFn = null;
    if (finishCb) { try { finishCb(); } catch (e) { /* no impide seguir */ } }
    persist();
    if (nextFn) { if (!nextTimer) showNext(); } else close();
  }
  video.addEventListener('ended', onEnded);

  function duration() {
    const d = video.duration;
    return isFinite(d) && d > 0 ? d : (item && item.runtime) || 0;
  }

  function updateTimeline(t) {
    const d = duration();
    const pct = d ? Math.min(100, 100 * t / d) : 0;
    const bufPct = d ? Math.min(100, 100 * (t + bufferedAhead()) / d) : 0;
    bufFill.style.width = bufPct + '%';
    fill.style.width = pct + '%';
    knob.style.left = pct + '%';
    tCur.textContent = formatTime(t);
    tDur.textContent = '-' + formatTime(Math.max(0, d - t));
  }

  // Guarda la posición para "Continuar viendo" (también se llama al pausar, salir o apagar la TV).
  // quick: durante la reproducción solo se anota el segundo; la ficha completa, una vez por minuto y al pausar o salir.
  function persist(quick) {
    if (mode !== 'movie' || !item || !hasPlayed) return;
    if (quick === true && el.classList.contains('error')) return;
    const pos = video.currentTime > 0 ? video.currentTime : (quick ? 0 : (resumeTarget || 0));
    if (!(pos > 0)) return;
    lastSave = Date.now();
    if (quick === true && lastSave - lastFullSave < 60000) { saveHeartbeat(item, pos, duration()); return; }
    lastFullSave = lastSave;
    saveProgress(item, pos, duration());
  }

  function formatSeekDelta(sec) {
    const sign = sec >= 0 ? '+' : '-';
    const abs = Math.abs(Math.round(sec));
    if (abs < 60) return sign + abs + ' s';
    const mins = Math.floor(abs / 60);
    const secs = abs % 60;
    return sign + mins + ' min' + (secs ? ' ' + secs + ' s' : '');
  }

  function commitSeek() {
    if (seekTarget == null) return false;
    clearTimeout(seekTimer);
    seekTimer = null;
    const target = seekTarget;
    seekTarget = null;
    seekDelta.textContent = '';
    el.classList.remove('seeking');
    // Al adelantar o retroceder, continuar de inmediato sin obligar al usuario a pulsar OK.
    el.classList.remove('paused');
    seekTo(target);
    persist();
    return true;
  }

  function seekBy(dir, step) {
    if (mode !== 'movie' || el.classList.contains('error') || !hasPlayed) return;
    // Sin duración conocida no se puede calcular a dónde ir (antes mandaba la película al principio).
    if (!(duration() > 10)) { showOsd(); return; }
    if (seekTarget == null) { seekStart = video.currentTime || 0; seekTarget = seekStart; seekPresses = 0; }
    seekPresses++;
    const s = step || (seekPresses > 8 ? 60 : seekPresses > 3 ? 30 : 10);
    seekTarget = Math.max(0, Math.min(duration() - 2, seekTarget + dir * s));
    seekDelta.textContent = formatSeekDelta(seekTarget - seekStart);
    updateTimeline(seekTarget);
    el.classList.add('seeking');
    showOsd();
    clearTimeout(seekTimer);
    seekTimer = setTimeout(commitSeek, 650);
  }

  setInterval(() => {
    if (open && (el.classList.contains('osd-on') || el.classList.contains('paused'))) updateClock();
  }, 30000);

  function togglePause() {
    if (mode !== 'movie') {
      // Un canal que quedó parado (la TV volvió de reposo): OK lo pone al aire otra vez.
      if (video.paused && !hold) {
        el.classList.remove('paused');
        if (attemptPlayed) startAttempt(); else safePlay();
      }
      showOsd();
      return;
    }
    if (el.classList.contains('paused')) {
      el.classList.remove('paused');
      // Tras mucho rato parado el enlace suele estar vencido: se pide de nuevo en vez de fallar a los dos minutos.
      if (stale || Date.now() - pausedAt > STALE_AFTER) {
        stale = false;
        if (renewFn) {
          markResume();
          if (renew()) return;
        }
      }
      if (hls && !hls.loadingEnabled) hls.startLoad(-1, true);
      safePlay();
      showOsd();
    } else {
      hold = null;
      try { video.pause(); } catch (e) { /* sin video */ }
      showPaused();
    }
  }

  function toggleSubtitles() {
    const tracks = video.textTracks;
    if (!tracks || !tracks.length) return;
    subtitlesOn = !subtitlesOn;
    for (let i = 0; i < tracks.length; i++) tracks[i].mode = subtitlesOn && i === 0 ? 'showing' : 'hidden';
    app.toast(subtitlesOn ? 'Subtítulos activados' : 'Subtítulos desactivados');
  }

  let prevIndex = -1;

  // Ir directo a un canal de la lista (lista de canales, número, canal anterior).
  function tune(i) {
    if (!open || mode !== 'live' || i < 0 || i >= list.length || i === index) return;
    learn();
    prevIndex = index;
    index = i;
    goChannel();
  }

  // La información cambia al instante; el video, cuando se deja de pulsar (pasar 10 canales seguidos no abre 10 videos).
  function goChannel() {
    const zapping = !!zapTimer;
    item = list[index];
    attempts = buildAttempts(item.urls);
    attempt = 0;
    resetSession();
    token++;
    teardown();
    setState('loading');
    renderInfo();
    showOsd();
    const my = token;
    zapTimer = setTimeout(() => { zapTimer = null; if (my === token && open) startAttempt(); }, zapping ? 350 : 120);
  }

  // ---- Lista de canales ----
  let chSel = 0;
  function chOpen() { return el.classList.contains('chlist-on'); }
  function paintList() {
    clear(chRows);
    chTitle.textContent = 'Canales · ' + (index + 1) + ' de ' + list.length;
    // Solo se dibujan 8 filas alrededor de la selección: la lista puede tener cientos de canales.
    const from = Math.max(0, Math.min(chSel - 3, list.length - 8));
    for (let i = from; i < Math.min(list.length, from + 8); i++) {
      const ch = list[i];
      const np = nowNext(ch);
      chRows.appendChild(h('div', { class: 'chrow' + (i === chSel ? ' sel' : '') + (i === index ? ' current' : '') }, [
        h('span', { class: 'chrow-num', text: String(i + 1) }),
        ch.logo ? h('img', { class: 'chrow-logo', src: ch.logo, alt: '' }) : h('span', { class: 'chrow-logo' }),
        h('span', { class: 'chrow-text' }, [h('span', { class: 'chrow-name', text: ch.name }), np ? h('span', { class: 'chrow-now', text: 'Ahora: ' + np.now.title }) : null])
      ]));
    }
  }
  function openList() {
    if (mode !== 'live') return;
    chSel = index;
    paintList();
    el.classList.add('chlist-on');
    el.classList.remove('osd-on');
  }
  function closeList() { el.classList.remove('chlist-on'); }

  // ---- Selector rápido de temporadas y episodios ----
  function epOpen() { return el.classList.contains('eplist-on'); }

  function buildEpSeasons(flatList) {
    const map = {};
    const nums = [];
    (flatList || []).forEach(ep => {
      if (!ep) return;
      const sn = ep.season || 1;
      if (!map[sn]) {
        map[sn] = [];
        nums.push(sn);
      }
      map[sn].push(ep);
    });
    nums.sort((a, b) => a - b);
    return nums.map(sn => ({ number: sn, episodes: map[sn] }));
  }

  function isCurrentEp(ep) {
    if (!ep || !item) return false;
    return ep.key === item.key || (item.season && item.number && ep.season === item.season && ep.number === item.number);
  }

  function syncEpSelection() {
    epSeasonIdx = 0;
    epSelIdx = 0;
    for (let s = 0; s < epSeasons.length; s++) {
      const eps = epSeasons[s].episodes || [];
      for (let i = 0; i < eps.length; i++) {
        if (isCurrentEp(eps[i])) {
          epSeasonIdx = s;
          epSelIdx = i;
          return;
        }
      }
    }
  }

  function playSelectedEp(ep) {
    closeEpList();
    if (!ep || isCurrentEp(ep)) { showOsd(); return; }
    const flat = (item && item._epList) || [];
    const nextIdx = flat.indexOf(ep);
    const pref = (item && item._explicitLang && item._preferredLang)
      ? item._preferredLang
      : ((item && item._preferredLang) || 'latino');
    app.playEpisode(ep, flat.length ? flat : [ep], nextIdx >= 0 ? nextIdx : 0, 0, pref);
  }

  function paintEpList() {
    clear(epSeasonsEl);
    clear(epRows);
    epTitle.textContent = (item && (item.seriesName || item.name)) || 'Episodios';
    const maxTabs = 6;
    const tabFrom = Math.max(0, Math.min(epSeasonIdx - 2, epSeasons.length - maxTabs));
    for (let s = tabFrom; s < Math.min(epSeasons.length, tabFrom + maxTabs); s++) {
      const sea = epSeasons[s];
      const hasCur = (sea.episodes || []).some(isCurrentEp);
      const tab = h('span', {
        class: 'ep-tab' + (s === epSeasonIdx ? ' sel' : '') + (hasCur ? ' current' : ''),
        text: 'T' + sea.number
      });
      ((idx) => {
        tab.addEventListener('click', e => {
          e.stopPropagation();
          epSeasonIdx = idx;
          const nextEps = (epSeasons[epSeasonIdx] && epSeasons[epSeasonIdx].episodes) || [];
          const m = nextEps.findIndex(isCurrentEp);
          epSelIdx = m >= 0 ? m : 0;
          paintEpList();
        });
      })(s);
      epSeasonsEl.appendChild(tab);
    }
    const curSeason = epSeasons[epSeasonIdx];
    const eps = (curSeason && curSeason.episodes) || [];
    const from = Math.max(0, Math.min(epSelIdx - 3, eps.length - 7));
    for (let i = from; i < Math.min(eps.length, from + 7); i++) {
      const ep = eps[i];
      const cur = isCurrentEp(ep);
      const done = isWatched(ep.key);
      const row = h('div', { class: 'eprow' + (i === epSelIdx ? ' sel' : '') + (cur ? ' current' : '') + (done ? ' watched' : '') }, [
        h('span', { class: 'eprow-num', text: 'E' + ep.number }),
        h('span', { class: 'eprow-title', text: ep.title || ('Episodio ' + ep.number) }),
        h('span', { class: 'eprow-meta', text: cur ? '▶ Viendo' : (done ? '✓ Visto' : '') })
      ]);
      ((targetEp) => {
        row.addEventListener('click', e => {
          e.stopPropagation();
          playSelectedEp(targetEp);
        });
      })(ep);
      epRows.appendChild(row);
    }
  }

  function openEpList() {
    if (!open || mode !== 'movie' || !item || item.type !== 'episode') return;
    if (!epSeasons.length) epSeasons = buildEpSeasons(item._epList);
    if (!epSeasons.length) {
      if (openSeriesFn) openSeriesFn();
      else app.toast('Cargando temporadas y episodios…');
      return;
    }
    syncEpSelection();
    paintEpList();
    el.classList.add('eplist-on');
    el.classList.remove('osd-on');
  }
  function closeEpList() { el.classList.remove('eplist-on'); }

  // ---- Marcar número de canal ----
  let numBuf = '';
  let numTimer = null;
  function typeDigit(d) {
    if (mode !== 'live') return;
    numBuf = (numBuf + d).slice(-4);
    numBox.textContent = 'Canal ' + numBuf + '_';
    el.classList.add('num-on');
    clearTimeout(numTimer);
    numTimer = setTimeout(() => {
      el.classList.remove('num-on');
      const n = parseInt(numBuf, 10);
      numBuf = '';
      if (n >= 1 && n <= list.length) tune(n - 1); else app.toast('No hay canal ' + n + ' en esta lista (tiene ' + list.length + ')');
    }, 1300);
  }

  function zap(delta) {
    if (mode !== 'live' || list.length < 2) return;
    learn();
    prevIndex = index;
    // Salta los canales que nunca han funcionado en esta TV.
    let tries = 0;
    do { index = (index + delta + list.length) % list.length; } while (isDead(list[index].key) && ++tries < list.length);
    goChannel();
  }

  // Cuentas que empiezan de cero con cada película o canal.
  function resetSession() {
    hasPlayed = false;
    attemptPlayed = false;
    liveRounds = 0;
    liveCounted = false;
    renewals = 0;
    hold = null;
    stale = false;
    hiddenAt = 0;
    lastSeekTarget = -1;
    lastFullSave = 0;
    resumeTarget = startAt;
    cutCounter.reset();
    jumpGuard.reset();
    syncWatch.reset();
    videoFreezeWatch.reset();
    lastAutoSwitchAt = 0;
    softStallRetry = 0;
  }

  function close() {
    if (!open) return;
    cancelNext();
    persist();
    learn();
    teardown();
    open = false;
    token++;
    clearInterval(superviseTimer);
    superviseTimer = null;
    el.className = 'player';
    app.onPlayerClosed(item);
  }

  function start(newMode, newList, newIndex, opts) {
    if (!open && app.onPlayerOpened) app.onPlayerOpened();
    mode = newMode;
    list = newList;
    index = newIndex;
    item = list[index];
    startAt = (opts && opts.startAt) || 0;
    renewFn = (opts && opts.renew) || null;
    recoveryCount = 0;
    lastRecoveryRefreshAt = 0;
    recovering = false;
    hasPlayed = false;
    resetSession();
    attempts = buildAttempts(item._urls || item.urls || []);
    attempt = 0;
    open = true;
    if (!superviseTimer) superviseTimer = setInterval(supervise, SUPERVISE_EVERY);
    errorBox.textContent = '';
    updateTimeline(startAt);
    renderInfo();
    showOsd();
    if (!attempts.length) { fail(); return; }
    startAttempt();
  }

  return {
    el,
    ui,
    isOpen: () => open,
    preloadHls() { loadHls().catch(() => {}); },
    playLive(items, i) { start('live', items, i); },
    // resolved: { urls, subtitles, duration } de Internet Archive.
    // opts.next: función que reproduce lo siguiente; opts.nextLabel: texto de la tarjeta ("T1:E6 · Episodio 6").
    playMovie(movie, resolved, startAt, opts) {
      cancelNext();
      hideSkipPill();
      closeEpList();
      introDismissed = false;
      nextDismissed = false;
      introShownSec = 0;
      lastPromptTickAt = 0;
      nextFn = opts && opts.next || null;
      nextLabel = opts && opts.nextLabel || '';
      nextPreloadFn = opts && opts.preloadNext || null;
      nextPreloaded = false;
      markFinishedFn = opts && opts.markFinished || null;
      openSeriesFn = opts && opts.openSeries || null;
      epSeasons = buildEpSeasons(opts && opts.epList);
      epSeasonIdx = 0;
      epSelIdx = 0;
      // Campos con "_" no se guardan en el progreso (URLs con token que caducan).
      const m = Object.assign({}, movie, {
        _urls: resolved.urls,
        _subtitles: resolved.subtitles,
        _epList: opts && opts.epList || null,
        _epIndex: opts && typeof opts.epIndex === 'number' ? opts.epIndex : -1,
        runtime: resolved.duration || movie.runtime
      });
      start('movie', [m], 0, { startAt, renew: opts && opts.renew });
    },
    persist() { persist(); },
    updateSeriesEpisodes(epList, seriesKey, callbacks) {
      if (!open || mode !== 'movie' || !item || item.type !== 'episode') return;
      if (seriesKey && item.seriesKey && item.seriesKey !== seriesKey) return;
      const listArr = Array.isArray(epList) ? epList : [];
      if (!listArr.length) return;
      let curIdx = -1;
      for (let i = 0; i < listArr.length; i++) {
        if (isCurrentEp(listArr[i])) { curIdx = i; break; }
      }
      item._epList = listArr;
      if (curIdx >= 0) item._epIndex = curIdx;
      epSeasons = buildEpSeasons(listArr);
      if (curIdx >= 0 && callbacks && callbacks.onFinish) {
        const nextEpForFinish = curIdx + 1 < listArr.length ? listArr[curIdx + 1] : null;
        markFinishedFn = () => callbacks.onFinish(item, nextEpForFinish);
      }
      if (!nextFn && curIdx >= 0 && curIdx + 1 < listArr.length && callbacks && callbacks.onNext) {
        const nextEp = listArr[curIdx + 1];
        nextFn = () => {
          const ap = item && item._explicitLang ? item._preferredLang : '';
          if (ap) nextEp._explicitLang = true;
          callbacks.onNext(nextEp, listArr, curIdx + 1, ap, item);
        };
        nextLabel = 'T' + nextEp.season + ':E' + nextEp.number + '  ·  ' + nextEp.title;
        nextPreloadFn = callbacks.onPreload
          ? () => callbacks.onPreload(nextEp, item && item._explicitLang ? item._preferredLang : '', item)
          : null;
      }
      if (epOpen()) {
        syncEpSelection();
        paintEpList();
      }
    },
    // La TV pasa la app a segundo plano o se apaga: guardar y pausar (requisito de Samsung y LG).
    onHidden() {
      if (!open) return;
      persist();
      learn();
      // Android y el navegador avisan los dos: el segundo aviso no cuenta.
      if (hiddenAt) return;
      hiddenAt = Date.now();
      hiddenPlaying = !el.classList.contains('paused');
      hold = null;
      cancelPendingCut();
      videoFreezeWatch.pause();
      stallWatch.end();
      try { video.pause(); } catch (e) { /* sin video */ }
      if (hls) { try { hls.stopLoad(); } catch (e) { /* cerrándose */ } }
    },
    // La app vuelve a verse. El vivo se retoma al aire; la película sigue sola si fue un momento, o queda en pausa.
    onShown() {
      if (!open || !hiddenAt) return;
      const away = Date.now() - hiddenAt;
      hiddenAt = 0;
      if (recovering || el.classList.contains('error')) return;
      if (mode === 'live') { attempt = 0; startAttempt(); showOsd(); return; }
      if (away > STALE_AFTER) stale = true;
      if (!attemptPlayed) { markResume(); startAttempt(); return; }
      lastMoveAt = Date.now();
      if (hiddenPlaying && away < 10 * 60 * 1000) {
        el.classList.remove('paused');
        if (hls) hls.startLoad(-1, true);
        safePlay();
        showOsd();
      } else showPaused();
    },
    // Opciones de "mantener OK" dentro del reproductor.
    menuOptions() {
      const fav = isFavorite(item.key);
      const tracks = video.textTracks && video.textTracks.length;

      const orderLangs = ['latino', 'castellano', 'english'];
      const normPlayerLang = k => {
        const clean = String(k || '').toLowerCase();
        if (clean === 'spanish') return 'castellano';
        if (clean === 'subtitulado') return 'english';
        return clean;
      };
      const serverLangs = (item && item.servers && typeof item.servers === 'object')
        ? Object.keys(item.servers).filter(k => Array.isArray(item.servers[k]) && item.servers[k].some(isResolvableServer)).map(normPlayerLang)
        : [];
      const repLangs = (item && Array.isArray(item._repelisLanguages)) ? item._repelisLanguages.map(normPlayerLang) : [];
      const cuevLangs = (item && Array.isArray(item._cuevanaLanguages)) ? item._cuevanaLanguages.map(normPlayerLang) : [];
      const itemLangs = (item && Array.isArray(item.languages)) ? item.languages.map(normPlayerLang) : [];
      const actualPool = (item && item._actualLang) ? [normPlayerLang(item._actualLang)] : [];
      const epFallbackPool = (mode === 'movie' && item && item.type === 'episode' && item.src === 'poseidon' && (canUseRepelisPlus() || canUseCuevanaS3()))
        ? ['latino', 'castellano', 'english']
        : [];
      const rawLangPool = serverLangs.concat(repLangs, cuevLangs, itemLangs, actualPool, epFallbackPool);
      const availableLangs = [];
      orderLangs.forEach(k => { if (rawLangPool.indexOf(k) >= 0 && availableLangs.indexOf(k) < 0) availableLangs.push(k); });
      rawLangPool.forEach(k => { if (k && availableLangs.indexOf(k) < 0) availableLangs.push(k); });
      const canSwitchLang = mode === 'movie' && availableLangs.length > 1;
      const currentLang = normPlayerLang((item && (item._actualLang || item._preferredLang)) || 'latino');
      const curIdx = availableLangs.indexOf(currentLang);
      const nextLangIndex = curIdx >= 0 ? (curIdx + 1) % availableLangs.length : 0;
      const nextLangName = availableLangs[nextLangIndex] || '';
      const nextLangDisplay = formatAudioLabel(nextLangName, true);

      const qOrder = ['auto', 'saver', 'hd'];
      const curQ = (state.settings && state.settings.qualityMode) || 'auto';
      const liveRes = liveResolutionLabel();
      const qualityItem = {
        label: 'Calidad / Red: ' + qualityModeLabel(curQ) + (liveRes ? ' · ' + liveRes : ''),
        icon: 'gear',
        action: () => {
          const next = qOrder[(qOrder.indexOf(curQ) + 1) % qOrder.length];
          state.settings.qualityMode = next;
          saveSettings();
          if (hls) applyQualityModeToHls(hls);
          renderInfo();
          app.toast('Modo de red: ' + qualityModeLabel(next));
        }
      };

      const syncItem = hasPlayed ? { label: 'Sincronizar voz e imagen', icon: 'restart', action: () => resync(true) } : null;

      const items = mode === 'live' ? [
        { label: 'Lista de canales', icon: 'live', action: openList },
        prevIndex >= 0 && list[prevIndex] ? { label: 'Canal anterior: ' + list[prevIndex].name, icon: 'prev', action: () => tune(prevIndex) } : null,
        qualityItem,
        syncItem,
        { label: fav ? 'Quitar de Mi lista' : 'Agregar a Mi lista', icon: fav ? 'check' : 'plus', action: () => this.onAction('red') },
        { label: 'Apagar en…', icon: 'clock', action: () => app.sleepMenu() },
        { label: 'Salir del canal', icon: 'home', action: close }
      ] : [
        { label: el.classList.contains('paused') ? 'Seguir viendo' : 'Pausa', icon: el.classList.contains('paused') ? 'play' : 'pause', action: togglePause },
        (item && item.type === 'episode') ? { label: 'Episodios y temporadas', icon: 'guide', action: openEpList } : null,
        (item && item.type === 'episode' && openSeriesFn) ? { label: 'Ver ficha completa de la serie', icon: 'series', action: openSeriesFn } : null,
        (item && item.type === 'episode' && (video.currentTime || 0) < 300) ? { label: 'Omitir intro (+85 s)', icon: 'play', action: triggerSkipIntro } : null,
        (item && item.type === 'episode' && nextFn) ? { label: 'Siguiente episodio: ' + nextLabel, icon: 'play', action: goNext } : null,
        canSwitchLang ? {
          label: 'Cambiar audio a ' + nextLangDisplay,
          icon: 'globe',
          action: () => {
            const curTime = video.currentTime || 0;
            persist();
            if (app.switchPlayerAudio) {
              app.switchPlayerAudio(item, nextLangName, curTime, {
                list,
                index,
                next: nextFn,
                nextLabel,
                preloadNext: nextPreloadFn,
                markFinished: markFinishedFn,
                openSeries: openSeriesFn
              });
              return;
            }
            item._explicitLang = true;
            app.toast('Cambiando a audio ' + nextLangDisplay + '…');
            if (item.type === 'episode') {
              const epList = (item._epList && item._epList.length) ? item._epList : [item];
              const epIdx = item._epIndex >= 0 ? item._epIndex : 0;
              app.playEpisode(item, epList, epIdx, curTime, nextLangName);
            } else {
              app.playMovie(item, list, index, null, curTime, nextLangName);
            }
          }
        } : null,
        (item && (item.src === 'poseidon' || attempts.length > 1)) ? {
          label: 'Cambiar servidor / Recargar video',
          icon: 'restart',
          action: () => switchServer(true)
        } : null,
        qualityItem,
        syncItem,
        tracks ? { label: subtitlesOn ? 'Quitar subtítulos' : 'Poner subtítulos', icon: 'check', action: toggleSubtitles } : null,
        { label: item.type === 'episode' ? 'Volver al inicio del episodio' : 'Volver al inicio de la película', icon: 'restart', action: () => seekTo(0) },
        { label: fav ? 'Quitar de Mi lista' : 'Agregar a Mi lista', icon: fav ? 'check' : 'plus', action: () => this.onAction('red') },
        { label: 'Apagar en…', icon: 'clock', action: () => app.sleepMenu() },
        { label: 'Salir', icon: 'home', action: close }
      ];
      return { title: item.name, items };
    },
    onAction(action) {
      // Lista de canales abierta: se queda con las flechas.
      if (chOpen()) {
        if (action === 'up') { chSel = (chSel - 1 + list.length) % list.length; paintList(); }
        else if (action === 'down') { chSel = (chSel + 1) % list.length; paintList(); }
        else if (action === 'enter') { closeList(); tune(chSel); }
        else if (action === 'right' || action === 'back' || action === 'left') closeList();
        return;
      }
      // Cajón rápido de temporadas y episodios abierto en una serie.
      if (epOpen()) {
        const curSeason = epSeasons[epSeasonIdx];
        const eps = (curSeason && curSeason.episodes) || [];
        if (action === 'up' && eps.length) {
          epSelIdx = (epSelIdx - 1 + eps.length) % eps.length;
          paintEpList();
        } else if (action === 'down' && eps.length) {
          epSelIdx = (epSelIdx + 1) % eps.length;
          paintEpList();
        } else if ((action === 'left' || action === 'right') && epSeasons.length > 1) {
          epSeasonIdx = (epSeasonIdx + (action === 'right' ? 1 : -1) + epSeasons.length) % epSeasons.length;
          const nextEps = (epSeasons[epSeasonIdx] && epSeasons[epSeasonIdx].episodes) || [];
          const m = nextEps.findIndex(isCurrentEp);
          epSelIdx = m >= 0 ? m : 0;
          paintEpList();
        } else if (action === 'enter' && eps[epSelIdx]) {
          playSelectedEp(eps[epSelIdx]);
        } else if (action === 'back' || action === 'stop' || action === 'menu') {
          closeEpList();
        }
        return;
      }
      if (/^d[0-9]$/.test(action)) { typeDigit(action.slice(1)); return; }
      if (action === 'recall') { if (prevIndex >= 0) tune(prevIndex); return; }
      if (action === 'info') { showOsd(); return; }
      if (nextTimer) {
        if (action === 'enter' || action === 'playpause') { goNext(); return; }
        if (action === 'back' || action === 'stop') { close(); return; }
        return;
      }
      if (activeSkipKind && !el.classList.contains('error') && !video.paused) {
        // Si la píldora acaba de salir, el OK iba para pausar: no saltarle 85 segundos a nadie por accidente.
        if (action === 'enter' && Date.now() - skipShownAt > 900) {
          if (activeSkipKind === 'intro') triggerSkipIntro();
          else if (activeSkipKind === 'credits') goNext();
          return;
        }
        if (action === 'back') {
          if (activeSkipKind === 'intro') introDismissed = true;
          else nextDismissed = true;
          hideSkipPill();
          return;
        }
      }
      if (action === 'back' || action === 'stop') { close(); return; }
      if (el.classList.contains('error') && action === 'enter') {
        recoveryCount = 0;
        lastRecoveryRefreshAt = 0;
        renewals = 0;
        liveRounds = 0;
        softStallRetry = 0;
        markResume();
        if (!attempts.length && item && Array.isArray(item._urls) && item._urls.length) {
          attempts = buildAttempts(item._urls);
        }
        attempt = 0;
        if (attempts.length) startAttempt(); else fail();
        return;
      }
      if (action === 'up' || action === 'chup') { if (mode === 'live') zap(1); else showOsd(); return; }
      if (action === 'down') {
        if (mode === 'live') zap(-1);
        else if (mode === 'movie' && item && item.type === 'episode') openEpList();
        else showOsd();
        return;
      }
      if (action === 'chdown') { if (mode === 'live') zap(-1); else showOsd(); return; }
      if (action === 'left') { if (mode === 'live') openList(); else seekBy(-1); return; }
      if (action === 'right') { seekBy(1); return; }
      if (action === 'rw') { seekBy(-1, 60); return; }
      if (action === 'ff') { seekBy(1, 60); return; }
      if (action === 'enter' || action === 'playpause') {
        if (commitSeek()) return;
        togglePause();
        return;
      }
      if (action === 'green') { toggleSubtitles(); return; }
      if (action === 'red') {
        app.toast(toggleFavorite(item) ? 'Agregado a Mi lista' : 'Quitado de Mi lista');
        app.markDirty();
        renderInfo();
        showOsd();
        return;
      }
      showOsd();
    }
  };
}
