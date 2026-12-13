import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { INITIAL_POSEIDON_MOVIES, buildPoseidonRows, formatPoseidonMovie, hasPoseidonSource, hasDirectPoseidonServer, loadPoseidonBrowsePage, loadPoseidonLatestEpisodes, refreshPoseidonSeriesSeasons, parsePoseidonHomeMovies, syncPoseidonCatalogItem, matchesSearchQuery } from '../src/poseidon.js';
import { resolveDood, resolvePoseidon, resolvePoseidonUrls, resolveVidara, resolveVidHide, resolveStreamWish, refreshPoseidonUrls, unpackDeanEdwards, fetchLiveServers, probePoseidonLanguages, probePoseidonHealth, isVidHideHost, extractVidHideCode, findSlugLive, isResolvableServer, deriveQualityFromServers, resetResolverHealth, reportStreamStall } from '../src/resolvers.js';
import { inspectMediaStatus, healPoseidonItem } from '../src/engine.js';
import { itemTags } from '../src/ui/format.js';
import { attemptsFor } from '../src/player-attempts.js';
import { normalizeGenres, parseStreamTarget, needsCatalogRefresh, mergeCatalogEntry } from '../scripts/upgrade-poseidon-catalog.mjs';
import { buildMovieRows } from '../src/vod.js';
import { state } from '../src/store.js';

test('Poseidon: catálogo inicial contiene estrenos válidos y metadatos correctos', () => {
  assert.ok(INITIAL_POSEIDON_MOVIES.length >= 8, 'Debe tener al menos 8 estrenos iniciales');
  INITIAL_POSEIDON_MOVIES.forEach(m => {
    assert.ok(m.key.startsWith('poseidon:'), `Key inválida: ${m.key}`);
    assert.equal(m.type, 'movie');
    assert.equal(m.src, 'poseidon');
    assert.ok(m.name && m.name.length > 2, `Nombre inválido en ${m.key}`);
    assert.ok(m.poster && m.poster.startsWith('https://'), `Poster inválido en ${m.key}`);
    assert.ok(m.art && m.art.startsWith('https://'), `Art inválido en ${m.key}`);
    assert.ok(Array.isArray(m.regions), `Regions debe ser un arreglo en ${m.key}`);
    assert.equal(typeof m.subs, 'boolean', `Subs debe ser booleano en ${m.key}`);
    assert.ok(m.year >= 1900 && m.year <= 2030, `Año inválido en ${m.key}`);
    assert.ok(Array.isArray(m.genres) && m.genres.length > 0, `Géneros vacíos en ${m.key}`);
    assert.ok(
      m.stream.startsWith('vidara:') || m.stream.startsWith('vidhide:') || m.stream.startsWith('streamwish:') || m.stream.startsWith('dood:') || m.stream.startsWith('http'),
      `Stream inválido en ${m.key}: ${m.stream}`
    );
  });
});

test('Poseidon: buildMovieRows integra películas de Poseidon sin lanzar excepciones por regions', () => {
  assert.doesNotThrow(() => {
    const rows = buildMovieRows(INITIAL_POSEIDON_MOVIES);
    assert.ok(Array.isArray(rows));
  }, 'buildMovieRows no debe fallar al recibir películas de Poseidon');
});

test('Poseidon: formatPoseidonMovie asigna valores por defecto seguros ante objetos incompletos', () => {
  const incomplete = { key: 'poseidon:test', name: 'Test Movie' };
  const formatted = formatPoseidonMovie(incomplete);
  assert.equal(formatted.type, 'movie');
  assert.equal(formatted.src, 'poseidon');
  assert.equal(formatted.lang, 'es');
  assert.ok(Array.isArray(formatted.regions));
  assert.ok(Array.isArray(formatted.genres));
  assert.equal(formatted.subs, false);
});

test('Cartelera: exploración pagina sin cargar temporadas ni inventar calidad', async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async url => {
    requested.push(url);
    const series = url.includes('/series/');
    const item = {
      TMDbId: series ? '42' : '17',
      titles: { name: series ? 'Serie animada' : 'Película animada' },
      url: { slug: series ? 'series/42/serie-animada' : 'movies/17/pelicula-animada' },
      images: { poster: 'https://image.tmdb.org/t/p/original/poster.jpg' },
      rate: { average: 8.34 },
      runtime: 112,
      genres: [{ name: 'Animación' }],
      seasons: [{ number: 1, episodes: [{ number: 1 }] }]
    };
    const html = '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify({ props: { pageProps: { pages: 3, movies: [item] } } }) + '</script>';
    return { ok: true, text: async () => html };
  };
  try {
    const movies = await loadPoseidonBrowsePage('genero/animacion', 2);
    const shows = await loadPoseidonBrowsePage('series/tendencias/semana', 1);
    const trendingMovies = await loadPoseidonBrowsePage('peliculas/tendencias/semana', 1);
    assert.equal(requested[0], 'https://www.poseidonhd2.co/genero/animacion/page/2');
    assert.equal(movies.totalPages, 3);
    assert.equal(movies.items[0].type, 'movie');
    assert.equal(shows.items[0].type, 'series');
    assert.equal(shows.items[0].poster, 'https://image.tmdb.org/t/p/w342/poster.jpg');
    assert.equal(shows.items[0].quality, undefined);
    assert.equal(shows.items[0].seasons, undefined);
    assert.equal(movies.items[0].rating, 8.3);
    assert.equal(movies.items[0].runtime, 6720, 'La duración remota en minutos se convierte a segundos');
    assert.equal(trendingMovies.items[0].type, 'movie');
    await assert.rejects(loadPoseidonBrowsePage('../admin', 1));
    await assert.rejects(loadPoseidonBrowsePage('series', -1));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Poseidon: buildPoseidonRows agrupa por estrenos y géneros sin romper', () => {
  const rows = buildPoseidonRows(INITIAL_POSEIDON_MOVIES);
  assert.ok(rows.length >= 3, 'Debe generar al menos 3 filas temáticas');
  assert.equal(rows[0].id, 'ps:tendencias');
  assert.ok(rows.some(r => r.id === 'ps:estrenos'), 'Debe incluir fila de todos los estrenos');

  // Filas deben tener IDs únicos
  const ids = new Set(rows.map(r => r.id));
  assert.equal(ids.size, rows.length, 'Los IDs de filas deben ser únicos');
});

test('Poseidon: interruptor en Ajustes desactiva las filas si está en false', () => {
  state.settings.sources.poseidon = false;
  const rowsDisabled = buildPoseidonRows(INITIAL_POSEIDON_MOVIES);
  assert.equal(rowsDisabled.length, 0, 'No debe devolver filas si está desactivado');

  state.settings.sources.poseidon = true;
  const rowsEnabled = buildPoseidonRows(INITIAL_POSEIDON_MOVIES);
  assert.ok(rowsEnabled.length > 0, 'Debe devolver filas cuando está activado');
});

test('Poseidon: resolveDood genera URL con 10 dígitos aleatorios y timestamp', async () => {
  const cdnBase = 'https://dp602xo.cloudatacdn.com/u5kj7aot/cjqqf1vjsv~?token=234sb3ryt10m';
  const resolved = await resolveDood(cdnBase);

  assert.ok(resolved.startsWith('https://dp602xo.cloudatacdn.com/u5kj7aot/cjqqf1vjsv~'));
  assert.ok(resolved.includes('token=234sb3ryt10m'));
  assert.ok(resolved.includes('&expiry='));

  // Verificar que los 10 dígitos se hayan intercalado
  const regex = /cjqqf1vjsv~(\d{10})\?token=/;
  assert.ok(regex.test(resolved), 'Debe contener exactamente 10 dígitos antes del query token');
});

test('Poseidon: resolvePoseidon enruta URLs directas HTTP de inmediato', async () => {
  const direct = 'https://cdn.example.com/hls/master.m3u8';
  const res = await resolvePoseidon({ stream: direct });
  assert.equal(res, direct);
});

test('Poseidon: resolvePoseidon soporta multi-idioma y cascada de servidores', async () => {
  const movieMulti = {
    key: 'poseidon:test_multi',
    servers: {
      latino: [
        { type: 'invalido', url: '' }, // Debe fallar y pasar al siguiente
        { type: 'direct', url: 'https://cdn.example.com/latino.mp4' }
      ],
      castellano: [
        { type: 'direct', url: 'https://cdn.example.com/castellano.mp4' }
      ],
      english: [
        { type: 'direct', url: 'https://cdn.example.com/english.mp4' }
      ]
    }
  };

  const resLatino = await resolvePoseidon(movieMulti, 'latino');
  assert.equal(resLatino, 'https://cdn.example.com/latino.mp4');

  const resCastellano = await resolvePoseidon(movieMulti, 'castellano');
  assert.equal(resCastellano, 'https://cdn.example.com/castellano.mp4');

  const resEnglish = await resolvePoseidon(movieMulti, 'english');
  assert.equal(resEnglish, 'https://cdn.example.com/english.mp4');
});

