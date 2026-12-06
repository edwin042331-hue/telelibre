// Validación integral en vivo antes de publicar (npm run verify:live)
import { readFileSync } from 'node:fs';
import { loadPoseidonLiveUpdates, searchPoseidonLive } from '../src/poseidon.js';
import { probePoseidonLanguages, resolvePoseidonUrls } from '../src/resolvers.js';

const catalog = JSON.parse(readFileSync(new URL('../public/poseidon.json', import.meta.url), 'utf8'));
const byKey = {};
catalog.forEach(x => { if (x && x.key) byKey[x.key] = x; });

let failures = 0;

function pass(name, detail) {
  console.log('PASS | ' + name + (detail ? ' | ' + detail : ''));
}

function fail(name, detail) {
  failures++;
  console.error('FAIL | ' + name + (detail ? ' | ' + detail : ''));
}

async function checkM3u8(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
  const text = await res.text();
  return { ok: res.ok && text.indexOf('#EXTM3U') >= 0, status: res.status };
}

async function checkPlayable(label, item, preferredLang, expectedLang) {
  try {
    const clone = Object.assign({}, item, {
      servers: item.servers ? Object.assign({}, item.servers) : {}
    });
    const urls = await resolvePoseidonUrls(clone, preferredLang || 'latino');
    if (!urls || !urls.length) {
      fail(label, 'sin URLs resueltas');
      return;
    }
    if (expectedLang && clone._actualLang !== expectedLang) {
      fail(label, 'idioma esperado ' + expectedLang + ', recibido ' + clone._actualLang);
      return;
    }
    const probe = await checkM3u8(urls[0]);
    if (!probe.ok) {
      fail(label, 'stream HTTP ' + probe.status + ' sin #EXTM3U');
      return;
    }
    pass(label, 'lang=' + (clone._actualLang || '?') + ' q=' + (clone._actualQuality || clone.quality || '?') + ' urls=' + urls.length + ' HTTP ' + probe.status);
  } catch (err) {
    fail(label, err.message);
  }
}

async function main() {
  const feed = await loadPoseidonLiveUpdates(true);
  const feedOk = feed &&
    (feed.latestMovies || []).length >= 10 &&
    (feed.trendingMovies || []).length >= 10 &&
    (feed.premierMovies || []).length >= 10 &&
    (feed.latestSeries || []).length >= 4 &&
    (feed.episodes || []).length >= 10 &&
    (feed.trendingSeries || []).length >= 10;

  if (feedOk) {
    pass('Feed en vivo portada + series', 'latest=' + feed.latestMovies.length + ' trending=' + feed.trendingMovies.length + ' estrenos=' + feed.premierMovies.length + ' latestSeries=' + feed.latestSeries.length + ' eps=' + feed.episodes.length);
  } else {
    fail('Feed en vivo portada + series', JSON.stringify({
      latest: feed && feed.latestMovies && feed.latestMovies.length,
      trending: feed && feed.trendingMovies && feed.trendingMovies.length,
      estrenos: feed && feed.premierMovies && feed.premierMovies.length,
      latestSeries: feed && feed.latestSeries && feed.latestSeries.length,
      eps: feed && feed.episodes && feed.episodes.length
    }));
  }

  const rookieProbe = await probePoseidonLanguages('series/79744/the-rookie/seasons/7/episodes/1');
  if (rookieProbe && rookieProbe.languages.indexOf('english') >= 0 && rookieProbe.languages.indexOf('latino') < 0 && rookieProbe.hasHd) {
    pass('Sonda The Rookie T7:E1', JSON.stringify(rookieProbe));
  } else {
    fail('Sonda The Rookie T7:E1', JSON.stringify(rookieProbe));
  }

  await checkPlayable('The Rookie T7:E1 (fallback fiel)', { slug: 'series/79744/the-rookie/seasons/7/episodes/1', servers: {} }, 'latino', 'english');
  await checkPlayable('The Rookie T8:E1', { slug: 'series/79744/the-rookie/seasons/8/episodes/1', servers: {} }, 'latino');

  const dexter = byKey['poseidon:serie:1405'];
  const dex16 = dexter && dexter.seasons && dexter.seasons[0] && dexter.seasons[0].episodes[5];
  if (dex16) await checkPlayable('Dexter T1:E6', dex16, 'latino');
  else fail('Dexter T1:E6', 'no encontrado en public/poseidon.json');

  const monarch = byKey['poseidon:serie:202411'];
  const m11 = monarch && monarch.seasons && monarch.seasons[0] && monarch.seasons[0].episodes[0];
  const m17 = monarch && monarch.seasons && monarch.seasons[0] && monarch.seasons[0].episodes[6];
  if (m11) await checkPlayable('Monarch T1:E1', m11, 'latino');
  else fail('Monarch T1:E1', 'no encontrado en public/poseidon.json');
  if (m17) await checkPlayable('Monarch T1:E7 (rescate anti-502)', m17, 'latino');
  else fail('Monarch T1:E7', 'no encontrado en public/poseidon.json');

  const hope = byKey['poseidon:1058424'];
  if (hope) await checkPlayable('Hope: El primer impacto', hope, 'latino', 'latino');
  else fail('Hope: El primer impacto', 'no encontrado en public/poseidon.json');

  const liveSearchRes = await searchPoseidonLive('El rey Mono 2');
  const outsideMovie = liveSearchRes.find(x => x.type === 'movie' && !byKey[x.key]) || liveSearchRes.find(x => x.type === 'movie');
  if (outsideMovie) await checkPlayable('Búsqueda en vivo fuera de catálogo (' + outsideMovie.name + ')', outsideMovie, 'latino');
  else fail('Búsqueda en vivo', 'sin resultados para El rey Mono 2');

  const topLatest = (feed && feed.latestMovies || []).slice(0, 3);
  for (let i = 0; i < topLatest.length; i++) {
    await checkPlayable('Última #' + (i + 1) + ': ' + topLatest[i].name, topLatest[i], 'latino');
  }

  if (failures > 0) {
    console.error('VALIDACIÓN EN VIVO FALLIDA: ' + failures + ' error(es)');
    process.exit(1);
  }
  console.log('TODAS LAS VALIDACIONES EN VIVO PASARON');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
