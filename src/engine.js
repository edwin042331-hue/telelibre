// Motor inteligente auto-reparable y auto-explicativo para la Cartelera (películas y series).
import { isResolvableServer, probePoseidonHealth, fetchLiveServers, findSlugLive, deriveQualityFromServers, deriveQualityForLang, isCamQualityTag, isHdQualityTag, hasPendingCamUpgrade } from './resolvers.js';
import { syncPoseidonCatalogItem } from './poseidon.js';

function collectServerStats(item) {
  const servers = item && item.servers && typeof item.servers === 'object' ? item.servers : {};
  let totalCount = 0;
  let directCount = 0;
  const blockedLockers = [];
  const langs = Array.isArray(item && item.languages) ? item.languages.slice() : [];

  Object.keys(servers).forEach(langKey => {
    const list = Array.isArray(servers[langKey]) ? servers[langKey] : [];
    if (!list.length) return;
    if (langs.indexOf(langKey) < 0) langs.push(langKey);
    list.forEach(s => {
      totalCount++;
      if (isResolvableServer(s)) {
        directCount++;
      } else {
        const name = typeof s === 'object' ? String(s.cyberlocker || s.type || 'externo').toLowerCase() : 'externo';
        if (blockedLockers.indexOf(name) < 0) blockedLockers.push(name);
      }
    });
  });

  const health = item && item._health;
  if (health && health.totalServers > totalCount) {
    totalCount = health.totalServers;
    directCount = health.directCount;
    (health.blockedLockers || []).forEach(l => {
      if (blockedLockers.indexOf(l) < 0) blockedLockers.push(l);
    });
  }
  if (health && Array.isArray(health.languages)) {
    health.languages.forEach(l => { if (langs.indexOf(l) < 0) langs.push(l); });
  }

  return { totalCount, directCount, blockedLockers, langs };
}