test('Poseidon: buildPoseidonRows crea filas dedicadas para 2026, Series y Sagas', () => {
  const sampleData = [
    { key: 'poseidon:1', name: 'El sorprendente Hombre Araña', year: 2026, quality: 'HD', type: 'movie', genres: ['accion'] },
    { key: 'poseidon:2', name: 'Spider-Man Sin Camino a Casa', year: 2021, quality: 'HD', type: 'movie', genres: ['accion'] },
    { key: 'poseidon:3', name: 'Estreno Futurista', year: 2026, quality: 'CAM', type: 'movie', genres: ['scifi'] },
    { key: 'poseidon:4', name: 'VisionQuest', year: 2026, quality: 'HD', type: 'series', genres: ['series'], seasons: [] }
  ];

  const rows = buildPoseidonRows(sampleData);
  const rowIds = rows.map(r => r.id);

  assert.ok(rowIds.includes('ps:estrenos'), 'Debe incluir fila de todos los estrenos');
  assert.ok(rowIds.includes('ps:y2026'), 'Debe incluir fila de 2026');
  assert.ok(rowIds.includes('ps:series'), 'Debe incluir fila de series');
  assert.ok(rowIds.includes('ps:sagas'), 'Debe incluir fila de sagas y superhéroes');
});

test('Poseidon: unpackDeanEdwards desempaqueta correctamente scripts empaquetados', () => {
  const packed = "eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+e(c)+'\\\\b','g'),k[c]);return p;}('1 0=\"2\";',3,3,'stream|var|https'.split('|'),0,{}))";
  const unpacked = unpackDeanEdwards(packed);
  assert.equal(unpacked, 'var stream="https";');
  assert.equal(unpackDeanEdwards("}('x',1,1,'x'.split('|')"), null, 'Una base inválida no debe colgar la TV');
});

test('Cartelera: el respaldo de reproducción conserva primero el mismo idioma', async () => {
  const urls = await resolvePoseidonUrls({ servers: {
    latino: ['https://cdn.example/latino-1.mp4', 'https://cdn.example/latino-2.mp4'],
    english: ['https://cdn.example/english.mp4']
  } }, 'latino');
  assert.deepEqual(urls, ['https://cdn.example/latino-1.mp4', 'https://cdn.example/latino-2.mp4']);
  const soloLatino = await resolvePoseidonUrls({ servers: {
    latino: ['https://cdn.example/latino.mp4'],
    english: ['https://cdn.example/english.mp4']
  } }, 'latino');
  assert.deepEqual(soloLatino, ['https://cdn.example/latino.mp4'], 'No debe cambiar a inglés al fallar el video latino');
});

test('Cartelera: filtrado por género y búsqueda de texto dentro del módulo', () => {
  const sampleData = [
    { key: 'poseidon:1', name: 'El sorprendente Hombre Araña', year: 2026, quality: 'HD', type: 'movie', genres: ['accion'] },
    { key: 'poseidon:2', name: 'Spider-Man Sin Camino a Casa', year: 2021, quality: 'HD', type: 'movie', genres: ['accion'] },
    { key: 'poseidon:3', name: 'Estreno Futurista', year: 2026, quality: 'CAM', type: 'movie', genres: ['scifi'] },
    { key: 'poseidon:4', name: 'Terror en la Noche', year: 2026, quality: 'HD', type: 'movie', genres: ['terror'] }
  ];

  // Filtro por acción
  const rowsAccion = buildPoseidonRows(sampleData, 'accion');
  assert.ok(rowsAccion.length > 0, 'Debe devolver filas para acción');
  assert.ok(rowsAccion.some(r => r.id === 'ps:acc_all'), 'Debe incluir fila completa de acción');

  // Filtro por año 2026
  const rows2026 = buildPoseidonRows(sampleData, '2026');
  assert.ok(rows2026.some(r => r.id === 'ps:y2026_all'), 'Debe incluir fila completa de 2026');

  // Búsqueda dentro del módulo
  const rowsSearch = buildPoseidonRows(sampleData, 'all', 'Futurista');
  assert.equal(rowsSearch[0].id, 'ps:search');
  assert.equal(rowsSearch[0].items.length, 1);
  assert.equal(rowsSearch[0].items[0].name, 'Estreno Futurista');
});

test('Cartelera: una película hallada en vivo se puede abrir y buscar sin acentos', () => {
  const live = { key: 'poseidon:live', name: 'La última odisea', type: 'movie', slug: 'movies/7/la-ultima-odisea', servers: {} };
  assert.equal(hasPoseidonSource(live), true);
  assert.equal(hasPoseidonSource({ key: 'poseidon:empty', servers: {} }), false);
  assert.deepEqual(buildPoseidonRows([live], 'all', 'ultima')[0].items, [live]);
});

