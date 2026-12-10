// Reproductor a pantalla completa para canales en vivo (HLS) y películas (MP4).
import { h, clear } from './dom.js';
import { icon } from './icons.js';
import { isTV, isLiteTV } from '../platform.js';
import { pushRecent, saveProgress, toggleFavorite, isFavorite, isWatched, state, saveSettings } from '../store.js';
import { formatTime, formatClock, formatDuration, formatAudioLabel, itemTags } from './format.js';
import { recordPlayback, isDead, learnFrom } from '../smart.js';
import { nowNext } from '../epg.js';
import { refreshPoseidonUrls, isResolvableServer, reportStreamStall } from '../resolvers.js';
import { attemptsFor, buildHlsConfig, capLevelForSaver, createAbrController, computeSkipPrompt } from '../player-attempts.js';
import { inspectMediaStatus } from '../engine.js';

export { attemptsFor };

const LIVE_TIMEOUT = 18000;
const MOVIE_TIMEOUT = 25000;
const OSD_HIDE = 5000;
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
  const ui = h('div', { class: 'player-ui' }, [spinner, stateIcon, errorBox, osd, skipPill, nextUp, chList, epListEl, numBox]);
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
  let watchdog = null;
  let stallTimer = null;
  let stallSoftRetried = false;
  let networkRetried = false;
  let lastProgressTime = -1;
  let osdTimer = null;
  let lastSave = 0;
  let startAt = 0;
  let recoveryTried = false;
  let recovering = false;
  let hasPlayed = false;
  let attemptPlayed = false;
  let subtitlesOn = true;
  let activeHeight = 0;
  let mediaRecoveries = 0;
  let lastTickAt = 0;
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
  const abr = createAbrController();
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

  function bufferedAhead() {
    try {
      const b = video.buffered;
      const t = video.currentTime || 0;
      if (!b || !b.length) return 0;
      for (let i = 0; i < b.length; i++) {
        if (t >= b.start(i) - 0.5 && t <= b.end(i)) return Math.max(0, b.end(i) - t);
      }
      return Math.max(0, b.end(b.length - 1) - t);
    } catch (e) {
      return 0;
    }
  }

  function applyQualityModeToHls(hlsInst) {
    if (!hlsInst) return;
    const q = (state.settings && state.settings.qualityMode) || 'auto';
    const cap = abr.reset(q, hlsInst.levels);
    hlsInst.autoLevelCapping = cap;
    hlsInst.nextLevel = -1;
    if (cap >= 0 && hlsInst.currentLevel > cap) hlsInst.nextLoadLevel = cap;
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
    try { video.currentTime = Math.max(t, target); } catch (e) {}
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
      const qTxt = !liveRes && item.quality ? item.quality.toUpperCase() : '';
      sub.textContent = [item.title, qTxt, formatDuration(item.runtime), epAudio].filter(Boolean).join(' · ');
    } else if (isMovie && item.src === 'poseidon') {
      const actualAudio = item._actualLang ? formatAudioLabel(item._actualLang, false) : '';
      const qOrig = item.quality ? item.quality.toUpperCase() : '';
      const baseTags = itemTags(item).filter(t => {
        const s = String(t);
        if (liveRes && qOrig && s === qOrig) return false;
        return !actualAudio || (s !== 'Latino' && s !== 'Castellano' && s !== 'Subtitulado (Inglés)' && s.indexOf('Latino ·') < 0 && s.indexOf('Castellano ·') < 0);
      });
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
    clearTimeout(watchdog);
    clearTimeout(stallTimer);
    stallTimer = null;
    clearTimeout(seekTimer);
    seekTarget = null;
    seekDelta.textContent = '';
    el.classList.remove('seeking');
    hideSkipPill();
  }

  function teardown() {
    clearTimers();
    if (hls) { try { hls.destroy(); } catch (e) { /* ya destruido */ } hls = null; }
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
    if (mode === 'movie' && item && item.src === 'poseidon') {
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
    showOsd(true);
  }

  function switchServer() {
    if (mode !== 'movie' || !item) return;
    if (isFinite(video.currentTime) && video.currentTime > 0) startAt = Math.max(startAt, video.currentTime);
    const curUrl = attempts[attempt] && attempts[attempt].url;
    if (curUrl) reportStreamStall(curUrl);
    let nextOther = -1;
    for (let i = attempt + 1; i < attempts.length; i++) {
      if (attempts[i].url !== curUrl) { nextOther = i; break; }
    }
    recoveryTried = false;
    if (nextOther >= 0) {
      attempt = nextOther;
      app.toast('Probando servidor alternativo…');
      startAttempt();
      return;
    }
    attempt = attempts.length;
    fail();
  }

  function fail() {
    if (recovering) return;
    // Un respaldo de URL también debe retomar donde iba la película.
    if (mode === 'movie' && isFinite(video.currentTime) && video.currentTime > 0) {
      startAt = Math.max(startAt, video.currentTime);
    }
    if (attempt + 1 < attempts.length) { attempt++; startAttempt(); return; }
    if (mode === 'movie' && item && item.src === 'poseidon' && (item.slug || item.name) && !recoveryTried) {
      recoveryTried = true;
      recovering = true;
      const failedItem = item;
      const resumeAt = Math.max(startAt || 0, video.currentTime || 0);
      const my = ++token;
      teardown();
      setState('loading');
      app.toast('Buscando otro servidor para continuar…');
      refreshPoseidonUrls(failedItem, failedItem._preferredLang).then(urls => {
        if (!open || item !== failedItem || my !== token) return;
        recovering = false;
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
    showTerminalError();
  }

  function safePlay() {
    try {
      const p = video.play();
      if (p && p.catch) p.catch(() => { /* AbortError al cambiar o cerrar video */ });
    } catch (e) {}
  }

  function startAttempt() {
    teardown();
    attemptPlayed = false;
    stallSoftRetried = false;
    networkRetried = false;
    lastProgressTime = -1;
    activeHeight = 0;
    mediaRecoveries = 0;
    lastTickAt = 0;
    const my = ++token;
    const a = attempts[attempt];
    setState('loading');
    const timeout = (attempt + 1 < attempts.length)
      ? (mode === 'live' ? 9000 : 14000)
      : (mode === 'movie' ? MOVIE_TIMEOUT : LIVE_TIMEOUT);
    watchdog = setTimeout(() => { if (my === token) fail(); }, timeout);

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
        isLiteTV
      });
      hls = new Hls(hlsConfig);
      hls.on(Hls.Events.ERROR, (evt, data) => {
        if (my !== token || !data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
          mediaRecoveries++;
          if (mediaRecoveries === 2) { try { hls.swapAudioCodec(); } catch (e) {} }
          hls.recoverMediaError();
          return;
        }
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !networkRetried) {
          const code = data.response && data.response.code;
          if (code !== 403 && code !== 404 && code !== 410) {
            networkRetried = true;
            try { hls.startLoad(); return; } catch (e) {}
          }
        }
        fail();
      });
      hls.loadSource(a.url);
      hls.attachMedia(video);
      safePlay();
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (my !== token) return;
        clearTimeout(watchdog);
        watchdog = setTimeout(() => { if (my === token) fail(); }, 15000);
        applyQualityModeToHls(hls);
        safePlay();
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
        if (my !== token || attemptPlayed) return;
        clearTimeout(watchdog);
        watchdog = setTimeout(() => { if (my === token) fail(); }, 10000);
      });
    }, () => fail());
  }

  video.addEventListener('playing', () => {
    hasPlayed = true;
    attemptPlayed = true;
    if (!watchedSince) watchedSince = Date.now();
    clearTimeout(watchdog);
    clearTimeout(stallTimer);
    stallTimer = null;
    stallSoftRetried = false;
    lastTickAt = Date.now();
    lastProgressTime = video.currentTime || 0;
    setState('playing');
    if (mode === 'live') { pushRecent(item); recordPlayback(item.key, true); }
  });
  video.addEventListener('waiting', () => {
    if (!open) return;
    el.classList.add('loading');
    if (!attemptPlayed || video.paused || video.seeking || seekTarget != null || el.classList.contains('error') || recovering || stallTimer) return;
    const my = token;
    const stuckAt = video.currentTime || 0;

    function scheduleStallCheck(delayMs) {
      stallTimer = setTimeout(() => {
        stallTimer = null;
        if (my !== token || !open || video.paused || video.seeking || recovering || el.classList.contains('error')) return;
        if (Math.abs((video.currentTime || 0) - stuckAt) > 0.25) return;
        const qMode = (state.settings && state.settings.qualityMode) || 'auto';
        const canStepDown = hls && qMode !== 'hd' && hls.levels && hls.levels.length > 1 &&
          (hls.currentLevel > 0 || hls.loadLevel > 0 || hls.autoLevelCapping > 0);
        if (canStepDown) {
          const curLv = hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel;
          const decision = abr.onStall(hls.levels, curLv, qMode);
          if (decision.action === 'stepDown') {
            hls.autoLevelCapping = decision.capLevel;
            hls.nextLevel = -1;
            hls.currentLevel = decision.capLevel;
            renderInfo();
            app.toast('Red lenta · bajando a ' + (decision.height ? decision.height + 'p' : 'menor calidad') + ' para evitar cortes', 2800);
            scheduleStallCheck(4500);
            return;
          }
        }
        if (hls && !stallSoftRetried) {
          stallSoftRetried = true;
          if (bufferedAhead() > 0.35) {
            try { video.currentTime = (video.currentTime || 0) + 0.25; } catch (e) {}
          }
          scheduleStallCheck(mode === 'live' ? 7500 : 8000);
          return;
        }
        reportStreamStall(attempts[attempt] && attempts[attempt].url);
        if (attempt + 1 < attempts.length || (mode === 'movie' && item && item.src === 'poseidon' && !recoveryTried)) {
          app.toast('Servidor lento · cambiando a una conexión más fluida…', 2600);
        }
        fail();
      }, delayMs);
    }

    const qInit = (state.settings && state.settings.qualityMode) || 'auto';
    const canDropNow = hls && qInit !== 'hd' && hls.levels && hls.levels.length > 1 &&
      (hls.currentLevel > 0 || hls.loadLevel > 0 || hls.autoLevelCapping > 0);
    scheduleStallCheck(canDropNow ? 3200 : (mode === 'live' ? 8500 : 9000));
  });
  video.addEventListener('pause', () => {
    lastTickAt = 0;
    if (!open || el.classList.contains('error')) return;
    persist();
    stateIcon.innerHTML = '';
    stateIcon.appendChild(icon('pause'));
    el.classList.add('paused');
    showOsd(true);
  });
  video.addEventListener('play', () => el.classList.remove('paused'));
  video.addEventListener('error', () => { if (open && video.getAttribute('src')) fail(); });
  video.addEventListener('loadedmetadata', () => {
    if (mode === 'movie' && startAt > 0 && startAt < video.duration - 10) {
      try { video.currentTime = startAt; } catch (e) { /* se reintenta en canplay */ }
    }
    if (!activeHeight && video.videoHeight > 0) activeHeight = video.videoHeight;
    if (video.textTracks) for (let i = 0; i < video.textTracks.length; i++) video.textTracks[i].mode = subtitlesOn && i === 0 ? 'showing' : 'hidden';
    renderInfo();
  });
  video.addEventListener('canplay', () => {
    if (mode !== 'movie' || startAt <= 0 || !(startAt < video.duration - 10)) return;
    try {
      if (Math.abs(video.currentTime - startAt) > 1) video.currentTime = startAt;
      if (Math.abs(video.currentTime - startAt) <= 1) startAt = 0;
    } catch (e) { /* la TV aún no permite seek */ }
  });
  video.addEventListener('timeupdate', () => {
    if (Math.abs((video.currentTime || 0) - lastProgressTime) > 0.25) {
      lastProgressTime = video.currentTime || 0;
      clearTimeout(stallTimer);
      stallTimer = null;
      stallSoftRetried = false;
    }
    if (hls && hasPlayed && !video.paused && !video.seeking && seekTarget == null) {
      const nowMs = Date.now();
      const dtSec = lastTickAt > 0 ? Math.min(3, (nowMs - lastTickAt) / 1000) : 0;
      lastTickAt = nowMs;
      if (dtSec > 0) {
        const decision = abr.onTick(dtSec, {
          levels: hls.levels,
          currentLevel: hls.currentLevel,
          bufferAheadSec: bufferedAhead(),
          bandwidthEstimate: hls.bandwidthEstimate || 0,
          qualityMode: (state.settings && state.settings.qualityMode) || 'auto'
        });
        if (decision && decision.action === 'stepDown') {
          hls.autoLevelCapping = decision.capLevel;
          hls.nextLevel = -1;
          hls.nextLoadLevel = decision.capLevel;
          renderInfo();
          app.toast('Red fluctuante · ajustando a ' + (decision.height ? decision.height + 'p' : 'menor calidad') + ' para evitar cortes', 2400);
        } else if (decision && decision.action === 'stepUp') {
          hls.autoLevelCapping = decision.capLevel;
          hls.nextLevel = -1;
          renderInfo();
          app.toast('Red estable · subiendo calidad' + (decision.height ? ' a ' + decision.height + 'p' : ' automáticamente'), 2600);
        }
      }
    }
    if (mode !== 'movie') return;
    if (el.classList.contains('osd-on') || el.classList.contains('paused')) {
      updateClock();
      if (seekTarget == null) updateTimeline(video.currentTime);
    }
    const d = duration();
    if (nextPreloadFn && !nextPreloaded) {
      if (d > 120 && d - video.currentTime <= 105) {
        nextPreloaded = true;
        try { nextPreloadFn(); } catch (e) {}
      }
    }
    if (hasPlayed && !video.paused && !video.seeking && seekTarget == null && !nextTimer) {
      const nowP = Date.now();
      const dtPrompt = lastPromptTickAt > 0 ? Math.min(2, (nowP - lastPromptTickAt) / 1000) : 0;
      lastPromptTickAt = nowP;
      if (activeSkipKind === 'intro' && dtPrompt > 0) introShownSec += dtPrompt;
      updateSkipPill(computeSkipPrompt({
        mode,
        isEpisode: !!(item && item.type === 'episode'),
        currentTime: video.currentTime || 0,
        duration: d,
        introDismissed,
        introShownSec,
        hasNext: !!nextFn,
        nextDismissed
      }));
    } else {
      lastPromptTickAt = 0;
    }
    if (Date.now() - lastSave > SAVE_EVERY) persist();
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

  video.addEventListener('ended', () => {
    const finishCb = markFinishedFn;
    markFinishedFn = null;
    if (finishCb) { try { finishCb(); } catch (e) {} }
    persist();
    if (mode !== 'movie') return;
    if (nextFn) showNext(); else close();
  });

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
  function persist() {
    if (mode !== 'movie' || !item || !hasPlayed || !video.currentTime || el.classList.contains('error')) return;
    lastSave = Date.now();
    saveProgress(item, video.currentTime, duration());
  }

  function formatSeekDelta(sec) {
    const sign = sec >= 0 ? '+' : '-';
    const abs = Math.abs(Math.round(sec));
    if (abs < 60) return sign + abs + ' s';
    const mins = Math.floor(abs / 60);
    const secs = abs % 60;
    return sign + mins + ' min' + (secs ? ' ' + secs + ' s' : '');
  }

  function seekBy(dir, step) {
    if (mode !== 'movie' || el.classList.contains('error') || !hasPlayed) return;
    if (seekTarget == null) { seekStart = video.currentTime || 0; seekTarget = seekStart; seekPresses = 0; }
    seekPresses++;
    const s = step || (seekPresses > 8 ? 60 : seekPresses > 3 ? 30 : 10);
    seekTarget = Math.max(0, Math.min(duration() - 2, seekTarget + dir * s));
    seekDelta.textContent = formatSeekDelta(seekTarget - seekStart);
    updateTimeline(seekTarget);
    el.classList.add('seeking');
    showOsd();
    clearTimeout(seekTimer);
    seekTimer = setTimeout(() => {
      try { video.currentTime = seekTarget; } catch (e) { /* stream sin seek */ }
      seekTarget = null;
      seekDelta.textContent = '';
      el.classList.remove('seeking');
      persist();
    }, 700);
  }

  setInterval(() => {
    if (open && (el.classList.contains('osd-on') || el.classList.contains('paused'))) updateClock();
  }, 30000);

  function togglePause() {
    if (mode !== 'movie') { showOsd(); return; }
    if (video.paused) { safePlay(); showOsd(); } else video.pause();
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
    if (mode !== 'live' || i < 0 || i >= list.length || i === index) return;
    learn();
    prevIndex = index;
    index = i;
    item = list[index];
    attempts = buildAttempts(item.urls);
    attempt = 0;
    renderInfo();
    showOsd();
    startAttempt();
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
    const pref = (item && (item._preferredLang || item._actualLang)) || 'latino';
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
    item = list[index];
    attempts = buildAttempts(item.urls);
    attempt = 0;
    renderInfo();
    showOsd();
    startAttempt();
  }

  function close() {
    if (!open) return;
    cancelNext();
    persist();
    learn();
    teardown();
    open = false;
    token++;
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
    recoveryTried = false;
    recovering = false;
    hasPlayed = false;
    attempts = buildAttempts(item._urls || item.urls || []);
    attempt = 0;
    open = true;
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
      start('movie', [m], 0, { startAt });
    },
    persist,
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
      if (!nextFn && curIdx >= 0 && curIdx + 1 < listArr.length && callbacks && callbacks.onNext) {
        const nextEp = listArr[curIdx + 1];
        nextFn = () => callbacks.onNext(nextEp, listArr, curIdx + 1);
        nextLabel = 'T' + nextEp.season + ':E' + nextEp.number + '  ·  ' + nextEp.title;
        nextPreloadFn = callbacks.onPreload ? () => callbacks.onPreload(nextEp) : null;
        if (!markFinishedFn && callbacks.onFinish) markFinishedFn = () => callbacks.onFinish(item, nextEp);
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
      try { video.pause(); } catch (e) { /* sin video */ }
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
      const rawLangPool = (item && item.servers && typeof item.servers === 'object')
        ? Object.keys(item.servers).filter(k => Array.isArray(item.servers[k]) && item.servers[k].some(isResolvableServer)).map(normPlayerLang)
        : (item && Array.isArray(item.languages) ? item.languages.map(normPlayerLang) : []);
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

      const items = mode === 'live' ? [
        { label: 'Lista de canales', icon: 'live', action: openList },
        prevIndex >= 0 && list[prevIndex] ? { label: 'Canal anterior: ' + list[prevIndex].name, icon: 'prev', action: () => tune(prevIndex) } : null,
        qualityItem,
        { label: fav ? 'Quitar de Mi lista' : 'Agregar a Mi lista', icon: fav ? 'check' : 'plus', action: () => this.onAction('red') },
        { label: 'Apagar en…', icon: 'clock', action: () => app.sleepMenu() },
        { label: 'Salir del canal', icon: 'home', action: close }
      ] : [
        { label: video.paused ? 'Seguir viendo' : 'Pausa', icon: video.paused ? 'play' : 'pause', action: togglePause },
        (item && item.type === 'episode') ? { label: 'Episodios y temporadas', icon: 'guide', action: openEpList } : null,
        (item && item.type === 'episode' && openSeriesFn) ? { label: 'Ver ficha completa de la serie', icon: 'series', action: openSeriesFn } : null,
        (item && item.type === 'episode' && (video.currentTime || 0) < 300) ? { label: 'Omitir intro (+85 s)', icon: 'play', action: triggerSkipIntro } : null,
        (item && item.type === 'episode' && nextFn) ? { label: 'Siguiente episodio: ' + nextLabel, icon: 'play', action: goNext } : null,
        canSwitchLang ? {
          label: 'Cambiar audio a ' + nextLangDisplay,
          icon: 'globe',
          action: () => {
            const curTime = video.currentTime || 0;
            app.toast('Cambiando a audio ' + nextLangDisplay + '…');
            if (item.type === 'episode' && item._epList && item._epIndex >= 0) {
              app.playEpisode(item, item._epList, item._epIndex, curTime, nextLangName);
            } else {
              app.playMovie(item, list, index, null, curTime, nextLangName);
            }
          }
        } : null,
        (item && (item.src === 'poseidon' || attempts.length > 1)) ? {
          label: 'Cambiar servidor / Recargar video',
          icon: 'restart',
          action: switchServer
        } : null,
        qualityItem,
        tracks ? { label: subtitlesOn ? 'Quitar subtítulos' : 'Poner subtítulos', icon: 'check', action: toggleSubtitles } : null,
        { label: item.type === 'episode' ? 'Volver al inicio del episodio' : 'Volver al inicio de la película', icon: 'restart', action: () => { try { video.currentTime = 0; } catch (e) { /* sin seek */ } } },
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
        if (action === 'enter') {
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
        recoveryTried = false;
        attempt = 0;
        startAttempt();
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
      if (action === 'enter' || action === 'playpause') { togglePause(); return; }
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