export function inspectMediaStatus(item, selectedLang) {
  if (!item) {
    return {
      tone: 'neutral',
      headline: 'Sin información',
      reason: 'No se pudo analizar este título.',
      directCount: 0,
      totalCount: 0,
      blockedLockers: []
    };
  }

  const isEp = item.type === 'episode';
  const stats = collectServerStats(item);
  const langs = stats.langs;
  const hasLatino = langs.indexOf('latino') >= 0;
  const hasCastellano = langs.indexOf('castellano') >= 0 || langs.indexOf('spanish') >= 0;
  const hasEnglish = langs.indexOf('english') >= 0 || langs.indexOf('subtitulado') >= 0;
  const q = selectedLang ? deriveQualityForLang(item.servers, selectedLang, item.quality) : String(item.quality || '').toUpperCase();
  const isCam = isCamQualityTag(q);
  const isHd = isHdQualityTag(q);
  const checked = !!(item._liveCheckedAt || item._langsProbed);

  if (stats.totalCount > 0 && stats.directCount === 0) {
    if (item.repelisApproved || item.repelisOnly) {
      return {
        tone: 'ok',
        headline: '✓ Disponible vía RepelisPlus',
        reason: 'Verificado con servidor directo de respaldo en TV.',
        directCount: stats.directCount,
        totalCount: stats.totalCount,
        blockedLockers: stats.blockedLockers
      };
    }
    const lockersTxt = stats.blockedLockers.length ? stats.blockedLockers.join(', ') : 'protegidos';
    return {
      tone: 'warn',
      headline: '⚠ Sin servidor directo para TV',
      reason: 'En el proveedor este ' + (isEp ? 'episodio' : 'título') + ' solo tiene enlaces protegidos (' + lockersTxt + ') que requieren navegador.',
      directCount: 0,
      totalCount: stats.totalCount,
      blockedLockers: stats.blockedLockers
    };
  }

  if (item._lastError) {
    return {
      tone: 'warn',
      headline: '⚠ Servidor con fallo temporal',
      reason: String(item._lastError).replace(/\.$/, '') + '.',
      directCount: stats.directCount,
      totalCount: stats.totalCount,
      blockedLockers: stats.blockedLockers
    };
  }

  if (item._upgradedToHd && !isCam) {
    return {
      tone: 'ok',
      headline: '✨ Actualizada a HD',
      reason: 'El motor encontró una versión HD activa y reemplazó la copia en cámara (CAM).',
      directCount: stats.directCount,
      totalCount: stats.totalCount,
      blockedLockers: stats.blockedLockers
    };
  }

  if (item._upgradedToLatino) {
    return {
      tone: 'ok',
      headline: '✨ Español Latino encontrado',
      reason: 'Antes solo estaba subtitulada; el motor encontró audio Español Latino activo.',
      directCount: stats.directCount,
      totalCount: stats.totalCount,
      blockedLockers: stats.blockedLockers
    };
  }

  if (isCam) {
    return {
      tone: 'info',
      headline: '🎟️ En cámara (CAM)',
      reason: checked
        ? 'Verificado en vivo: todavía no existe versión HD; pasará a HD automáticamente cuando salga.'
        : 'Copia en cámara (CAM); el motor comprobará si ya salió en HD.',
      directCount: stats.directCount,
      totalCount: stats.totalCount,
      blockedLockers: stats.blockedLockers
    };
  }

  if (!hasLatino && !hasCastellano && hasEnglish) {
    return {
      tone: 'info',
      headline: '💬 Solo Subtitulado (Inglés)',
      reason: 'El motor revisó el proveedor y todavía no hay doblaje Latino ni Castellano; se reproduce en Inglés con subtítulos en español.',
      directCount: stats.directCount,
      totalCount: stats.totalCount,
      blockedLockers: stats.blockedLockers
    };
  }

  if (hasLatino || hasCastellano) {
    const qualityTag = isHd ? 'HD · ' : '';
    const langTag = hasLatino ? 'Español Latino' : 'Castellano';
    const srvNote = stats.directCount > 0
      ? stats.directCount + (stats.directCount === 1 ? ' servidor directo activo' : ' servidores directos activos')
      : 'Disponible en el proveedor';
    return {
      tone: 'ok',
      headline: '✓ ' + qualityTag + langTag,
      reason: srvNote + (hasEnglish ? ' · También disponible subtitulado.' : '.'),
      directCount: stats.directCount,
      totalCount: stats.totalCount,
      blockedLockers: stats.blockedLockers
    };
  }

  if (item.slug && !checked) {
    return {
      tone: 'neutral',
      headline: '🔎 Verificando con el servidor…',
      reason: 'El motor comprobará calidad (HD/CAM) e idiomas reales disponibles.',
      directCount: stats.directCount,
      totalCount: stats.totalCount,
      blockedLockers: stats.blockedLockers
    };
  }

  return {
    tone: 'warn',
    headline: '⏳ Próximamente',
    reason: 'Aún no hay enlaces de video publicados para este título.',
    directCount: stats.directCount,
    totalCount: stats.totalCount,
    blockedLockers: stats.blockedLockers
  };
}

function serverSignature(s) {
  if (!s) return '';
  if (typeof s === 'string') return s;
  return String(s.type || s.cyberlocker || '') + ':' + String(s.code || s.filecode || s.url || '');
}

function isCamServer(s) {
  const q = s && typeof s === 'object' ? String(s.quality || '').toUpperCase() : '';
  return isCamQualityTag(q);
}

