// Ajustes: fuentes activas, filtros, listas propias y mantenimiento.
import { h, clear, toArray } from './dom.js';
import { focus } from './focus.js';
import { createKeyboard, handlePhysicalKey } from './keyboard.js';
import { state, saveSettings, clearRecents } from '../store.js';
import { resetHealth, tasteSummary, resetTaste } from '../smart.js';
import { BUILTIN_SOURCES, isSourceOn } from '../sources.js';
import { VOD_SOURCES, isVodSourceOn } from '../vod.js';
import { platform, platformLabel } from '../platform.js';
import { load, storageUsage, profiles, activeProfile, removeProfile, PROFILES_FROZEN } from '../store.js';
import { recentErrors, clearErrors, recentTrace, clearTrace } from '../diag.js';
import { canUseRepelisPlus, canUseCuevanaS3 } from '../resolvers.js';
import { getPoseidonCatalogStatus } from '../poseidon.js';
import { available as hasAccounts, username, statusText, diagDeviceId } from '../sync.js';
import { formatClock } from './format.js';

function item(label, value, onEnter, extraClass) {
  const valueEl = h('span', { class: 'setting-value', text: value });
  const row = h('div', { class: 'setting focusable' + (extraClass ? ' ' + extraClass : '') }, [h('span', { class: 'setting-label', text: label }), valueEl]);
  row._onEnter = onEnter;
  return row;
}