test('Cartelera: recuperación en vivo acepta películas y episodios y conserva los cinco lockers', async () => {
  const oldFetch = globalThis.fetch;
  const requested = [];
  const types = ['voesx', 'doodstream', 'streamwish', 'vidhide', 'vidara'];
  const embeds = ['https://voe.sx/e/abc', 'https://doodstream.com/e/abc', 'https://streamwish.to/e/abc', 'https://vidhidepro.com/v/abc', 'https://vidara.to/e/abc'];
  const videos = { latino: [{ cyberlocker: 'desconocido', result: 'https://invalid.example/player.php?h=x' }].concat(
    types.map((cyberlocker, i) => ({ cyberlocker, result: 'https://player.poseidonhd2.co/player.php?h=x' + i, quality: 'HD' }))
  ) };
  globalThis.fetch = async url => {
    requested.push(String(url));
    if (String(url).indexOf('player.php') >= 0) {
      const i = Number(String(url).split('h=x')[1]);
      return { ok: true, text: async () => 'var url = "' + embeds[i] + '";' };
    }
    const pageProps = String(url).indexOf('/episodio/') >= 0 ? { thisEpisode: { videos } } : { thisMovie: { videos } };
    return { ok: true, text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({ props: { pageProps } }) + '</script>' };
  };
  try {
    const movie = await fetchLiveServers('/pelicula/7/prueba');
    const episode = await fetchLiveServers('series/7/prueba/seasons/1/episodes/2');
    assert.equal(movie.latino.length, 5);
    assert.equal(episode.latino.length, 5);
    assert.ok(movie.latino.some(s => s.type === 'vidara'));
    assert.ok(requested.includes('https://www.poseidonhd2.co/pelicula/7/prueba'));
    assert.ok(requested.includes('https://www.poseidonhd2.co/serie/7/prueba/temporada/1/episodio/2'));
    assert.ok(!requested.some(url => url.indexOf('invalid.example') >= 0));
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Cartelera: un VidHide vencido se reemplaza por un HLS latino obtenido en vivo', async () => {
  const oldFetch = globalThis.fetch;
  const requested = [];
  const playerUrl = 'https://player.poseidonhd2.co/player.php?h=fresh';
  const freshUrl = 'https://cdn.example/fresh.m3u8';
  const packed = "eval(function(p,a,c,k,e,d){return p;}('\"0\":\"1\";',3,2,'hls2|" + freshUrl + "'.split('|')))";
  globalThis.fetch = async url => {
    requested.push(String(url));
    if (String(url).indexOf('/v/dead') >= 0) return { ok: true, text: async () => 'File is no longer available' };
    if (String(url).indexOf('/v/fresh') >= 0) return { ok: true, text: async () => packed };
    if (String(url) === playerUrl) return { ok: true, text: async () => 'var url = "https://vidhidepro.com/v/fresh";' };
    const pageProps = { thisMovie: { videos: { latino: [{ cyberlocker: 'vidhide', result: playerUrl, quality: 'HD' }] } } };
    return { ok: true, text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({ props: { pageProps } }) + '</script>' };
  };
  try {
    const movie = { slug: 'movies/7/prueba', servers: { latino: [{ type: 'vidhide', code: 'dead' }] } };
    assert.deepEqual(await resolvePoseidonUrls(movie, 'latino'), [freshUrl]);
    assert.equal(movie.servers.latino[0].code, 'fresh');
    assert.equal(requested.filter(url => url.indexOf('/pelicula/7/prueba') >= 0).length, 1);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Cartelera: un fallo durante la reproducción renueva el HLS aunque el código VidHide no cambie', async () => {
  const oldFetch = globalThis.fetch;
  const code = 'samecode123';
  const playerUrl = 'https://player.poseidonhd2.co/player.php?h=renew';
  let stream = 'https://cdn.example/expired.m3u8';
  globalThis.fetch = async url => {
    if (String(url).indexOf('/v/' + code) >= 0) {
      const packed = "eval(function(p,a,c,k,e,d){return p;}('\"0\":\"1\";',3,2,'hls2|" + stream + "'.split('|')))";
      return { ok: true, text: async () => packed };
    }
    if (String(url) === playerUrl) return { ok: true, text: async () => 'var url = "https://vidhidepro.com/v/' + code + '";' };
    const pageProps = { thisMovie: { videos: { latino: [{ cyberlocker: 'vidhide', result: playerUrl, quality: 'HD' }] } } };
    return { ok: true, text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({ props: { pageProps } }) + '</script>' };
  };
  try {
    assert.equal(await resolveVidHide(code), stream);
    stream = 'https://cdn.example/renewed.m3u8';
    const item = { slug: 'movies/7/prueba', servers: { latino: [{ type: 'vidhide', code }] } };
    assert.deepEqual(await refreshPoseidonUrls(item, 'latino'), [stream]);
    assert.equal(item.servers.latino[0].code, code);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Cartelera: una actualización de enlaces se aplica aunque no cambie el número de títulos', async () => {
  const oldFetch = globalThis.fetch;
  const catalog = [{ key: 'poseidon:1', name: 'Uno', type: 'movie' }, { key: 'poseidon:2', name: 'Dos', type: 'movie' }];
  let remote = JSON.stringify(catalog);
  globalThis.fetch = async url => ({ ok: true, text: async () => String(url).indexOf('poseidon.json') === 2 ? JSON.stringify(catalog, null, 2) : remote });
  try {
    const mod = await import('../src/poseidon.js?catalog-refresh-regression');
    await mod.loadPoseidonCatalog();
    let updates = 0;
    await mod.refreshPoseidonRemote(() => { updates++; });
    assert.equal(updates, 0, 'La misma información con otro formato no debe repintar la TV');
    remote = JSON.stringify([{ key: 'poseidon:1', name: 'Uno actualizado', type: 'movie' }, catalog[1]]);
    await mod.refreshPoseidonRemote(() => { updates++; });
    assert.equal(updates, 1);
    assert.equal(mod.getPoseidonMoviesSync()[0].name, 'Uno actualizado');
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Cartelera: el catálogo conserva las cinco series de Dexter y La Odisea latina', () => {
  const catalog = JSON.parse(readFileSync(new URL('../public/poseidon.json', import.meta.url), 'utf8'));
  const expected = new Map([
    ['Dexter', [8, 96]], ['Dexter: New Blood', [1, 10]],
    ['Dexter: Pecado Original', [1, 10]], ['Dexter: Resurrección', [2, 13]],
    ['El laboratorio de Dexter', [2, 93]]
  ]);
  for (const [name, [seasonCount, episodeCount]] of expected) {
    const series = catalog.find(item => item.name === name && item.type === 'series');
    assert.ok(series, name + ' debe estar en el catálogo');
    assert.equal(series.seasons.length, seasonCount, name + ': temporadas');
    assert.equal(series.seasons.reduce((n, s) => n + s.episodes.length, 0), episodeCount, name + ': episodios');
  }
  const odyssey = catalog.find(item => item.key === 'poseidon:1368337');
  assert.equal(odyssey.servers.latino[0].code, 'rqkzgx2yzq23');
});

test('Resolvers: espejos VidHide (filelions/dhtpre) tienen prioridad 0 y recuperan slug faltante por TMDbId', async () => {
  assert.equal(isVidHideHost('https://filelions.to/v/fz9d2ysr8bma'), true);
  assert.equal(isVidHideHost('https://dhtpre.com/e/xyz987'), true);
  assert.equal(extractVidHideCode('https://filelions.to/v/fz9d2ysr8bma'), 'fz9d2ysr8bma');
  assert.equal(extractVidHideCode('https://dhtpre.com/e/xyz987'), 'xyz987');

  const oldFetch = globalThis.fetch;
  const freshUrl = 'https://cdn.example/monarch-latino.m3u8';
  const packed = "eval(function(p,a,c,k,e,d){return p;}('\"0\":\"1\";',3,2,'hls2|" + freshUrl + "'.split('|')))";
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('/search?q=')) {
      return {
        ok: true,
        text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
          props: { pageProps: { movies: [{ TMDbId: '999001', titles: { name: 'Película Sin Slug' }, url: { slug: 'movies/999001/pelicula-sin-slug' } }] } }
        }) + '</script>'
      };
    }
    if (u.includes('/pelicula/999001/pelicula-sin-slug')) {
      return {
        ok: true,
        text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
          props: { pageProps: { thisMovie: { videos: {
            latino: [
              { cyberlocker: 'vidara', result: 'https://player.poseidonhd2.co/player.php?h=va1', quality: 'HD' },
              { cyberlocker: 'vidhide', result: 'https://player.poseidonhd2.co/player.php?h=vh1', quality: 'HD' }
            ]
          } } } }
        }) + '</script>'
      };
    }
    if (u.endsWith('h=va1')) return { ok: true, text: async () => 'var url = "https://vidara.to/e/abcVA";' };
    if (u.endsWith('h=vh1')) return { ok: true, text: async () => 'var url = "https://filelions.to/v/fz9d2ysr8bma";' };
    if (u.includes('/v/fz9d2ysr8bma')) return { ok: true, text: async () => packed };
    throw new Error('Unexpected URL: ' + u);
  };
  try {
    const movie = {
      key: 'poseidon:999001',
      name: 'Película Sin Slug',
      type: 'movie',
      servers: { latino: [{ type: 'dood', url: 'https://doodstream.com/e/protected' }] }
    };
    assert.equal(await findSlugLive({ key: 'poseidon:999001', name: 'Película Sin Slug', type: 'movie' }), 'movies/999001/pelicula-sin-slug');
    const urls = await resolvePoseidonUrls(movie, 'latino');
    assert.deepEqual(urls, [freshUrl]);
    assert.equal(movie.slug, 'movies/999001/pelicula-sin-slug');
    assert.equal(movie.servers.latino[0].code, 'fz9d2ysr8bma');
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Poseidon: formatPoseidonMovie optimiza pósteres TMDB y buildPoseidonRows respeta featuredRank', () => {
  const formatted = formatPoseidonMovie({
    key: 'poseidon:77',
    name: 'Test Poster',
    poster: 'https://image.tmdb.org/t/p/original/abc123.jpg',
    art: 'https://image.tmdb.org/t/p/original/back123.jpg'
  });
  assert.equal(formatted.poster, 'https://image.tmdb.org/t/p/w342/abc123.jpg');
  assert.equal(formatted.img, 'https://image.tmdb.org/t/p/w342/abc123.jpg');
  assert.equal(formatted.art, 'https://image.tmdb.org/t/p/w780/back123.jpg');

  const catalog = [
    { key: 'poseidon:10', name: 'Tercera', year: 2026, quality: 'HD', type: 'movie', genres: ['accion'], featuredRank: 3 },
    { key: 'poseidon:11', name: 'Primera', year: 2026, quality: 'HD', type: 'movie', genres: ['drama'], featuredRank: 1 },
    { key: 'poseidon:12', name: 'Segunda', year: 2026, quality: 'HD', type: 'movie', genres: ['comedia'], featuredRank: 2 },
    { key: 'poseidon:13', name: 'Normal', year: 2026, quality: 'HD', type: 'movie', genres: ['terror'] }
  ];
  const rows = buildPoseidonRows(catalog);
  assert.equal(rows[0].id, 'ps:tendencias');
  assert.deepEqual(rows[0].items.map(x => x.name), ['Primera', 'Segunda', 'Tercera']);
});

test('Player: attemptsFor prioriza hls.js para Vidara/s1q2105 y Poseidon en TV, y nativo para IPTV normal', () => {
  const vidaraAttempts = attemptsFor(['https://s8-s251300.s1q2105.com/hls/abc/master.m3u8?token=xyz'], { isTV: true });
  assert.equal(vidaraAttempts[0].engine, 'hls');
  assert.equal(vidaraAttempts[1].engine, 'native');

  const poseidonHls = attemptsFor(['https://cdn.acek-cdn.com/hls2/01/master.m3u8'], { isTV: true, preferHls: true });
  assert.equal(poseidonHls[0].engine, 'hls');

  const iptvLive = attemptsFor(['https://tv.example.com/live/canal5.m3u8'], { isTV: true });
  assert.equal(iptvLive[0].engine, 'native');
  assert.equal(iptvLive[1].engine, 'hls');

  const mp4 = attemptsFor(['https://archive.org/download/demo/movie.mp4'], { isTV: true, preferHls: true });
  assert.deepEqual(mp4, [{ url: 'https://archive.org/download/demo/movie.mp4', engine: 'native' }]);
});

