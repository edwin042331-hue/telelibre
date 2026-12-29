// Reproducción sin cortes, saltos ni voz desfasada: la lógica pura del reproductor.
import test from 'node:test';
import assert from 'node:assert/strict';

const { createQualityGovernor, capLevelForScreen, buildHlsConfig } = await import('../src/player-attempts.js');
const { rebufferGoal, createStallWatch, createCutCounter, createJumpGuard, createSyncWatch, skipTargetForFrag, findBufferGapTarget, createVideoFreezeWatch, normalizeFmp4Tfdt, createFmp4FixLoader } = await import('../src/playback-guard.js');

const LEVELS = [
  { width: 640, height: 360, bitrate: 450000 },
  { width: 854, height: 480, bitrate: 900000 },
  { width: 1280, height: 720, bitrate: 1800000 },
  { width: 1920, height: 1080, bitrate: 3600000 }
];

test('calidad: un solo corte no baja nada; si se repite, baja el techo un escalón', () => {
  const g = createQualityGovernor();
  assert.equal(g.reset('auto', LEVELS, { width: 1920, height: 1080 }), -1);
  assert.equal(g.onCut(3, 1000), false);
  assert.equal(g.cap(), -1);
  assert.equal(g.onCut(3, 60000), true);
  assert.equal(g.cap(), 2);
  // Un corte suelto mucho después no cuenta como repetido.
  const h = createQualityGovernor();
  h.reset('auto', LEVELS);
  h.onCut(3, 1000);
  assert.equal(h.onCut(3, 1000 + 200000), false);
  assert.equal(h.cap(), -1);
});

test('calidad: sube de a un escalón solo tras un rato tranquilo y con internet de sobra', () => {
  const g = createQualityGovernor();
  g.reset('auto', LEVELS);
  g.onCut(2, 1000);
  g.onCut(2, 2000);
  assert.equal(g.cap(), 1);
  // Colchón corto: no cuenta como tranquilo.
  assert.equal(g.onTick(100, { bufferAheadSec: 8, bandwidthEstimate: 9000000 }), false);
  // Tranquilo, pero sin margen para 720p (1.8 Mbps x 1.65).
  assert.equal(g.onTick(50, { bufferAheadSec: 20, bandwidthEstimate: 2500000 }), false);
  assert.equal(g.onTick(1, { bufferAheadSec: 20, bandwidthEstimate: 3200000 }), true);
  assert.equal(g.cap(), 2);
  assert.equal(g.onTick(50, { bufferAheadSec: 20, bandwidthEstimate: 9000000 }), true);
  assert.equal(g.cap(), -1);
  // En vivo el colchón es más corto por naturaleza.
  g.onCut(2, 3000);
  g.onCut(2, 4000);
  assert.equal(g.onTick(400, { bufferAheadSec: 8, enough: 6, bandwidthEstimate: 9000000 }), true);
});

test('calidad: pantalla, ahorro de datos y "máxima calidad"', () => {
  assert.equal(capLevelForScreen(LEVELS, 1280, 720), 2);
  assert.equal(capLevelForScreen(LEVELS, 1920, 1080), -1);
  assert.equal(capLevelForScreen([{ height: 360 }, { height: 720 }], 1280, 720), -1);
  const g = createQualityGovernor();
  assert.equal(g.reset('saver', LEVELS, { width: 1920, height: 1080 }), 1);
  assert.equal(g.reset('hd', LEVELS, { width: 1280, height: 720 }), -1);
  g.onCut(3, 1);
  assert.equal(g.onCut(3, 2), false);
  // Una TV que bota cuadros dos veces seguidas baja un escalón; con pocos cuadros medidos, no se opina.
  g.reset('auto', LEVELS);
  assert.equal(g.onFrames(40, 50, 3), false);
  assert.equal(g.onFrames(60, 150, 3), false);
  assert.equal(g.onFrames(60, 150, 3), true);
  assert.equal(g.cap(), 2);
  // Con una sola calidad no hay nada que bajar.
  g.reset('auto', [LEVELS[2]]);
  g.onCut(0, 1);
  assert.equal(g.onCut(0, 2), false);
});