export function createSettingsScreen(app) {
  const list = h('div', { class: 'settings-list' });
  const scroller = h('div', { class: 'settings-scroll', 'data-scroll': 'y', 'data-scroll-pad': '200' }, list);
  const el = h('section', { class: 'screen settings-screen' }, [h('h1', { class: 'screen-title', text: 'Ajustes' }), scroller]);

  function onOff(v) {
    return v ? 'Activado' : 'Desactivado';
  }

  function section(title) {
    list.appendChild(h('h2', { class: 'settings-section', text: title }));
  }

  function render(focusIndex) {
    clear(list);
    const s = state.settings;
    const stats = app.data.stats;

    // En modo infantil los ajustes quedan bloqueados: solo se puede salir con el PIN.
    if (app.kidsOn()) {
      section('Modo infantil activado');
      if (activeProfile().kids) list.appendChild(item('Cambiar de perfil', 'Pide el PIN', () => app.push('profiles')));
      else list.appendChild(item('Salir del modo infantil', 'Pide el PIN', () => app.push('pin', { mode: 'unlock' })));
      return;
    }

    if (hasAccounts()) {
      section('Tu usuario');
      list.appendChild(username() ? item('Usuario: ' + username(), statusText(), () => app.push('account'))
        : item('Crear mi usuario o entrar', 'Sigue donde te quedaste en cualquier TV', () => app.push('account')));
    }

    section('Perfiles');
    const me = activeProfile();
    list.appendChild(item('Perfil actual: ' + me.name, profiles.list.length > 1 ? 'OK para cambiar de perfil' : 'Solo hay un perfil', () => app.push('profiles')));
    if (!PROFILES_FROZEN) {
      list.appendChild(item('Agregar perfil', 'Para cada persona de la casa (o uno infantil)', () => app.push('profile-new')));
      if (profiles.list.length > 1) {
        list.appendChild(item('Quitar el perfil «' + me.name + '»', 'Borra su Mi lista y su progreso', () => {
          app.menu.open({
            title: '¿Quitar el perfil «' + me.name + '»?',
            subtitle: 'Se borran su Mi lista, lo que dejó a medias y sus gustos.',
            items: [
              { label: 'No, dejarlo', icon: 'check' },
              { label: 'Sí, quitarlo', icon: 'restart', action: () => { removeProfile(me.id); app.toast('Perfil quitado'); app.onProfileRemoved(); } }
            ]
          });
        }));
      }
    }

    if (app.data.update) {
      section('Actualización disponible');
      if (app.canSelfUpdate) {
        const subTxt = platform === 'android'
          ? 'Se descarga, se comprueba la firma y abre el instalador de Android. Conserva Mi lista y el progreso.'
          : 'Descarga la versión nueva directo en el TV y reinicia TeleLibre sin usar PC. Conserva Mi lista y el progreso.';
        list.appendChild(item('Actualizar ahora a la ' + app.data.update + ' (tienes ' + __APP_VERSION__ + ')', subTxt, () => app.installUpdate()));
      }
      const how = app.canSelfUpdate ? '' : {
        android: 'Abre Downloader y vuelve a instalar desde edwin042331-hue.github.io/telelibre/TeleLibre.apk',
        tizen: 'Actualiza desde la PC con scripts\\instalar-samsung-tv.ps1 o Apps2Samsung',
        webos: 'Vuelve a instalar TeleLibre-LG.ipk con ares-install'
      }[platform] || '';
      if (how) list.appendChild(item('Versión ' + app.data.update + ' (tienes ' + __APP_VERSION__ + ')', how, () => app.toast(how, 8000)));
    }

    section('Familia');
    list.appendChild(item('Modo infantil', 'Solo canales y películas para niños, protegido con PIN', () => app.push('pin', { mode: 'set' })));

    section('Fuentes de TV en vivo (comunidad GitHub)');
    BUILTIN_SOURCES.forEach(src => {
      const on = isSourceOn(src, s);
      const n = stats[src.id];
      list.appendChild(item(src.name, onOff(on) + (on && n != null ? ' · ' + n + ' canales' : ''), () => {
        s.sources[src.id] = !on;
        saveSettings();
        screen.refresh();
        app.reload(false);
      }));
    });
    s.custom.forEach(c => {
      const n = stats[c.id];
      list.appendChild(item('Mi lista · ' + c.name, onOff(c.enabled) + (c.enabled && n != null ? ' · ' + n + ' canales' : '') + ' (OK: activar · Rojo: quitar)', () => {
        c.enabled = !c.enabled;
        saveSettings();
        screen.refresh();
        app.reload(false);
      }, 'custom-source')).__custom = c;
    });
    list.appendChild(item('Agregar lista M3U propia', 'Pega o escribe la URL', () => app.push('addlist')));

    section('Películas');
    const poseidonOn = s.sources['poseidon'] !== false;
    list.appendChild(item('Cartelera · Estrenos de cine y series', onOff(poseidonOn), () => {
      s.sources['poseidon'] = !poseidonOn;
      saveSettings();
      app.rebuild();
    }));
    VOD_SOURCES.forEach(src => {
      const on = isVodSourceOn(src, s);
      const n = stats[src.id];
      list.appendChild(item(src.name, onOff(on) + (on && n != null ? ' · ' + n + ' películas' : ''), () => {
        s.sources[src.id] = !on;
        saveSettings();
        screen.refresh();
        app.reload(false);
      }));
    });
    (s.customVod || []).forEach(c => {
      const n = stats[c.id];
      list.appendChild(item('Mi VOD · ' + c.name, onOff(c.enabled) + (c.enabled && n != null ? ' · ' + n + ' películas' : '') + ' (OK: activar · Rojo: quitar)', () => {
        c.enabled = !c.enabled;
        saveSettings();
        screen.refresh();
        app.reload(false);
      }, 'custom-source')).__customVod = c;
    });
    list.appendChild(item('Agregar lista M3U de películas (VOD)', 'Conecta Jellyfin, Plex o una URL M3U de películas', () => app.push('addlist', { mode: 'vod' })));

    section('Tus gustos (la app aprende de lo que ves)');
    const likes = tasteSummary();
    list.appendChild(item('Te gusta', likes.length ? likes.join(' · ') : 'Todavía aprendiendo: mira algo un rato', () => {}));
    list.appendChild(item('Olvidar mis gustos', 'Empezar de cero las recomendaciones', () => { resetTaste(); app.rebuild(); app.toast('Gustos borrados'); screen.refresh(); }));

    section('Reproducción y red');
    const QUALITY_MODES = {
      auto: 'Inteligente — se adapta a tu red',
      saver: 'Ahorro de datos — ideal para redes lentas',
      hd: 'Máxima calidad'
    };
    const qMode = s.qualityMode || 'auto';
    list.appendChild(item('Calidad y consumo de internet', QUALITY_MODES[qMode] || QUALITY_MODES.auto, () => {
      const qOrder = ['auto', 'saver', 'hd'];
      s.qualityMode = qOrder[(qOrder.indexOf(qMode) + 1) % qOrder.length];
      saveSettings();
      app.toast('Modo de red: ' + QUALITY_MODES[s.qualityMode]);
      screen.refresh();
    }));

    section('Apariencia');
    const THEMES = { auto: 'Automático según la hora (claro de día, oscuro de noche)', dark: 'Siempre oscuro', light: 'Siempre claro' };
    const theme = s.theme || 'auto';
    list.appendChild(item('Tema', THEMES[theme], () => {
      const order = ['auto', 'dark', 'light'];
      s.theme = order[(order.indexOf(theme) + 1) % order.length];
      saveSettings();
      app.applyTheme();
      screen.refresh();
    }));

    section('Idioma del contenido');
    list.appendChild(item('Contenido en inglés (Pluto USA, Samsung TV Plus, Roku, películas)', onOff(s.english !== false), () => {
      s.english = s.english === false;
      saveSettings();
      screen.refresh();
      app.reload(false);
    }));

    section('Filtros');
    list.appendChild(item('Ocultar canales geo-bloqueados', onOff(s.hideGeo), () => { s.hideGeo = !s.hideGeo; saveSettings(); app.rebuild(); }));
    list.appendChild(item('Ocultar canales que no transmiten 24/7', onOff(s.hideNot247), () => { s.hideNot247 = !s.hideNot247; saveSettings(); app.rebuild(); }));
    list.appendChild(item('Esconder canales que nunca funcionan en esta TV', onOff(s.hideDead !== false), () => { s.hideDead = s.hideDead === false; saveSettings(); app.rebuild(); }));

    section('Mantenimiento');
    if (platform !== 'web') {
      list.appendChild(item('Buscar actualizaciones ahora', 'Comprueba si hay una versión nueva disponible', () => app.checkForUpdateNow()));
    }
    if (platform === 'android') {
      list.appendChild(item('Carrusel en inicio de Android TV / Google TV', 'Publicar Top 10 y Seguir viendo ahora', () => app.refreshTvHomeChannel()));
    }
    if (window.__telelibreOta && window.__telelibreOta.active) {
      list.appendChild(item('Restaurar versión base del TV', 'Vuelve a la versión ' + (window.__telelibreOta.localVersion || '') + ' instalada en el TV', () => app.resetOta()));
    }
    list.appendChild(item('Actualizar canales y películas ahora', 'Descarga las listas de nuevo', () => app.reload(true)));
    const v = load('verified', null);
    list.appendChild(item('Revisión nocturna de canales', v ? v.keys.length + ' canales funcionaron (' + new Date(v.t).toLocaleDateString('es') + ')' : 'Sin datos todavía', () => {}));
    list.appendChild(item('Volver a probar los canales escondidos', 'Olvida lo aprendido sobre canales caídos', () => { resetHealth(); app.rebuild(); app.toast('Listo: se volverán a mostrar todos'); }));
    list.appendChild(item('Borrar canales recientes', state.recents.length + ' guardados', () => { clearRecents(); app.rebuild(); app.toast('Recientes borrados'); }));

    section('Diagnóstico (para soporte)');
    const mb = n => (n / 1048576).toFixed(1) + ' MB';
    const use = storageUsage();
    const otaLabel = window.__telelibreOta && window.__telelibreOta.active ? ' (OTA)' : '';
    list.appendChild(item('Versión y equipo', 'TeleLibre ' + __APP_VERSION__ + otaLabel + ' · ' + platformLabel + ' · ' + window.innerWidth + '×' + window.innerHeight + ' @' + (window.devicePixelRatio || 1) + 'x', () => {}));
    list.appendChild(item('Memoria local', mb(use.total) + ' usados (' + mb(use.caches) + ' son cachés que se pueden borrar)', () => {}));
    const failing = Object.keys(app.data.sourceErrors || {});
    list.appendChild(item('Fuentes con problemas', failing.length ? failing.length + ': ' + failing.map(id => app.data.sourceErrors[id]).join(' · ') : 'Ninguna', () => {}));
    const errs = recentErrors();
    list.appendChild(item('Errores recientes', errs.length ? errs.length + ' (OK para borrarlos)' : 'Ninguno', () => { clearErrors(); app.toast('Errores borrados'); screen.refresh(); }));
    errs.slice(0, 8).forEach(e => {
      list.appendChild(item(formatClock(new Date(e.at)) + (e.n > 1 ? ' ×' + e.n : ''), e.m.slice(0, 90) + (e.w ? ' · ' + e.w : ''), () => {}, 'diag-row'));
    });
    const cat = getPoseidonCatalogStatus();
    list.appendChild(item('Catálogo de Cartelera', cat.total + ' títulos (' + cat.movies + ' películas · ' + cat.series + ' series)' + (cat.updatedAt ? ' · ' + formatClock(new Date(cat.updatedAt)) : ''), () => {}));
    const net = load('net', null);
    list.appendChild(item('Velocidad medida en esta TV', net && net.bw > 0 ? ((net.bw / 1000000).toFixed(1) + ' Mbps · ' + formatClock(new Date(net.at))) : 'Sin medición aún (reproduce un video)', () => {}));
    list.appendChild(item('Respaldo RepelisPlus', canUseRepelisPlus() ? 'Activo (proxy nativo)' : 'Inactivo (requiere app TV)', () => {}));
    list.appendChild(item('Respaldo CuevanaS3', canUseCuevanaS3() ? 'Activo (proxy nativo)' : 'Inactivo (requiere APK v1.19+)', () => {}));
    if (hasAccounts() && username()) {
      list.appendChild(item('Enviar log de diagnóstico a la nube', 'Equipo: ' + diagDeviceId() + ' · OK para enviar', () => {
        app.toast('Enviando diagnóstico…');
        app.pushDiagNow().then(ok => {
          app.toast(ok ? ('Diagnóstico enviado (' + diagDeviceId() + ')') : 'Sin conexión: no se pudo enviar el log');
        });
      }));
    }
    const traces = recentTrace();
    const fmtTraceTime = ms => {
      const d = new Date(ms);
      const p = n => (n < 10 ? '0' : '') + n;
      return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    };
    list.appendChild(item('Registro de servidores en vivo', traces.length ? traces.length + ' eventos (OK para borrar)' : 'Sin actividad aún', () => { clearTrace(); app.toast('Registro de servidores borrado'); screen.refresh(); }));
    traces.slice(0, 20).forEach(t => {
      list.appendChild(item(fmtTraceTime(t.at), (t.w ? t.w + ' · ' : '') + t.m.slice(0, 95), () => {}, 'diag-row'));
    });

    section('Acerca de');
    list.appendChild(h('img', { class: 'tmdb-logo', src: './icons/tmdb-logo.svg', alt: 'TMDB' }));
    list.appendChild(h('p', { class: 'about', text: 'This product uses the TMDB API but is not endorsed or certified by TMDB. https://www.themoviedb.org' }));
    list.appendChild(h('p', { class: 'about', text:
      'TeleLibre ' + __APP_VERSION__ + ' · ' + platformLabel + '. No aloja videos: reúne canales de fuentes comunitarias, películas de Internet Archive y fichas de la Cartelera. ' +
      'Las fichas de TMDB son informativas; la disponibilidad de video se comprueba por separado. Si un canal no carga, puede haber cambiado o estar restringido por país.' +
      (app.data.httpsHidden ? ' En la versión web se ocultan ' + app.data.httpsHidden + ' canales http que el navegador bloquea; en la app de la TV sí aparecen.' : '')
    }));

    const focusables = list.querySelectorAll('.focusable');
    if (focusIndex != null && focusables.length) {
      const target = focusables[Math.min(focusIndex, focusables.length - 1)];
      screen.lastFocus = target;
      if (el.classList.contains('active')) focus(target);
    }
  }

  const screen = {
    name: 'settings',
    el,
    lastFocus: null,
    mount() { render(); },
    refresh() {
      const all = list.querySelectorAll('.focusable');
      let idx = null;
      for (let i = 0; i < all.length; i++) if (all[i].classList.contains('focused')) idx = i;
      if (idx == null && screen.lastFocus) {
        const lastIdx = toArray(all).indexOf(screen.lastFocus);
        if (lastIdx >= 0) idx = lastIdx;
      }
      render(idx);
    },
    firstFocus() { return list.querySelector('.focusable'); },
    onAction(action, current) {
      if (action === 'red' && current && current.__custom) {
        state.settings.custom = state.settings.custom.filter(c => c !== current.__custom);
        saveSettings();
        app.toast('Lista eliminada');
        screen.refresh();
        app.reload(false);
        return true;
      }
      if (action === 'red' && current && current.__customVod) {
        state.settings.customVod = (state.settings.customVod || []).filter(c => c !== current.__customVod);
        saveSettings();
        app.toast('Lista VOD eliminada');
        screen.refresh();
        app.reload(false);
        return true;
      }
      return false;
    }
  };
  return screen;
}

