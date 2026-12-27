// Reproducción sin cortes, saltos ni voz desfasada: la lógica pura del reproductor.
import test from 'node:test';
import assert from 'node:assert/strict';

const { createQualityGovernor, capLevelForScreen, buildHlsConfig } = await import('../src/player-attempts.js');
const { rebufferGoal, createStallWatch, createCutCounter, createJumpGuard, createSyncWatch, skipTargetForFrag, findBufferGapTarget, createVideoFreezeWatch } = await import('../src/playback-guard.js');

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
});