test('Upgrade script: géneros reales, espejos filelions, needsCatalogRefresh y fusión sin degradación', () => {
  assert.deepEqual(normalizeGenres([{ name: 'Animación' }, { name: 'Comedia' }]), ['animacion', 'comedia']);
  assert.equal(parseStreamTarget('https://filelions.to/v/fz9d2ysr8bma', 'HD').type, 'vidhide');
  assert.equal(parseStreamTarget('https://filelions.to/v/fz9d2ysr8bma', 'HD').code, 'fz9d2ysr8bma');

  assert.equal(needsCatalogRefresh({ type: 'series', key: 'poseidon:serie:1' }), false);
  assert.equal(needsCatalogRefresh({ type: 'movie', key: 'poseidon:1', slug: '', languages: ['latino'], quality: 'HD', servers: { latino: [{ type: 'vidhide' }] } }), true);
  assert.equal(needsCatalogRefresh({ type: 'movie', key: 'poseidon:2', slug: 'movies/2/x', languages: ['english'], quality: 'HD', servers: { english: [{ type: 'vidhide' }] } }), true);
  assert.equal(needsCatalogRefresh({ type: 'movie', key: 'poseidon:3', slug: 'movies/3/x', languages: ['latino'], quality: 'CAM', servers: { latino: [{ type: 'vidhide' }] } }), true);
  assert.equal(needsCatalogRefresh({ type: 'movie', key: 'poseidon:4', slug: 'movies/4/x', languages: ['latino'], quality: 'HD', rating: 7.4, runtime: 5400, genres: ['comedia'], servers: { latino: [{ type: 'vidhide', url: 'https://vidhidepre.com/v/abc' }] } }), false);

  const existing = {
    key: 'poseidon:50',
    type: 'movie',
    name: 'Ejemplo',
    slug: 'movies/50/ejemplo',
    quality: 'HD',
    genres: ['animacion', 'familia'],
    languages: ['latino'],
    servers: { latino: [{ type: 'vidhide', code: 'lat123', url: 'https://vidhidepro.com/v/lat123', quality: 'HD' }] },
    poster: 'https://image.tmdb.org/t/p/original/p.jpg'
  };
  const incoming = {
    key: 'poseidon:50',
    type: 'movie',
    name: 'Ejemplo',
    quality: 'CAM',
    genres: ['accion'],
    runtime: 6300,
    languages: ['english'],
    servers: { english: [{ type: 'vidara', code: 'eng123', url: 'https://vidara.to/e/eng123', quality: 'CAM' }] }
  };
  const merged = mergeCatalogEntry(existing, incoming);
  assert.equal(merged.quality, 'HD', 'Nunca debe degradar HD a CAM');
  assert.deepEqual(merged.genres, ['animacion', 'familia'], 'No debe pisar géneros reales con placeholder accion');
  assert.ok(merged.languages.includes('latino') && merged.languages.includes('english'), 'Debe conservar latino y agregar english');
  assert.equal(merged.servers.latino[0].url, 'https://vidhidepre.com/v/lat123', 'Debe migrar vidhidepro.com a vidhidepre.com');
  assert.equal(merged.poster, 'https://image.tmdb.org/t/p/w342/p.jpg');
});

test('Resolvers: resolveStreamWish desempaqueta cdnwish/hlswish sin eval y rechaza si expiró', async () => {
  const oldFetch = globalThis.fetch;
  const hlsUrl = 'https://cdn.example/streamwish/master.m3u8';
  const packed = "eval(function(p,a,c,k,e,d){return p;}('\"0\":\"1\";',3,2,'hls2|" + hlsUrl + "'.split('|')))";
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('cdnwish.com/e/swok1')) return { ok: true, text: async () => packed };
    if (u.includes('swdead1')) return { ok: true, text: async () => 'File is no longer available' };
    return { ok: true, text: async () => '<!doctype html><html><body>Loading</body></html>' };
  };
  try {
    assert.equal(await resolveStreamWish('https://streamwish.to/e/swok1'), hlsUrl);
    await assert.rejects(resolveStreamWish('swdead1'), /no disponible|expirado/i);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Resolvers: prioriza HD sobre CAM aunque CAM sea VidHide, reconstruye slug de episodio e identifica servidores resolubles', async () => {
  const hdUrls = await resolvePoseidonUrls({
    servers: {
      latino: [
        { type: 'vidhide', code: 'cam1', quality: 'CAM' },
        { type: 'direct', url: 'https://cdn.example/hd-video.m3u8', quality: 'HD' }
      ]
    }
  }, 'latino');
  assert.equal(hdUrls[0], 'https://cdn.example/hd-video.m3u8');

  assert.equal(isResolvableServer({ type: 'vidhide', code: 'abc' }), true);
  assert.equal(isResolvableServer({ type: 'vidara', code: 'abc' }), true);
  assert.equal(isResolvableServer({ type: 'streamwish', code: 'abc' }), true);
  assert.equal(isResolvableServer({ type: 'dood', url: 'https://doodstream.com/e/abc' }), false);
  assert.equal(isResolvableServer({ type: 'voe', url: 'https://voe.sx/e/abc' }), false);

  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
      props: { pageProps: { movies: [{ TMDbId: '202411', titles: { name: 'Monarch' }, url: { slug: 'series/202411/monarch-legado-de-monstruos' } }] } }
    }) + '</script>'
  });
  try {
    const ep = { type: 'episode', seriesKey: 'poseidon:serie:202411', seriesName: 'Monarch', season: 2, number: 5 };
    const slug = await findSlugLive(ep);
    assert.equal(slug, 'series/202411/monarch-legado-de-monstruos/seasons/2/episodes/5');
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Catálogo: contiene Monarch (2T / 20 eps con slug) y Hope en HD con Latino primero', () => {
  const catalog = JSON.parse(readFileSync(new URL('../public/poseidon.json', import.meta.url), 'utf8'));
  const monarch = catalog.find(x => x.key === 'poseidon:serie:202411' && x.type === 'series');
  assert.ok(monarch, 'Monarch: Legado de monstruos debe estar en el catálogo');
  assert.equal(monarch.seasons.length, 2, 'Monarch debe tener 2 temporadas');
  const monarchEps = monarch.seasons.reduce((n, s) => n + s.episodes.length, 0);
  assert.equal(monarchEps, 20, 'Monarch debe tener 20 episodios');
  assert.ok(monarch.seasons.every(s => s.episodes.every(e => !!e.slug)), 'Todos los episodios de Monarch deben tener slug');

  const hope = catalog.find(x => x.key === 'poseidon:1058424');
  assert.ok(hope, 'Hope debe estar en el catálogo');
  assert.equal(hope.quality, 'HD');
  assert.equal(hope.languages[0], 'latino');
  assert.notEqual(hope.servers.english[0].quality, 'CAM');
});

test('Resolvers: hls4 se promueve cuando hls2 da 502 y se incluye como failover; subtitulado resuelve english', async () => {
  const oldFetch = globalThis.fetch;
  const hls2Dead = 'https://cdn-dead.example/hls2/master.m3u8';
  const hls2Alive = 'https://cdn-ok.example/hls2/master.m3u8';
  const hls4Path = '/stream/token123/master.m3u8';
  const packedDead = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\",\"2\":\"3\"}',4,4,'hls2|" + hls2Dead + "|hls4|" + hls4Path + "'.split('|')))";
  const packedAlive = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\",\"2\":\"3\"}',4,4,'hls2|" + hls2Alive + "|hls4|" + hls4Path + "'.split('|')))";

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('/v/vh502')) return { ok: true, text: async () => packedDead };
    if (u.includes('cdnwish.com/e/swok200')) return { ok: true, text: async () => packedAlive };
    if (u === hls2Dead) return { ok: false, status: 502, text: async () => 'Bad Gateway' };
    if (u === hls2Alive) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    throw new Error('Unexpected fetch: ' + u);
  };
  try {
    const promoted = await resolveVidHide('vh502');
    assert.equal(promoted, 'https://vidhidepre.com' + hls4Path);

    const urlsFailover = await resolvePoseidonUrls({
      servers: {
        english: [{ type: 'streamwish', code: 'swok200', quality: 'HD' }]
      }
    }, 'subtitulado');
    assert.equal(urlsFailover[0], hls2Alive);
    assert.equal(urlsFailover[1], 'https://cdnwish.com' + hls4Path);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Poseidon: loadPoseidonLatestEpisodes parsea episodios en vivo y refreshPoseidonSeriesSeasons fusiona sin borrar servidores', async () => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('/episodios')) {
      return {
        ok: true,
        text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
          props: { pageProps: { pages: 5, episodes: [{
            TMDbId: '7001',
            title: 'The Rookie 8x3',
            number: 3,
            image: 'https://image.tmdb.org/t/p/original/ep3.jpg',
            releaseDate: '2026-12-05T00:00:00.000Z',
            url: { slug: 'series/79744/the-rookie/seasons/8/episodes/3' }
          }] } }
        }) + '</script>'
      };
    }
    return {
      ok: true,
      text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
        props: { pageProps: { thisSerie: {
          TMDbId: '79744',
          titles: { name: 'The Rookie' },
          images: { poster: 'https://image.tmdb.org/t/p/original/p.jpg' },
          seasons: [
            { number: 1, episodes: [
              { number: 1, title: 'Ep 1', TMDbId: '101', url: { slug: 'series/79744/the-rookie/seasons/1/episodes/1' } },
              { number: 2, title: 'Ep 2 Nuevo', TMDbId: '102', url: { slug: 'series/79744/the-rookie/seasons/1/episodes/2' } }
            ] },
            { number: 2, episodes: [
              { number: 1, title: 'T2 Ep 1', TMDbId: '201', url: { slug: 'series/79744/the-rookie/seasons/2/episodes/1' } }
            ] }
          ]
        } } }
      }) + '</script>'
    };
  };
  try {
    const page = await loadPoseidonLatestEpisodes(1);
    assert.equal(page.totalPages, 5);
    assert.equal(page.items[0].type, 'episode');
    assert.equal(page.items[0].seriesName, 'The Rookie');
    assert.equal(page.items[0].season, 8);
    assert.equal(page.items[0].number, 3);
    assert.equal(page.items[0].poster, 'https://image.tmdb.org/t/p/w342/ep3.jpg');

    const localSeries = {
      key: 'poseidon:serie:79744',
      name: 'The Rookie',
      slug: 'series/79744/the-rookie',
      seasons: [{
        number: 1,
        episodes: [{ number: 1, key: 'poseidon:ep:101', servers: { latino: [{ type: 'vidhide', code: 'keepme' }] }, stream: 'vidhide:keepme' }]
      }]
    };
    const res = await refreshPoseidonSeriesSeasons(localSeries);
    assert.equal(res.addedCount, 2);
    assert.equal(res.seasons.length, 2);
    assert.equal(res.seasons[0].episodes[0].servers.latino[0].code, 'keepme');
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Audio fiel: probePoseidonLanguages detecta idiomas sin player.php y resolvePoseidonUrls registra _actualLang/_actualQuality', async () => {
  const oldFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async url => {
    requested.push(String(url));
    return {
      ok: true,
      text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
        props: { pageProps: { thisEpisode: { videos: {
          latino: [],
          spanish: [],
          english: [{ cyberlocker: 'vidhide', quality: 'HD', result: 'https://player.poseidonhd2.co/player.php?h=onlyeng' }]
        } } } }
      }) + '</script>'
    };
  };
  try {
    const probed = await probePoseidonLanguages('series/79744/the-rookie/seasons/7/episodes/1');
    assert.deepEqual(probed, { languages: ['english'], quality: 'HD', hasHd: true });
    assert.ok(!requested.some(u => u.includes('player.php')), 'La sonda no debe invocar player.php');
  } finally {
    globalThis.fetch = oldFetch;
  }

  const ep = {
    key: 'poseidon:ep:rookie7x1',
    type: 'episode',
    servers: {
      english: [{ type: 'direct', url: 'https://cdn.example/rookie-7x1-eng.m3u8', quality: 'HD' }]
    }
  };
  const urls = await resolvePoseidonUrls(ep, 'latino');
  assert.deepEqual(urls, ['https://cdn.example/rookie-7x1-eng.m3u8']);
  assert.equal(ep._actualLang, 'english');
  assert.equal(ep._actualQuality, 'HD');
});