test('corte: cada uno seguido pide más colchón, sin pasarse de lo que cabe o queda', () => {
  assert.equal(rebufferGoal(1, {}), 8);
  assert.equal(rebufferGoal(2, {}), 16);
  assert.equal(rebufferGoal(5, {}), 26);
  assert.equal(rebufferGoal(2, { segDuration: 10 }), 16);
  assert.equal(rebufferGoal(3, { segDuration: 10 }), 26);
  assert.equal(rebufferGoal(2, { segDuration: 12 }), 19);
  assert.equal(rebufferGoal(5, { maxBuffer: 20 }), 14);
  assert.equal(rebufferGoal(5, { remaining: 3 }), 2.5);
  assert.equal(rebufferGoal(1, { live: true }), 2);
  assert.equal(rebufferGoal(2, { live: true }), 4);
  const c = createCutCounter();
  assert.equal(c.add(0), 1);
  assert.equal(c.add(1000), 2);
  assert.equal(c.add(400000), 1);
});

test('config HLS: colchón amplio VOD en Android TV, conservador en TV antigua y acotado en vivo', () => {
  const tvVod = buildHlsConfig({ mode: 'movie', qualityMode: 'auto', isLiteTV: false });
  assert.equal(tvVod.maxBufferLength, 60);
  assert.equal(tvVod.maxMaxBufferLength, 120);
  assert.equal(tvVod.maxBufferSize, 60000000);
  assert.equal(tvVod.frontBufferFlushThreshold, Infinity);
  assert.equal(tvVod.highBufferWatchdogPeriod, 1);
  assert.equal(tvVod.nudgeMaxRetry, 8);

  const liteVod = buildHlsConfig({ mode: 'movie', qualityMode: 'auto', isLiteTV: true });
  assert.equal(liteVod.maxBufferLength, 24);
  assert.equal(liteVod.maxBufferSize, 20000000);
  assert.equal(liteVod.backBufferLength, 10);

  const liveCfg = buildHlsConfig({ mode: 'live', qualityMode: 'auto', isLiteTV: false });
  assert.equal(liveCfg.frontBufferFlushThreshold, 60);

  const resumeCfg = buildHlsConfig({ mode: 'movie', qualityMode: 'auto', isLiteTV: false, startAt: 1200 });
  assert.equal(resumeCfg.fragLoadPolicy.default.maxTimeToFirstByteMs, 22000);
});

test('parado: mientras lleguen datos se espera; si no llega nada, se reintenta y luego se da por muerto', () => {
  const w = createStallWatch();
  assert.equal(w.check(0, { bytes: 0 }), 'none');
  w.begin(1000, 0);
  let t = 1000;
  for (let i = 1; i <= 60; i++) { t += 1000; assert.equal(w.check(t, { bytes: i * 500 }), 'wait'); }
  assert.equal(w.check(t + 9000, { bytes: 30000 }), 'wait');
  assert.equal(w.check(t + 10100, { bytes: 30000 }), 'kick');
  assert.equal(w.check(t + 15000, { bytes: 30000 }), 'wait');
  assert.equal(w.check(t + 21000, { bytes: 30000 }), 'dead');
  // Al abrir: con otro servidor disponible se espera menos que sin él.
  const a = createStallWatch();
  a.begin(1, 0);
  assert.equal(a.check(13000, { bytes: 0, starting: true, canFailover: true }), 'dead');
  const b = createStallWatch();
  b.begin(1, 0);
  assert.equal(b.check(13000, { bytes: 0, starting: true, canFailover: false }), 'wait');
  assert.equal(b.check(26000, { bytes: 0, starting: true, canFailover: false }), 'dead');
  // Retomar (resuming: true): más margen tanto con otro servidor como sin él.
  const rf = createStallWatch();
  rf.begin(1, 0);
  assert.equal(rf.check(12000, { bytes: 0, starting: true, resuming: true, canFailover: true }), 'wait');
  assert.equal(rf.check(14500, { bytes: 0, starting: true, resuming: true, canFailover: true }), 'dead');
  const rs = createStallWatch();
  rs.begin(1, 0);
  assert.equal(rs.check(27000, { bytes: 0, starting: true, resuming: true, canFailover: false }), 'wait');
  assert.equal(rs.check(32500, { bytes: 0, starting: true, resuming: true, canFailover: false }), 'dead');
  // Salto en frío (seeking: true): da 18 s antes de kick para no abortar segmentos largos.
  const sk = createStallWatch();
  sk.begin(1000, 0);
  assert.equal(sk.check(12000, { bytes: 0, seeking: true }), 'wait');
  assert.equal(sk.check(19500, { bytes: 0, seeking: true }), 'kick');
  assert.equal(sk.check(38000, { bytes: 0, seeking: true }), 'dead');
  // Tope total al arrancar con bytes goteando (evita esperas eternas en seg[0]).
  const checkStartCap = (opts, waitAtSec, deadAtSec) => {
    const sw = createStallWatch();
    sw.begin(1, 0);
    for (let s = 1; s <= waitAtSec; s++) {
      assert.equal(sw.check(1 + s * 1000, Object.assign({ bytes: s * 100, starting: true }, opts)), 'wait');
    }
    assert.equal(sw.check(1 + deadAtSec * 1000, Object.assign({ bytes: deadAtSec * 100, starting: true }, opts)), 'dead');
  };
  checkStartCap({ canFailover: true }, 19, 20);
  checkStartCap({ resuming: true, canFailover: true }, 27, 28);
  checkStartCap({ canFailover: false }, 34, 35);
  checkStartCap({ resuming: true, canFailover: false }, 44, 45);
});

