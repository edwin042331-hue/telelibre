// Ficha de película: póster, datos, sinopsis y acciones (Reanudar / Desde el inicio / Mi lista).
import { h, clear } from './dom.js';
import { icon } from './icons.js';
import { createBackdrop } from './backdrop.js';
import { focus, getFocused } from './focus.js';
import { itemTags, formatTime, formatAudioLabel } from './format.js';
import { getProgress, isFavorite, toggleFavorite } from '../store.js';
import { resolveMovie } from '../vod.js';
import { hasPoseidonSource, getPoseidonMoviesSync, searchPoseidonLive } from '../poseidon.js';
import { resolvePoseidonUrls, isResolvableServer, canUseRepelisPlus, canUseCuevanaS3, inspectRepelisTitle, deriveQualityForLang, hasPendingCamUpgrade, normalizePoseidonLang } from '../resolvers.js';
import { inspectMediaStatus, healPoseidonItem } from '../engine.js';

export function createDetailScreen(app) {
  const bg = createBackdrop('detail-bg', 16 / 9);
  const poster = h('img', { class: 'detail-poster', alt: '' });
  const title = h('h1', { class: 'detail-title' });
  const tags = h('div', { class: 'tags' });
  const desc = h('p', { class: 'detail-desc' });
  const progressBar = h('div', { class: 'progress big' }, h('div', { class: 'progress-fill' }));
  const progressText = h('div', { class: 'detail-progress-text' });
  const actions = h('div', { class: 'actions' });
  const engineNote = h('div', { class: 'engine-note' });
  const el = h('section', { class: 'screen detail-screen' }, [
    bg.el, h('div', { class: 'detail-shade' }),
    h('div', { class: 'detail-body' }, [poster, h('div', { class: 'detail-info' }, [title, tags, progressBar, progressText, actions, engineNote, desc])])
  ]);

  let movie = null;
  let list = [];
  let index = 0;
  let resolved = null;
  let resolvedLang = '';
  let warmTimer = null;
  let token = 0;
  let selectedLang = 'latino';
  let userPickedLang = false;
  let tmdbMatch = null;
  let tmdbState = 'idle';

  function getAvailableLangs() {
    if (!movie) return [];
    const raw = (Array.isArray(movie.languages) && movie.languages.length > 0)
      ? movie.languages
      : (movie.servers && typeof movie.servers === 'object' ? Object.keys(movie.servers) : []);
    const order = ['latino', 'castellano', 'english'];
    const norm = raw.map(k => {
      const clean = String(k || '').toLowerCase();
      if (clean === 'spanish') return 'castellano';
      if (clean === 'subtitulado') return 'english';
      return clean;
    }).filter(Boolean);
    const ordered = [];
    order.forEach(k => { if (norm.indexOf(k) >= 0 && ordered.indexOf(k) < 0) ordered.push(k); });
    norm.forEach(k => { if (ordered.indexOf(k) < 0) ordered.push(k); });
    return ordered;
  }

  function pickBestInitialLang(available) {
    if (movie && movie.servers && typeof movie.servers === 'object') {
      for (let i = 0; i < available.length; i++) {
        const k = available[i];
        const keys = k === 'castellano' ? ['castellano', 'spanish']
          : (k === 'english' ? ['english', 'subtitulado'] : [k]);
        for (let j = 0; j < keys.length; j++) {
          const list = movie.servers[keys[j]];
          if (Array.isArray(list) && list.some(isResolvableServer)) return k;
        }
      }
    }
    return available.indexOf('latino') >= 0 ? 'latino' : (available.length > 0 ? available[0] : 'latino');
  }

  function scheduleWarmResolve(selected, my) {
    clearTimeout(warmTimer);
    if (!selected || selected.src !== 'poseidon' || selected.repelisOnly || !hasPoseidonSource(selected)) return;
    const st = inspectMediaStatus(selected);
    if (st.totalCount > 0 && st.directCount === 0) return;
    const targetLang = selectedLang;
    warmTimer = setTimeout(() => {
      if (my !== token || movie !== selected || !el.classList.contains('active') || selectedLang !== targetLang) return;
      if (resolved && resolvedLang === targetLang) return;
      resolvePoseidonUrls(selected, targetLang, { skipRepelis: true }).then(urls => {
        if (my !== token || movie !== selected || selectedLang !== targetLang || !Array.isArray(urls) || !urls.length) return;
        const actualNorm = normalizePoseidonLang(selected._actualLang || '');
        const wantNorm = normalizePoseidonLang(targetLang || 'latino');
        if (actualNorm && actualNorm !== wantNorm && (canUseRepelisPlus() || canUseCuevanaS3())) return;
        resolved = { urls, subtitles: [], duration: selected.runtime || selected.duration || 7200 };
        resolvedLang = targetLang;
        renderEngineNote();
      }).catch(() => {});
    }, 600);
  }

  function formatLangLabel(lang) {
    return formatAudioLabel(lang, false);
  }

  function button(iconName, label, onEnter, primary) {
    const b = h('div', { class: 'btn focusable' + (primary ? ' primary' : '') }, [icon(iconName), h('span', { text: label })]);
    b._onEnter = onEnter;
    return b;
  }

  function renderTags() {
    clear(tags);
    const view = (movie && movie.src === 'poseidon' && !movie.repelisOnly)
      ? Object.assign({}, movie, { quality: deriveQualityForLang(movie.servers, selectedLang, movie.quality) })
      : movie;
    itemTags(view).forEach(t => tags.appendChild(h('span', { class: 'tag', text: t })));
  }

  function renderEngineNote() {
    if (!movie || movie.src !== 'poseidon') {
      engineNote.style.display = 'none';
      engineNote.textContent = '';
      engineNote.className = 'engine-note';
      return;
    }
    const actualNorm = normalizePoseidonLang(movie._actualLang || '');
    const wantNorm = normalizePoseidonLang(selectedLang || 'latino');
    if (resolved && resolvedLang === selectedLang && actualNorm && actualNorm !== wantNorm) {
      engineNote.style.display = '';
      engineNote.className = 'engine-note info';
      engineNote.textContent = '💬 Audio ' + formatAudioLabel(selectedLang, true) + ' caído en proveedor  ·  Listo en ' + formatAudioLabel(movie._actualLang, true);
      return;
    }
    const st = inspectMediaStatus(movie, selectedLang);
    engineNote.style.display = '';
    engineNote.className = 'engine-note ' + st.tone;
    engineNote.textContent = st.headline + '  ·  ' + st.reason;
  }

  function preserveFocusAndRender() {
    const cur = getFocused();
    let idx = -1;
    if (cur && actions.contains(cur)) {
      for (let i = 0; i < actions.children.length; i++) {
        if (actions.children[i] === cur) { idx = i; break; }
      }
    }
    renderActions();
    if (idx >= 0 && el.classList.contains('active') && actions.children.length) {
      focus(actions.children[Math.min(idx, actions.children.length - 1)]);
    }
  }

  function openTmdbMatch(found) {
    if (!found) return;
    if (found.type === 'series') app.replace('show', { series: found });
    else app.replace('detail', { item: found, list: [found], index: 0 });
  }

  function checkTmdbAvailability(selected, my) {
    const key = 'poseidon:' + (selected.type === 'series' ? 'serie:' : '') + selected.tmdbId;
    const local = getPoseidonMoviesSync().filter(item => item.key === key)[0];
    if (local) {
      tmdbMatch = local;
      tmdbState = 'found';
      renderActions();
      return;
    }
    tmdbState = 'checking';
    renderActions();
    searchPoseidonLive(selected.name).then(results => {
      const found = results.filter(item => item.key === key)[0];
      if (found || !selected.originalName || selected.originalName === selected.name) return found;
      return searchPoseidonLive(selected.originalName).then(extra => extra.filter(item => item.key === key)[0]);
    }).then(found => {
      if (my !== token || movie !== selected) return;
      tmdbMatch = found || null;
      tmdbState = found ? 'found' : 'missing';
      preserveFocusAndRender();
    }).catch(() => {
      if (my !== token || movie !== selected) return;
      tmdbMatch = null;
      tmdbState = 'error';
      preserveFocusAndRender();
    });
  }

  function renderActions() {
    clear(actions);
    const hasStream = movie.src !== 'tmdb' && (movie.src !== 'poseidon' || hasPoseidonSource(movie));
    const p = hasStream ? getProgress(movie.key) : null;

    if (movie.src === 'tmdb') {
      if (tmdbState === 'found' && tmdbMatch) {
        const label = tmdbMatch.type === 'series' ? 'Ver temporadas y episodios' : 'Ver ahora en la Cartelera';
        actions.appendChild(button('play', label, () => openTmdbMatch(tmdbMatch), true));
      } else if (tmdbState === 'checking') {
        actions.appendChild(button('search', 'Comprobando disponibilidad en la Cartelera…', () => {
          app.toast('Buscando en la Cartelera…');
        }, true));
      } else {
        actions.appendChild(button('search', 'Sin video en la Cartelera · Reintentar', () => {
          checkTmdbAvailability(movie, token);
        }, true));
      }
    } else if (!hasStream) {
      actions.appendChild(button('clock', 'Próximamente en la Cartelera', () => {
        app.toast('Este título aún no tiene enlaces de video disponibles.');
      }, true));
    } else if (movie.src === 'poseidon' && inspectMediaStatus(movie).totalCount > 0 && inspectMediaStatus(movie).directCount === 0 && !(canUseRepelisPlus() || canUseCuevanaS3())) {
      const selectedRef = movie;
      const myRef = token;
      actions.appendChild(button('restart', 'Re-verificar servidores en vivo', () => {
        app.toast('Buscando enlaces directos en vivo…');
        healPoseidonItem(selectedRef, { force: true }).then(res => {
          if (myRef !== token || movie !== selectedRef) return;
          if (res.changed) app.markDirty();
          renderTags();
          renderEngineNote();
          preserveFocusAndRender();
          if (res.status.directCount > 0) {
            scheduleWarmResolve(selectedRef, myRef);
            app.toast('¡Listo! Se encontró servidor directo');
          } else {
            app.toast('Sigue sin servidor directo en el proveedor', 4500);
          }
        }).catch(() => {
          app.toast('No se pudo consultar el proveedor ahora');
        });
      }, true));
    } else {
      const play = start => {
        const pre = (resolved && (!resolvedLang || resolvedLang === selectedLang)) ? resolved : null;
        app.playMovie(movie, list, index, pre, start, selectedLang);
      };
      const main = p ? button('play', 'Reanudar ' + formatTime(p.t), () => play(p.t), true) : button('play', 'Ver ahora', () => play(0), true);
      actions.appendChild(main);
      if (p) actions.appendChild(button('restart', 'Desde el inicio', () => play(0)));
    }

    const langs = getAvailableLangs();
    if (langs.length > 1) {
      if (langs.indexOf(selectedLang) < 0) selectedLang = langs[0];
      actions.appendChild(button('globe', formatLangLabel(selectedLang), () => {
        userPickedLang = true;
        const nextIdx = (langs.indexOf(selectedLang) + 1) % langs.length;
        selectedLang = langs[nextIdx];
        resolved = null;
        resolvedLang = '';
        app.toast('Audio: ' + formatAudioLabel(selectedLang, true));
        renderTags();
        renderEngineNote();
        preserveFocusAndRender();
        scheduleWarmResolve(movie, token);
      }));
    }

    const fav = isFavorite(movie.key);
    actions.appendChild(button(fav ? 'check' : 'plus', fav ? 'En Mi lista' : 'Mi lista', () => {
      app.toast(toggleFavorite(movie) ? 'Agregada a Mi lista' : 'Quitada de Mi lista');
      app.markDirty();
      renderActions();
      focus(actions.lastChild);
    }));
    progressBar.style.display = p ? '' : 'none';
    progressText.textContent = p ? 'Quedan ' + formatTime(p.d - p.t) : '';
    if (p) progressBar.firstChild.style.width = Math.round(100 * p.t / p.d) + '%';
    screen.lastFocus = null;
  }

  function refreshPoseidonLive(selected, my) {
    healPoseidonItem(selected).then(res => {
      if (my !== token || movie !== selected) return;
      const mergedLangs = getAvailableLangs();
      if (!userPickedLang && mergedLangs.length) {
        selectedLang = pickBestInitialLang(mergedLangs);
      }
      if (res.changed) app.markDirty();
      if (res.changed || res.upgradedToHd || res.upgradedToLatino) {
        resolved = null;
        resolvedLang = '';
      }
      if (res.upgradedToHd) {
        app.toast('✨ El motor actualizó esta película automáticamente a HD', 4200);
      } else if (res.upgradedToLatino) {
        app.toast('✨ El motor encontró audio Español Latino disponible', 4200);
      }
      renderTags();
      renderEngineNote();
      preserveFocusAndRender();
      if (!resolved) scheduleWarmResolve(selected, my);
    }).catch(() => {});
  }

  const screen = {
    name: 'detail',
    el,
    lastFocus: null,
    mount(params) {
      clearTimeout(warmTimer);
      movie = params.item;
      list = params.list || [movie];
      index = params.index || 0;
      resolved = null;
      resolvedLang = '';
      userPickedLang = false;
      tmdbMatch = null;
      tmdbState = 'idle';
      const available = getAvailableLangs();
      selectedLang = pickBestInitialLang(available);
      const my = ++token;
      bg.load(movie.art || movie.poster);
      poster.removeAttribute('src');
      if (movie.poster) poster.src = movie.poster;
      title.textContent = movie.name;
      renderTags();
      renderActions();
      renderEngineNote();
      if (app.wakeSync) app.wakeSync(8000);
      // Poseidon: catálogo de estrenos HD con sinopsis precargada.
      if (movie.src === 'tmdb') {
        desc.textContent = movie.overview || 'Ficha informativa de TMDB. Comprobando disponibilidad en la Cartelera…';
        checkTmdbAvailability(movie, my);
        return;
      }
      if (movie.src === 'poseidon' && movie.repelisOnly && movie.repelisSlug) {
        resolved = null;
        desc.textContent = movie.overview || movie.summary || 'Comprobando idiomas y disponibilidad…';
        const selected = movie;
        inspectRepelisTitle(selected).then(hydrated => {
          if (my !== token || movie !== selected || !el.classList.contains('active')) return;
          if (hydrated && hydrated.type === 'series') {
            app.replace('show', { series: hydrated });
            return;
          }
          if (!userPickedLang) selectedLang = pickBestInitialLang(getAvailableLangs());
          bg.load(selected.art || selected.poster);
          desc.textContent = selected.overview || selected.summary || 'Listo para reproducir.';
          renderTags();
          renderEngineNote();
          preserveFocusAndRender();
          if (!actions.contains(getFocused()) && actions.firstChild) focus(actions.firstChild);
        }).catch(() => {});
        return;
      }
      if (movie.src === 'poseidon') {
        resolved = null;
        desc.textContent = movie.overview || movie.summary || 'Abre esta película para consultar los servidores disponibles.';
        refreshPoseidonLive(movie, my);
        const waitLiveUpgrade = hasPendingCamUpgrade(movie) ||
          !Array.isArray(movie.languages) ||
          movie.languages.indexOf('latino') < 0;
        if (!waitLiveUpgrade) scheduleWarmResolve(movie, my);
        return;
      }
      // Película del catálogo de la API de Pluto: la URL se arma con la sesión al reproducir.
      if (movie.path) {
        resolved = null;
        desc.textContent = movie.summary || 'Película gratuita con anuncios, cortesía de Pluto TV.';
        return;
      }
      // Pluto (lista M3U) o lista VOD propia ya trae la URL de reproducción; Internet Archive necesita consultar la ficha.
      if (movie.direct) {
        resolved = { urls: movie.urls, subtitles: [], description: '', duration: 0 };
        desc.textContent = movie.customVod ? (movie.summary || 'Película de tu lista M3U personal.') : 'Película gratuita con anuncios, cortesía de Pluto TV.';
        return;
      }
      desc.textContent = 'Cargando sinopsis…';
      // La ficha completa (MP4, subtítulos, sinopsis) se pide al abrir, no en la carga inicial.
      resolveMovie(movie).then(r => {
        if (my !== token) return;
        resolved = r;
        desc.textContent = r.description ? r.description.slice(0, 600) + (r.description.length > 600 ? '…' : '') : '';
        if (!r.urls.length) desc.textContent = 'Esta película no tiene un video compatible en este momento.';
      }, () => {
        if (my === token) desc.textContent = '';
      });
    },
    // Al volver del reproductor se actualiza el botón "Reanudar" y cualquier mejora de calidad/audio.
    refresh() {
      if (movie) {
        resolved = null;
        resolvedLang = '';
        if (movie.src === 'poseidon') {
          const closed = app._lastClosedMedia && app._lastClosedMedia.key === movie.key ? app._lastClosedMedia : null;
          if (closed) {
            if (closed._preferredLang) movie._preferredLang = closed._preferredLang;
            if (closed._explicitLang) movie._explicitLang = true;
            if (closed._actualLang) movie._actualLang = closed._actualLang;
            if (closed._sourceProvider !== undefined) movie._sourceProvider = closed._sourceProvider;
            if (closed.servers) movie.servers = closed.servers;
            if (closed.quality) movie.quality = closed.quality;
          }
          const savedProg = getProgress(movie.key);
          const prefRaw = movie._preferredLang || (savedProg && savedProg.explicitLang ? savedProg.lang : '');
          if (prefRaw) {
            const pref = normalizePoseidonLang(prefRaw);
            if (pref) selectedLang = pref;
          }
        }
        renderTags();
        renderActions();
        renderEngineNote();
      }
    },
    onHide() {
      clearTimeout(warmTimer);
      token++;
    },
    firstFocus() {
      return actions.firstChild;
    }
  };
  return screen;
}