test('Poseidon: parsePoseidonHomeMovies, filas en vivo (Últimas/Tendencias/Estrenos) y auto-upgrade CAM -> HD', () => {
  const sampleMovie = (id, name) => ({
    TMDbId: String(id),
    titles: { name },
    url: { slug: 'movies/' + id + '/film-' + id },
    images: { poster: 'https://image.tmdb.org/t/p/original/p' + id + '.jpg', backdrop: 'https://image.tmdb.org/t/p/original/b' + id + '.jpg' },
    releaseDate: '2026-12-01T00:00:00.000Z',
    genres: [{ name: 'Acción' }]
  });
  const html = '<script id="__NEXT_DATA__">' + JSON.stringify({
    props: { pageProps: {
      tabLastMovies: [sampleMovie(101, 'Última 1'), sampleMovie(102, 'Última 2'), sampleMovie(103, 'Última 3')],
      tabTopMovies: [sampleMovie(201, 'Trend 1'), sampleMovie(202, 'Trend 2'), sampleMovie(203, 'Trend 3')],
      tabLastReleasedMovies: [sampleMovie(301, 'Estreno 1'), sampleMovie(302, 'Estreno 2'), sampleMovie(303, 'Estreno 3')]
    } }
  }) + '</script>';
  const parsed = parsePoseidonHomeMovies(html);
  assert.equal(parsed.latestMovies.length, 3);
  assert.equal(parsed.trendingMovies.length, 3);
  assert.equal(parsed.premierMovies.length, 3);
  assert.equal(parsed.latestMovies[0].poster, 'https://image.tmdb.org/t/p/w342/p101.jpg');
  assert.equal(parsed.latestMovies[0].art, 'https://image.tmdb.org/t/p/w780/b101.jpg');

  const rowsLive = buildPoseidonRows(INITIAL_POSEIDON_MOVIES, 'all', '', [], parsed);
  assert.equal(rowsLive[0].id, 'ps:live_latest');
  assert.equal(rowsLive[1].id, 'ps:live_trending');
  assert.equal(rowsLive[2].id, 'ps:live_estrenos');
  assert.equal(rowsLive[0].browseSection, 'peliculas');
  assert.equal(rowsLive[2].browseSection, 'peliculas/estrenos');

  const camItem = {
    key: 'poseidon:camtest',
    type: 'movie',
    quality: 'CAM',
    languages: ['english'],
    servers: {
      latino: [
        { type: 'dood', code: 'oldcam', quality: 'CAM' },
        { type: 'vidhide', code: 'freshhd', quality: 'HD' }
      ]
    }
  };
  const syncRes = syncPoseidonCatalogItem(camItem);
  assert.equal(syncRes.upgradedToHd, true);
  assert.equal(camItem.quality, 'HD');
  assert.equal(camItem.servers.latino.length, 1);
  assert.equal(camItem.servers.latino[0].code, 'freshhd');

  camItem.servers.english = [{ type: 'dood', code: 'engcam', quality: 'CAM' }];
  const noDowngrade = syncPoseidonCatalogItem(camItem);
  assert.equal(noDowngrade.upgradedToHd, false);
  assert.equal(camItem.quality, 'HD', 'HD no debe degradarse nunca a CAM');
});

test('Resolvers: VidHide 502 con hls3 sin hls4 se descarta y failover salta a StreamWish', async () => {
  const oldFetch = globalThis.fetch;
  const deadHls2 = 'https://dramiyos-dead.example/hls2/master.m3u8';
  const deadHls3 = 'https://dead-hls3.example/hls3/master.txt';
  const swAlive = 'https://cdn-centaurus.example/hls2/master.m3u8';
  const packedDead = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\",\"2\":\"3\"}',4,4,'hls2|" + deadHls2 + "|hls3|" + deadHls3 + "'.split('|')))";
  const packedSw = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'hls2|" + swAlive + "'.split('|')))";

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('vidhidepre.com/v/deadvh502')) return { ok: true, text: async () => packedDead };
    if (u === deadHls2) return { ok: false, status: 502, text: async () => 'Bad Gateway' };
    if (u.includes('cdnwish.com/e/alive502sw')) return { ok: true, text: async () => packedSw };
    if (u === swAlive) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    throw new Error('Unexpected fetch: ' + u);
  };
  try {
    const ep = {
      key: 'poseidon:ep:monarch17',
      type: 'episode',
      servers: {
        latino: [
          { type: 'vidhide', code: 'deadvh502', quality: 'HD' },
          { type: 'streamwish', code: 'alive502sw', quality: 'HD' }
        ]
      }
    };
    const urls = await resolvePoseidonUrls(ep, 'latino');
    assert.deepEqual(urls, [swAlive]);
    assert.equal(ep._actualLang, 'latino');
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Poseidon: pestañas latest, trending, estrenos y latestSeries en buildPoseidonRows', () => {
  const sampleFeed = {
    latestMovies: [{ key: 'poseidon:m1', type: 'movie', name: 'M1' }, { key: 'poseidon:m2', type: 'movie', name: 'M2' }, { key: 'poseidon:m3', type: 'movie', name: 'M3' }],
    trendingMovies: [{ key: 'poseidon:t1', type: 'movie', name: 'T1' }, { key: 'poseidon:t2', type: 'movie', name: 'T2' }, { key: 'poseidon:t3', type: 'movie', name: 'T3' }],
    premierMovies: [{ key: 'poseidon:p1', type: 'movie', name: 'P1' }, { key: 'poseidon:p2', type: 'movie', name: 'P2' }, { key: 'poseidon:p3', type: 'movie', name: 'P3' }],
    latestSeries: [{ key: 'poseidon:serie:1', type: 'series', name: 'S1' }, { key: 'poseidon:serie:2', type: 'series', name: 'S2' }, { key: 'poseidon:serie:3', type: 'series', name: 'S3' }],
    episodes: [{ key: 'poseidon:ep:1', type: 'episode', name: 'E1' }, { key: 'poseidon:ep:2', type: 'episode', name: 'E2' }, { key: 'poseidon:ep:3', type: 'episode', name: 'E3' }],
    trendingSeries: [{ key: 'poseidon:serie:4', type: 'series', name: 'TS1' }, { key: 'poseidon:serie:5', type: 'series', name: 'TS2' }, { key: 'poseidon:serie:6', type: 'series', name: 'TS3' }]
  };

  const latestRows = buildPoseidonRows(INITIAL_POSEIDON_MOVIES, 'latest', '', [], sampleFeed);
  assert.deepEqual(latestRows.map(r => r.id), ['ps:tab_latest_movies', 'ps:tab_latest_eps', 'ps:tab_latest_series']);

  const trendingRows = buildPoseidonRows(INITIAL_POSEIDON_MOVIES, 'trending', '', [], sampleFeed);
  assert.deepEqual(trendingRows.map(r => r.id), ['ps:tab_trending_movies', 'ps:tab_trending_series', 'ps:tab_trending_featured']);

  const estrenosRows = buildPoseidonRows(INITIAL_POSEIDON_MOVIES, 'estrenos', '', [], sampleFeed);
  assert.equal(estrenosRows[0].id, 'ps:tab_estrenos_live');
  assert.equal(estrenosRows[1].id, 'ps:y2026_all');

  const seriesRows = buildPoseidonRows(INITIAL_POSEIDON_MOVIES, 'series', '', [], sampleFeed);
  assert.ok(seriesRows.some(r => r.id === 'ps:latest_series'));
});

