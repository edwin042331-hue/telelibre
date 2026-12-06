// Ingesta completa de Monarch: Legado de monstruos y reparación no destructiva de slugs, imágenes y servidores en series.
import fs from 'node:fs';
import path from 'node:path';
import { fetchLiveServers } from '../src/resolvers.js';
import {
  resizeTmdbImage,
  normalizeServerList,
  normalizeEntryAssets,
  orderLanguages,
  pickPrimaryStream,
  normalizeGenres
} from './upgrade-poseidon-catalog.mjs';

const BASE = 'https://www.poseidonhd2.co';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
};

async function fetchNextData(url, timeoutMs = 8000) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) throw new Error('Sin __NEXT_DATA__');
  return JSON.parse(match[1]);
}

function normTitle(s) {
  return String(s || '').toLowerCase()
    .replace(/[áàäâ]/g, 'a').replace(/[éèëê]/g, 'e')
    .replace(/[íìïî]/g, 'i').replace(/[óòöô]/g, 'o')
    .replace(/[úùüû]/g, 'u').replace(/[^a-z0-9]+/g, ' ').trim();
}

async function pMap(items, fn, concurrency = 6) {
  const out = [];
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return out;
}

async function findSeriesSlug(series) {
  const tmdbId = String(series.key || '').replace('poseidon:serie:', '');
  const expected = normTitle(series.name);
  try {
    const data = await fetchNextData(`${BASE}/search?q=${encodeURIComponent(series.name.trim())}`, 6000);
    const list = (data.props?.pageProps?.movies || []).filter(m => m && m.url && m.url.slug && String(m.url.slug).startsWith('serie'));
    const found = list.find(m => String(m.TMDbId || m.id || '') === tmdbId) ||
                  list.find(m => normTitle(m.titles?.name || m.title || '') === expected) ||
                  list[0];
    return found ? found.url.slug : '';
  } catch (e) {
    return '';
  }
}

async function ingestMonarch() {
  const slug = 'series/202411/monarch-legado-de-monstruos';
  const data = await fetchNextData(`${BASE}/serie/202411/monarch-legado-de-monstruos`, 9000);
  const ts = data.props?.pageProps?.thisSerie || {};
  const seasonsRaw = (ts.seasons || []).filter(sz => sz.number > 0 && Array.isArray(sz.episodes) && sz.episodes.length > 0);
  if (!seasonsRaw.length) throw new Error('No se encontraron temporadas para Monarch');

  const seriesTitle = ts.titles?.name || 'Monarch: Legado de monstruos';
  const poster = resizeTmdbImage(ts.images?.poster || '', 'w342');
  const art = resizeTmdbImage(ts.images?.backdrop || ts.images?.poster || '', 'w780');
  const year = parseInt((ts.releaseDate || '').slice(0, 4), 10) || 2023;
  const score = Number(ts.rate && ts.rate.average);

  const seasons = [];
  for (const sz of seasonsRaw) {
    const eps = await pMap(sz.episodes, async ep => {
      const epNum = ep.number || 1;
      const szNum = sz.number || 1;
      const epSlug = (ep.url && ep.url.slug) || `${slug}/seasons/${szNum}/episodes/${epNum}`;
      const rawServers = await fetchLiveServers(epSlug, 7000).catch(() => ({})) || {};
      const cleanServers = {};
      Object.keys(rawServers).forEach(k => {
        const list = normalizeServerList(rawServers[k]);
        if (list.length) cleanServers[k] = list;
      });
      const languages = orderLanguages(cleanServers);
      const stream = pickPrimaryStream(cleanServers);
      const epPoster = resizeTmdbImage(ep.image || poster, 'w342') || poster;
      return {
        type: 'episode',
        key: `poseidon:ep:${ep.TMDbId || ('202411-' + szNum + '-' + epNum)}`,
        seriesKey: 'poseidon:serie:202411',
        seriesName: seriesTitle,
        season: szNum,
        number: epNum,
        title: ep.title || ep.name || `Episodio ${epNum}`,
        name: `${seriesTitle} · T${szNum}:E${epNum}`,
        description: ep.overview || ep.description || '',
        runtime: (ep.runtime || 48) * 60,
        poster: epPoster,
        art: art || epPoster,
        src: 'poseidon',
        slug: epSlug,
        languages: languages.length ? languages : ['latino'],
        servers: cleanServers,
        stream,
        url: stream
      };
    }, 6);
    seasons.push({ number: sz.number, episodes: eps });
  }

  return normalizeEntryAssets({
    key: 'poseidon:serie:202411',
    type: 'series',
    src: 'poseidon',
    slug,
    name: seriesTitle,
    year,
    rating: Number.isFinite(score) && score > 0 && score <= 10 ? Math.round(score * 10) / 10 : 0,
    poster,
    art,
    img: poster,
    genre: 'Ciencia Ficción',
    genres: normalizeGenres(ts.genres, ['series', 'scifi', 'aventura']),
    summary: ts.overview || '',
    overview: ts.overview || '',
    seasonsCount: seasons.length,
    seasons
  });
}

async function main() {
  const catalogPath = path.resolve('public/poseidon.json');
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));

  console.log('1. Ingestando Monarch: Legado de monstruos (202411)...');
  const monarch = await ingestMonarch();
  const monarchEps = monarch.seasons.reduce((n, s) => n + s.episodes.length, 0);
  const monarchStreams = monarch.seasons.reduce((n, s) => n + s.episodes.filter(e => e.stream).length, 0);
  console.log(`   Monarch: ${monarch.seasons.length} temporadas, ${monarchEps} episodios (${monarchStreams} con stream primario).`);

  // Quitar copia previa de Monarch si existía e insertarla al inicio de las series
  const withoutMonarch = catalog.filter(x => x.key !== 'poseidon:serie:202411');
  const firstSeriesIdx = withoutMonarch.findIndex(x => x.type === 'series');
  if (firstSeriesIdx >= 0) withoutMonarch.splice(firstSeriesIdx, 0, monarch);
  else withoutMonarch.push(monarch);

  console.log('2. Reparando slugs, imágenes y servidores en las demás series...');
  let slugsRepaired = 0;
  let epSlugsRepaired = 0;

  for (let idx = 0; idx < withoutMonarch.length; idx++) {
    const item = withoutMonarch[idx];
    if (item.type !== 'series') {
      withoutMonarch[idx] = normalizeEntryAssets(item);
      continue;
    }
    if (!item.slug) {
      const foundSlug = await findSeriesSlug(item);
      if (foundSlug) {
        item.slug = foundSlug;
        slugsRepaired++;
      }
    }
    const baseEpSlug = item.slug ? item.slug.replace(/^serie\//, 'series/') : '';
    if (baseEpSlug && Array.isArray(item.seasons)) {
      item.seasons.forEach(sz => {
        (sz.episodes || []).forEach(ep => {
          if (!ep.slug) {
            ep.slug = `${baseEpSlug}/seasons/${ep.season || sz.number}/episodes/${ep.number}`;
            epSlugsRepaired++;
          }
        });
      });
    }
    withoutMonarch[idx] = normalizeEntryAssets(item);
  }

  fs.writeFileSync(catalogPath, JSON.stringify(withoutMonarch, null, 2), 'utf8');
  console.log(`✓ Listo: ${withoutMonarch.length} títulos. Slugs de series reparados: ${slugsRepaired}. Slugs de episodios reparados: ${epSlugsRepaired}.`);
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
