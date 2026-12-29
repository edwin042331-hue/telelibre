// Ficha de serie estilo Netflix/Apple TV+: cabecera cinematográfica, píldoras horizontales de temporadas y tarjetas ricas con miniatura.
import { h, clear, closest, toArray } from './dom.js';
import { icon } from './icons.js';
import { createBackdrop } from './backdrop.js';
import { focus, getFocused } from './focus.js';
import { loadVisibleImages } from './card.js';
import { formatTime, formatDuration, ratingLabel, formatLanguagesSummary } from './format.js';
import { getProgress, clearProgress, isWatched, lastEpisodeOf, isFavorite, toggleFavorite } from '../store.js';
import { loadSeasons } from '../pluto.js';
import { loadPoseidonSeasons, refreshPoseidonSeriesSeasons } from '../poseidon.js';
import { inspectMediaStatus, inspectEpisodeLive, healPoseidonItem } from '../engine.js';
import { resolvePoseidonUrls, canUseRepelisPlus, canUseCuevanaS3 } from '../resolvers.js';
import { isLiteTV } from '../platform.js';

export function createShowScreen(app) {
  const bg = createBackdrop('detail-bg', 16 / 9);
  const poster = h('img', { class: 'show-poster', alt: '' });
  const title = h('h1', { class: 'show-title' });
  const tags = h('div', { class: 'tags' });
  const summary = h('p', { class: 'show-summary' });
  const actions = h('div', { class: 'actions' });
  const seasonsEl = h('div', { class: 'show-seasons-bar', 'data-scroll': 'x', 'data-scroll-pad': '60' });
  const epEngineNote = h('div', { class: 'show-engine-note' });
  const episodesEl = h('div', { class: 'show-episodes' });
  const episodesScroll = h('div', { class: 'show-episodes-scroll', 'data-scroll': 'y', 'data-scroll-pad': '16' }, episodesEl);
  const status = h('div', { class: 'show-status' });
  const el = h('section', { class: 'screen show-screen' }, [
    bg.el, h('div', { class: 'detail-shade' }),
    h('div', { class: 'show-top' }, [poster, h('div', { class: 'show-info' }, [title, tags, summary, actions])]),
    seasonsEl,
    epEngineNote,
    episodesScroll,
    status
  ]);

  let series = null;
  let seasons = [];
  let current = 0;
  let token = 0;
  let resumeKey = null;
  let autoplay = false;
  let selectedLang = 'latino';
  let userPickedLang = false;
  let seasonTimer = null;
  let epProbeTimer = null;
  let warmEpTimer = null;
  let epProbeToken = 0;
  let seasonLastEp = {};
  const POSEIDON_LANGS = ['latino', 'castellano', 'subtitulado'];

  function getSeriesLanguages() {
    const list = allEpisodes();
    const seen = {};
    let hasMeta = false;
    const addLang = l => {
      const clean = String(l || '').toLowerCase();
      const norm = clean === 'spanish' ? 'castellano' : (clean === 'english' ? 'subtitulado' : clean);
      if (norm) { seen[norm] = true; hasMeta = true; }
    };
    if (series && Array.isArray(series.languages)) {
      series.languages.forEach(addLang);
    }
    for (let i = 0; i < list.length; i++) {
      const ep = list[i];
      if (!ep) continue;
      if (Array.isArray(ep.languages)) ep.languages.forEach(addLang);
      if (ep.servers && typeof ep.servers === 'object') {
        Object.keys(ep.servers).forEach(k => {
          if (Array.isArray(ep.servers[k]) && ep.servers[k].length > 0) addLang(k);
        });
      }
    }
    if (!hasMeta) return POSEIDON_LANGS;
    return POSEIDON_LANGS.filter(k => seen[k]);
  }

  function formatLangLabel(lang) {
    if (lang === 'latino') return 'Audio pref.: Latino';
    if (lang === 'castellano') return 'Audio pref.: Castellano';
    return 'Audio pref.: Subtitulado';
  }

  function button(iconName, label, onEnter, primary) {
    const b = h('div', { class: 'btn focusable' + (primary ? ' primary' : '') }, [icon(iconName), h('span', { text: label })]);
    b._onEnter = onEnter;
    return b;
  }

  // Todos los episodios en orden (para "siguiente episodio" entre temporadas).
  function allEpisodes() {
    return seasons.reduce((acc, s) => acc.concat(s.episodes), []);
  }

  function findEpisodeMatch(targetItem) {
    if (!targetItem) return null;
    const list = allEpisodes();
    for (let i = 0; i < list.length; i++) {
      if (list[i].key === targetItem.key) return list[i];
    }
    if (targetItem.season && targetItem.number) {
      for (let i = 0; i < list.length; i++) {
        if (list[i].season === targetItem.season && list[i].number === targetItem.number) return list[i];
      }
    }
    return null;
  }

  function resolveResumeTarget() {
    const list = allEpisodes();
    if (!list.length) return { ep: null, t: 0, isNext: true };
    const last = lastEpisodeOf(series.key);
    const ep = last ? findEpisodeMatch(last.item) : null;
    let lastWatchedIdx = -1;
    for (let i = 0; i < list.length; i++) {
      if (isWatched(list[i].key)) lastWatchedIdx = i;
    }
    if (last && (!ep || isWatched(ep.key) || list.indexOf(ep) < lastWatchedIdx)) {
      clearProgress(last.item.key);
      return { ep: nextUnwatched(), t: 0, isNext: true };
    }
    if (ep && last) {
      const startSec = (last.readyNext || last.t < 10) ? 0 : last.t;
      return { ep, t: startSec, isNext: !!(last.readyNext || last.t < 10) };
    }
    return { ep: nextUnwatched(), t: 0, isNext: true };
  }

  function handleEpisodeResolveFail(ep, list) {
    const rows = toArray(episodesEl.querySelectorAll('.ep.focusable'));
    for (let i = 0; i < rows.length; i++) {
      if (rows[i]._item === ep && rows[i]._metaEl) {
        rows[i]._metaEl.textContent = buildEpMeta(ep, getProgress(ep.key), isWatched(ep.key));
        if (getFocused() === rows[i]) updateEpEngineNote(ep);
        break;
      }
    }
    const curIdx = list.indexOf(ep);
    const nextEp = curIdx >= 0 ? list[curIdx + 1] : null;
    const items = [
      { label: 'Reintentar T' + ep.season + ':E' + ep.number, icon: 'restart', action: () => play(ep, 0) }
    ];
    if (nextEp) {
      items.push({ label: 'Probar siguiente (T' + nextEp.season + ':E' + nextEp.number + ')', icon: 'play', action: () => play(nextEp, 0) });
    }
    items.push({ label: 'Cerrar', icon: 'check' });
    app.menu.open({
      title: 'T' + ep.season + ':E' + ep.number + ' no disponible ahora',
      subtitle: ep._lastError || 'Los servidores de este episodio no respondieron en el proveedor.',
      items
    });
  }

  function play(ep, startAt) {
    const list = allEpisodes();
    let resumeAt = startAt || 0;
    if (resumeAt > 0 && ep && ep.runtime > 60 && resumeAt >= ep.runtime - 15) {
      resumeAt = 0;
    }
    if (series && series.src === 'poseidon') {
      if (ep) ep._explicitLang = userPickedLang;
      const failOpt = { onResolveFail: () => handleEpisodeResolveFail(ep, list) };
      const st = inspectMediaStatus(ep);
      if (st.totalCount > 0 && st.directCount === 0 && !(canUseRepelisPlus() || canUseCuevanaS3())) {
        const myLoad = token;
        app.toast('Comprobando enlaces en vivo del episodio…');
        healPoseidonItem(ep, { force: true }).then(res => {
          if (myLoad !== token || !el.classList.contains('active')) return;
          if (res.status.directCount > 0 || canUseRepelisPlus() || canUseCuevanaS3()) {
            app.playEpisode(ep, list, list.indexOf(ep), resumeAt, selectedLang, failOpt);
          } else {
            const curIdx = list.indexOf(ep);
            const nextAvail = list.filter((e, idx) => {
              if (idx <= curIdx) return false;
              const stNext = inspectMediaStatus(e);
              return stNext.totalCount === 0 || stNext.directCount > 0;
            })[0];
            if (nextAvail) {
              app.menu.open({
                title: 'T' + ep.season + ':E' + ep.number + ' sin enlace directo',
                subtitle: 'Este episodio solo tiene enlaces protegidos en el proveedor.',
                items: [
                  { label: 'Saltar a T' + nextAvail.season + ':E' + nextAvail.number + ' (disponible)', icon: 'play', action: () => play(nextAvail, 0) },
                  { label: 'Cerrar', icon: 'check' }
                ]
              });
            } else {
              app.toast('Este episodio solo tiene enlaces externos protegidos en el proveedor', 4500);
            }
          }
        }).catch(() => {
          if (myLoad !== token || !el.classList.contains('active')) return;
          app.toast('No se pudo consultar el episodio ahora');
        });
        return;
      }
      app.playEpisode(ep, list, list.indexOf(ep), resumeAt, selectedLang, failOpt);
    } else {
      app.playEpisode(ep, list, list.indexOf(ep), resumeAt);
    }
  }

  // Siguiente episodio sin ver después del último terminado; si no hay historial, el primero.
  function nextUnwatched() {
    const list = allEpisodes();
    let lastDone = -1;
    list.forEach((e, i) => { if (isWatched(e.key)) lastDone = i; });
    return list[lastDone + 1] || list[0];
  }

  function renderHeaderTags() {
    clear(tags);
    const sCount = seasons.length || (Array.isArray(series.seasons) ? series.seasons.length : (series.seasons || series.seasonsCount || 0));
    const totalEps = seasons.reduce((n, s) => n + (s.episodes ? s.episodes.length : 0), 0);
    const srcTag = series.src === 'poseidon' ? 'Cartelera · Serie' : 'Pluto TV · gratis con anuncios';
    [
      series.year || '',
      ratingLabel(series.rating),
      sCount ? sCount + (sCount === 1 ? ' temporada' : ' temporadas') : '',
      totalEps ? totalEps + ' episodios' : '',
      series.genre,
      srcTag
    ].filter(Boolean).forEach(t => tags.appendChild(h('span', { class: 'tag', text: t })));
  }

  function renderActionsPreservingFocus() {
    const cur = getFocused();
    let actionIdx = -1;
    let seasonIdx = -1;
    let epKey = null;
    if (cur && actions.contains(cur)) {
      for (let i = 0; i < actions.children.length; i++) {
        if (actions.children[i] === cur) { actionIdx = i; break; }
      }
    } else if (cur && seasonsEl.contains(cur)) {
      seasonIdx = cur._seasonIdx;
    } else if (cur && episodesEl.contains(cur) && cur._item) {
      epKey = cur._item.key;
    }
    renderActions();
    if (!el.classList.contains('active')) return;
    if (actionIdx >= 0 && actions.children.length) {
      focus(actions.children[Math.min(actionIdx, actions.children.length - 1)]);
    } else if (seasonIdx >= 0 && seasonsEl.childNodes[seasonIdx]) {
      focus(seasonsEl.childNodes[seasonIdx], { noScroll: true });
    } else if (epKey) {
      const match = toArray(episodesEl.querySelectorAll('.ep.focusable')).filter(r => r._item && r._item.key === epKey)[0];
      if (match) focus(match, { noScroll: true });
    }
  }

  function renderActions() {
    clear(actions);
    const list = allEpisodes();
    if (!seasons.length || !list.length) return;
    const res = resolveResumeTarget();
    const targetEp = res.ep || list[0];
    const hasAnyWatched = list.some(e => isWatched(e.key));
    if (!res.isNext && res.t > 0) {
      actions.appendChild(button('play', 'Continuar T' + targetEp.season + ':E' + targetEp.number + '  ·  ' + formatTime(res.t), () => play(targetEp, res.t), true));
    } else {
      const verb = hasAnyWatched ? 'Siguiente ' : 'Empezar ';
      actions.appendChild(button('play', verb + 'T' + targetEp.season + ':E' + targetEp.number, () => play(targetEp, 0), true));
    }
    if (series && series.src === 'poseidon') {
      const rawAvail = getSeriesLanguages();
      const availLangs = (rawAvail.length > 1 || !(canUseRepelisPlus() || canUseCuevanaS3())) ? rawAvail : POSEIDON_LANGS;
      if (!userPickedLang && availLangs.length && availLangs.indexOf(selectedLang) < 0) {
        selectedLang = availLangs.indexOf('latino') >= 0 ? 'latino' : availLangs[0];
      }
      if (availLangs.length > 1) {
        actions.appendChild(button('globe', formatLangLabel(selectedLang), () => {
          userPickedLang = true;
          const idx = availLangs.indexOf(selectedLang);
          const nextIdx = (idx >= 0 ? idx + 1 : 0) % availLangs.length;
          selectedLang = availLangs[nextIdx];
          app.toast(formatLangLabel(selectedLang));
          renderActionsPreservingFocus();
        }));
      }
    }
    const fav = isFavorite(series.key);
    actions.appendChild(button(fav ? 'check' : 'plus', fav ? 'En Mi lista' : 'Mi lista', () => {
      app.toast(toggleFavorite(series) ? 'Serie agregada a Mi lista' : 'Quitada de Mi lista');
      app.markDirty();
      renderActionsPreservingFocus();
    }));
  }

  function buildEpMeta(ep, p, done) {
    const st = series && series.src === 'poseidon' ? inspectMediaStatus(ep) : null;
    const warnBit = st && st.totalCount > 0 && st.directCount === 0
      ? '⚠ Sin enlace directo'
      : (ep && ep._lastError ? '⚠ Caído en proveedor' : '');
    return [
      formatDuration(ep.runtime),
      ep.quality ? ep.quality.toUpperCase() : '',
      formatLanguagesSummary(ep.languages),
      warnBit,
      done ? '✓ Visto' : p ? 'Vas en ' + formatTime(p.t) : ''
    ].filter(Boolean).join('  ·  ');
  }

  function updateEpEngineNote(ep) {
    if (!series || series.src !== 'poseidon' || !ep) {
      epEngineNote.style.display = 'none';
      epEngineNote.textContent = '';
      epEngineNote.className = 'show-engine-note';
      return;
    }
    const st = inspectMediaStatus(ep);
    epEngineNote.style.display = '';
    epEngineNote.className = 'show-engine-note ' + st.tone;
    epEngineNote.textContent = 'T' + ep.season + ':E' + ep.number + '  ·  ' + st.headline + ' — ' + st.reason;
  }

  function scheduleWarmEpisode(my) {
    clearTimeout(warmEpTimer);
    if (!series || series.src !== 'poseidon' || series.repelisOnly || !seasons.length) return;
    warmEpTimer = setTimeout(() => {
      if (my !== token || !el.classList.contains('active')) return;
      const ep = resolveResumeTarget().ep;
      if (!ep || inspectMediaStatus(ep).directCount === 0) return;
      resolvePoseidonUrls(ep, selectedLang, { skipRepelis: true }).catch(() => {});
    }, isLiteTV ? 1200 : 800);
  }

  function probeEpisodeMeta(row) {
    const ep = row && row._item;
    if (!series || series.src !== 'poseidon' || !ep || !ep.slug || ep._langsProbed) return;
    clearTimeout(epProbeTimer);
    const myLoad = token;
    const myProbe = ++epProbeToken;
    const prevLangs = getSeriesLanguages().join(',');
    epProbeTimer = setTimeout(() => {
      if (myProbe !== epProbeToken || myLoad !== token || !el.classList.contains('active')) return;
      inspectEpisodeLive(ep).then(() => {
        if (myLoad !== token || !el.classList.contains('active')) return;
        if (row._metaEl) row._metaEl.textContent = buildEpMeta(ep, getProgress(ep.key), isWatched(ep.key));
        if (myProbe === epProbeToken && getFocused() === row) updateEpEngineNote(ep);
        if (getSeriesLanguages().join(',') !== prevLangs) {
          renderActionsPreservingFocus();
        }
      }).catch(() => {});
    }, 450);
  }

  function epThumb(ep, p, done) {
    const thumb = h('div', { class: 'ep-thumb' + (ep.poster ? ' has-img' : '') });
    if (ep.poster) {
      const img = h('img', { 'data-src': ep.poster, alt: '' });
      img.decoding = 'async';
      img.onerror = () => thumb.classList.remove('has-img');
      img.onload = () => thumb.classList.add('img-ready');
      thumb.appendChild(img);
    }
    thumb.appendChild(h('span', { class: 'ep-badge', text: (done ? '✓ ' : '') + 'E' + ep.number }));
    thumb.appendChild(h('span', { class: 'ep-play-dot', text: '▶' }));
    if (p) thumb.appendChild(h('div', { class: 'progress' }, h('div', { class: 'progress-fill', style: 'width:' + Math.round(100 * p.t / p.d) + '%' })));
    return thumb;
  }

  function targetEpisodeEl() {
    const rows = toArray(episodesEl.querySelectorAll('.ep.focusable'));
    if (!rows.length) return null;
    const savedKey = seasonLastEp[current];
    if (savedKey) {
      const bySaved = rows.filter(r => r._item && r._item.key === savedKey)[0];
      if (bySaved) return bySaved;
    }
    const last = lastEpisodeOf(series.key);
    if (last) {
      const byProgress = rows.filter(r => r._item && r._item.key === last.item.key)[0];
      if (byProgress) return byProgress;
    }
    return rows[0];
  }

  function selectSeason(idx, moveToEpisode) {
    if (idx < 0 || idx >= seasons.length) return;
    clearTimeout(epProbeTimer);
    epProbeToken++;
    current = idx;
    const pills = toArray(seasonsEl.childNodes);
    for (let i = 0; i < pills.length; i++) {
      pills[i].classList.toggle('current', i === current);
    }
    renderEpisodes();
    episodesScroll.scrollTop = 0;
    loadVisibleImages(el);
    if (moveToEpisode) {
      const t = targetEpisodeEl();
      if (t) focus(t);
    }
  }

  function renderSeasons() {
    clear(seasonsEl);
    seasons.forEach((s, i) => {
      const allDone = s.episodes.length > 0 && s.episodes.every(ep => isWatched(ep.key));
      const countTxt = s.episodes.length ? ' · ' + s.episodes.length : '';
      const b = h('div', {
        class: 'season focusable' + (i === current ? ' current' : '') + (allDone ? ' watched' : ''),
        text: (allDone ? '✓ ' : '') + 'Temporada ' + s.number + countTxt
      });
      b._seasonIdx = i;
      b._onEnter = () => selectSeason(i, true);
      seasonsEl.appendChild(b);
    });
  }

  function renderEpisodes() {
    clear(episodesEl);
    const season = seasons[current];
    if (!season) return;
    season.episodes.forEach(ep => {
      const p = getProgress(ep.key);
      const done = isWatched(ep.key);
      const meta = buildEpMeta(ep, p, done);
      const metaEl = h('div', { class: 'ep-meta', text: meta });
      const row = h('div', { class: 'ep focusable' + (done ? ' watched' : '') }, [
        epThumb(ep, p, done),
        h('div', { class: 'ep-body' }, [
          h('div', { class: 'ep-title', text: ep.number + '. ' + (ep.title || ('Episodio ' + ep.number)) }),
          metaEl,
          ep.description ? h('div', { class: 'ep-desc', text: ep.description }) : null
        ])
      ]);
      row._item = ep;
      row._metaEl = metaEl;
      row._onEnter = () => play(ep, p ? p.t : 0);
      episodesEl.appendChild(row);
    });
    loadVisibleImages(el);
  }

  function syncSeriesUpdatesInBackground(my) {
    if (!series || series.src !== 'poseidon' || !series.slug) return;
    if (series._seasonsCheckedAt && Date.now() - series._seasonsCheckedAt < 30 * 60 * 1000) return;
    const selected = series;
    refreshPoseidonSeriesSeasons(selected).then(res => {
      if (my !== token || series !== selected || !el.classList.contains('active') || !res || !res.addedCount) return;
      seasons = res.seasons;
      const focused = getFocused();
      const actionIdx = focused && actions.contains(focused) ? toArray(actions.children).indexOf(focused) : -1;
      const curEpKey = focused && focused._item ? focused._item.key : null;
      const wasInSeason = focused && seasonsEl.contains(focused);
      const seasonIdx = current;
      renderHeaderTags();
      renderActions();
      renderSeasons();
      renderEpisodes();
      if (app.syncPlayerEpisodes) app.syncPlayerEpisodes(series, allEpisodes(), selectedLang);
      if (actionIdx >= 0 && actions.children.length) {
        focus(actions.children[Math.min(actionIdx, actions.children.length - 1)]);
      } else if (wasInSeason && seasonsEl.childNodes[seasonIdx]) {
        focus(seasonsEl.childNodes[seasonIdx]);
      } else if (curEpKey) {
        const match = toArray(episodesEl.querySelectorAll('.ep.focusable')).filter(r => r._item && r._item.key === curEpKey)[0];
        if (match) focus(match);
      }
      app.toast('Actualizado: +' + res.addedCount + (res.addedCount === 1 ? ' episodio nuevo' : ' episodios nuevos'));
    }).catch(() => {});
  }

  function load() {
    const my = ++token;
    const hadPreloaded = !!(series.src === 'poseidon' && series.seasons && series.seasons.length);
    status.textContent = hadPreloaded ? '' : 'Cargando episodios…';
    const fetcher = (series.src === 'poseidon')
      ? (hadPreloaded ? Promise.resolve(series.seasons) : loadPoseidonSeasons(series))
      : loadSeasons(series);

    fetcher.then(list => {
      if (my !== token) return;
      seasons = list;
      status.textContent = list.length ? '' : 'Esta serie no tiene episodios disponibles ahora.';
      // Abrir en la temporada del episodio real a continuar (o del pedido desde "Continuar viendo").
      const last = lastEpisodeOf(series.key);
      if (series.src === 'poseidon' && last && last.lang) {
        const l = String(last.lang).toLowerCase();
        const mapped = l === 'spanish' ? 'castellano' : (l === 'english' ? 'subtitulado' : l);
        if (last.explicitLang || mapped === 'latino') {
          selectedLang = mapped;
          if (last.explicitLang) userPickedLang = true;
        }
      }
      const resumeInfo = resolveResumeTarget();
      const requested = resumeKey ? findEpisodeMatch({ key: resumeKey }) : null;
      const chosenEp = (requested && (autoplay || !isWatched(requested.key))) ? requested : resumeInfo.ep;
      const target = chosenEp ? chosenEp.key : null;
      current = 0;
      seasons.forEach((s, i) => { if (s.episodes.some(e => e.key === target)) current = i; });
      if (target) seasonLastEp[current] = target;
      bg.load(series.art || series.poster);
      if (series.poster) poster.src = series.poster;
      if (series.overview && !summary.textContent) summary.textContent = series.overview;
      renderHeaderTags();
      renderActions();
      renderSeasons();
      renderEpisodes();
      if (app.syncPlayerEpisodes) app.syncPlayerEpisodes(series, allEpisodes(), selectedLang);
      if (!el.classList.contains('active')) return;
      focus(target && targetEpisodeEl() || actions.firstChild || seasonsEl.firstChild);
      if (hadPreloaded) syncSeriesUpdatesInBackground(my);
      // Abierto desde "Seguir viendo" de Google TV: arrancar ese episodio donde quedó.
      if (autoplay) {
        autoplay = false;
        const ep = findEpisodeMatch({ key: target }) || chosenEp;
        const p = ep && getProgress(ep.key);
        if (ep) play(ep, (p && !p.readyNext) ? p.t : 0);
      } else {
        scheduleWarmEpisode(my);
      }
    }, err => {
      if (my !== token) return;
      status.textContent = 'No se pudo cargar la serie (' + err.message + ').';
    });
  }

  const screen = {
    name: 'show',
    el,
    lastFocus: null,
    getSeriesKey() { return series && series.key; },
    mount(params) {
      clearTimeout(seasonTimer);
      clearTimeout(epProbeTimer);
      clearTimeout(warmEpTimer);
      epProbeToken++;
      series = params.series;
      resumeKey = params.resumeKey || null;
      autoplay = !!params.autoplay;
      selectedLang = 'latino';
      userPickedLang = false;
      seasonLastEp = {};
      seasons = [];
      bg.load(series.art || series.poster);
      poster.removeAttribute('src');
      if (series.poster) poster.src = series.poster;
      title.textContent = series.name;
      renderHeaderTags();
      summary.textContent = series.summary || series.overview || '';
      clear(actions);
      clear(seasonsEl);
      clear(episodesEl);
      updateEpEngineNote(null);
      screen.lastFocus = null;
      if (app.wakeSync) app.wakeSync(8000);
      load();
    },
    // Al volver del reproductor: progreso, ✓ y "Continuar" al día, sin perder la temporada ni el foco del botón superior.
    refresh() {
      if (!seasons.length) return;
      if (series && series.src === 'poseidon') {
        const last = lastEpisodeOf(series.key);
        if (last && last.lang) {
          const l = String(last.lang).toLowerCase();
          const mapped = l === 'spanish' ? 'castellano' : (l === 'english' ? 'subtitulado' : l);
          if (last.explicitLang || mapped === 'latino') {
            selectedLang = mapped;
            if (last.explicitLang) userPickedLang = true;
          }
        }
      }
      const focused = screen.lastFocus;
      const actionIdx = focused && actions.contains(focused) ? toArray(actions.children).indexOf(focused) : -1;
      const seasonIdx = focused && seasonsEl.contains(focused) ? focused._seasonIdx : -1;
      const epKey = focused && focused._item ? focused._item.key : null;
      const browsingSeasonOrEp = !!(focused && (seasonsEl.contains(focused) || episodesEl.contains(focused)));
      if (!browsingSeasonOrEp) {
        const res = resolveResumeTarget();
        if (res && res.ep) {
          let foundSeasonIdx = -1;
          seasons.forEach((s, i) => {
            if (foundSeasonIdx < 0 && s.episodes.some(e => e.key === res.ep.key)) foundSeasonIdx = i;
          });
          if (foundSeasonIdx >= 0) {
            current = foundSeasonIdx;
            seasonLastEp[current] = res.ep.key;
          }
        }
      }
      renderHeaderTags();
      renderActions();
      renderSeasons();
      renderEpisodes();
      screen.lastFocus = null;
      if (actionIdx >= 0 && actions.children.length) {
        screen.lastFocus = actions.children[Math.min(actionIdx, actions.children.length - 1)];
      } else if (seasonIdx >= 0 && seasonsEl.childNodes[seasonIdx]) {
        screen.lastFocus = seasonsEl.childNodes[seasonIdx];
      } else if (epKey) {
        const rows = episodesEl.childNodes;
        for (let i = 0; i < rows.length; i++) if (rows[i]._item && rows[i]._item.key === epKey) screen.lastFocus = rows[i];
      }
    },
    firstFocus() {
      return actions.firstChild || seasonsEl.firstChild || null;
    },
    onHide() {
      token++;
      epProbeToken++;
      clearTimeout(seasonTimer);
      clearTimeout(epProbeTimer);
      clearTimeout(warmEpTimer);
    },
    candidates(cur, dir) {
      if (actions.contains(cur)) {
        if (dir === 'left' || dir === 'right') return toArray(actions.querySelectorAll('.focusable'));
        if (dir === 'down') {
          const pill = seasonsEl.childNodes[current] || seasonsEl.firstChild;
          return pill ? [pill] : toArray(episodesEl.querySelectorAll('.ep.focusable'));
        }
        return [];
      }
      if (seasonsEl.contains(cur)) {
        if (dir === 'left' || dir === 'right') return toArray(seasonsEl.querySelectorAll('.season.focusable'));
        if (dir === 'up') return actions.firstChild ? [actions.firstChild] : [];
        if (dir === 'down') {
          if (typeof cur._seasonIdx === 'number' && cur._seasonIdx !== current) {
            clearTimeout(seasonTimer);
            selectSeason(cur._seasonIdx, false);
          }
          const ep = targetEpisodeEl();
          return ep ? [ep] : [];
        }
        return [];
      }
      if (episodesEl.contains(cur)) {
        if (dir === 'up' || dir === 'down') return toArray(episodesEl.querySelectorAll('.ep.focusable'));
        return [];
      }
      return null;
    },
    onFocus(elFocused) {
      if (seasonsEl.contains(elFocused)) {
        clearTimeout(seasonTimer);
        const idx = elFocused._seasonIdx;
        if (typeof idx === 'number' && idx !== current) {
          seasonTimer = setTimeout(() => {
            if (current !== idx && el.classList.contains('active')) selectSeason(idx, false);
          }, 130);
        }
        return;
      }
      clearTimeout(seasonTimer);
      if (episodesEl.contains(elFocused)) {
        if (elFocused._item) {
          seasonLastEp[current] = elFocused._item.key;
          updateEpEngineNote(elFocused._item);
        }
        loadVisibleImages(el);
        probeEpisodeMeta(elFocused);
      }
    },
    onEdge(dir, cur) {
      if (dir === 'up' && closest(cur, '.show-episodes') && seasonsEl.childNodes[current]) {
        focus(seasonsEl.childNodes[current]);
        return true;
      }
      if (dir === 'down' && closest(cur, '.show-seasons-bar')) {
        const ep = targetEpisodeEl();
        if (ep) { focus(ep); return true; }
      }
      return false;
    },
    onAction(action) {
      if ((action === 'chup' || action === 'chdown') && seasons.length > 1) {
        const nextIdx = (current + (action === 'chup' ? 1 : -1) + seasons.length) % seasons.length;
        selectSeason(nextIdx, false);
        if (seasonsEl.childNodes[nextIdx]) focus(seasonsEl.childNodes[nextIdx]);
        return true;
      }
      return false;
    },
    afterShow() {
      loadVisibleImages(el);
    }
  };
  return screen;
}