test('Motor inteligente: probePoseidonHealth, inspectMediaStatus y healPoseidonItem explican y curan CAM/subtitulada', async () => {
  const camDiag = inspectMediaStatus({
    key: 'poseidon:cam1',
    type: 'movie',
    src: 'poseidon',
    quality: 'CAM',
    languages: ['latino'],
    _liveCheckedAt: Date.now(),
    servers: { latino: [{ type: 'vidhide', code: 'x1', quality: 'CAM' }] }
  });
  assert.equal(camDiag.tone, 'info');
  assert.match(camDiag.headline, /CAM/i);
  assert.match(camDiag.reason, /HD/i);

  const subOnlyDiag = inspectMediaStatus({
    key: 'poseidon:ep:rookie7x1',
    type: 'episode',
    src: 'poseidon',
    quality: 'HD',
    languages: ['english'],
    servers: { english: [{ type: 'vidhide', code: 'r1', quality: 'HD' }] }
  });
  assert.equal(subOnlyDiag.tone, 'info');
  assert.match(subOnlyDiag.headline, /Subtitulado/i);
  assert.match(subOnlyDiag.reason, /Latino/i);

  const blockedDiag = inspectMediaStatus({
    key: 'poseidon:ep:blocked1',
    type: 'episode',
    src: 'poseidon',
    quality: 'HD',
    languages: ['latino'],
    servers: {
      latino: [
        { type: 'voe', url: 'https://voe.sx/e/abc', cyberlocker: 'voesx' },
        { type: 'dood', url: 'https://doodstream.com/e/xyz', cyberlocker: 'doodstream' }
      ]
    }
  });
  assert.equal(blockedDiag.tone, 'warn');
  assert.equal(blockedDiag.directCount, 0);
  assert.match(blockedDiag.headline, /Sin servidor directo/i);
  assert.match(blockedDiag.reason, /voesx|doodstream/i);

  const oldFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.endsWith('/pelicula/999/pelicula-cam')) {
      return {
        ok: true,
        text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
          props: { pageProps: { thisMovie: { videos: {
            latino: [
              { cyberlocker: 'vidhide', quality: 'HD', result: 'https://player.poseidonhd2.co/player.php?h=lat_hd' },
              { cyberlocker: 'netu', quality: 'HD', result: 'https://player.poseidonhd2.co/player.php?h=netu1' }
            ]
          } } } }
        }) + '</script>'
      };
    }
    if (u.endsWith('h=lat_hd')) return { ok: true, text: async () => 'var url = "https://vidhidepre.com/v/hdlat999";' };
    if (u.endsWith('h=netu1')) return { ok: true, text: async () => 'var url = "https://waaw.to/e/netu1";' };
    throw new Error('Unexpected fetch: ' + u);
  };
  try {
    const health = await probePoseidonHealth('movies/999/pelicula-cam');
    assert.equal(health.hasHd, true);
    assert.equal(health.directCount, 1);
    assert.deepEqual(health.blockedLockers, ['netu']);

    const camMovie = {
      key: 'poseidon:999',
      type: 'movie',
      src: 'poseidon',
      name: 'Película Curada',
      slug: 'movies/999/pelicula-cam',
      quality: 'CAM',
      languages: ['english'],
      servers: { english: [{ type: 'dood', url: 'https://doodstream.com/e/oldcam', quality: 'CAM' }] }
    };
    const healed = await healPoseidonItem(camMovie);
    assert.equal(healed.upgradedToHd, true);
    assert.equal(healed.upgradedToLatino, true);
    assert.equal(camMovie.quality, 'HD');
    assert.equal(healed.status.tone, 'ok');
    assert.match(healed.status.headline, /Actualizada a HD/i);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('Resolvers: Vidara con nodo 521/caído no se cachea y salta automáticamente a StreamWish', async () => {
  const oldFetch = globalThis.fetch;
  const deadVidaraStream = 'https://streamix.so/hls2/dead521/master.m3u8?token=bad';
  const swAlive = 'https://cdn-alive.example/hls2/master.m3u8';
  const packedSw = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'hls2|" + swAlive + "'.split('|')))";
  let vidaraCalls = 0;

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('vidara.to/api/stream')) {
      vidaraCalls++;
      return { ok: true, status: 200, json: async () => ({ streaming_url: deadVidaraStream }) };
    }
    if (u === deadVidaraStream) return { ok: false, status: 521, text: async () => 'Origin Down' };
    if (u.includes('cdnwish.com/e/swfallback521')) return { ok: true, status: 200, text: async () => packedSw };
    if (u === swAlive) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    throw new Error('Unexpected fetch: ' + u);
  };
  try {
    const movie = {
      key: 'poseidon:521test',
      type: 'movie',
      servers: {
        latino: [
          { type: 'vidara', code: 'vidara521dead', quality: 'HD' },
          { type: 'streamwish', code: 'swfallback521', quality: 'HD' }
        ]
      }
    };
    const urls = await resolvePoseidonUrls(movie, 'latino');
    assert.deepEqual(urls, [swAlive]);
    assert.equal(movie._actualLang, 'latino');
    assert.equal(vidaraCalls, 1);
    await assert.rejects(resolveVidara('vidara521dead'));
    assert.equal(vidaraCalls, 2, 'Un nodo Vidara con error 521 no debe quedar en caché');
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('UI format: itemTags devuelve siempre strings incluso con año numérico', () => {
  const movieTags = itemTags({
    type: 'movie',
    src: 'poseidon',
    year: 2026,
    rating: 7.5,
    quality: 'HD',
    runtime: 5400,
    genres: ['accion'],
    languages: ['latino', 'english']
  });
  const seriesTags = itemTags({
    type: 'series',
    src: 'poseidon',
    year: 2025,
    rating: 8.1,
    seasons: 3
  });
  const epTags = itemTags({
    type: 'episode',
    src: 'poseidon',
    season: 7,
    number: 1,
    title: 'Pilot',
    quality: 'HD',
    runtime: 2600,
    _actualLang: 'english'
  });
  [movieTags, seriesTags, epTags].forEach(arr => {
    assert.ok(arr.length > 0);
    arr.forEach(t => {
      assert.equal(typeof t, 'string', 'Cada etiqueta debe ser string');
      assert.doesNotThrow(() => t.indexOf('Latino'));
    });
  });
});

test('Fidelidad v1.11.0: corrige falsos HD a CAM cuando todos los servidores son CAM y respeta cascada estricta de idioma', async () => {
  const falseHdMovie = {
    key: 'poseidon:1457866',
    name: 'Cliff Booth Test',
    type: 'movie',
    quality: 'HD',
    servers: {
      english: [
        { type: 'vidara', code: 'camOnly1', quality: 'CAM' },
        { type: 'streamwish', code: 'camOnly2', quality: 'CAM' }
      ]
    }
  };
  assert.equal(deriveQualityFromServers(falseHdMovie.servers, 'HD'), 'CAM');
  const formatted = formatPoseidonMovie(falseHdMovie);
  assert.equal(formatted.quality, 'CAM', 'Debe corregir falso HD a CAM al formatear');

  const syncFixed = syncPoseidonCatalogItem(Object.assign({}, falseHdMovie));
  assert.equal(syncFixed.upgradedToHd, false);
  assert.equal(syncFixed.changed, true);

  const mergedCam = mergeCatalogEntry(
    { key: 'poseidon:cam_only', type: 'movie', name: 'Cam Only', quality: 'HD', servers: { latino: [{ type: 'vidara', code: 'c1', quality: 'CAM' }] } },
    { key: 'poseidon:cam_only', type: 'movie', name: 'Cam Only', quality: 'CAM', servers: { english: [{ type: 'vidara', code: 'c2', quality: 'CAM' }] } }
  );
  assert.equal(mergedCam.quality, 'CAM', 'No debe mantener HD falso si todos los servidores combinados son CAM');

  // Cascada estricta: Latino -> Castellano -> Inglés (incluso si 'english' aparece primero en Object.keys)
  const movieWrongOrder = {
    key: 'poseidon:lang_order',
    type: 'movie',
    servers: {
      english: [{ type: 'direct', url: 'https://cdn.example/english.mp4', quality: 'HD' }],
      latino: [{ type: 'voe', url: 'https://voe.sx/e/blocked', quality: 'HD' }],
      castellano: [{ type: 'direct', url: 'https://cdn.example/castellano.mp4', quality: 'HD' }]
    }
  };
  const resolved = await resolvePoseidonUrls(movieWrongOrder, 'latino');
  assert.equal(resolved[0], 'https://cdn.example/castellano.mp4', 'Debe probar Castellano antes que Inglés aunque english esté primero en keys');
  assert.equal(movieWrongOrder._actualLang, 'castellano');

  // Si hay live refresh disponible para recuperar Latino antes de bajar de idioma, debe priorizar el Latino vivo
  const oldFetch = globalThis.fetch;
  const freshLatUrl = 'https://cdn.example/latino-recovered.m3u8';
  const packed = "eval(function(p,a,c,k,e,d){return p;}('\"0\":\"1\";',3,2,'hls2|" + freshLatUrl + "'.split('|')))";
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('/v/deadlat')) return { ok: true, text: async () => 'File was deleted' };
    if (u.includes('/pelicula/888/retry-lat')) {
      return {
        ok: true,
        text: async () => '<script id="__NEXT_DATA__">' + JSON.stringify({
          props: { pageProps: { thisMovie: { videos: {
            latino: [{ cyberlocker: 'vidhide', quality: 'HD', result: 'https://player.poseidonhd2.co/player.php?h=latlive1' }]
          } } } }
        }) + '</script>'
      };
    }
    if (u.endsWith('h=latlive1')) return { ok: true, text: async () => 'var url = "https://vidhidepre.com/v/freshlat888";' };
    if (u.includes('/v/freshlat888')) return { ok: true, text: async () => packed };
    throw new Error('Unexpected fetch: ' + u);
  };
  try {
    const retryMovie = {
      key: 'poseidon:888',
      type: 'movie',
      slug: 'movies/888/retry-lat',
      servers: {
        english: [{ type: 'direct', url: 'https://cdn.example/eng-fallback.mp4', quality: 'HD' }],
        latino: [{ type: 'vidhide', code: 'deadlat', quality: 'HD' }]
      }
    };
    const urls = await resolvePoseidonUrls(retryMovie, 'latino');
    assert.deepEqual(urls, [freshLatUrl]);
    assert.equal(retryMovie._actualLang, 'latino');
  } finally {
    globalThis.fetch = oldFetch;
  }

  // Búsqueda sin coincidencias locales + resultados en vivo fusiona en ps:search sin dejar fila vacía
  const liveRows = buildPoseidonRows([], 'all', 'breaking bad', [{ key: 'poseidon:serie:1396', type: 'series', name: 'Breaking Bad' }]);
  assert.equal(liveRows[0].id, 'ps:search');
  assert.equal(liveRows[0].items.length, 1);
  assert.equal(liveRows[0].items[0].name, 'Breaking Bad');
});