export function healPoseidonItem(item, opts) {
  if (!item || item.src !== 'poseidon' || item.repelisOnly) {
    return Promise.resolve({ upgradedToHd: false, upgradedToLatino: false, changed: false, status: inspectMediaStatus(item) });
  }
  const force = !!(opts && opts.force);
  const statsBefore = collectServerStats(item);
  const hadLatino = statsBefore.langs.indexOf('latino') >= 0;
  const prevQ = String(item.quality || '').toUpperCase();
  const wasCam = isCamQualityTag(prevQ) || hasPendingCamUpgrade(item);
  const prevLangsKey = statsBefore.langs.join(',');
  const needsHeal = force || wasCam || !hadLatino || statsBefore.directCount === 0 || !statsBefore.langs.length;

  if (!needsHeal) {
    return Promise.resolve({ upgradedToHd: false, upgradedToLatino: false, changed: false, status: inspectMediaStatus(item) });
  }

  if (!force && item._liveCheckedAt && Date.now() - item._liveCheckedAt < 10 * 60 * 1000) {
    return Promise.resolve({ upgradedToHd: false, upgradedToLatino: false, changed: false, status: inspectMediaStatus(item) });
  }

  const slugPromise = item.slug ? Promise.resolve(item.slug) : findSlugLive(item, 4500);
  return slugPromise.then(slug => {
    if (!slug) {
      return { upgradedToHd: false, upgradedToLatino: false, changed: false, status: inspectMediaStatus(item) };
    }
    if (!item.slug) item.slug = slug;
    return Promise.all([
      probePoseidonHealth(slug, 4500).catch(() => null),
      fetchLiveServers(slug, 5500).catch(() => null)
    ]).then(([health, fresh]) => {
      const freshKeys = fresh && typeof fresh === 'object'
        ? Object.keys(fresh).filter(k => Array.isArray(fresh[k]) && fresh[k].length > 0)
        : [];
      if (health || freshKeys.length > 0) item._liveCheckedAt = Date.now();
      let upgradedToHd = false;
      let upgradedToLatino = false;
      let changed = false;

      if (freshKeys.length) {
        const merged = Object.assign({}, item.servers || {});
        freshKeys.forEach(k => {
          const freshList = fresh[k].slice();
          const prevList = Array.isArray(merged[k]) ? merged[k] : [];
          const freshHasHd = freshList.some(s => isResolvableServer(s) && isHdQualityTag(s && s.quality));
          const seen = {};
          freshList.forEach(s => { const sig = serverSignature(s); if (sig) seen[sig] = true; });
          prevList.forEach(s => {
            if (!isResolvableServer(s)) return;
            if (freshHasHd && isCamServer(s)) return;
            const sig = serverSignature(s);
            if (sig && !seen[sig]) {
              seen[sig] = true;
              freshList.push(s);
            }
          });
          merged[k] = freshList;
        });
        item.servers = merged;
        const syncRes = syncPoseidonCatalogItem(item);
        const latinoDirect = Array.isArray(item.servers.latino) && item.servers.latino.some(isResolvableServer);
        upgradedToLatino = !hadLatino && latinoDirect;
        changed = syncRes.changed || upgradedToLatino || (item.languages || []).join(',') !== prevLangsKey;
      }

      if (health) {
        item._health = health;
        const fallbackQ = health.hasResolvableHd ? 'HD' : (health.quality || item.quality);
        const nextDerived = deriveQualityFromServers(item.servers, fallbackQ);
        if (nextDerived && nextDerived !== String(item.quality || '').toUpperCase()) {
          item.quality = nextDerived;
        }
        if (Array.isArray(health.languages) && health.languages.length && (!item.languages || !item.languages.length)) {
          item.languages = health.languages.slice();
        }
      }

      const nextQ = String(item.quality || '').toUpperCase();
      upgradedToHd = (isCamQualityTag(prevQ) && nextQ === 'HD') ||
        (wasCam && !hasPendingCamUpgrade(item) && nextQ === 'HD');
      if (upgradedToHd) changed = true;

      const afterStats = collectServerStats(item);
      if (afterStats.directCount > 0) item._lastError = '';
      if (upgradedToHd) item._upgradedToHd = true;
      if (upgradedToLatino) item._upgradedToLatino = true;

      return {
        upgradedToHd,
        upgradedToLatino,
        changed: changed || !!(health && health.totalServers > 0),
        status: inspectMediaStatus(item)
      };
    });
  }).catch(() => ({
    upgradedToHd: false,
    upgradedToLatino: false,
    changed: false,
    status: inspectMediaStatus(item)
  }));
}

export function inspectEpisodeLive(ep) {
  if (!ep || !ep.slug) return Promise.resolve(inspectMediaStatus(ep));
  return probePoseidonHealth(ep.slug, 4500).then(health => {
    if (health) {
      ep._langsProbed = true;
      ep._health = health;
      if (Array.isArray(health.languages) && health.languages.length) ep.languages = health.languages;
      if (health.quality) ep.quality = health.quality;
    }
    return inspectMediaStatus(ep);
  }).catch(() => inspectMediaStatus(ep));
}