test('saltos: la película no se adelanta sola, pero los adelantos del usuario se respetan', () => {
  const g = createJumpGuard();
  let now = 1000;
  for (let t = 100; t < 105; t += 0.25) { now += 250; assert.equal(g.onTime(t, now, 1), null); }
  now += 250;
  assert.equal(g.onTime(130, now, 1), 104.75);
  // Si insiste en el mismo lugar es que ese pedazo no existe: se acepta.
  now += 5000;
  assert.equal(g.onTime(104.9, now, 1), null);
  now += 250;
  assert.equal(g.onTime(130, now, 1), null);
  // Pedido con el control.
  const u = createJumpGuard();
  u.onTime(50, 1000, 1);
  u.onTime(50.2, 1200, 1);
  u.allow(1300, 4000);
  assert.equal(u.onTime(650, 1500, 1), null);
  assert.equal(u.onTime(650.3, 9000, 1), null);
  // La TV estuvo congelada 20 s pero el reloj también avanzó: no es un salto.
  const s = createJumpGuard();
  s.onTime(50, 1000, 1);
  assert.equal(s.onTime(70, 21000, 1), null);
});

test('voz: resincroniza solo con un desfase claro y sostenido, y se rinde si no sirve', () => {
  const w = createSyncWatch();
  let now = 0;
  const push = (d, n, fps) => { let r = false; for (let i = 0; i < n; i++) { now += 1000; r = w.push(d, fps || 24, now) || r; } return r; };
  assert.equal(push(0.05, 30), false);
  assert.equal(push(0.8, 4), false);
  assert.equal(push(0.02, 1), false);
  assert.equal(push(0.8, 5), true);
  // Sigue igual a los pocos segundos: en esta TV no sirve, no molestar más.
  assert.equal(push(0.8, 60), false);
  w.reset();
  assert.equal(push(40, 30), false);
  assert.equal(push(0.8, 30, 3), false);
});

test('fragmento caído: skipTargetForFrag salta el trozo roto sin pasarse del final', () => {
  assert.equal(skipTargetForFrag({ start: 0, duration: 10 }, 2700), 10.4);
  assert.equal(skipTargetForFrag({ start: 2685, duration: 10 }, 2700), -1);
  assert.equal(skipTargetForFrag(null, 2700), -1);
});

test('adelanto: salta huecos cortos PTS tras seek y destraba cuadro sin brincar escenas', () => {
  assert.equal(findBufferGapTarget([{ start: 600.35, end: 606.35 }], 600.0), 600.4);
  assert.equal(findBufferGapTarget([{ start: 100, end: 120 }], 105), 105.15);
  assert.equal(findBufferGapTarget([{ start: 605, end: 615 }], 600), null);
  assert.equal(findBufferGapTarget([], 100), null);
  // Con maxGapSec explícito puentea huecos de 20s tras saltar fragmentos 404 por delante, manteniendo 2.0s por defecto
  assert.equal(findBufferGapTarget([{ start: 50.0, end: 80.0 }], 30.0), null);
  assert.equal(findBufferGapTarget([{ start: 50.0, end: 80.0 }], 30.0, 30), 50.05);
});