test('Fidelidad v1.12.0: hasDirectPoseidonServer distingue enlaces directos y ordena películas reproducibles primero', () => {
  const playable = {
    key: 'poseidon:ok1',
    type: 'movie',
    src: 'poseidon',
    name: 'Directa HD',
    year: 2026,
    quality: 'HD',
    featuredRank: 1,
    servers: { latino: [{ type: 'vidhide', code: 'ok1', quality: 'HD' }] }
  };
  const ok2 = {
    key: 'poseidon:ok2',
    type: 'movie',
    src: 'poseidon',
    name: 'Directa HD 2',
    year: 2026,
    quality: 'HD',
    featuredRank: 2,
    servers: { latino: [{ type: 'vidara', code: 'ok2', quality: 'HD' }] }
  };
  const ok3 = {
    key: 'poseidon:ok3',
    type: 'movie',
    src: 'poseidon',
    name: 'Directa HD 3',
    year: 2026,
    quality: 'HD',
    featuredRank: 3,
    servers: { latino: [{ type: 'streamwish', code: 'ok3', quality: 'HD' }] }
  };
  const blocked = {
    key: 'poseidon:blk1',
    type: 'movie',
    src: 'poseidon',
    name: 'Solo Protegidos',
    year: 2026,
    quality: 'HD',
    featuredRank: 4,
    servers: { latino: [{ type: 'voe', url: 'https://voe.sx/e/onlyweb', cyberlocker: 'voesx' }] }
  };
  const liveNoServers = { key: 'poseidon:live1', type: 'movie', src: 'poseidon', name: 'En vivo', slug: 'movies/99/live', servers: {} };

  assert.equal(hasDirectPoseidonServer(playable), true);
  assert.equal(hasDirectPoseidonServer(blocked), false);
  assert.equal(hasDirectPoseidonServer(liveNoServers), true);

  const rows = buildPoseidonRows([blocked, playable, ok2, ok3], 'all');
  const featured = rows.find(r => r.id === 'ps:tendencias');
  assert.ok(featured);
  assert.equal(featured.items.some(x => x.key === 'poseidon:blk1'), false, 'Tendencias no debe destacar títulos sin enlace directo');

  const hdRow = rows.find(r => r.id === 'ps:hd');
  assert.ok(hdRow);
  assert.equal(hdRow.items.some(x => x.key === 'poseidon:blk1'), false, 'Solo HD no debe mostrar títulos sin enlace directo');

  const estrenos = rows.find(r => r.id === 'ps:estrenos');
  assert.equal(estrenos.items[estrenos.items.length - 1].key, 'poseidon:blk1', 'Las películas sin enlace directo deben quedar al final');

  // Pestañas de género y búsqueda también priorizan reproducibles y excluyen bloqueadas de filas HD 1080p
  const tabPool = [
    Object.assign({}, blocked, { genres: ['accion'] }),
    Object.assign({}, playable, { genres: ['accion'] }),
    Object.assign({}, ok2, { genres: ['accion'] })
  ];
  const rowsAccion = buildPoseidonRows(tabPool, 'accion');
  const accAll = rowsAccion.find(r => r.id === 'ps:acc_all');
  const accHd = rowsAccion.find(r => r.id === 'ps:acc_hd');
  assert.equal(accAll.items[accAll.items.length - 1].key, 'poseidon:blk1');
  assert.equal(accHd.items.some(x => x.key === 'poseidon:blk1'), false);

  const rowsEstrenos = buildPoseidonRows(tabPool, 'estrenos');
  const y26All = rowsEstrenos.find(r => r.id === 'ps:y2026_all');
  const y26Hd = rowsEstrenos.find(r => r.id === 'ps:y2026_hd');
  assert.equal(y26All.items[y26All.items.length - 1].key, 'poseidon:blk1');
  assert.equal(y26Hd.items.some(x => x.key === 'poseidon:blk1'), false);

  const searchTab = buildPoseidonRows(tabPool, 'all', 'Directa').concat(buildPoseidonRows(tabPool, 'all', 'Protegidos'));
  assert.equal(searchTab[0].items.length, 2);
  const mixedSearch = buildPoseidonRows([
    Object.assign({}, blocked, { name: 'Prueba Protegida' }),
    Object.assign({}, playable, { name: 'Prueba Directa' })
  ], 'all', 'Prueba');
  assert.equal(mixedSearch[0].id, 'ps:search');
  assert.equal(mixedSearch[0].items[0].key, 'poseidon:ok1');
  assert.equal(mixedSearch[0].items[1].key, 'poseidon:blk1');
});