export function createAddListScreen(app) {
  let mode = 'live';
  const value = h('div', { class: 'search-query url-value' });
  const kb = createKeyboard('url', v => { value.textContent = v || ' '; });
  const save = h('div', { class: 'btn primary focusable' }, h('span', { text: 'Guardar lista' }));
  const titleEl = h('h1', { class: 'screen-title', text: 'Agregar lista M3U' });
  const hintEl = h('p', { class: 'hint', text: 'Escribe la dirección de una lista M3U pública (por ejemplo, de iptv-org para otro país). Con teclado físico puedes escribir directo.' });
  const el = h('section', { class: 'screen addlist-screen' }, [
    titleEl,
    hintEl,
    value, kb.el, h('div', { class: 'actions' }, save)
  ]);

  save._onEnter = () => {
    const url = kb.getValue().trim();
    if (!/^https?:\/\/[^\s]+\.[^\s]+/i.test(url)) { app.toast('Esa dirección no parece válida'); return; }
    let name = url.replace(/^https?:\/\//i, '').split('/')[0];
    const file = url.split('/').pop();
    if (file) name += ' · ' + file;
    if (mode === 'vod') {
      if (!Array.isArray(state.settings.customVod)) state.settings.customVod = [];
      state.settings.customVod.push({ id: 'customvod-' + Date.now(), name, url, enabled: true });
      app.toast('Lista de películas agregada, cargando…');
    } else {
      state.settings.custom.push({ id: 'custom-' + Date.now(), name, url, enabled: true });
      app.toast('Lista agregada, cargando canales…');
    }
    saveSettings();
    kb.setValue('');
    value.textContent = ' ';
    app.pop();
    app.reload(false);
  };

  return {
    name: 'addlist',
    el,
    lastFocus: null,
    mount(params) {
      mode = (params && params.mode === 'vod') ? 'vod' : 'live';
      titleEl.textContent = mode === 'vod' ? 'Agregar lista M3U de películas (VOD)' : 'Agregar lista M3U';
      hintEl.textContent = mode === 'vod'
        ? 'Escribe la URL de una lista M3U de películas (Jellyfin, Plex, NAS o lista pública). Con teclado físico puedes escribir directo.'
        : 'Escribe la dirección de una lista M3U pública (por ejemplo, de iptv-org para otro país). Con teclado físico puedes escribir directo.';
      kb.setValue('https://');
      value.textContent = 'https://';
    },
    firstFocus() { return kb.el.querySelector('.focusable'); },
    onRawKey(e) {
      return handlePhysicalKey(e, kb);
    },
    // Ctrl+V en la PC (o pegar desde un teclado conectado a la TV).
    onPaste(text) {
      kb.setValue(text.trim());
      value.textContent = text.trim() || ' ';
    }
  };
}