test('imagen congelada con audio andando: detecta cuadros quietos y respeta TVs sin métrica ni pausa', () => {
  const fw = createVideoFreezeWatch();
  // Si la TV siempre devuelve 0 cuadros, no dispara falsos positivos.
  assert.equal(fw.push(10, 0, 1000), false);
  assert.equal(fw.push(15, 0, 6000), false);
  // Reproducción normal (cuadros avanzando): nunca dispara.
  assert.equal(fw.push(20, 100, 7000), false);
  assert.equal(fw.push(22.5, 160, 9500), false);
  // Audio avanza 2.4 s con totalVideoFrames congelado en 160 -> dispara recuperación.
  assert.equal(fw.push(24.9, 160, 11900), true);
  // Throttling de 12 s entre recuperaciones consecutivas.
  assert.equal(fw.push(27.5, 160, 14500), false);
  // pause() limpia el ancla al hacer seek/reattach manual.
  fw.pause();
  assert.equal(fw.push(120, 160, 26000), false);
  assert.equal(fw.push(122.4, 160, 28400), true);
  // Máximo 3 recuperaciones por intento.
  fw.pause();
  fw.push(130, 160, 42000);
  assert.equal(fw.push(132.5, 160, 44500), true);
  fw.pause();
  fw.push(140, 160, 60000);
  assert.equal(fw.push(142.5, 160, 62500), false);
  // Tras >= 600 cuadros sanos decodificados (~25 s), se reinicia el presupuesto de recuperaciones.
  assert.equal(fw.push(170, 760, 90000), false);
  assert.equal(fw.push(172.5, 760, 92500), true);
});