test('Resolvers: hedged fallback acelera arranque ante VidHide lento sin degradar HD->CAM y enfría host caído', async () => {
  const oldFetch = globalThis.fetch;
  resetResolverHealth();

  const swFastUrl = 'https://cdn.example/sw-fast-a.m3u8';
  const vhSlowUrl = 'https://cdn.example/vh-slow-a.m3u8';
  const vhHdUrl = 'https://cdn.example/vh-hd-b.m3u8';
  const swCamUrl = 'https://cdn.example/sw-cam-b.m3u8';
  const deadHost1 = 'https://dead-hls2-node.example/hls2/c1/master.m3u8';
  const deadHost2 = 'https://dead-hls2-node.example/hls2/c2/master.m3u8';
  const hls4Cool1 = '/stream/cool1/master.m3u8';
  const hls4Cool2 = '/stream/cool2/master.m3u8';
  const pack = (k, v, k2, v2) => k2
    ? "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\",\"2\":\"3\"}',4,4,'" + k + "|" + v + "|" + k2 + "|" + v2 + "'.split('|')))"
    : "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'" + k + "|" + v + "'.split('|')))";

  let deadHostFetches = 0;
  const pendingTimers = [];
  const delay = ms => new Promise(resolve => {
    const id = setTimeout(resolve, ms);
    pendingTimers.push(() => { clearTimeout(id); resolve(); });
  });

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('/v/vh_slow_a')) {
      await delay(180);
      return { ok: true, status: 200, text: async () => pack('hls2', vhSlowUrl) };
    }
    if (u.includes('cdnwish.com/e/sw_fast_a')) {
      await delay(5);
      return { ok: true, status: 200, text: async () => pack('hls2', swFastUrl) };
    }
    if (u.includes('/v/vh_hd_b')) {
      await delay(65);
      return { ok: true, status: 200, text: async () => pack('hls2', vhHdUrl) };
    }
    if (u.includes('cdnwish.com/e/sw_cam_b')) {
      await delay(5);
      return { ok: true, status: 200, text: async () => pack('hls2', swCamUrl) };
    }
    if (u.includes('/v/vh_cool_1')) {
      return { ok: true, status: 200, text: async () => pack('hls2', deadHost1, 'hls4', hls4Cool1) };
    }
    if (u.includes('/v/vh_cool_2')) {
      return { ok: true, status: 200, text: async () => pack('hls2', deadHost2, 'hls4', hls4Cool2) };
    }
    if (u === deadHost1 || u === deadHost2) {
      deadHostFetches++;
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    }
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    // Caso A: VidHide HD lento vs StreamWish HD rápido -> hedged fallback evita esperar 180ms
    const itemA = {
      key: 'poseidon:hedge_a',
      servers: {
        latino: [
          { type: 'vidhide', code: 'vh_slow_a', quality: 'HD' },
          { type: 'streamwish', code: 'sw_fast_a', quality: 'HD' }
        ]
      }
    };
    const t0 = Date.now();
    const urlsA = await resolvePoseidonUrls(itemA, 'latino', { hedgeMs: 25 });
    const elapsedA = Date.now() - t0;
    assert.equal(urlsA[0], swFastUrl);
    assert.equal(itemA._actualLang, 'latino');
    assert.ok(elapsedA < 140, 'Debe resolver rápido sin esperar 180ms (tardó ' + elapsedA + 'ms)');

    // Caso B: VidHide HD vs StreamWish CAM -> NO compite CAM contra HD
    const itemB = {
      key: 'poseidon:hedge_b',
      servers: {
        latino: [
          { type: 'vidhide', code: 'vh_hd_b', quality: 'HD' },
          { type: 'streamwish', code: 'sw_cam_b', quality: 'CAM' }
        ]
      }
    };
    const urlsB = await resolvePoseidonUrls(itemB, 'latino', { hedgeMs: 25 });
    assert.equal(urlsB[0], vhHdUrl, 'HD debe esperar al HD y nunca degradarse a CAM por carrera');
    assert.equal(itemB._actualQuality, 'HD');

    // Caso C: host hls2 con TimeoutError se enfría y promueve hls4 al instante en el siguiente código
    resetResolverHealth();
    const cooled1 = await resolveVidHide('vh_cool_1');
    assert.equal(cooled1, 'https://vidhidepre.com' + hls4Cool1);
    assert.equal(deadHostFetches, 1);

    const cooled2 = await resolveVidHide('vh_cool_2');
    assert.equal(cooled2, 'https://vidhidepre.com' + hls4Cool2);
    assert.equal(deadHostFetches, 1, 'No debe volver a consultar el host hls2 en cooldown');
  } finally {
    pendingTimers.forEach(fn => fn());
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('Poseidon: matchesSearchQuery y buildPoseidonRows unifican "911" con "9-1-1" y resultados en vivo sin fila (0)', () => {
  assert.equal(matchesSearchQuery('9-1-1', '911'), true);
  assert.equal(matchesSearchQuery('9-1-1: Lone Star', '911'), true);
  assert.equal(matchesSearchQuery('911: Llamada Infernal', '911'), true);
  assert.equal(matchesSearchQuery('La Odisea', '911'), false);

  const s1 = { key: 'poseidon:serie:75219', name: '9-1-1', type: 'series', slug: 'series/75219/9-1-1', quality: 'HD' };
  const s2 = { key: 'poseidon:serie:89393', name: '9-1-1: Lone Star', type: 'series', slug: 'series/89393/9-1-1-lone-star', quality: 'HD' };
  const m1 = { key: 'poseidon:movie:911', name: '911: Llamada Infernal', type: 'movie', slug: 'movies/911/llamada', servers: { latino: [{ type: 'vidhide', code: 'abc911' }] } };

  const rows = buildPoseidonRows([], 'all', '911', [s2, m1, s1]);
  assert.equal(rows[0].id, 'ps:search');
  assert.equal(rows.some(r => r.id === 'ps:search_live'), false, 'No debe separar en una segunda fila con (0) arriba');
  assert.equal(rows[0].items.length, 3);
  assert.equal(rows[0].items[0].name, '9-1-1');
});

test('Resolvers: reportStreamStall enfría host y proveedor para saltar a otro servidor disponible', async () => {
  const oldFetch = globalThis.fetch;
  resetResolverHealth();
  const swUrl = 'https://cdn.example/sw-fresh-fallback.m3u8';
  const vhUrl = 'https://cdn.example/vh-stalled.m3u8';
  const pack = url => "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'hls2|" + url + "'.split('|')))";
  const requested = [];

  globalThis.fetch = async url => {
    const u = String(url);
    requested.push(u);
    if (u.includes('cdnwish.com/e/sw_fresh')) return { ok: true, status: 200, text: async () => pack(swUrl) };
    if (u.includes('/v/vh_stalled')) return { ok: true, status: 200, text: async () => pack(vhUrl) };
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    reportStreamStall('https://vidhidepre.com/hls2/stalled/master.m3u8');
    const urls = await resolvePoseidonUrls({
      servers: {
        latino: [
          { type: 'vidhide', code: 'vh_stalled', quality: 'HD' },
          { type: 'streamwish', code: 'sw_fresh', quality: 'HD' }
        ]
      }
    }, 'latino', { hedgeMs: 0 });
    assert.equal(urls[0], swUrl);
    assert.ok(requested[0].includes('cdnwish.com/e/sw_fresh'));
  } finally {
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('Resolvers: hedged fallback conserva el segundo proveedor y prioriza hls2 directo sobre /stream/', async () => {
  const oldFetch = globalThis.fetch;
  resetResolverHealth();
  const proxyHls4 = 'https://vidhidepre.com/stream/fast-proxy/master.m3u8';
  const deadHls2 = 'https://dead-hls2.example/hls2/dead/master.m3u8';
  const directSw = 'https://cdn-centaurus.example/hls2/01/alive/master.m3u8';
  const packedVh = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\",\"2\":\"3\"}',4,4,'hls2|" + deadHls2 + "|hls4|" + proxyHls4 + "'.split('|')))";
  const packedSw = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'hls2|" + directSw + "'.split('|')))";

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('vidhidepre.com/v/vh_proxy_slow')) {
      return { ok: true, status: 200, text: async () => packedVh };
    }
    if (u === deadHls2) return { ok: false, status: 502, text: async () => 'Bad Gateway' };
    if (u.includes('cdnwish.com/e/sw_direct_slow')) {
      await new Promise(r => setTimeout(r, 45));
      return { ok: true, status: 200, text: async () => packedSw };
    }
    if (u === directSw) return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nindex.m3u8' };
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    const urls = await resolvePoseidonUrls({
      servers: {
        latino: [
          { type: 'vidhide', code: 'vh_proxy_slow', quality: 'HD' },
          { type: 'streamwish', code: 'sw_direct_slow', quality: 'HD' }
        ]
      }
    }, 'latino', { hedgeMs: 10 });
    assert.equal(urls[0], directSw, 'hls2 directo debe subir al puesto [0] delante de /stream/');
    assert.ok(urls.indexOf(proxyHls4) >= 1, 'El proxy /stream/ debe conservarse como respaldo en [1]');
  } finally {
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});

test('Resolvers: resolveStreamWish usa embedwish como espejo y resolvePoseidonUrls detalla la causa real al caer', async () => {
  const oldFetch = globalThis.fetch;
  resetResolverHealth();
  const swUrl = 'https://cdn-centaurus.example/hls2/embedwish-ok/master.m3u8';
  const packedOk = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\"}',2,2,'hls2|" + swUrl + "'.split('|')))";
  const packed502 = "eval(function(p,a,c,k,e,d){return p;}('{\"0\":\"1\",\"2\":\"3\"}',4,4,'hls2|https://node502.example/master.m3u8|hls3|https://dead3.example/m.txt'.split('|')))";

  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('cdnwish.com/e/sw_embed_fallback')) return { ok: true, status: 200, text: async () => '<html>Loading SPA</html>' };
    if (u.includes('embedwish.com/e/sw_embed_fallback')) return { ok: true, status: 200, text: async () => packedOk };

    if (u.includes('/v/vh_gone_diag')) return { ok: true, status: 200, text: async () => 'File is no longer available' };
    if (u.includes('cdnwish.com/e/sw_dead_diag')) return { ok: true, status: 200, text: async () => packed502 };
    if (u.includes('node502.example')) return { ok: false, status: 502, text: async () => 'Bad Gateway' };
    throw new Error('Unexpected fetch: ' + u);
  };

  try {
    const got = await resolveStreamWish('sw_embed_fallback');
    assert.equal(got, swUrl);

    const ep = {
      key: 'poseidon:ep:911_2x5',
      type: 'episode',
      servers: {
        latino: [
          { type: 'vidhide', code: 'vh_gone_diag', quality: 'HD' },
          { type: 'streamwish', code: 'sw_dead_diag', quality: 'HD' }
        ]
      }
    };
    await assert.rejects(() => resolvePoseidonUrls(ep, 'latino', { hedgeMs: 0 }));
    assert.match(ep._lastError, /VidHide: archivo eliminado o expirado/);
    assert.match(ep._lastError, /StreamWish: nodo caído/);
  } finally {
    resetResolverHealth();
    globalThis.fetch = oldFetch;
  }
});
