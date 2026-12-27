// Catálogo y filas para la sección Poseidon (Estrenos de Cine HD y CAM)
import { getText } from './net.js';
import { load, save, state, continueWatching } from './store.js';
import { findSlugLive, probePoseidonHealth, fetchLiveServers, isVidHideHost, deriveQualityFromServers, isResolvableServer, inspectRepelisTitle, loadRepelisLiveFeed, isCamQualityTag, isHdQualityTag, hasPendingCamUpgrade, normalizePoseidonLang } from './resolvers.js';

function smallImage(url, size) {
  if (typeof url !== 'string' || !/^https:\/\/image\.tmdb\.org\/t\/p\/(original|w[0-9]+)\/[A-Za-z0-9._-]+$/.test(url)) return '';
  return url.replace(/\/t\/p\/(original|w[0-9]+)\//, '/t/p/' + size + '/');
}

function orderCanonLangs(keys) {
  const order = ['latino', 'castellano', 'english'];
  const out = [];
  const norm = k => {
    const clean = String(k || '').toLowerCase();
    if (clean === 'spanish') return 'castellano';
    if (clean === 'subtitulado') return 'english';
    return clean;
  };
  const normList = (Array.isArray(keys) ? keys : []).map(norm).filter(Boolean);
  order.forEach(k => { if (normList.indexOf(k) >= 0 && out.indexOf(k) < 0) out.push(k); });
  normList.forEach(k => { if (out.indexOf(k) < 0) out.push(k); });
  return out;
}

const UPGRADES_CACHE_KEY = 'cache:poseidon:upgrades';
const UPGRADES_CACHE_TTL = 7 * 24 * 60 * 60 * 1000;
const UPGRADES_CACHE_MAX = 80;

function readPersistedUpgrades() {
  const raw = load(UPGRADES_CACHE_KEY, null);
  if (!raw || typeof raw !== 'object') return {};
  const cutoff = Date.now() - UPGRADES_CACHE_TTL;
  const out = {};
  Object.keys(raw).forEach(k => {
    const e = raw[k];
    if (e && typeof e === 'object' && e.at > cutoff && e.servers && typeof e.servers === 'object') {
      out[k] = e;
    }
  });
  return out;
}

function persistCatalogUpgrade(item) {
  if (!item || !item.key || item.type === 'series' || item.repelisOnly || !item.servers) return;
  const map = readPersistedUpgrades();
  map[item.key] = {
    quality: String(item.quality || 'HD').toUpperCase(),
    languages: Array.isArray(item.languages) ? item.languages.slice() : [],
    servers: item.servers,
    stream: item.stream || '',
    url: item.url || item.stream || '',
    subs: !!item.subs,
    at: Date.now()
  };
  const keys = Object.keys(map).sort((a, b) => (map[b].at || 0) - (map[a].at || 0));
  if (keys.length > UPGRADES_CACHE_MAX) {
    keys.slice(UPGRADES_CACHE_MAX).forEach(k => { delete map[k]; });
  }
  save(UPGRADES_CACHE_KEY, map);
}

function applyPersistedUpgrade(m) {
  if (!m || !m.key || m.type === 'series' || m.repelisOnly) return m;
  const up = readPersistedUpgrades()[m.key];
  if (!up) return m;
  const curQ = String(m.quality || '').toUpperCase();
  const curLangs = Array.isArray(m.languages) ? orderCanonLangs(m.languages) : [];
  const curHasResLat = !!(m.servers && Array.isArray(m.servers.latino) && m.servers.latino.some(isResolvableServer));
  const upHasResLat = !!(up.servers && Array.isArray(up.servers.latino) && up.servers.latino.some(isResolvableServer));
  const upImprovesQuality = isCamQualityTag(curQ) && isHdQualityTag(up.quality);
  const upAddsLatino = curLangs.indexOf('latino') < 0 && !curHasResLat && upHasResLat;
  if (!upImprovesQuality && !upAddsLatino) return m;
  return Object.assign({}, m, {
    quality: up.quality,
    languages: Array.isArray(up.languages) && up.languages.length ? up.languages.slice() : m.languages,
    servers: up.servers,
    stream: up.stream || m.stream,
    url: up.url || up.stream || m.url,
    subs: !!(up.subs || m.subs)
  });
}

// Normaliza las propiedades para asegurar compatibilidad total con el motor de filas y fichas
export function formatPoseidonMovie(rawMovie) {
  const m = applyPersistedUpgrade(rawMovie);
  const rawPoster = m.poster || m.img || '';
  const poster = smallImage(rawPoster, 'w342') || rawPoster;
  const rawArt = m.art || rawPoster;
  const art = smallImage(rawArt, 'w780') || rawArt;
  const overview = m.overview || m.summary || '';
  const runtime = m.runtime || m.duration || 7200;
  const isSeries = m.type === 'series';
  const serverLangs = m.servers && typeof m.servers === 'object'
    ? orderCanonLangs(Object.keys(m.servers).filter(k => Array.isArray(m.servers[k]) && m.servers[k].length > 0))
    : [];
  const rawLangs = Array.isArray(m.languages) ? orderCanonLangs(m.languages) : serverLangs;
  const quality = deriveQualityFromServers(m.servers, m.quality || 'HD') || 'HD';
  return Object.assign({}, m, {
    key: m.key,
    type: isSeries ? 'series' : 'movie',
    name: m.name,
    year: m.year,
    quality,
    runtime,
    duration: runtime,
    genres: Array.isArray(m.genres) ? m.genres : [],
    regions: Array.isArray(m.regions) ? m.regions : [],
    subs: !!m.subs,
    languages: rawLangs,
    servers: m.servers || {},
    poster,
    art,
    img: poster,
    overview,
    summary: overview,
    src: 'poseidon',
    stream: m.stream || m.url || '',
    url: m.url || m.stream || '',
    lang: m.lang || 'es'
  });
}

// Una ficha encontrada en vivo puede traer solo el slug; sus enlaces se obtienen al pulsar Ver.
export function hasPoseidonSource(item) {
  if (!item) return false;
  if (item.slug || item.repelisSlug) return true;
  if (item.servers && Object.keys(item.servers).some(k => Array.isArray(item.servers[k]) && item.servers[k].length > 0)) return true;
  return !!((item.stream && item.stream.length > 5) || (item.url && item.url.length > 5));
}

// Indica si el título tiene al menos un servidor reproducible directo en TV (evita falsos positivos con solo voe/dood/netu).
export function hasDirectPoseidonServer(item) {
  if (!item || item.src !== 'poseidon' || item.type !== 'movie') return true;
  if (item.repelisOnly || item.repelisApproved || item.repelisSlug) return true;
  const map = item.servers;
  if (!map || typeof map !== 'object') return true;
  const keys = Object.keys(map);
  let total = 0;
  for (let i = 0; i < keys.length; i++) {
    const list = map[keys[i]];
    if (!Array.isArray(list) || !list.length) continue;
    total += list.length;
    for (let j = 0; j < list.length; j++) {
      if (isResolvableServer(list[j])) return true;
    }
  }
  return total === 0;
}

function prioritizePlayable(arr) {
  if (!Array.isArray(arr) || arr.length <= 1) return arr;
  const ok = [];
  const blocked = [];
  for (let i = 0; i < arr.length; i++) {
    if (hasDirectPoseidonServer(arr[i])) ok.push(arr[i]);
    else blocked.push(arr[i]);
  }
  return blocked.length ? ok.concat(blocked) : arr;
}

// Catálogo base de estrenos con servidores reales y calidades verificadas (HD / CAM)
export const INITIAL_POSEIDON_MOVIES = [
  {
    "key": "poseidon:1263337",
    "type": "movie",
    "name": "El corazón de la bestia",
    "year": 2026,
    "quality": "HD",
    "runtime": 6060,
    "duration": 6060,
    "genres": [
      "aventura",
      "suspenso"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "latino",
      "english"
    ],
    "servers": {
      "latino": [
        {
          "type": "vidhide",
          "code": "qao9ldp92lvl",
          "url": "https://vidhidepre.com/v/qao9ldp92lvl",
          "cyberlocker": "vidhide",
          "quality": "HD"
        },
        {
          "type": "vidara",
          "code": "q7qIyEuH2S69t",
          "url": "https://vidara.to/e/q7qIyEuH2S69t",
          "cyberlocker": "vidara",
          "quality": "HD"
        }
      ],
      "english": [
        {
          "type": "vidhide",
          "code": "fnxkwpalubwm",
          "url": "https://vidhidepre.com/v/fnxkwpalubwm",
          "cyberlocker": "vidhide",
          "quality": "HD"
        },
        {
          "type": "vidara",
          "code": "7k5Db4K1O3TJ3",
          "url": "https://vidara.to/e/7k5Db4K1O3TJ3",
          "cyberlocker": "vidara",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/kVDHPDggier9ciMc8Xglinq1jWv.jpg",
    "art": "https://image.tmdb.org/t/p/original/kpqsljPQtWqPKJBTAEtoXtQZ9Ko.jpg",
    "img": "https://image.tmdb.org/t/p/original/kVDHPDggier9ciMc8Xglinq1jWv.jpg",
    "overview": "Tras un terrible accidente aéreo, el oficial de las Fuerzas Especiales James Belmont y su perro de combate, Odin, quedan varados en lo profundo de la naturaleza salvaje de Alaska. Juntos, se ven obligados a librar una brutal lucha por la supervivencia contra los elementos.",
    "summary": "Tras un terrible accidente aéreo, el oficial de las Fuerzas Especiales James Belmont y su perro de combate, Odin, quedan varados en lo profundo de la naturaleza salvaje de Alaska. Juntos, se ven obligados a librar una brutal lucha por la supervivencia contra los elementos.",
    "src": "poseidon",
    "stream": "vidhide:qao9ldp92lvl",
    "url": "vidhide:qao9ldp92lvl",
    "lang": "es"
  },
  {
    "key": "poseidon:1406492",
    "type": "movie",
    "name": "La venganza del Charro Negro",
    "year": 2026,
    "quality": "CAM",
    "runtime": 5640,
    "duration": 5640,
    "genres": [
      "animacion",
      "scifi",
      "familia",
      "terror"
    ],
    "regions": [],
    "subs": false,
    "languages": [
      "latino"
    ],
    "servers": {
      "latino": [
        {
          "type": "vidara",
          "code": "SMerlbgLRKm6r",
          "url": "https://vidara.to/e/SMerlbgLRKm6r",
          "cyberlocker": "vidara",
          "quality": "CAM"
        },
        {
          "type": "streamwish",
          "code": "ar5trq9zafd4",
          "url": "https://streamwish.to/e/ar5trq9zafd4",
          "cyberlocker": "streamwish",
          "quality": "CAM"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/5dljl10wp9jz",
          "cyberlocker": "doodstream",
          "quality": "CAM"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/in3F0moyJ5EDpwRmXRFV9UVac1B.jpg",
    "art": "https://image.tmdb.org/t/p/original/hWiWUU8GydzJkapzmBL6JMV7J6n.jpg",
    "img": "https://image.tmdb.org/t/p/original/in3F0moyJ5EDpwRmXRFV9UVac1B.jpg",
    "overview": "Después de varios años, el temible Charro Negro regresa con un nuevo propósito: vengarse de Leo San Juan y cobrar una deuda que ha quedado pendiente. Para lograrlo, liberará a algunas de las criaturas y leyendas sobrenaturales que Leo ha enfrentado a lo largo de sus aventuras, obligándolo a reencontrarse con sus antiguos enemigos. Pero esta vez, el Charro Negro tiene un objetivo mucho más personal: su hermano, Nando. Mientras las leyendas se desatan y el peligro crece, Leo deberá proteger a su hermano y reunir nuevamente a sus amigos para descubrir el verdadero plan del Charro Negro. En una aventura que llevará al grupo al límite, Leo tendrá que enfrentarse una vez más a las criaturas de su pasado y descubrir que, para derrotar al Charro Negro, no solo tendrá que demostrar su valentía, sino luchar por aquello que más quiere.",
    "summary": "Después de varios años, el temible Charro Negro regresa con un nuevo propósito: vengarse de Leo San Juan y cobrar una deuda que ha quedado pendiente. Para lograrlo, liberará a algunas de las criaturas y leyendas sobrenaturales que Leo ha enfrentado a lo largo de sus aventuras, obligándolo a reencontrarse con sus antiguos enemigos. Pero esta vez, el Charro Negro tiene un objetivo mucho más personal: su hermano, Nando. Mientras las leyendas se desatan y el peligro crece, Leo deberá proteger a su hermano y reunir nuevamente a sus amigos para descubrir el verdadero plan del Charro Negro. En una aventura que llevará al grupo al límite, Leo tendrá que enfrentarse una vez más a las criaturas de su pasado y descubrir que, para derrotar al Charro Negro, no solo tendrá que demostrar su valentía, sino luchar por aquello que más quiere.",
    "src": "poseidon",
    "stream": "vidara:SMerlbgLRKm6r",
    "url": "vidara:SMerlbgLRKm6r",
    "lang": "es"
  },
  {
    "key": "poseidon:1780407",
    "type": "movie",
    "name": "Snoopy presenta: 12 días de Snoopy",
    "year": 2026,
    "quality": "HD",
    "runtime": 1980,
    "duration": 1980,
    "genres": [
      "animacion",
      "familia"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "english"
    ],
    "servers": {
      "english": [
        {
          "type": "vidara",
          "code": "vaNz9a0XMWDQw",
          "url": "https://vidara.to/e/vaNz9a0XMWDQw",
          "cyberlocker": "vidara",
          "quality": "HD"
        },
        {
          "type": "streamwish",
          "code": "ykyrzrq6u6gx",
          "url": "https://streamwish.to/e/ykyrzrq6u6gx",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/amaowggb0lpf",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/bC0Rb0Mls2b493O3ic2IypUFo57.jpg",
    "art": "https://image.tmdb.org/t/p/original/AkcxwZUldIwD6JSUknmzEgeoN4.jpg",
    "img": "https://image.tmdb.org/t/p/original/bC0Rb0Mls2b493O3ic2IypUFo57.jpg",
    "overview": "Ansioso por salir de la lista negra de Santa, Snoopy se esfuerza por ser el beagle más amable del pueblo.",
    "summary": "Ansioso por salir de la lista negra de Santa, Snoopy se esfuerza por ser el beagle más amable del pueblo.",
    "src": "poseidon",
    "stream": "vidara:vaNz9a0XMWDQw",
    "url": "vidara:vaNz9a0XMWDQw",
    "lang": "es"
  },
  {
    "key": "poseidon:1567605",
    "type": "movie",
    "name": "Ebenezer: Los fantasmas de Navidad",
    "year": 2026,
    "quality": "CAM",
    "runtime": 6900,
    "duration": 6900,
    "genres": [
      "scifi",
      "comedia"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "english"
    ],
    "servers": {
      "english": [
        {
          "type": "vidara",
          "code": "sDHArCVY2ie4y",
          "url": "https://vidara.to/e/sDHArCVY2ie4y",
          "cyberlocker": "vidara",
          "quality": "CAM"
        },
        {
          "type": "streamwish",
          "code": "ork8phpus011",
          "url": "https://streamwish.to/e/ork8phpus011",
          "cyberlocker": "streamwish",
          "quality": "CAM"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/sc2nosxrwlv3",
          "cyberlocker": "doodstream",
          "quality": "CAM"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/743rqTOaOxUCUVut7fyaf94MuMk.jpg",
    "art": "https://image.tmdb.org/t/p/original/bF6nvHAt2jU7PnkOI4cnaUF2DZn.jpg",
    "img": "https://image.tmdb.org/t/p/original/743rqTOaOxUCUVut7fyaf94MuMk.jpg",
    "overview": "Una emocionante historia de fantasmas ambientada en el Londres de Dickens, que sigue el viaje sobrenatural de un hombre para enfrentar su pasado, presente y futuro mientras lucha por una segunda oportunidad de redención.",
    "summary": "Una emocionante historia de fantasmas ambientada en el Londres de Dickens, que sigue el viaje sobrenatural de un hombre para enfrentar su pasado, presente y futuro mientras lucha por una segunda oportunidad de redención.",
    "src": "poseidon",
    "stream": "vidara:sDHArCVY2ie4y",
    "url": "vidara:sDHArCVY2ie4y",
    "lang": "es"
  },
  {
    "key": "poseidon:1381273",
    "type": "movie",
    "name": "Tigre De Papel",
    "year": 2026,
    "quality": "CAM",
    "runtime": 6900,
    "duration": 6900,
    "genres": [
      "crimen",
      "drama",
      "suspenso"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "english"
    ],
    "servers": {
      "english": [
        {
          "type": "vidara",
          "code": "me2pyEd1ngnIm",
          "url": "https://vidara.to/e/me2pyEd1ngnIm",
          "cyberlocker": "vidara",
          "quality": "CAM"
        },
        {
          "type": "streamwish",
          "code": "5tm6e9qnpd19",
          "url": "https://streamwish.to/e/5tm6e9qnpd19",
          "cyberlocker": "streamwish",
          "quality": "CAM"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/1jab8pun22c5",
          "cyberlocker": "doodstream",
          "quality": "CAM"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/p6oLmq5KmuWY6uRXBQBL2q30jia.jpg",
    "art": "https://image.tmdb.org/t/p/original/wg4Qr8ppCXDgCEgupW9lNsUijF7.jpg",
    "img": "https://image.tmdb.org/t/p/original/p6oLmq5KmuWY6uRXBQBL2q30jia.jpg",
    "overview": "Dos hermanos persiguen el sueño americano, pero se ven envueltos en una peligrosa trama de la mafia rusa que aterroriza a su familia, poniendo a prueba su vínculo a medida que la traición se hace posible.",
    "summary": "Dos hermanos persiguen el sueño americano, pero se ven envueltos en una peligrosa trama de la mafia rusa que aterroriza a su familia, poniendo a prueba su vínculo a medida que la traición se hace posible.",
    "src": "poseidon",
    "stream": "vidara:me2pyEd1ngnIm",
    "url": "vidara:me2pyEd1ngnIm",
    "lang": "es"
  },
  {
    "key": "poseidon:1050981",
    "type": "movie",
    "name": "Ser Heumann",
    "year": 2026,
    "quality": "HD",
    "runtime": 7620,
    "duration": 7620,
    "genres": [
      "drama",
      "historia"
    ],
    "regions": [],
    "subs": false,
    "languages": [
      "castellano"
    ],
    "servers": {
      "castellano": [
        {
          "type": "vidara",
          "code": "BTEFRenphqMbL",
          "url": "https://vidara.to/e/BTEFRenphqMbL",
          "cyberlocker": "vidara",
          "quality": "HD"
        },
        {
          "type": "streamwish",
          "code": "y7erwv5aujvr",
          "url": "https://streamwish.to/e/y7erwv5aujvr",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/brh3t3sdjt4z",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/bFw3y0v6xl24qxG36ve1ZjNnufo.jpg",
    "art": "https://image.tmdb.org/t/p/original/25aB8RXP4mfQLFRSuEEhk0d0sTC.jpg",
    "img": "https://image.tmdb.org/t/p/original/bFw3y0v6xl24qxG36ve1ZjNnufo.jpg",
    "overview": "La valiente Judy Heumann convierte su indignación en revolución. En 1977, manifestantes por los derechos de las personas con discapacidad y ella levantaron la voz: El sistema es el que está roto, nosotros no.",
    "summary": "La valiente Judy Heumann convierte su indignación en revolución. En 1977, manifestantes por los derechos de las personas con discapacidad y ella levantaron la voz: El sistema es el que está roto, nosotros no.",
    "src": "poseidon",
    "stream": "vidara:BTEFRenphqMbL",
    "url": "vidara:BTEFRenphqMbL",
    "lang": "es"
  },
  {
    "key": "poseidon:1757324",
    "type": "movie",
    "name": "Insecta",
    "year": 2026,
    "quality": "HD",
    "runtime": 5040,
    "duration": 5040,
    "genres": [
      "terror"
    ],
    "regions": [],
    "subs": false,
    "languages": [
      "latino"
    ],
    "servers": {
      "latino": [
        {
          "type": "vidara",
          "code": "4Y2q4yZDtxGWw",
          "url": "https://vidara.to/e/4Y2q4yZDtxGWw",
          "cyberlocker": "vidara",
          "quality": "HD"
        },
        {
          "type": "streamwish",
          "code": "80whngibhku3",
          "url": "https://streamwish.to/e/80whngibhku3",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/03uh9iyvrmum",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/qTnP6MKVuhPeSnpU4hl2I9uwmzK.jpg",
    "art": "https://image.tmdb.org/t/p/original/tvpnFUro88R1AA3Nal3YsQoKnSZ.jpg",
    "img": "https://image.tmdb.org/t/p/original/qTnP6MKVuhPeSnpU4hl2I9uwmzK.jpg",
    "overview": "Al regresar a una finca aislada para despedirse de su padre moribundo, una escritora de terror descubre que el monstruoso insecto imaginario que la atormentó en su infancia acaso sea más real de lo que pensaba.",
    "summary": "Al regresar a una finca aislada para despedirse de su padre moribundo, una escritora de terror descubre que el monstruoso insecto imaginario que la atormentó en su infancia acaso sea más real de lo que pensaba.",
    "src": "poseidon",
    "stream": "vidara:4Y2q4yZDtxGWw",
    "url": "vidara:4Y2q4yZDtxGWw",
    "lang": "es"
  },
  {
    "key": "poseidon:1543469",
    "type": "movie",
    "name": "Heartland",
    "year": 2026,
    "quality": "HD",
    "runtime": 6840,
    "duration": 6840,
    "genres": [
      "suspenso",
      "musical"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "english"
    ],
    "servers": {
      "english": [
        {
          "type": "vidara",
          "code": "CeSGqP3MrY2Bw",
          "url": "https://vidara.to/e/CeSGqP3MrY2Bw",
          "cyberlocker": "vidara",
          "quality": "HD"
        },
        {
          "type": "streamwish",
          "code": "ujvpi58vxe7a",
          "url": "https://streamwish.to/e/ujvpi58vxe7a",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/dq671mp0pp3a",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/zhxlzxBlO1sWB1rPn7RmAoeQ2na.jpg",
    "art": "https://image.tmdb.org/t/p/original/psTMZj8gvsfYVfvd7FZCHH4xL6P.jpg",
    "img": "https://image.tmdb.org/t/p/original/zhxlzxBlO1sWB1rPn7RmAoeQ2na.jpg",
    "overview": "La antigua estrella del country Misty Jones sale de su retiro de 20 años para investigar la desaparición de su sobrina, Charlie Heart, una prometedora cantante, y acaba enfrentándose tanto a su propio pasado como al lado más turbio de Nashville. Su búsqueda la lleva a descubrir una ciudad donde nadie, ni siquiera ella, es quien parece ser.",
    "summary": "La antigua estrella del country Misty Jones sale de su retiro de 20 años para investigar la desaparición de su sobrina, Charlie Heart, una prometedora cantante, y acaba enfrentándose tanto a su propio pasado como al lado más turbio de Nashville. Su búsqueda la lleva a descubrir una ciudad donde nadie, ni siquiera ella, es quien parece ser.",
    "src": "poseidon",
    "stream": "vidara:CeSGqP3MrY2Bw",
    "url": "vidara:CeSGqP3MrY2Bw",
    "lang": "es"
  },
  {
    "key": "poseidon:1379486",
    "type": "movie",
    "name": "La Psicópata",
    "year": 2026,
    "quality": "CAM",
    "runtime": 6120,
    "duration": 6120,
    "genres": [
      "terror",
      "suspenso"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "english"
    ],
    "servers": {
      "english": [
        {
          "type": "vidara",
          "code": "cpTwBSBRAqI6i",
          "url": "https://vidara.to/e/cpTwBSBRAqI6i",
          "cyberlocker": "vidara",
          "quality": "CAM"
        },
        {
          "type": "streamwish",
          "code": "nnrfyko2oj5d",
          "url": "https://streamwish.to/e/nnrfyko2oj5d",
          "cyberlocker": "streamwish",
          "quality": "CAM"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/rrgiq508rjdy",
          "cyberlocker": "doodstream",
          "quality": "CAM"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/eknMIThHWZCxMzDAcUDk4rK2Wpc.jpg",
    "art": "https://image.tmdb.org/t/p/original/84Sh7J9uvMjqEqEyRsKXaiSBcjP.jpg",
    "img": "https://image.tmdb.org/t/p/original/eknMIThHWZCxMzDAcUDk4rK2Wpc.jpg",
    "overview": "Winifred Notty, una joven institutriz que llega a la remota Ensor House para hacerse cargo de la educación de los hijos de una familia adinerada. Sin embargo, detrás de su aparente compostura se esconde una personalidad profundamente perturbadora. A medida que se instala en la mansión y comienza a formar parte de la rutina familiar, sus impulsos más oscuros empiezan a salir a la superficie, convirtiendo ese hogar en el escenario de una historia inquietante.",
    "summary": "Winifred Notty, una joven institutriz que llega a la remota Ensor House para hacerse cargo de la educación de los hijos de una familia adinerada. Sin embargo, detrás de su aparente compostura se esconde una personalidad profundamente perturbadora. A medida que se instala en la mansión y comienza a formar parte de la rutina familiar, sus impulsos más oscuros empiezan a salir a la superficie, convirtiendo ese hogar en el escenario de una historia inquietante.",
    "src": "poseidon",
    "stream": "vidara:cpTwBSBRAqI6i",
    "url": "vidara:cpTwBSBRAqI6i",
    "lang": "es"
  },
  {
    "key": "poseidon:1368337",
    "type": "movie",
    "name": "La Odisea",
    "year": 2026,
    "quality": "HD",
    "runtime": 10380,
    "duration": 10380,
    "genres": [
      "aventura",
      "accion",
      "scifi"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "latino",
      "english"
    ],
    "servers": {
      "latino": [
        {
          "type": "vidhide",
          "code": "noeew9rv9kzn",
          "url": "https://vidhidepre.com/v/noeew9rv9kzn",
          "cyberlocker": "vidhide",
          "quality": "CAM"
        }
      ],
      "english": [
        {
          "type": "vidara",
          "code": "pc0B3zGPie4rC",
          "url": "https://vidara.to/e/pc0B3zGPie4rC",
          "cyberlocker": "vidara",
          "quality": "HD"
        },
        {
          "type": "vidhide",
          "code": "noeew9rv9kzn",
          "url": "https://vidhidepre.com/v/noeew9rv9kzn",
          "cyberlocker": "vidhide",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/sRxbUe5FB25Gde0e2FnwwSckpXb.jpg",
    "art": "https://image.tmdb.org/t/p/original/iDiTY1wA35YWzTmXLTtqaxtN6tc.jpg",
    "img": "https://image.tmdb.org/t/p/original/sRxbUe5FB25Gde0e2FnwwSckpXb.jpg",
    "overview": "Odiseo, el legendario rey de Ítaca, emprende un largo y peligroso viaje de regreso a casa tras la guerra de Troya. A lo largo de su travesía, se ve obligado a enfrentarse a los caprichos de los dioses, a monstruos mitológicos y a pruebas que ponen a prueba su astucia y su humanidad hasta el límite.",
    "summary": "Odiseo, el legendario rey de Ítaca, emprende un largo y peligroso viaje de regreso a casa tras la guerra de Troya. A lo largo de su travesía, se ve obligado a enfrentarse a los caprichos de los dioses, a monstruos mitológicos y a pruebas que ponen a prueba su astucia y su humanidad hasta el límite.",
    "src": "poseidon",
    "stream": "vidara:pc0B3zGPie4rC",
    "url": "vidara:pc0B3zGPie4rC",
    "lang": "es"
  },
  {
    "key": "poseidon:1616687",
    "type": "movie",
    "name": "Serangan Balik",
    "year": 2026,
    "quality": "HD",
    "runtime": 8220,
    "duration": 8220,
    "genres": [
      "accion",
      "crimen",
      "suspenso"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "latino",
      "english"
    ],
    "servers": {
      "latino": [
        {
          "type": "vidhide",
          "code": "btgczmusnfdo",
          "url": "https://vidhidepre.com/v/btgczmusnfdo",
          "cyberlocker": "vidhide",
          "quality": "HD"
        }
      ],
      "english": [
        {
          "type": "vidhide",
          "code": "yeplk7o515p9",
          "url": "https://vidhidepre.com/v/yeplk7o515p9",
          "cyberlocker": "vidhide",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/6cHYHIv2tcUAZsyzUi5Hcwa1IAB.jpg",
    "art": "https://image.tmdb.org/t/p/original/umxN2kMcUm6VoxSOdcEcQoXuC4q.jpg",
    "img": "https://image.tmdb.org/t/p/original/6cHYHIv2tcUAZsyzUi5Hcwa1IAB.jpg",
    "overview": "Un exsoldado y sus nietos luchan contra despiadados criminales en un pueblo aislado. Si quieren sobrevivir, también deben enfrentarse a sus miedos y a los remordimientos.",
    "summary": "Un exsoldado y sus nietos luchan contra despiadados criminales en un pueblo aislado. Si quieren sobrevivir, también deben enfrentarse a sus miedos y a los remordimientos.",
    "src": "poseidon",
    "stream": "vidhide:btgczmusnfdo",
    "url": "vidhide:btgczmusnfdo",
    "lang": "es"
  },
  {
    "key": "poseidon:1469342",
    "type": "movie",
    "name": "Su propio infierno",
    "year": 2026,
    "quality": "HD",
    "runtime": 6600,
    "duration": 6600,
    "genres": [
      "suspenso",
      "terror"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "latino",
      "english"
    ],
    "servers": {
      "latino": [
        {
          "type": "streamwish",
          "code": "zj5gq694sayn",
          "url": "https://streamwish.to/e/zj5gq694sayn",
          "cyberlocker": "streamwish",
          "quality": "CAM"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/hazwv0n2yxy4",
          "cyberlocker": "doodstream",
          "quality": "CAM"
        }
      ],
      "english": [
        {
          "type": "vidara",
          "code": "hv9RkFQzXYTJ1",
          "url": "https://vidara.to/e/hv9RkFQzXYTJ1",
          "cyberlocker": "vidara",
          "quality": "HD"
        },
        {
          "type": "streamwish",
          "code": "dpgewthfg3bx",
          "url": "https://streamwish.to/e/dpgewthfg3bx",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/kbesya88boet",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/xFXoPwN8zRtC0ayA6UKmCK11Isy.jpg",
    "art": "https://image.tmdb.org/t/p/original/hS4FcOM5y71FurkBQgDLTBxmWZh.jpg",
    "img": "https://image.tmdb.org/t/p/original/xFXoPwN8zRtC0ayA6UKmCK11Isy.jpg",
    "overview": "Cuando una misteriosa niebla envuelve una metrópolis futurista, liberando a una entidad letal y escurridiza, una joven atormentada busca a su padre. Su búsqueda se cruza con la de un soldado estadounidense que emprende una angustiosa odisea para rescatar a su hija del infierno.",
    "summary": "Cuando una misteriosa niebla envuelve una metrópolis futurista, liberando a una entidad letal y escurridiza, una joven atormentada busca a su padre. Su búsqueda se cruza con la de un soldado estadounidense que emprende una angustiosa odisea para rescatar a su hija del infierno.",
    "src": "poseidon",
    "stream": "streamwish:zj5gq694sayn",
    "url": "streamwish:zj5gq694sayn",
    "lang": "es"
  },
  {
    "key": "poseidon:1397485",
    "type": "movie",
    "name": "Chicas como chicas",
    "year": 2026,
    "quality": "HD",
    "runtime": 5700,
    "duration": 5700,
    "genres": [
      "romance",
      "drama"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "latino",
      "english"
    ],
    "servers": {
      "latino": [
        {
          "type": "vidara",
          "code": "HWGsagq9GNHqZ",
          "url": "https://vidara.to/e/HWGsagq9GNHqZ",
          "cyberlocker": "vidara",
          "quality": "HD"
        },
        {
          "type": "streamwish",
          "code": "s6n748zzx8m2",
          "url": "https://streamwish.to/e/s6n748zzx8m2",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/x6dsouz0y8ob",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ],
      "english": [
        {
          "type": "streamwish",
          "code": "vmjeg1pshdi0",
          "url": "https://streamwish.to/e/vmjeg1pshdi0",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/h7v7l7ctem9u",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/xSqTUmD1gABnhQ0ciT735y1IVlF.jpg",
    "art": "https://image.tmdb.org/t/p/original/hSdK33Mjsdfb8TpoUTI3A3OE3RO.jpg",
    "img": "https://image.tmdb.org/t/p/original/xSqTUmD1gABnhQ0ciT735y1IVlF.jpg",
    "overview": "Coley, una joven de 17 años del rural Oregón, enfrenta la intimidad tras la muerte de su madre. Conocer a Sonya despierta nuevos sentimientos, pero las dudas sobre sí misma dificultan su conexión.",
    "summary": "Coley, una joven de 17 años del rural Oregón, enfrenta la intimidad tras la muerte de su madre. Conocer a Sonya despierta nuevos sentimientos, pero las dudas sobre sí misma dificultan su conexión.",
    "src": "poseidon",
    "stream": "vidara:HWGsagq9GNHqZ",
    "url": "vidara:HWGsagq9GNHqZ",
    "lang": "es"
  },
  {
    "key": "poseidon:1757174",
    "type": "movie",
    "name": "Bara till jul",
    "year": 2026,
    "quality": "HD",
    "runtime": 6180,
    "duration": 6180,
    "genres": [
      "romance",
      "comedia"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "latino",
      "castellano",
      "english"
    ],
    "servers": {
      "latino": [
        {
          "type": "vidara",
          "code": "3HK3aORmlWLQy",
          "url": "https://vidara.to/e/3HK3aORmlWLQy",
          "cyberlocker": "vidara",
          "quality": "HD"
        },
        {
          "type": "streamwish",
          "code": "0xksw09dxzas",
          "url": "https://streamwish.to/e/0xksw09dxzas",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/t3gbwip3qxdi",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ],
      "castellano": [
        {
          "type": "streamwish",
          "code": "5puzbzyavety",
          "url": "https://streamwish.to/e/5puzbzyavety",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/0keim2vp2e29",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ],
      "english": [
        {
          "type": "streamwish",
          "code": "79uysjexkjp0",
          "url": "https://streamwish.to/e/79uysjexkjp0",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/r4ezyzhu6557",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/xKhsKS0VY21uHXTBk5Wyrx9VfPZ.jpg",
    "art": "https://image.tmdb.org/t/p/original/4BsOLok9WaTTTcSpmoMtCLERScS.jpg",
    "img": "https://image.tmdb.org/t/p/original/xKhsKS0VY21uHXTBk5Wyrx9VfPZ.jpg",
    "overview": "Dos hermanas que son como la noche y el día se ven obligadas a intercambiar sus vidas unas semanas antes de Navidad. En su nuevo entorno, ambas lidian con lo que han hecho hasta ahora y encuentran el amor donde menos se lo esperan.",
    "summary": "Dos hermanas que son como la noche y el día se ven obligadas a intercambiar sus vidas unas semanas antes de Navidad. En su nuevo entorno, ambas lidian con lo que han hecho hasta ahora y encuentran el amor donde menos se lo esperan.",
    "src": "poseidon",
    "stream": "vidara:3HK3aORmlWLQy",
    "url": "vidara:3HK3aORmlWLQy",
    "lang": "es"
  },
  {
    "key": "poseidon:1518204",
    "type": "movie",
    "name": "Allen",
    "year": 2026,
    "quality": "HD",
    "runtime": 6300,
    "duration": 6300,
    "genres": [
      "scifi",
      "aventura",
      "comedia",
      "familia"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "latino",
      "english"
    ],
    "servers": {
      "latino": [
        {
          "type": "streamwish",
          "code": "81xmw1ffstbp",
          "url": "https://streamwish.to/e/81xmw1ffstbp",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/ulr1x417gu27",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ],
      "english": [
        {
          "type": "streamwish",
          "code": "ws8zxlxdsu9c",
          "url": "https://streamwish.to/e/ws8zxlxdsu9c",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/bzfza7ewntfo",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/alhhrpj1PSAn5bfz4Os1k7Bweoj.jpg",
    "art": "https://image.tmdb.org/t/p/original/51fGmBW7WjyJouP9TjIcxRpCUNk.jpg",
    "img": "https://image.tmdb.org/t/p/original/alhhrpj1PSAn5bfz4Os1k7Bweoj.jpg",
    "overview": "El mejor amigo de la infancia de Petey, un extraterrestre llamado Allen, desapareció sin despedirse. Dos décadas más tarde, Allen regresa con un secreto que podría cambiar el mundo, lo que obliga a Petey a madurar de una vez por todas y ayudar a salvarlo.",
    "summary": "El mejor amigo de la infancia de Petey, un extraterrestre llamado Allen, desapareció sin despedirse. Dos décadas más tarde, Allen regresa con un secreto que podría cambiar el mundo, lo que obliga a Petey a madurar de una vez por todas y ayudar a salvarlo.",
    "src": "poseidon",
    "stream": "streamwish:81xmw1ffstbp",
    "url": "streamwish:81xmw1ffstbp",
    "lang": "es"
  },
  {
    "key": "poseidon:1184941",
    "type": "movie",
    "name": "Blue Heron",
    "year": 2026,
    "quality": "HD",
    "runtime": 5460,
    "duration": 5460,
    "genres": [
      "drama"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "english"
    ],
    "servers": {
      "english": [
        {
          "type": "vidara",
          "code": "Df4HHnCaZwKnj",
          "url": "https://vidara.to/e/Df4HHnCaZwKnj",
          "cyberlocker": "vidara",
          "quality": "HD"
        },
        {
          "type": "streamwish",
          "code": "1jdo55z5c9yz",
          "url": "https://streamwish.to/e/1jdo55z5c9yz",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/8m595vsw7khu",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/8qy2dbkyeLj0Jh2lUPLCNTHMmxy.jpg",
    "art": "https://image.tmdb.org/t/p/original/t62n8FPCo4kJZYnsxkcLojgThJF.jpg",
    "img": "https://image.tmdb.org/t/p/original/8qy2dbkyeLj0Jh2lUPLCNTHMmxy.jpg",
    "overview": "A finales de los años 90, Sasha, de ocho años, y su familia de inmigrantes húngaros se mudan a una nueva casa en la isla de Vancouver. Su nuevo comienzo se ve interrumpido por el comportamiento cada vez más peligroso de Jeremy, el hijo mayor de la familia.",
    "summary": "A finales de los años 90, Sasha, de ocho años, y su familia de inmigrantes húngaros se mudan a una nueva casa en la isla de Vancouver. Su nuevo comienzo se ve interrumpido por el comportamiento cada vez más peligroso de Jeremy, el hijo mayor de la familia.",
    "src": "poseidon",
    "stream": "vidara:Df4HHnCaZwKnj",
    "url": "vidara:Df4HHnCaZwKnj",
    "lang": "es"
  },
  {
    "key": "poseidon:969681",
    "type": "movie",
    "name": "Spider-Man: Un nuevo día",
    "year": 2026,
    "quality": "HD",
    "runtime": 8700,
    "duration": 8700,
    "genres": [
      "scifi",
      "accion",
      "aventura"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "latino",
      "castellano",
      "english"
    ],
    "servers": {
      "latino": [
        {
          "type": "vidhide",
          "code": "7p0egbcbsti2",
          "url": "https://vidhidepre.com/v/7p0egbcbsti2",
          "cyberlocker": "vidhide",
          "quality": "HD"
        }
      ],
      "castellano": [
        {
          "type": "vidhide",
          "code": "7p0egbcbsti2",
          "url": "https://vidhidepre.com/v/7p0egbcbsti2",
          "cyberlocker": "vidhide",
          "quality": "HD"
        }
      ],
      "english": [
        {
          "type": "vidhide",
          "code": "hjjel7a5q965",
          "url": "https://vidhidepre.com/v/hjjel7a5q965",
          "cyberlocker": "vidhide",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/fBFjaDWfNslvrs6bJjknmG27wOS.jpg",
    "art": "https://image.tmdb.org/t/p/original/dzeCorl61ZdxbzfnciUkrc8JSZj.jpg",
    "img": "https://image.tmdb.org/t/p/original/fBFjaDWfNslvrs6bJjknmG27wOS.jpg",
    "overview": "A medida qué Spider-Man está en la cima de su carrera protegiendo la ciudad de Nueva York, una serie de crímenes inusuales lo arrastran a una red de misterios más grande de lo que jamás haya enfrentado.",
    "summary": "A medida qué Spider-Man está en la cima de su carrera protegiendo la ciudad de Nueva York, una serie de crímenes inusuales lo arrastran a una red de misterios más grande de lo que jamás haya enfrentado.",
    "src": "poseidon",
    "stream": "vidhide:7p0egbcbsti2",
    "url": "vidhide:7p0egbcbsti2",
    "lang": "es"
  },
  {
    "key": "poseidon:1462861",
    "type": "movie",
    "name": "Spider Island",
    "year": 2026,
    "quality": "HD",
    "runtime": 6300,
    "duration": 6300,
    "genres": [
      "comedia",
      "terror"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "english"
    ],
    "servers": {
      "english": [
        {
          "type": "streamwish",
          "code": "w8k7io03hw0t",
          "url": "https://streamwish.to/e/w8k7io03hw0t",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/lssvah5cibyn",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/eKw6aF7oNEaTnVvN396Q1is9R1n.jpg",
    "art": "https://image.tmdb.org/t/p/original/gZt1KXQRawEg3CTqzTamXYkniT4.jpg",
    "img": "https://image.tmdb.org/t/p/original/eKw6aF7oNEaTnVvN396Q1is9R1n.jpg",
    "overview": "A group of social media influencers go to the launch of a new hotel on a tropical island, where they find deadly spiders.",
    "summary": "A group of social media influencers go to the launch of a new hotel on a tropical island, where they find deadly spiders.",
    "src": "poseidon",
    "stream": "streamwish:w8k7io03hw0t",
    "url": "streamwish:w8k7io03hw0t",
    "lang": "es"
  },
  {
    "key": "poseidon:569094",
    "type": "movie",
    "name": "Spider-Man: A través del Spider-Verso",
    "year": 2023,
    "quality": "HD",
    "runtime": 8400,
    "duration": 8400,
    "genres": [
      "animacion",
      "accion",
      "aventura",
      "scifi"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "latino",
      "english"
    ],
    "servers": {
      "latino": [
        {
          "type": "streamwish",
          "code": "2nw3kl9ygrhz",
          "url": "https://streamwish.to/e/2nw3kl9ygrhz",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/csltbfgd03rd",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ],
      "english": [
        {
          "type": "streamwish",
          "code": "z7kj99r5l3dr",
          "url": "https://streamwish.to/e/z7kj99r5l3dr",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/rks3keqfauni",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/rXhgHQmtjTIQOEDU8E2TbUFMjWM.jpg",
    "art": "https://image.tmdb.org/t/p/original/kVd3a9YeLGkoeR50jGEXM6EqseS.jpg",
    "img": "https://image.tmdb.org/t/p/original/rXhgHQmtjTIQOEDU8E2TbUFMjWM.jpg",
    "overview": "Después de reunirse con Gwen Stacy, Miles Morales, el amigable Spider-Man del vecindario de tiempo completo de Brooklyn, es catapultado a través del Multiverso, donde se encuentra con un equipo de Spider-People encargado de proteger su existencia. Pero cuando los héroes chocan sobre cómo manejar una nueva amenaza, Miles se enfrenta a las otras arañas y debe redefinir lo que significa ser un héroe para poder salvar a las personas que más ama.",
    "summary": "Después de reunirse con Gwen Stacy, Miles Morales, el amigable Spider-Man del vecindario de tiempo completo de Brooklyn, es catapultado a través del Multiverso, donde se encuentra con un equipo de Spider-People encargado de proteger su existencia. Pero cuando los héroes chocan sobre cómo manejar una nueva amenaza, Miles se enfrenta a las otras arañas y debe redefinir lo que significa ser un héroe para poder salvar a las personas que más ama.",
    "src": "poseidon",
    "stream": "streamwish:2nw3kl9ygrhz",
    "url": "streamwish:2nw3kl9ygrhz",
    "lang": "es"
  },
  {
    "key": "poseidon:634649",
    "type": "movie",
    "name": "Spider-Man: Sin camino a casa",
    "year": 2021,
    "quality": "HD",
    "runtime": 8880,
    "duration": 8880,
    "genres": [
      "accion",
      "aventura",
      "scifi"
    ],
    "regions": [],
    "subs": false,
    "languages": [
      "latino"
    ],
    "servers": {
      "latino": [
        {
          "type": "streamwish",
          "code": "5aetniduaifo",
          "url": "https://streamwish.to/e/5aetniduaifo",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/5q9ucqy2dv68",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/9OGkKMnYgSc0TzSIErcOOiKllrK.jpg",
    "art": "https://image.tmdb.org/t/p/original/iQFcwSGbZXMkeyKrxbPnwnRo5fl.jpg",
    "img": "https://image.tmdb.org/t/p/original/9OGkKMnYgSc0TzSIErcOOiKllrK.jpg",
    "overview": "Peter Parker es desenmascarado y ya no puede separar su vida normal de los altos riesgos de ser un súper héroe. Cuando pide ayuda al Doctor Strange para recuperar su secreto, el hechizo crea un agujero en su mundo, liberando a los villanos más poderosos que han luchado con cualquier Spider-Man, en cualquier universo. Ahora Peter debe de superar su reto más grande, que no solo alterara su propio futuro pero el del multiverso, forzándolo a descubrir lo que realmente significa ser Spider-Man.",
    "summary": "Peter Parker es desenmascarado y ya no puede separar su vida normal de los altos riesgos de ser un súper héroe. Cuando pide ayuda al Doctor Strange para recuperar su secreto, el hechizo crea un agujero en su mundo, liberando a los villanos más poderosos que han luchado con cualquier Spider-Man, en cualquier universo. Ahora Peter debe de superar su reto más grande, que no solo alterara su propio futuro pero el del multiverso, forzándolo a descubrir lo que realmente significa ser Spider-Man.",
    "src": "poseidon",
    "stream": "streamwish:5aetniduaifo",
    "url": "streamwish:5aetniduaifo",
    "lang": "es"
  },
  {
    "key": "poseidon:324857",
    "type": "movie",
    "name": "Spider-Man: Un nuevo universo",
    "year": 2018,
    "quality": "HD",
    "runtime": 7020,
    "duration": 7020,
    "genres": [
      "animacion",
      "accion",
      "aventura",
      "scifi"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "latino",
      "castellano",
      "english"
    ],
    "servers": {
      "latino": [
        {
          "type": "streamwish",
          "code": "mw77czxchtq9",
          "url": "https://streamwish.to/e/mw77czxchtq9",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/xlktsht4r8td",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ],
      "castellano": [
        {
          "type": "streamwish",
          "code": "itwdpatvzzkx",
          "url": "https://streamwish.to/e/itwdpatvzzkx",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/kxzqyz453l0o",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ],
      "english": [
        {
          "type": "streamwish",
          "code": "woswdtfbf0ll",
          "url": "https://streamwish.to/e/woswdtfbf0ll",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/pp3q39rggagh",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/9l9exwzYsEtSbtuLHJQoNQVQGp7.jpg",
    "art": "https://image.tmdb.org/t/p/original/1ntePsIqeklfmrQJqZPncCydsqY.jpg",
    "img": "https://image.tmdb.org/t/p/original/9l9exwzYsEtSbtuLHJQoNQVQGp7.jpg",
    "overview": "En un universo paralelo donde Peter Parker ha muerto, un jóven de secundaria llamado Miles Morales es el nuevo Spider-Man. Sin embargo, cuando el líder mafioso Wilson Fisk (a.k.a Kingpin) construye el \"Super Colisionador\" trae a una versión alternativa de Peter Parker que tratará de enseñarle a Miles como ser un mejor Spider-Man. Pero no será el único Spider Man en entrar a este universo, 4 versiones alternas de Spidey aparecerán y buscarán regresar a su universo antes de que toda la realidad colapse.",
    "summary": "En un universo paralelo donde Peter Parker ha muerto, un jóven de secundaria llamado Miles Morales es el nuevo Spider-Man. Sin embargo, cuando el líder mafioso Wilson Fisk (a.k.a Kingpin) construye el \"Super Colisionador\" trae a una versión alternativa de Peter Parker que tratará de enseñarle a Miles como ser un mejor Spider-Man. Pero no será el único Spider Man en entrar a este universo, 4 versiones alternas de Spidey aparecerán y buscarán regresar a su universo antes de que toda la realidad colapse.",
    "src": "poseidon",
    "stream": "streamwish:mw77czxchtq9",
    "url": "streamwish:mw77czxchtq9",
    "lang": "es"
  },
  {
    "key": "poseidon:1447053",
    "type": "movie",
    "name": "Яга на нашу голову",
    "year": 2025,
    "quality": "HD",
    "runtime": 5400,
    "duration": 5400,
    "genres": [
      "scifi",
      "familia",
      "comedia"
    ],
    "regions": [],
    "subs": false,
    "languages": [
      "latino"
    ],
    "servers": {
      "latino": [
        {
          "type": "vidara",
          "code": "VrmkS6hu9g5mA",
          "url": "https://vidara.to/e/VrmkS6hu9g5mA",
          "cyberlocker": "vidara",
          "quality": "HD"
        },
        {
          "type": "streamwish",
          "code": "cnfugbs6prym",
          "url": "https://streamwish.to/e/cnfugbs6prym",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/n03treoqqqqq",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/j3z0cawV5kaxVuTqKkKeWOqAvCS.jpg",
    "art": "https://image.tmdb.org/t/p/original/fHxjM3gWpC7BfEuPUr30RjyemBi.jpg",
    "img": "https://image.tmdb.org/t/p/original/j3z0cawV5kaxVuTqKkKeWOqAvCS.jpg",
    "overview": "Father Frost decides to send Yaga to be re-educated by Petya, a boy who has his own problems - he wants to reconcile his parents before the New Year. Petya's parents spend more time working than they do with their family, and Petya wants to fix this situation before the New Year.",
    "summary": "Father Frost decides to send Yaga to be re-educated by Petya, a boy who has his own problems - he wants to reconcile his parents before the New Year. Petya's parents spend more time working than they do with their family, and Petya wants to fix this situation before the New Year.",
    "src": "poseidon",
    "stream": "vidara:VrmkS6hu9g5mA",
    "url": "vidara:VrmkS6hu9g5mA",
    "lang": "es"
  },
  {
    "key": "poseidon:1564004",
    "type": "movie",
    "name": "Rodeo Christmas Romance",
    "year": 2025,
    "quality": "HD",
    "runtime": 5220,
    "duration": 5220,
    "genres": [
      "romance"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "english"
    ],
    "servers": {
      "english": [
        {
          "type": "streamwish",
          "code": "m7qqk8ebb0so",
          "url": "https://streamwish.to/e/m7qqk8ebb0so",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/je895a45ffj9",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/mP9JtC1d3gySB7Lqw8lKUYOTNg1.jpg",
    "art": "https://image.tmdb.org/t/p/original/vSxmN8c7fLeWq209UfYJNvEiWf8.jpg",
    "img": "https://image.tmdb.org/t/p/original/mP9JtC1d3gySB7Lqw8lKUYOTNg1.jpg",
    "overview": "When fiercely independent equestrian Emma finds herself ranch-sitting for a friend while caring for her injured horse over Christmas, she clashes with brooding veteran Noal — only to discover that the magic of the season may be what they need to heal their hearts.",
    "summary": "When fiercely independent equestrian Emma finds herself ranch-sitting for a friend while caring for her injured horse over Christmas, she clashes with brooding veteran Noal — only to discover that the magic of the season may be what they need to heal their hearts.",
    "src": "poseidon",
    "stream": "streamwish:m7qqk8ebb0so",
    "url": "streamwish:m7qqk8ebb0so",
    "lang": "es"
  },
  {
    "key": "poseidon:1599301",
    "type": "movie",
    "name": "A Fighting Legacy",
    "year": 2025,
    "quality": "HD",
    "runtime": 4440,
    "duration": 4440,
    "genres": [
      "accion"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "english"
    ],
    "servers": {
      "english": [
        {
          "type": "vidara",
          "code": "TSCHheC8bOTAA",
          "url": "https://vidara.to/e/TSCHheC8bOTAA",
          "cyberlocker": "vidara",
          "quality": "HD"
        },
        {
          "type": "streamwish",
          "code": "b2qqgxqp273r",
          "url": "https://streamwish.to/e/b2qqgxqp273r",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/dl7mumxgwvax",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/BVaY7tLXbk2xXP5EagoFkYE1GT.jpg",
    "art": "https://image.tmdb.org/t/p/original/BVaY7tLXbk2xXP5EagoFkYE1GT.jpg",
    "img": "https://image.tmdb.org/t/p/original/BVaY7tLXbk2xXP5EagoFkYE1GT.jpg",
    "overview": "«A Fighting Legacy» explora cómo un arte marcial tailandés con 700 años de historia se arraigó en el Medio Oeste de Estados Unidos, siguiendo los pasos del pionero que lo llevó a este país y de la comunidad que se formó en torno al mayor evento de combate del hemisferio occidental.",
    "summary": "«A Fighting Legacy» explora cómo un arte marcial tailandés con 700 años de historia se arraigó en el Medio Oeste de Estados Unidos, siguiendo los pasos del pionero que lo llevó a este país y de la comunidad que se formó en torno al mayor evento de combate del hemisferio occidental.",
    "src": "poseidon",
    "stream": "vidara:TSCHheC8bOTAA",
    "url": "vidara:TSCHheC8bOTAA",
    "lang": "es"
  },
  {
    "key": "poseidon:1721329",
    "type": "movie",
    "name": "Paranorías: Los Archivos Perdidos Del Dr. Romanoski",
    "year": 2025,
    "quality": "HD",
    "runtime": 3720,
    "duration": 3720,
    "genres": [
      "comedia"
    ],
    "regions": [],
    "subs": false,
    "languages": [
      "latino"
    ],
    "servers": {
      "latino": [
        {
          "type": "vidara",
          "code": "sr30CK6OTt3iI",
          "url": "https://vidara.to/e/sr30CK6OTt3iI",
          "cyberlocker": "vidara",
          "quality": "HD"
        },
        {
          "type": "streamwish",
          "code": "s3fsi5y3wpyd",
          "url": "https://streamwish.to/e/s3fsi5y3wpyd",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/v8t90xe9eull",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/bkkuY8klQN75CbOeFAUgXL197Fq.jpg",
    "art": "https://image.tmdb.org/t/p/original/bkkuY8klQN75CbOeFAUgXL197Fq.jpg",
    "img": "https://image.tmdb.org/t/p/original/bkkuY8klQN75CbOeFAUgXL197Fq.jpg",
    "overview": "Mientras investiga en un hospital psiquiátrico, el Dr. Romanoski se topa con un misterioso archivo que lo lleva al límite de la razón y a lo profundo del reino de las paranorías.",
    "summary": "Mientras investiga en un hospital psiquiátrico, el Dr. Romanoski se topa con un misterioso archivo que lo lleva al límite de la razón y a lo profundo del reino de las paranorías.",
    "src": "poseidon",
    "stream": "vidara:sr30CK6OTt3iI",
    "url": "vidara:sr30CK6OTt3iI",
    "lang": "es"
  },
  {
    "key": "poseidon:1513319",
    "type": "movie",
    "name": "Hollywood Grit",
    "year": 2025,
    "quality": "HD",
    "runtime": 6120,
    "duration": 6120,
    "genres": [
      "accion",
      "suspenso"
    ],
    "regions": [],
    "subs": true,
    "languages": [
      "latino",
      "english"
    ],
    "servers": {
      "latino": [
        {
          "type": "vidara",
          "code": "La6CA8XvLM7Fn",
          "url": "https://vidara.to/e/La6CA8XvLM7Fn",
          "cyberlocker": "vidara",
          "quality": "HD"
        },
        {
          "type": "streamwish",
          "code": "eayxenileriw",
          "url": "https://streamwish.to/e/eayxenileriw",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/tjrqoln7vzzm",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ],
      "english": [
        {
          "type": "vidara",
          "code": "vZ5KPgfS6inPK",
          "url": "https://vidara.to/e/vZ5KPgfS6inPK",
          "cyberlocker": "vidara",
          "quality": "HD"
        },
        {
          "type": "streamwish",
          "code": "f46cqbs66xzd",
          "url": "https://streamwish.to/e/f46cqbs66xzd",
          "cyberlocker": "streamwish",
          "quality": "HD"
        },
        {
          "type": "dood",
          "code": "",
          "url": "https://doodstream.com/e/i2u8k400e8be",
          "cyberlocker": "doodstream",
          "quality": "HD"
        }
      ]
    },
    "poster": "https://image.tmdb.org/t/p/original/uImKVUa0IGSC670QhcWadT5Eh9p.jpg",
    "art": "https://image.tmdb.org/t/p/original/o1jOMbNjDjkUZorJ8LxDjSJIrRg.jpg",
    "img": "https://image.tmdb.org/t/p/original/uImKVUa0IGSC670QhcWadT5Eh9p.jpg",
    "overview": "When his daughter vanishes from a Hollywood jazz club, a detective must battle mobsters, starlets, and his own demons to unearth the sinister truth lurking behind LA's neon lights.",
    "summary": "When his daughter vanishes from a Hollywood jazz club, a detective must battle mobsters, starlets, and his own demons to unearth the sinister truth lurking behind LA's neon lights.",
    "src": "poseidon",
    "stream": "vidara:La6CA8XvLM7Fn",
    "url": "vidara:La6CA8XvLM7Fn",
    "lang": "es"
  }
];

let cachedMovies = null;
let cachedCatalogHash = null;
let cachedCatalogAt = 0;

// Comparar actualizaciones sin conservar otra copia del JSON de más de 1 MB en la TV.
function catalogHash(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
  }
  return text.length + ':' + (hash >>> 0);
}

// Carga el catálogo de Poseidon (local en la app para arranque instantáneo, o remoto si force=true)
export function loadPoseidonCatalog(force) {
  if (!force && cachedMovies) return Promise.resolve(cachedMovies);
  const LOCAL_URL = './poseidon.json';
  const REMOTE_URL = 'https://edwin042331-hue.github.io/telelibre/poseidon.json';

  const tryParse = function(text) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed) && parsed.length) {
        cachedMovies = parsed.map(formatPoseidonMovie);
        cachedCatalogHash = catalogHash(JSON.stringify(parsed));
        cachedCatalogAt = Date.now();
        return cachedMovies;
      }
    } catch (e) {}
    return null;
  };

  if (force) {
    return getText(REMOTE_URL + '?t=' + Date.now(), 6000)
      .then(tryParse)
      .then(res => {
        if (res) return res;
        if (cachedMovies) return cachedMovies;
        return getText(LOCAL_URL, 1500).then(tryParse);
      })
      .then(res => {
        if (res) return res;
        if (cachedMovies) return cachedMovies;
        cachedMovies = INITIAL_POSEIDON_MOVIES.map(formatPoseidonMovie);
        return cachedMovies;
      })
      .catch(() => {
        if (cachedMovies) return cachedMovies;
        cachedMovies = INITIAL_POSEIDON_MOVIES.map(formatPoseidonMovie);
        return cachedMovies;
      });
  }

  return getText(LOCAL_URL, 1500)
    .then(text => {
      const res = tryParse(text);
      if (res) return res;
      throw new Error('Local vacío');
    })
    .catch(() => getText(REMOTE_URL + '?t=' + Date.now(), 5000).then(tryParse))
    .then(res => {
      if (res) return res;
      cachedMovies = INITIAL_POSEIDON_MOVIES.map(formatPoseidonMovie);
      return cachedMovies;
    })
    .catch(() => {
      cachedMovies = INITIAL_POSEIDON_MOVIES.map(formatPoseidonMovie);
      return cachedMovies;
    });
}

export function getPoseidonMoviesSync() {
  if (!cachedMovies) cachedMovies = INITIAL_POSEIDON_MOVIES.map(formatPoseidonMovie);
  return cachedMovies;
}

export function getPoseidonCatalogStatus() {
  const list = getPoseidonMoviesSync();
  let movies = 0;
  let series = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] && list[i].type === 'series') series++;
    else movies++;
  }
  return { total: list.length, movies, series, updatedAt: cachedCatalogAt };
}

// Actualización silenciosa en segundo plano desde GitHub Pages
export function refreshPoseidonRemote(onUpdate) {
  const REMOTE_URL = 'https://edwin042331-hue.github.io/telelibre/poseidon.json';
  return getText(REMOTE_URL + '?t=' + Date.now(), 6000).then(text => {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed) && parsed.length) {
        const nextHash = catalogHash(JSON.stringify(parsed));
        if (nextHash === cachedCatalogHash) return null;
        cachedMovies = parsed.map(formatPoseidonMovie);
        cachedCatalogHash = nextHash;
        cachedCatalogAt = Date.now();
        if (liveFeedCache) {
          const freshByKey = {};
          cachedMovies.forEach(m => { if (m && m.key) freshByKey[m.key] = m; });
          ['latestMovies', 'trendingMovies', 'premierMovies'].forEach(listName => {
            const arr = liveFeedCache[listName];
            if (!Array.isArray(arr)) return;
            for (let i = 0; i < arr.length; i++) {
              const srcItem = arr[i] && freshByKey[arr[i].key];
              if (srcItem) propagateUpdatedFields(arr[i], srcItem);
            }
          });
        }
        if (typeof onUpdate === 'function') onUpdate(cachedMovies);
        return cachedMovies;
      }
    } catch (e) {}
    return null;
  }).catch(() => null);
}

const LIVE_SECTIONS = {
  peliculas: true,
  'peliculas/estrenos': true,
  series: true,
  episodios: true,
  'genero/animacion': true,
  'peliculas/tendencias/semana': true,
  'series/tendencias/semana': true
};

function listingData(html) {
  const match = html && html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) throw new Error('La página no contiene un catálogo válido');
  const data = JSON.parse(match[1]);
  const props = data.props && data.props.pageProps;
  if (!props || !Array.isArray(props.movies)) throw new Error('El catálogo cambió de formato');
  return props;
}

function liveListingItem(m) {
  const slug = m && m.url && m.url.slug || '';
  if (!/^(series|movies)\/[0-9]+\/[a-z0-9-]+$/i.test(slug)) return null;
  const isSeries = slug.indexOf('series/') === 0;
  const id = m.TMDbId || m.id || '';
  const name = m.titles && m.titles.name || m.title || '';
  if (!id || !name) return null;
  const poster = smallImage(m.images && m.images.poster, 'w342');
  const art = smallImage(m.images && m.images.backdrop, 'w780') || poster;
  const score = Number(m.rate && m.rate.average);
  const minutes = Number(m.runtime);
  return {
    key: 'poseidon:' + (isSeries ? 'serie:' : '') + id,
    type: isSeries ? 'series' : 'movie',
    src: 'poseidon',
    name,
    slug,
    year: parseInt(String(m.releaseDate || '').slice(0, 4), 10) || 0,
    rating: isFinite(score) && score > 0 && score <= 10 ? Math.round(score * 10) / 10 : 0,
    runtime: isFinite(minutes) && minutes > 0 && minutes < 600 ? Math.round(minutes * 60) : 0,
    poster,
    art,
    overview: String(m.overview || '').slice(0, 500),
    genres: (m.genres || []).map(g => (g.name || '').toLowerCase()).filter(Boolean),
    regions: [],
    languages: [],
    servers: {}
  };
}

// Solo conserva 24 fichas por página; temporadas y servidores se consultan al abrir el título.
export function loadPoseidonBrowsePage(section, page) {
  if (!LIVE_SECTIONS[section]) return Promise.reject(new Error('Sección no admitida'));
  const n = Number(page || 1);
  if (Math.floor(n) !== n || n < 1 || n > 10000) return Promise.reject(new Error('Página no válida'));
  const path = section + (n > 1 ? '/page/' + n : '');
  return getText('https://www.poseidonhd2.co/' + path, 7000).then(html => {
    const props = listingData(html);
    const pages = Math.max(1, parseInt(props.pages, 10) || 1);
    if (n > pages) throw new Error('Esa página ya no está disponible');
    return {
      page: n,
      totalPages: pages,
      items: props.movies.map(liveListingItem).filter(Boolean).slice(0, 24)
    };
  });
}

// Búsqueda en vivo en poseidonhd2.co para encontrar cualquier película o serie en tiempo real
export function searchPoseidonLive(q) {
  if (!q || q.trim().length < 2) return Promise.resolve([]);
  const url = 'https://www.poseidonhd2.co/search?q=' + encodeURIComponent(q.trim());
  return getText(url, 4500).then(html => {
    if (!html) return [];
    try {
      return listingData(html).movies.map(liveListingItem).filter(Boolean);
    } catch (e) {
      return [];
    }
  }).catch(() => []);
}

// Carga bajo demanda todas las temporadas y episodios de una serie de PoseidonHD
function buildSeasonsFromNextData(html, series, cleanSlug) {
  if (!html) return null;
  const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) return null;
  try {
    const data = JSON.parse(match[1]);
    const ts = (data.props && data.props.pageProps && data.props.pageProps.thisSerie) || {};
    const seasonsRaw = (ts.seasons || []).filter(s => s.number > 0 && s.episodes && s.episodes.length > 0);
    const seriesTitle = (ts.titles && ts.titles.name) || series.name || '';
    const tmdb = ts.TMDbId || String(series.key || '').replace('poseidon:serie:', '');
    const rawPoster = (ts.images && ts.images.poster) || series.poster || '';
    const poster = smallImage(rawPoster, 'w342') || rawPoster;
    const rawArt = (ts.images && ts.images.backdrop) || series.art || poster;
    const art = smallImage(rawArt, 'w780') || rawArt;
    const score = Number(ts.rate && ts.rate.average);

    const seasons = seasonsRaw.map(s => {
      return {
        number: s.number,
        episodes: (s.episodes || []).map(ep => {
          const epNum = ep.number || 1;
          const szNum = s.number || 1;
          const epSlug = (ep.url && ep.url.slug) ? ep.url.slug : ('series/' + cleanSlug + '/seasons/' + szNum + '/episodes/' + epNum);
          const epPoster = smallImage(ep.image, 'w342') || ep.image || poster;
          return {
            type: 'episode',
            key: 'poseidon:ep:' + (ep.TMDbId || (tmdb + '-' + szNum + '-' + epNum)),
            seriesKey: 'poseidon:serie:' + tmdb,
            seriesName: seriesTitle,
            season: szNum,
            number: epNum,
            title: ep.title || ep.name || ('Episodio ' + epNum),
            name: seriesTitle + ' · T' + szNum + ':E' + epNum,
            description: ep.overview || ep.description || '',
            runtime: (ep.runtime || 50) * 60,
            poster: epPoster,
            art: art || epPoster,
            src: 'poseidon',
            slug: epSlug
          };
        })
      };
    });
    return {
      seasons,
      poster,
      art,
      overview: ts.overview || series.overview || '',
      rating: isFinite(score) && score > 0 && score <= 10 ? Math.round(score * 10) / 10 : (series.rating || 0)
    };
  } catch (e) {
    return null;
  }
}

export function liveEpisodeItem(ep) {
  const slug = ep && ep.url && ep.url.slug || '';
  const m = /^series\/([0-9]+)\/([a-z0-9-]+)\/seasons\/([0-9]+)\/episodes\/([0-9]+)$/i.exec(slug);
  if (!m) return null;
  const seriesId = m[1];
  const seriesSlug = 'series/' + m[1] + '/' + m[2];
  const seasonNum = parseInt(m[3], 10) || 1;
  const epNum = parseInt(m[4], 10) || (ep.number || 1);
  const rawTitle = String(ep.title || '').trim();
  const cleanSeries = rawTitle.replace(/\s+\d+x\d+\s*$/i, '').trim() || m[2].replace(/-/g, ' ');
  const poster = smallImage(ep.image, 'w342') || '';
  const art = smallImage(ep.image, 'w780') || poster;
  return {
    type: 'episode',
    key: 'poseidon:ep:' + (ep.TMDbId || (seriesId + '-' + seasonNum + '-' + epNum)),
    seriesKey: 'poseidon:serie:' + seriesId,
    seriesName: cleanSeries,
    seriesSlug,
    season: seasonNum,
    number: epNum,
    title: rawTitle || ('Episodio ' + epNum),
    name: cleanSeries + ' · T' + seasonNum + ':E' + epNum,
    description: String(ep.overview || ep.description || '').slice(0, 400),
    runtime: (ep.runtime || 45) * 60,
    year: parseInt(String(ep.releaseDate || '').slice(0, 4), 10) || 0,
    poster,
    art,
    src: 'poseidon',
    slug
  };
}

export function loadPoseidonLatestEpisodes(page) {
  const n = Number(page || 1);
  if (Math.floor(n) !== n || n < 1 || n > 10000) return Promise.reject(new Error('Página no válida'));
  const path = 'episodios' + (n > 1 ? '/page/' + n : '');
  return getText('https://www.poseidonhd2.co/' + path, 7000).then(html => {
    const match = html && html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match) throw new Error('La página no contiene episodios');
    const data = JSON.parse(match[1]);
    const props = data.props && data.props.pageProps;
    if (!props || !Array.isArray(props.episodes)) throw new Error('El listado de episodios cambió de formato');
    const pages = Math.max(1, parseInt(props.pages, 10) || 1);
    return {
      page: n,
      totalPages: pages,
      items: props.episodes.map(liveEpisodeItem).filter(Boolean).slice(0, 24)
    };
  });
}

let liveFeedCache = null;
let liveFeedAt = 0;
let liveFeedPending = null;
const LIVE_FEED_TTL = 15 * 60 * 1000;

function enrichLiveItem(raw) {
  const item = liveListingItem(raw);
  if (!item) return null;
  const local = Array.isArray(cachedMovies) ? cachedMovies.filter(m => m.key === item.key)[0] : null;
  if (!local) return item;
  return Object.assign({}, item, {
    quality: local.quality,
    languages: Array.isArray(local.languages) ? local.languages.slice() : [],
    servers: local.servers || {},
    stream: local.stream || '',
    url: local.url || local.stream || '',
    subs: !!local.subs,
    seasons: local.seasons,
    slug: item.slug || local.slug || '',
    poster: item.poster || local.poster || '',
    art: item.art || local.art || '',
    rating: item.rating || local.rating || 0,
    overview: item.overview || local.overview || ''
  });
}

export function parsePoseidonHomeMovies(html) {
  const empty = { latestMovies: [], trendingMovies: [], premierMovies: [], latestSeries: [] };
  if (!html || typeof html !== 'string') return empty;
  const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) return empty;
  try {
    const data = JSON.parse(match[1]);
    const pp = (data.props && data.props.pageProps) || {};
    return {
      latestMovies: (Array.isArray(pp.tabLastMovies) ? pp.tabLastMovies : []).map(enrichLiveItem).filter(Boolean).slice(0, 24),
      trendingMovies: (Array.isArray(pp.tabTopMovies) ? pp.tabTopMovies : []).map(enrichLiveItem).filter(Boolean).slice(0, 20),
      premierMovies: (Array.isArray(pp.tabLastReleasedMovies) ? pp.tabLastReleasedMovies : []).map(enrichLiveItem).filter(Boolean).slice(0, 20),
      latestSeries: (Array.isArray(pp.series) ? pp.series : []).map(enrichLiveItem).filter(Boolean).slice(0, 20)
    };
  } catch (e) {
    return empty;
  }
}

function serverSortPriority(s) {
  const t = typeof s === 'object'
    ? ((s.type || '') + ' ' + (s.cyberlocker || '') + ' ' + (s.url || '')).toLowerCase()
    : String(s || '').toLowerCase();
  if (isVidHideHost(t)) return 0;
  if (t.indexOf('vidara') >= 0) return 1;
  if (t.indexOf('streamwish') >= 0) return 2;
  if (t.indexOf('voe') >= 0) return 3;
  if (t.indexOf('dood') >= 0) return 4;
  return 5;
}

function serverSignature(s) {
  if (!s) return '';
  if (typeof s === 'string') return s;
  return String(s.type || s.cyberlocker || '') + ':' + String(s.code || s.filecode || s.url || '');
}

function firstStreamTarget(servers) {
  const order = ['latino', 'castellano', 'english'];
  for (let i = 0; i < order.length; i++) {
    const list = servers[order[i]];
    if (Array.isArray(list) && list.length > 0) {
      const s = list[0];
      if (s && s.type && s.code) return s.type + ':' + s.code;
      if (s && s.url) return s.url;
    }
  }
  return '';
}

function propagateUpdatedFields(target, source) {
  if (!target || target === source) return;
  target.quality = source.quality;
  target.languages = Array.isArray(source.languages) ? source.languages.slice() : [];
  target.servers = source.servers;
  target.subs = !!source.subs;
  if (source.slug) target.slug = source.slug;
  if (source.stream) target.stream = source.stream;
  if (source.url) target.url = source.url;
}

export function syncPoseidonCatalogItem(updated) {
  if (!updated || !updated.key) return { upgradedToHd: false, changed: false };
  const prevQuality = String(updated.quality || '').toUpperCase();
  const prevHadPendingCam = hasPendingCamUpgrade(updated);
  const prevLangsKey = (Array.isArray(updated.languages) ? updated.languages : []).join(',');
  const rawServers = updated.servers && typeof updated.servers === 'object' ? updated.servers : {};
  const cleanServers = {};

  Object.keys(rawServers).forEach(rawLang => {
    const normLang = normalizePoseidonLang(rawLang) || String(rawLang || '').toLowerCase();
    const list = Array.isArray(rawServers[rawLang]) ? rawServers[rawLang] : [];
    if (!list.length) return;
    const prevList = Array.isArray(cleanServers[normLang]) ? cleanServers[normLang] : [];
    const combined = prevList.concat(list);
    const langHasHd = combined.some(s => isResolvableServer(s) && isHdQualityTag(s && s.quality));
    const filtered = langHasHd
      ? combined.filter(s => !isCamQualityTag(s && s.quality))
      : combined.slice();
    filtered.sort((a, b) => (isCamQualityTag(a && a.quality) ? 1 : 0) - (isCamQualityTag(b && b.quality) ? 1 : 0) || serverSortPriority(a) - serverSortPriority(b));
    cleanServers[normLang] = filtered;
  });

  const order = ['latino', 'castellano', 'english'];
  const langs = [];
  order.forEach(k => { if (Array.isArray(cleanServers[k]) && cleanServers[k].length > 0) langs.push(k); });
  Object.keys(cleanServers).forEach(k => { if (langs.indexOf(k) < 0 && Array.isArray(cleanServers[k]) && cleanServers[k].length > 0) langs.push(k); });

  updated.servers = cleanServers;
  if (langs.length) updated.languages = langs;
  const derivedQuality = deriveQualityFromServers(cleanServers, prevQuality);
  if (derivedQuality) updated.quality = derivedQuality;
  updated.subs = langs.indexOf('english') >= 0;
  const primaryTarget = firstStreamTarget(cleanServers);
  if (primaryTarget) {
    updated.stream = primaryTarget;
    updated.url = primaryTarget;
  }

  if (Array.isArray(cachedMovies)) {
    for (let i = 0; i < cachedMovies.length; i++) {
      if (cachedMovies[i] && cachedMovies[i].key === updated.key) {
        propagateUpdatedFields(cachedMovies[i], updated);
      }
    }
  }
  if (liveFeedCache) {
    ['latestMovies', 'trendingMovies', 'premierMovies'].forEach(listName => {
      const arr = liveFeedCache[listName];
      if (!Array.isArray(arr)) return;
      for (let i = 0; i < arr.length; i++) {
        if (arr[i] && arr[i].key === updated.key) propagateUpdatedFields(arr[i], updated);
      }
    });
  }

  const nextQuality = String(updated.quality || '').toUpperCase();
  const upgradedToHd = (isCamQualityTag(prevQuality) && nextQuality === 'HD') ||
    (prevHadPendingCam && !hasPendingCamUpgrade(updated) && nextQuality === 'HD');
  const gainedLatino = prevLangsKey.split(',').filter(Boolean).indexOf('latino') < 0 &&
    Array.isArray(cleanServers.latino) && cleanServers.latino.some(isResolvableServer);
  if (upgradedToHd || gainedLatino || updated._persistUpgrade) {
    persistCatalogUpgrade(updated);
    if (updated._persistUpgrade) delete updated._persistUpgrade;
  }
  const changed = upgradedToHd || (nextQuality !== prevQuality) || (langs.join(',') !== prevLangsKey) || Object.keys(cleanServers).length > 0;
  return { upgradedToHd, changed };
}

export function autoUpgradeCamFromLiveFeed(liveFeed) {
  const liveByKey = {};
  if (liveFeed) {
    ['latestMovies', 'trendingMovies', 'premierMovies'].forEach(listName => {
      const arr = liveFeed[listName];
      if (!Array.isArray(arr)) return;
      arr.forEach(it => { if (it && it.key && !liveByKey[it.key]) liveByKey[it.key] = it; });
    });
  }
  const now = Date.now();
  const isAnim = m => Array.isArray(m.genres) && (m.genres.indexOf('animacion') >= 0 || m.genres.indexOf('animación') >= 0);
  const candidates = getPoseidonMoviesSync().filter(m =>
    m && m.type === 'movie' && !m.repelisOnly && hasPendingCamUpgrade(m) &&
    (!m._camAutoCheckedAt || now - m._camAutoCheckedAt > 30 * 60 * 1000)
  ).sort((a, b) => {
    const la = liveByKey[a.key] ? 0 : 1;
    const lb = liveByKey[b.key] ? 0 : 1;
    if (la !== lb) return la - lb;
    const aa = isAnim(a) ? 0 : 1;
    const ab = isAnim(b) ? 0 : 1;
    if (aa !== ab) return aa - ab;
    return (b.year || 0) - (a.year || 0);
  }).slice(0, 8);
  if (!candidates.length) return Promise.resolve(0);

  let upgraded = 0;
  let chain = Promise.resolve();
  candidates.forEach(m => {
    chain = chain.then(() => {
      m._camAutoCheckedAt = Date.now();
      const slug = m.slug || (liveByKey[m.key] && liveByKey[m.key].slug) || '';
      if (!slug) return null;
      return probePoseidonHealth(slug, 4500).then(probe => {
        if (!probe || !probe.hasResolvableHd) return null;
        return fetchLiveServers(slug, 5500).then(fresh => {
          if (!fresh || typeof fresh !== 'object') return null;
          const keys = Object.keys(fresh).filter(k => Array.isArray(fresh[k]) && fresh[k].length > 0);
          if (!keys.length) return null;
          const merged = Object.assign({}, m.servers || {});
          keys.forEach(k => {
            const freshList = fresh[k].slice();
            const prevList = Array.isArray(merged[k]) ? merged[k] : [];
            const seen = {};
            freshList.forEach(s => { const sig = serverSignature(s); if (sig) seen[sig] = true; });
            prevList.forEach(s => {
              if (!isResolvableServer(s)) return;
              const sig = serverSignature(s);
              if (sig && !seen[sig]) { seen[sig] = true; freshList.push(s); }
            });
            merged[k] = freshList;
          });
          m.servers = merged;
          if (!m.slug) m.slug = slug;
          const syncRes = syncPoseidonCatalogItem(m);
          if (syncRes.upgradedToHd) upgraded++;
        });
      }).catch(() => null);
    });
  });
  return chain.then(() => upgraded);
}

export function resetLiveUpdatesCache() {
  liveFeedCache = null;
  liveFeedAt = 0;
  liveFeedPending = null;
}

export function loadPoseidonLiveUpdates(force) {
  const now = Date.now();
  if (!force && liveFeedCache && now - liveFeedAt < LIVE_FEED_TTL) {
    return Promise.resolve(liveFeedCache);
  }
  if (!force && liveFeedPending) return liveFeedPending;
  liveFeedPending = Promise.all([
    getText('https://www.poseidonhd2.co/', 7000).then(parsePoseidonHomeMovies).catch(() => ({ latestMovies: [], trendingMovies: [], premierMovies: [], latestSeries: [] })),
    loadPoseidonLatestEpisodes(1).then(r => r.items).catch(() => []),
    loadPoseidonBrowsePage('series/tendencias/semana', 1).then(r => r.items).catch(() => []),
    loadPoseidonBrowsePage('series', 1).then(r => r.items).catch(() => [])
  ]).then(([homeMovies, episodes, trendingSeries, browseSeries]) => {
    const latestMovies = ((homeMovies && homeMovies.latestMovies) || []).slice();
    const trendingMovies = (homeMovies && homeMovies.trendingMovies) || [];
    const premierMovies = (homeMovies && homeMovies.premierMovies) || [];
    const seenSeries = {};
    const latestSeries = [];
    ((homeMovies && homeMovies.latestSeries) || []).concat(browseSeries || []).forEach(s => {
      if (s && s.key && !seenSeries[s.key]) {
        seenSeries[s.key] = true;
        latestSeries.push(s);
      }
    });
    const knownPoseidon = getPoseidonMoviesSync()
      .concat(latestMovies, trendingMovies, premierMovies, latestSeries, trendingSeries || []);
    return loadRepelisLiveFeed(knownPoseidon, 5500).catch(() => ({ latestMovies: [], latestSeries: [] })).then(repFeed => {
      liveFeedPending = null;
      const repMovies = (repFeed && Array.isArray(repFeed.latestMovies)) ? repFeed.latestMovies.slice(0, 10) : [];
      const repSeriesRaw = (repFeed && Array.isArray(repFeed.latestSeries)) ? repFeed.latestSeries : [];
      const repSeries = [];
      repSeriesRaw.forEach(s => {
        if (s && s.key && !seenSeries[s.key] && repSeries.length < 10) {
          seenSeries[s.key] = true;
          repSeries.push(s);
        }
      });
      const interleaveExclusive = (primary, extra, limit) => {
        const out = primary.slice(0, 4);
        const rest = primary.slice(4);
        const max = Math.max(rest.length, extra.length);
        for (let i = 0; i < max && out.length < limit; i++) {
          if (i < extra.length && extra[i] && out.length < limit) out.push(extra[i]);
          if (i < rest.length && rest[i] && out.length < limit) out.push(rest[i]);
        }
        return out;
      };
      // Poner los 4 más recientes reproducibles de Poseidon y luego intercalar exclusivos aprobados de RepelisPlus.
      const orderedLatestMovies = prioritizePlayable(latestMovies);
      const orderedTrendingMovies = prioritizePlayable(trendingMovies);
      const orderedPremierMovies = prioritizePlayable(premierMovies);
      const mergedMovies = interleaveExclusive(orderedLatestMovies, repMovies, 36);
      const mergedSeries = interleaveExclusive(latestSeries, repSeries, 32);
      const repelisExclusives = ((repFeed && repFeed.latestMovies) || []).concat((repFeed && repFeed.latestSeries) || []);

      if (mergedMovies.length || orderedTrendingMovies.length || orderedPremierMovies.length || mergedSeries.length || episodes.length || trendingSeries.length || repelisExclusives.length) {
        liveFeedCache = {
          latestMovies: mergedMovies,
          trendingMovies: orderedTrendingMovies,
          premierMovies: orderedPremierMovies,
          latestSeries: mergedSeries,
          repelisExclusives,
          episodes,
          trendingSeries
        };
        liveFeedAt = Date.now();
      }
      return liveFeedCache || { latestMovies: [], trendingMovies: [], premierMovies: [], latestSeries: [], repelisExclusives: [], episodes: [], trendingSeries: [] };
    });
  }).catch(() => {
    liveFeedPending = null;
    return liveFeedCache || { latestMovies: [], trendingMovies: [], premierMovies: [], latestSeries: [], repelisExclusives: [], episodes: [], trendingSeries: [] };
  });
  return liveFeedPending;
}

export function loadPoseidonSeasons(series) {
  if (!series) return Promise.resolve([]);
  if (series.seasons && series.seasons.length) return Promise.resolve(series.seasons);
  if (series.repelisOnly && series.repelisSlug) {
    return inspectRepelisTitle(series).then(s => (s && Array.isArray(s.seasons)) ? s.seasons : []);
  }

  const slugPromise = series.slug
    ? Promise.resolve(series.slug)
    : findSlugLive(series, 4500).then(found => {
        if (found) return found;
        if (series.key && series.key.indexOf('poseidon:serie:') === 0) {
          const tmdbId = series.key.replace('poseidon:serie:', '');
          return tmdbId + '/' + encodeURIComponent((series.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-'));
        }
        return '';
      });

  return slugPromise.then(rawSlug => {
    const cleanSlug = String(rawSlug || '').replace(/^series\//, '').replace(/^serie\//, '');
    if (!cleanSlug) return [];

    const url = 'https://www.poseidonhd2.co/serie/' + cleanSlug;
    return getText(url, 7000).then(html => {
      const parsed = buildSeasonsFromNextData(html, series, cleanSlug);
      if (!parsed) return [];
      series.slug = 'series/' + cleanSlug;
      series.poster = parsed.poster;
      series.art = parsed.art;
      if (parsed.overview && !series.overview) series.overview = parsed.overview;
      if (parsed.rating && !series.rating) series.rating = parsed.rating;
      series.seasons = parsed.seasons;
      series.seasonsCount = parsed.seasons.length;
      series._seasonsCheckedAt = Date.now();
      return parsed.seasons;
    }).catch(() => []);
  });
}

// Sincroniza en segundo plano nuevas temporadas o episodios sin borrar servidores cacheados.
export function refreshPoseidonSeriesSeasons(series) {
  if (!series) return Promise.resolve({ seasons: [], addedCount: 0 });
  const slugPromise = series.slug ? Promise.resolve(series.slug) : findSlugLive(series, 4500);
  return slugPromise.then(rawSlug => {
    const cleanSlug = String(rawSlug || '').replace(/^series\//, '').replace(/^serie\//, '');
    if (!cleanSlug) return { seasons: series.seasons || [], addedCount: 0 };
    return getText('https://www.poseidonhd2.co/serie/' + cleanSlug, 7000).then(html => {
      const parsed = buildSeasonsFromNextData(html, series, cleanSlug);
      if (!parsed || !parsed.seasons.length) return { seasons: series.seasons || [], addedCount: 0 };
      const existing = Array.isArray(series.seasons) ? series.seasons : [];
      const bySeason = {};
      existing.forEach(sz => { if (sz && sz.number > 0) bySeason[sz.number] = sz; });
      let addedCount = 0;
      const merged = parsed.seasons.map(freshSz => {
        const oldSz = bySeason[freshSz.number];
        if (!oldSz) {
          addedCount += freshSz.episodes.length;
          return freshSz;
        }
        const byEpNum = {};
        (oldSz.episodes || []).forEach(ep => { if (ep) byEpNum[ep.number] = ep; });
        const eps = freshSz.episodes.map(freshEp => {
          const oldEp = byEpNum[freshEp.number];
          if (!oldEp) {
            addedCount++;
            return freshEp;
          }
          return Object.assign({}, freshEp, oldEp, {
            slug: oldEp.slug || freshEp.slug,
            poster: oldEp.poster || freshEp.poster,
            art: oldEp.art || freshEp.art,
            description: oldEp.description || freshEp.description
          });
        });
        return { number: freshSz.number, episodes: eps };
      });
      series.slug = 'series/' + cleanSlug;
      if (parsed.poster && !series.poster) series.poster = parsed.poster;
      if (parsed.art && !series.art) series.art = parsed.art;
      if (parsed.rating && !series.rating) series.rating = parsed.rating;
      series.seasons = merged;
      series.seasonsCount = merged.length;
      series._seasonsCheckedAt = Date.now();
      return { seasons: merged, addedCount };
    });
  }).catch(() => ({ seasons: series.seasons || [], addedCount: 0 }));
}

export const CARTELERA_GENRES = [
  { id: 'all', label: '🎬 Inicio' },
  { id: 'latest', label: '🆕 Últimas' },
  { id: 'trending', label: '🔥 Tendencias' },
  { id: 'estrenos', label: '⭐ Estrenos' },
  { id: 'series', label: '📺 Series' },
  { id: 'accion', label: '💥 Acción' },
  { id: 'terror', label: '👻 Terror' },
  { id: 'scifi', label: '🚀 Ciencia Ficción' },
  { id: 'comedia', label: '😂 Comedia' },
  { id: 'suspenso', label: '🔍 Suspenso' },
  { id: 'familia', label: '👨‍👩‍👧 Familiar' },
  { id: 'drama', label: '🎭 Drama' },
  { id: 'romance', label: '💘 Romance' },
  { id: 'sagas', label: '🕷️ Sagas' },
  { id: 'hd', label: '💎 Solo HD' }
];

function searchText(value) {
  return String(value || '').toLowerCase()
    .replace(/[áàäâ]/g, 'a').replace(/[éèëê]/g, 'e')
    .replace(/[íìïî]/g, 'i').replace(/[óòöô]/g, 'o')
    .replace(/[úùüû]/g, 'u').replace(/ñ/g, 'n');
}

function compactSearchText(value) {
  return searchText(value).replace(/[^a-z0-9]+/g, '');
}

export function matchesSearchQuery(text, query) {
  const rawQ = searchText(query).trim();
  if (!rawQ) return false;
  const normQ = rawQ.replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
  const normT = searchText(text).replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normT) return false;
  if (normQ && normT.indexOf(normQ) >= 0) return true;
  const compQ = compactSearchText(rawQ);
  const compT = compactSearchText(text);
  if (compQ.length >= 2 && compT.indexOf(compQ) >= 0) return true;
  const tokens = normQ ? normQ.split(' ') : [];
  if (tokens.length > 0) {
    let allMatch = true;
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const compTok = compactSearchText(tok);
      if (normT.indexOf(tok) < 0 && (!compTok || compT.indexOf(compTok) < 0)) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) return true;
  }
  return false;
}

// Organiza las películas en filas temáticas por AÑO y por GÉNERO
export function buildPoseidonRows(movies, filterGenre, searchQuery, extraLiveItems, liveFeed) {
  if (state.settings && state.settings.sources && state.settings.sources['poseidon'] === false) {
    return [];
  }
  const list = movies || getPoseidonMoviesSync();
  const rows = [];

  // Búsqueda por texto dentro de la Cartelera
  if (searchQuery && typeof searchQuery === 'string' && searchQuery.trim()) {
    const qRaw = searchQuery.trim();
    const qNorm = searchText(qRaw).replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
    const qComp = compactSearchText(qRaw);
    const localMatches = list.filter(m =>
      matchesSearchQuery(m.name, qRaw) ||
      matchesSearchQuery(m.overview || m.summary, qRaw) ||
      String(m.year || '') === qRaw
    );
    const liveArr = Array.isArray(extraLiveItems) ? extraLiveItems : [];
    const seenKeys = {};
    const merged = [];
    localMatches.concat(liveArr).forEach(m => {
      if (!m || !m.key || seenKeys[m.key]) return;
      seenKeys[m.key] = true;
      merged.push(m);
    });
    function searchScore(m) {
      const mn = searchText(m.name).replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
      const mc = compactSearchText(m.name);
      if (mn === qNorm || (qComp && mc === qComp)) return 0;
      if ((qNorm && mn.indexOf(qNorm) === 0) || (qComp && mc.indexOf(qComp) === 0)) return 1;
      if (matchesSearchQuery(m.name, qRaw)) return 2;
      return 3;
    }
    const ordered = prioritizePlayable(merged).slice().sort((a, b) => {
      const dirA = hasDirectPoseidonServer(a) ? 0 : 1;
      const dirB = hasDirectPoseidonServer(b) ? 0 : 1;
      if (dirA !== dirB) return dirA - dirB;
      return searchScore(a) - searchScore(b);
    });
    if (ordered.length > 0) {
      rows.push({
        id: 'ps:search',
        title: '🔍 Resultados para "' + qRaw + '" (' + ordered.length + ')',
        items: ordered
      });
    }

    const extra2026 = prioritizePlayable(list.filter(m => m.year === 2026 && !seenKeys[m.key])).slice(0, 15);
    if (extra2026.length) {
      rows.push({
        id: 'ps:search_suggestions',
        title: '🔥 Otros Estrenos 2026 recomendados (' + extra2026.length + ')',
        items: extra2026
      });
    }
    return rows;
  }

  const genre = filterGenre || 'all';

  // Si se filtra por un género específico dentro de la Cartelera
  if (genre !== 'all') {
    if (genre === 'latest') {
      const fallbackLatest = prioritizePlayable(list.filter(m => m.type !== 'series')).slice(0, 30);
      const latestMovies = (liveFeed && Array.isArray(liveFeed.latestMovies) && liveFeed.latestMovies.length >= 2)
        ? prioritizePlayable(liveFeed.latestMovies)
        : fallbackLatest;
      if (latestMovies.length) {
        rows.push({ id: 'ps:tab_latest_movies', title: '🆕 Últimas películas subidas', items: latestMovies, browseSection: 'peliculas' });
      }
      if (liveFeed && Array.isArray(liveFeed.repelisExclusives) && liveFeed.repelisExclusives.length >= 2) {
        rows.push({ id: 'ps:repelis_exclusives', title: '✨ Estrenos exclusivos (RepelisPlus)', items: liveFeed.repelisExclusives });
      }
      if (liveFeed && Array.isArray(liveFeed.episodes) && liveFeed.episodes.length >= 2) {
        rows.push({ id: 'ps:tab_latest_eps', title: '🆕 Últimos episodios estrenados', items: liveFeed.episodes, browseSection: 'episodios' });
      }
      if (liveFeed && Array.isArray(liveFeed.latestSeries) && liveFeed.latestSeries.length >= 2) {
        rows.push({ id: 'ps:tab_latest_series', title: '📺 Últimas series agregadas', items: liveFeed.latestSeries, browseSection: 'series' });
      }
      return rows;
    }

    if (genre === 'trending') {
      if (liveFeed && Array.isArray(liveFeed.trendingMovies) && liveFeed.trendingMovies.length >= 2) {
        rows.push({ id: 'ps:tab_trending_movies', title: '🔥 Películas en tendencia hoy', items: prioritizePlayable(liveFeed.trendingMovies), browseSection: 'peliculas/tendencias/semana' });
      }
      if (liveFeed && Array.isArray(liveFeed.trendingSeries) && liveFeed.trendingSeries.length >= 2) {
        rows.push({ id: 'ps:tab_trending_series', title: '📈 Series en tendencia hoy', items: liveFeed.trendingSeries, browseSection: 'series/tendencias/semana' });
      }
      const featured = list.filter(m => typeof m.featuredRank === 'number' && m.featuredRank > 0)
        .sort((a, b) => a.featuredRank - b.featuredRank).slice(0, 20);
      const cartela = featured.length ? featured : list.filter(m => m.type !== 'series').slice(0, 20);
      if (cartela.length) {
        rows.push({ id: 'ps:tab_trending_featured', title: '⭐ Cartelera Estelar', items: cartela });
      }
      return rows;
    }

    if (genre === '2026' || genre === 'estrenos') {
      if (genre === 'estrenos' && liveFeed && Array.isArray(liveFeed.premierMovies) && liveFeed.premierMovies.length >= 2) {
        rows.push({ id: 'ps:tab_estrenos_live', title: '🎬 Estrenos recientes en vivo', items: prioritizePlayable(liveFeed.premierMovies), browseSection: 'peliculas/estrenos' });
      }
      const y2026 = prioritizePlayable(list.filter(m => m.year >= 2026 && m.type !== 'series'));
      const hd2026 = y2026.filter(m => (m.quality || '').toUpperCase() === 'HD' && hasDirectPoseidonServer(m));
      const acc2026 = y2026.filter(m => (m.genres || []).indexOf('accion') >= 0);
      const ter2026 = y2026.filter(m => (m.genres || []).indexOf('terror') >= 0 || (m.genres || []).indexOf('suspenso') >= 0);
      const com2026 = y2026.filter(m => (m.genres || []).indexOf('comedia') >= 0);
      const sci2026 = y2026.filter(m => (m.genres || []).indexOf('scifi') >= 0);

      rows.push({ id: 'ps:y2026_all', title: '🔥 Todos los Estrenos 2026 (' + y2026.length + ')', items: y2026 });
      if (hd2026.length) rows.push({ id: 'ps:y2026_hd', title: '💎 Estrenos 2026 en HD 1080p (' + hd2026.length + ')', items: hd2026 });
      if (acc2026.length) rows.push({ id: 'ps:y2026_acc', title: '💥 Acción 2026 (' + acc2026.length + ')', items: acc2026 });
      if (ter2026.length) rows.push({ id: 'ps:y2026_ter', title: '👻 Terror y Suspenso 2026 (' + ter2026.length + ')', items: ter2026 });
      if (sci2026.length) rows.push({ id: 'ps:y2026_sci', title: '🚀 Ciencia Ficción 2026 (' + sci2026.length + ')', items: sci2026 });
      if (com2026.length) rows.push({ id: 'ps:y2026_com', title: '😂 Comedia 2026 (' + com2026.length + ')', items: com2026 });
      return rows;
    }

    if (genre === 'accion') {
      const items = prioritizePlayable(list.filter(m => ((m.genres || []).indexOf('accion') >= 0 || (m.genres || []).indexOf('aventura') >= 0) && m.type !== 'series'));
      const y26 = items.filter(m => m.year === 2026);
      const hd = items.filter(m => (m.quality || '').toUpperCase() === 'HD' && hasDirectPoseidonServer(m));
      if (y26.length) rows.push({ id: 'ps:acc_26', title: '🔥 Estrenos 2026 de Acción y Aventura (' + y26.length + ')', items: y26 });
      if (hd.length) rows.push({ id: 'ps:acc_hd', title: '💎 Acción en HD 1080p (' + hd.length + ')', items: hd });
      rows.push({ id: 'ps:acc_all', title: '💥 Catálogo Completo de Acción (' + items.length + ')', items: items });
      return rows;
    }

    if (genre === 'terror') {
      const items = prioritizePlayable(list.filter(m => ((m.genres || []).indexOf('terror') >= 0 || (m.genres || []).indexOf('suspenso') >= 0) && m.type !== 'series'));
      const y26 = items.filter(m => m.year === 2026);
      const hd = items.filter(m => (m.quality || '').toUpperCase() === 'HD' && hasDirectPoseidonServer(m));
      if (y26.length) rows.push({ id: 'ps:ter_26', title: '🔥 Estrenos 2026 de Terror y Suspenso (' + y26.length + ')', items: y26 });
      if (hd.length) rows.push({ id: 'ps:ter_hd', title: '💎 Terror en HD 1080p (' + hd.length + ')', items: hd });
      rows.push({ id: 'ps:ter_all', title: '👻 Catálogo Completo de Terror y Suspenso (' + items.length + ')', items: items });
      return rows;
    }

    if (genre === 'scifi') {
      const items = prioritizePlayable(list.filter(m => (m.genres || []).indexOf('scifi') >= 0 && m.type !== 'series'));
      const y26 = items.filter(m => m.year === 2026);
      const hd = items.filter(m => (m.quality || '').toUpperCase() === 'HD' && hasDirectPoseidonServer(m));
      if (y26.length) rows.push({ id: 'ps:sci_26', title: '🔥 Estrenos 2026 de Ciencia Ficción (' + y26.length + ')', items: y26 });
      if (hd.length) rows.push({ id: 'ps:sci_hd', title: '💎 Ciencia Ficción en HD 1080p (' + hd.length + ')', items: hd });
      rows.push({ id: 'ps:sci_all', title: '🚀 Toda la Ciencia Ficción y Futuro (' + items.length + ')', items: items });
      return rows;
    }

    if (genre === 'comedia') {
      const items = prioritizePlayable(list.filter(m => (m.genres || []).indexOf('comedia') >= 0 && m.type !== 'series'));
      const y26 = items.filter(m => m.year === 2026);
      const hd = items.filter(m => (m.quality || '').toUpperCase() === 'HD' && hasDirectPoseidonServer(m));
      if (y26.length) rows.push({ id: 'ps:com_26', title: '🔥 Estrenos 2026 de Comedia (' + y26.length + ')', items: y26 });
      if (hd.length) rows.push({ id: 'ps:com_hd', title: '💎 Comedias en HD 1080p (' + hd.length + ')', items: hd });
      rows.push({ id: 'ps:com_all', title: '😂 Todas las Comedias y Humor (' + items.length + ')', items: items });
      return rows;
    }

    if (genre === 'suspenso') {
      const items = prioritizePlayable(list.filter(m => ((m.genres || []).indexOf('suspenso') >= 0 || (m.genres || []).indexOf('crimen') >= 0) && m.type !== 'series'));
      const y26 = items.filter(m => m.year === 2026);
      const hd = items.filter(m => (m.quality || '').toUpperCase() === 'HD' && hasDirectPoseidonServer(m));
      if (y26.length) rows.push({ id: 'ps:susp_26', title: '🔥 Estrenos 2026 de Suspenso y Misterio (' + y26.length + ')', items: y26 });
      if (hd.length) rows.push({ id: 'ps:susp_hd', title: '💎 Suspenso en HD 1080p (' + hd.length + ')', items: hd });
      rows.push({ id: 'ps:susp_all', title: '🔍 Todo Suspenso y Misterio (' + items.length + ')', items: items });
      return rows;
    }

    if (genre === 'familia') {
      const items = prioritizePlayable(list.filter(m => ((m.genres || []).indexOf('animacion') >= 0 || (m.genres || []).indexOf('familia') >= 0) && m.type !== 'series'));
      const y26 = items.filter(m => m.year === 2026);
      const hd = items.filter(m => (m.quality || '').toUpperCase() === 'HD' && hasDirectPoseidonServer(m));
      if (y26.length) rows.push({ id: 'ps:fam_26', title: '🔥 Estrenos 2026 Animados y Familiares (' + y26.length + ')', items: y26 });
      if (hd.length) rows.push({ id: 'ps:fam_hd', title: '💎 Animación y Familiar en HD (' + hd.length + ')', items: hd });
      rows.push({ id: 'ps:fam_all', title: '👨‍👩‍👧 Todo Animación y Familiar (' + items.length + ')', items: items });
      return rows;
    }

    if (genre === 'drama') {
      const items = prioritizePlayable(list.filter(m => ((m.genres || []).indexOf('drama') >= 0 || (m.genres || []).indexOf('crimen') >= 0) && m.type !== 'series'));
      const y26 = items.filter(m => m.year === 2026);
      const hd = items.filter(m => (m.quality || '').toUpperCase() === 'HD' && hasDirectPoseidonServer(m));
      if (y26.length) rows.push({ id: 'ps:dra_26', title: '🔥 Estrenos 2026 de Drama y Crimen (' + y26.length + ')', items: y26 });
      if (hd.length) rows.push({ id: 'ps:dra_hd', title: '💎 Dramas en HD 1080p (' + hd.length + ')', items: hd });
      rows.push({ id: 'ps:dra_all', title: '🎭 Todo Drama y Crimen (' + items.length + ')', items: items });
      return rows;
    }

    if (genre === 'romance') {
      const items = prioritizePlayable(list.filter(m => (m.genres || []).indexOf('romance') >= 0 && m.type !== 'series'));
      const y26 = items.filter(m => m.year === 2026);
      const hd = items.filter(m => (m.quality || '').toUpperCase() === 'HD' && hasDirectPoseidonServer(m));
      if (y26.length) rows.push({ id: 'ps:rom_26', title: '🔥 Estrenos 2026 de Romance (' + y26.length + ')', items: y26 });
      if (hd.length) rows.push({ id: 'ps:rom_hd', title: '💎 Romance en HD 1080p (' + hd.length + ')', items: hd });
      rows.push({ id: 'ps:rom_all', title: '💘 Todo Romance y Pasión (' + items.length + ')', items: items });
      return rows;
    }

    if (genre === 'series') {
      if (liveFeed && Array.isArray(liveFeed.episodes) && liveFeed.episodes.length >= 2) {
        rows.push({ id: 'ps:latest_eps', title: '🆕 Últimos episodios estrenados (' + liveFeed.episodes.length + ')', items: liveFeed.episodes, browseSection: 'episodios' });
      }
      if (liveFeed && Array.isArray(liveFeed.latestSeries) && liveFeed.latestSeries.length >= 2) {
        rows.push({ id: 'ps:latest_series', title: '🆕 Últimas series agregadas (' + liveFeed.latestSeries.length + ')', items: liveFeed.latestSeries, browseSection: 'series' });
      }
      if (liveFeed && Array.isArray(liveFeed.trendingSeries) && liveFeed.trendingSeries.length >= 2) {
        rows.push({ id: 'ps:trending_series', title: '🔥 Series en tendencia hoy (' + liveFeed.trendingSeries.length + ')', items: liveFeed.trendingSeries, browseSection: 'series/tendencias/semana' });
      }
      const sList = list.filter(m => m.type === 'series');
      rows.push({ id: 'ps:series', title: '📺 Series y Miniseries Completas (' + sList.length + ')', items: sList });
      return rows;
    }

    if (genre === 'sagas') {
      const sagas = prioritizePlayable(list.filter(m => {
        const n = (m.name || '').toLowerCase();
        return n.indexOf('spider') >= 0 || n.indexOf('hombre araña') >= 0 || n.indexOf('avenger') >= 0 ||
               n.indexOf('vengador') >= 0 || n.indexOf('batman') >= 0 || n.indexOf('deadpool') >= 0;
      }));
      rows.push({ id: 'ps:sagas', title: '🕷️ Sagas y Superhéroes (' + sagas.length + ')', items: sagas });
      return rows;
    }

    if (genre === 'hd') {
      const hd = list.filter(m => (m.quality || '').toUpperCase() === 'HD' && m.type !== 'series' && hasDirectPoseidonServer(m));
      const hd26 = hd.filter(m => m.year === 2026);
      if (hd26.length) rows.push({ id: 'ps:hd_26', title: '🔥 Estrenos 2026 en HD 1080p (' + hd26.length + ')', items: hd26 });
      rows.push({ id: 'ps:hd_all', title: '💎 Todas las Películas en HD 1080p (' + hd.length + ')', items: hd });
      return rows;
    }
  }

  // Fila Prioritaria: Continuar Viendo (Películas y Series empezadas)
  const cw = continueWatching().filter(item => item.src === 'poseidon');
  if (cw && cw.length > 0) {
    rows.push({
      id: 'ps:continue',
      title: '▶️ Continuar Viendo (' + cw.length + ')',
      items: cw
    });
  }

  if (liveFeed && Array.isArray(liveFeed.latestMovies) && liveFeed.latestMovies.length >= 3) {
    rows.push({
      id: 'ps:live_latest',
      title: '🆕 Últimas películas subidas',
      items: prioritizePlayable(liveFeed.latestMovies),
      browseSection: 'peliculas'
    });
  }

  if (liveFeed && Array.isArray(liveFeed.repelisExclusives) && liveFeed.repelisExclusives.length >= 2) {
    rows.push({
      id: 'ps:repelis_exclusives',
      title: '✨ Estrenos exclusivos (RepelisPlus)',
      items: liveFeed.repelisExclusives
    });
  }

  if (liveFeed && Array.isArray(liveFeed.trendingMovies) && liveFeed.trendingMovies.length >= 3) {
    rows.push({
      id: 'ps:live_trending',
      title: '🔥 Películas en tendencia hoy',
      items: prioritizePlayable(liveFeed.trendingMovies),
      browseSection: 'peliculas/tendencias/semana'
    });
  }

  if (liveFeed && Array.isArray(liveFeed.premierMovies) && liveFeed.premierMovies.length >= 3) {
    rows.push({
      id: 'ps:live_estrenos',
      title: '🎬 Estrenos recientes',
      items: prioritizePlayable(liveFeed.premierMovies),
      browseSection: 'peliculas/estrenos'
    });
  }

  // Fila 0: Cartelera Estelar (prioriza featuredRank dinámico del catálogo, con respaldo estático)
  const TOP_IDS = [
    1368337, // La Odisea
    1400837, // Madre siniestra
    1263337, // El corazón de la bestia
    1423191, // Resident Evil: Noche cero
    1381071, // Godzilla Minus Zero
    1567605, // Ebenezer: Los fantasmas de Navidad
    1616687, // Serangan Balik
    969681,  // Spider-Man: Un nuevo día
    1483525, // Un amor posible
    1050981, // Ser Heumann
    1375441, // Primetime
    656908,  // Ramayana: Rise of a Legend
    1153576, // Street Fighter
    891621,  // Caballo salvaje nueve
    1294189, // The Mongoose
    791523,  // Wildwood: El bosque salvaje
    1400940, // Clayface
    1339713, // Obsesión
    1616419, // Un buen abogado
    1283515  // Verity: La sombra de un engaño
  ];
  const dynamicFeatured = list
    .filter(m => typeof m.featuredRank === 'number' && m.featuredRank > 0 && hasDirectPoseidonServer(m))
    .sort((a, b) => a.featuredRank - b.featuredRank)
    .slice(0, 20);
  const tendencias = dynamicFeatured.length >= 3 ? dynamicFeatured : [];
  if (!tendencias.length) {
    TOP_IDS.forEach(id => {
      const item = list.find(m => m.key === 'poseidon:' + id);
      if (item && hasDirectPoseidonServer(item) && tendencias.indexOf(item) < 0) {
        tendencias.push(item);
      }
    });
  }
  if (tendencias.length >= 3) {
    rows.push({
      id: 'ps:tendencias',
      title: '🔥 Cartelera Estelar (' + tendencias.length + ')',
      items: tendencias
    });
  }

  if (liveFeed && Array.isArray(liveFeed.episodes) && liveFeed.episodes.length >= 3) {
    rows.push({
      id: 'ps:latest_eps',
      title: '🆕 Últimos episodios estrenados (' + liveFeed.episodes.length + ')',
      items: liveFeed.episodes,
      browseSection: 'episodios'
    });
  }

  if (liveFeed && Array.isArray(liveFeed.trendingSeries) && liveFeed.trendingSeries.length >= 3) {
    rows.push({
      id: 'ps:trending_series',
      title: '🔥 Series en tendencia hoy (' + liveFeed.trendingSeries.length + ')',
      items: liveFeed.trendingSeries,
      browseSection: 'series/tendencias/semana'
    });
  }

  // Fila 1: Todos los estrenos de cine
  const moviesOnly = prioritizePlayable(list.filter(m => m.type !== 'series'));
  rows.push({
    id: 'ps:estrenos',
    title: '🔱 Todos los Estrenos de Cine (' + (moviesOnly.length || list.length) + ')',
    items: moviesOnly.length ? moviesOnly : prioritizePlayable(list)
  });

  // Fila 2+: Estrenos del año próximo (si existen) y 2026
  const y2027 = prioritizePlayable(list.filter(m => m.year >= 2027 && m.type !== 'series'));
  if (y2027.length >= 2) {
    rows.push({
      id: 'ps:y2027',
      title: '🆕 Estrenos 2027 (' + y2027.length + ')',
      items: y2027
    });
  }
  const y2026 = prioritizePlayable(list.filter(m => m.year === 2026 && m.type !== 'series'));
  if (y2026.length >= 2) {
    rows.push({
      id: 'ps:y2026',
      title: '📅 Estrenos 2026 (' + y2026.length + ')',
      items: y2026
    });
  }

  // Fila 3: Series Poseidon (Temporadas y Episodios completos)
  const seriesList = list.filter(m => m.type === 'series');
  if (seriesList.length >= 1) {
    rows.push({
      id: 'ps:series',
      title: '📺 Series de la Cartelera (' + seriesList.length + ')',
      items: seriesList
    });
  }

  // Fila 4: Sagas y Superhéroes (Spider-Man, Avengers, Batman, Deadpool)
  const sagas = prioritizePlayable(list.filter(m => {
    const n = (m.name || '').toLowerCase();
    return n.indexOf('spider') >= 0 || n.indexOf('hombre araña') >= 0 || n.indexOf('avenger') >= 0 ||
           n.indexOf('vengador') >= 0 || n.indexOf('batman') >= 0 || n.indexOf('deadpool') >= 0;
  }));
  if (sagas.length >= 2) {
    rows.push({
      id: 'ps:sagas',
      title: '🕷️ Sagas y Superhéroes (' + sagas.length + ')',
      items: sagas
    });
  }

  // Fila 5: Lo Mejor de 2025
  const y2025 = prioritizePlayable(list.filter(m => m.year === 2025 && m.type !== 'series'));
  if (y2025.length >= 2) {
    rows.push({
      id: 'ps:y2025',
      title: '📅 Lo Mejor de 2025',
      items: y2025
    });
  }

  // Fila 6: Estrenos 2024
  const y2024 = prioritizePlayable(list.filter(m => m.year === 2024 && m.type !== 'series'));
  if (y2024.length >= 2) {
    rows.push({
      id: 'ps:y2024',
      title: '🎬 Estrenos 2024',
      items: y2024
    });
  }

  // Fila 7: Disponibles en HD 1080p
  const hd = list.filter(m => (m.quality || '').toUpperCase() === 'HD' && m.type !== 'series' && hasDirectPoseidonServer(m));
  if (hd.length >= 2) {
    rows.push({
      id: 'ps:hd',
      title: '💎 Disponibles en HD 1080p',
      items: hd
    });
  }

  // Fila 8: Directo del Cine (CAM)
  const cam = prioritizePlayable(list.filter(m => (m.quality || '').toUpperCase() === 'CAM' && m.type !== 'series'));
  if (cam.length >= 2) {
    rows.push({
      id: 'ps:cam',
      title: '🎟️ Directo del Cine (CAM)',
      items: cam
    });
  }

  // Fila 9: Acción y Aventura
  const accion = prioritizePlayable(list.filter(m => ((m.genres || []).indexOf('accion') >= 0 || (m.genres || []).indexOf('aventura') >= 0) && m.type !== 'series'));
  if (accion.length >= 2) {
    rows.push({
      id: 'ps:accion',
      title: '💥 Acción y Aventura',
      items: accion
    });
  }

  // Fila 10: Terror y Suspenso
  const terror = prioritizePlayable(list.filter(m => ((m.genres || []).indexOf('terror') >= 0 || (m.genres || []).indexOf('suspenso') >= 0) && m.type !== 'series'));
  if (terror.length >= 2) {
    rows.push({
      id: 'ps:terror',
      title: '👻 Terror y Suspenso',
      items: terror
    });
  }

  // Fila 11: Ciencia Ficción y Fantasía
  const scifi = prioritizePlayable(list.filter(m => (m.genres || []).indexOf('scifi') >= 0 && m.type !== 'series'));
  if (scifi.length >= 2) {
    rows.push({
      id: 'ps:scifi',
      title: '🚀 Ciencia Ficción y Fantasía',
      items: scifi
    });
  }

  // Fila 12: Comedia y Humor
  const comedia = prioritizePlayable(list.filter(m => (m.genres || []).indexOf('comedia') >= 0 && m.type !== 'series'));
  if (comedia.length >= 2) {
    rows.push({
      id: 'ps:comedia',
      title: '😂 Comedia y Humor',
      items: comedia
    });
  }

  // Fila 13: Animación y Familiar
  const familia = prioritizePlayable(list.filter(m => ((m.genres || []).indexOf('animacion') >= 0 || (m.genres || []).indexOf('familia') >= 0) && m.type !== 'series'));
  if (familia.length >= 2) {
    rows.push({
      id: 'ps:familia',
      title: '👨‍👩‍👧 Animación y Familiar',
      items: familia
    });
  }

  // Fila 14: Drama y Crimen
  const drama = prioritizePlayable(list.filter(m => ((m.genres || []).indexOf('drama') >= 0 || (m.genres || []).indexOf('crimen') >= 0) && m.type !== 'series'));
  if (drama.length >= 2) {
    rows.push({
      id: 'ps:drama',
      title: '🎭 Drama y Crimen',
      items: drama
    });
  }

  return rows;
}