function buildBox(type, payload) {
  const out = new Uint8Array(8 + payload.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function concatBytes(parts) {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

function buildSynthFmp4(opts) {
  const sidxVer = opts.sidxVer || 0;
  const tfdtVer = opts.tfdtVer || 0;
  const trunVer = opts.trunVer || 0;
  const trunFlags = opts.trunFlags !== undefined ? opts.trunFlags : 0x000900;
  const timescale = opts.timescale || 90000;
  const sidxEpt = opts.sidxEpt !== undefined ? opts.sidxEpt : 0;
  const tfdtVal = opts.tfdtVal !== undefined ? opts.tfdtVal : 0;
  const firstCto = opts.firstCto !== undefined ? opts.firstCto : 0;
  const sampleDur = opts.sampleDur || 3754;
  const sampleCount = opts.sampleCount !== undefined ? opts.sampleCount : 1;

  const styp = buildBox('styp', new Uint8Array(16));
  const sidxPayload = new Uint8Array(sidxVer === 1 ? 28 : 20);
  const sdv = new DataView(sidxPayload.buffer);
  sdv.setUint8(0, sidxVer);
  sdv.setUint32(8, timescale);
  if (sidxVer === 1) {
    sdv.setUint32(12, Math.floor(sidxEpt / 4294967296));
    sdv.setUint32(16, sidxEpt >>> 0);
  } else {
    sdv.setUint32(12, sidxEpt >>> 0);
  }
  const sidx = buildBox('sidx', sidxPayload);

  const tfdtPayload = new Uint8Array(tfdtVer === 1 ? 12 : 8);
  const tdv = new DataView(tfdtPayload.buffer);
  tdv.setUint8(0, tfdtVer);
  if (tfdtVer === 1) {
    tdv.setUint32(4, Math.floor(tfdtVal / 4294967296));
    tdv.setUint32(8, tfdtVal >>> 0);
  } else {
    tdv.setUint32(4, tfdtVal >>> 0);
  }
  const tfdt = buildBox('tfdt', tfdtPayload);

  const optFields =
    ((trunFlags & 0x000001) ? 4 : 0) +
    ((trunFlags & 0x000004) ? 4 : 0);
  const perSample =
    ((trunFlags & 0x000100) ? 4 : 0) +
    ((trunFlags & 0x000200) ? 4 : 0) +
    ((trunFlags & 0x000400) ? 4 : 0) +
    ((trunFlags & 0x000800) ? 4 : 0);
  const trunPayload = new Uint8Array(8 + optFields + sampleCount * perSample);
  const trdv = new DataView(trunPayload.buffer);
  trdv.setUint8(0, trunVer);
  trdv.setUint8(1, (trunFlags >> 16) & 0xff);
  trdv.setUint8(2, (trunFlags >> 8) & 0xff);
  trdv.setUint8(3, trunFlags & 0xff);
  trdv.setUint32(4, sampleCount);
  let p = 8 + optFields;
  if (sampleCount > 0) {
    if (trunFlags & 0x000100) { trdv.setUint32(p, sampleDur); p += 4; }
    if (trunFlags & 0x000200) p += 4;
    if (trunFlags & 0x000400) p += 4;
    if (trunFlags & 0x000800) {
      if (trunVer === 0) trdv.setUint32(p, firstCto >>> 0);
      else trdv.setInt32(p, firstCto | 0);
    }
  }
  const trun = buildBox('trun', trunPayload);

  const traf = buildBox('traf', concatBytes([tfdt, trun]));
  const extraTraf = opts.doubleTraf ? traf : new Uint8Array(0);
  const moof = buildBox('moof', concatBytes([traf, extraTraf]));
  const extraMoof = opts.doubleMoof ? moof : new Uint8Array(0);
  const mdat = buildBox('mdat', new Uint8Array(16));
  const seg = concatBytes([styp, sidx, moof, extraMoof, mdat]);
  return { seg, tfdtOffset: styp.length + sidx.length + 8 + 8 + 8 };
}

function readTfdtValue(seg, tfdtOffset, ver) {
  const dv = new DataView(seg.buffer, seg.byteOffset + tfdtOffset, 12);
  return ver === 1
    ? dv.getUint32(4) * 4294967296 + dv.getUint32(8)
    : dv.getUint32(4);
}

test('fMP4 tfdt: corrige v0 32-bit y v1 64-bit, es idempotente y deja segmentos continuos al tick', () => {
  const s1 = buildSynthFmp4({ sidxEpt: 1445194, tfdtVal: 1445194, firstCto: 3754 });
  assert.equal(normalizeFmp4Tfdt(s1.seg.buffer), true);
  assert.equal(readTfdtValue(s1.seg, s1.tfdtOffset, 0), 1441440);
  // Segunda pasada sobre el mismo segmento: ya sano, no vuelve a tocar.
  assert.equal(normalizeFmp4Tfdt(s1.seg.buffer), false);

  // Segmento con tfdt v1 (64-bit) y sidx v1 (> 2^32 ticks).
  const base64 = 5000000000;
  const s64 = buildSynthFmp4({ sidxVer: 1, tfdtVer: 1, sidxEpt: base64, tfdtVal: base64, firstCto: 7507 });
  assert.equal(normalizeFmp4Tfdt(s64.seg.buffer), true);
  assert.equal(readTfdtValue(s64.seg, s64.tfdtOffset, 1), base64 - 7507);
  assert.equal(normalizeFmp4Tfdt(s64.seg.buffer), false);

  // Segmentos consecutivos con CTO distinto quedan continuos al tick exacto.
  const segA = buildSynthFmp4({ sidxEpt: 720720 + 7507, tfdtVal: 720720 + 7507, firstCto: 7507 });
  const segB = buildSynthFmp4({ sidxEpt: 1441440 + 3754, tfdtVal: 1441440 + 3754, firstCto: 3754 });
  assert.equal(normalizeFmp4Tfdt(segA.seg), true);
  assert.equal(normalizeFmp4Tfdt(segB.seg), true);
  assert.equal(readTfdtValue(segA.seg, segA.tfdtOffset, 0) + 720720, readTfdtValue(segB.seg, segB.tfdtOffset, 0));

  // Uint8Array con byteOffset > 0.
  const padded = new Uint8Array(s1.seg.length + 13);
  const broken = buildSynthFmp4({ sidxEpt: 728227, tfdtVal: 728227, firstCto: 7507 });
  padded.set(broken.seg, 13);
  const view = padded.subarray(13, 13 + broken.seg.length);
  assert.equal(normalizeFmp4Tfdt(view), true);
  assert.equal(readTfdtValue(view, broken.tfdtOffset, 0), 720720);
});

test('fMP4 tfdt: cero falsos positivos en streams sanos, audio, TS o buffers inválidos', () => {
  const cases = [
    // Stream sano ISO/IEC 14496-12: sidxEpt === tfdt + firstCto.
    buildSynthFmp4({ sidxEpt: 1003754, tfdtVal: 1000000, firstCto: 3754 }),
    // trun v1 (CTO con signo).
    buildSynthFmp4({ trunVer: 1, sidxEpt: 1003754, tfdtVal: 1003754, firstCto: 3754 }),
    // Audio sin flag CTO (0x000800).
    buildSynthFmp4({ trunFlags: 0x000100, sidxEpt: 1000000, tfdtVal: 1000000, firstCto: 0 }),
    // firstCto === 0.
    buildSynthFmp4({ sidxEpt: 1000000, tfdtVal: 1000000, firstCto: 0 }),
    // firstCto > timescale.
    buildSynthFmp4({ timescale: 90000, sidxEpt: 200000, tfdtVal: 200000, firstCto: 90001 }),
    // baseDts < firstCto.
    buildSynthFmp4({ sidxEpt: 1000, tfdtVal: 1000, firstCto: 3754 }),
    // Doble moof y doble traf.
    buildSynthFmp4({ doubleMoof: true, sidxEpt: 1003754, tfdtVal: 1003754, firstCto: 3754 }),
    buildSynthFmp4({ doubleTraf: true, sidxEpt: 1003754, tfdtVal: 1003754, firstCto: 3754 })
  ];
  for (const c of cases) {
    const before = c.seg.slice();
    assert.equal(normalizeFmp4Tfdt(c.seg), false);
    assert.deepEqual(c.seg, before);
  }
  // MPEG-TS (sync byte 0x47), vacío, truncado y tipos no válidos.
  const ts = new Uint8Array(188);
  ts[0] = 0x47;
  assert.equal(normalizeFmp4Tfdt(ts.buffer), false);
  assert.equal(normalizeFmp4Tfdt(new ArrayBuffer(0)), false);
  assert.equal(normalizeFmp4Tfdt(new ArrayBuffer(32)), false);
  assert.equal(normalizeFmp4Tfdt(null), false);
  assert.equal(normalizeFmp4Tfdt('string'), false);
});

test('createFmp4FixLoader: delega interfaz ES5 de hls.js y normaliza segmentos al vuelo', () => {
  const calls = [];
  function FakeLoader(cfg) {
    this.cfg = cfg;
    this.context = { url: 'seg.woff2' };
    this.stats = { loaded: 0 };
  }
  FakeLoader.prototype.load = function (ctx, cfg, cb) {
    calls.push('load');
    const broken = buildSynthFmp4({ sidxEpt: 728227, tfdtVal: 728227, firstCto: 7507 });
    cb.onSuccess({ data: broken.seg.buffer }, this.stats, ctx, null);
    this._last = { data: broken.seg, offset: broken.tfdtOffset };
  };
  FakeLoader.prototype.abort = function () { calls.push('abort'); return 'aborted'; };
  FakeLoader.prototype.destroy = function () { calls.push('destroy'); };
  FakeLoader.prototype.getCacheAge = function () { return 42; };
  FakeLoader.prototype.getResponseHeader = function (n) { return 'h:' + n; };
  FakeLoader.prototype.getAllResponseHeaders = function () { return 'x-a: 1'; };

  let fixes = 0;
  let received = null;
  const Wrapped = createFmp4FixLoader(FakeLoader, () => { fixes++; });
  const loader = new Wrapped({ test: 1 });
  assert.equal(loader.context.url, 'seg.woff2');
  loader.context = { url: 'seg2.woff2' };
  assert.equal(loader.context.url, 'seg2.woff2');
  assert.deepEqual(loader.stats, { loaded: 0 });
  loader.stats = { loaded: 100 };
  assert.deepEqual(loader.stats, { loaded: 100 });
  assert.equal(loader.getCacheAge(), 42);
  assert.equal(loader.getResponseHeader('etag'), 'h:etag');
  assert.equal(loader.getAllResponseHeaders(), 'x-a: 1');
  loader.load({ url: 'seg2.woff2' }, {}, { onSuccess: (resp) => { received = resp; } });
  assert.equal(fixes, 1);
  assert.ok(received && received.data instanceof ArrayBuffer);
  assert.equal(loader.abort(), 'aborted');
  loader.destroy();
  assert.equal(loader.context, null);
  assert.equal(loader.stats, null);
  assert.deepEqual(calls, ['load', 'abort', 'destroy']);
});
