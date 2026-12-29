// Vigilante de la reproducción: lógica pura (sin DOM) para decidir qué hacer cuando el video se corta, salta o se desfasa.
// Regla de oro: mientras sigan llegando datos NO se toca nada. Cambiar de calidad o de servidor en pleno corte tira a la
// basura lo ya descargado, vacía el búfer y termina en congelamientos, saltos solos y voz desfasada.

/** Segundos de video que conviene acumular antes de seguir: cada corte seguido pide más colchón (un corte largo cansa menos que diez cortos). */
export function rebufferGoal(recentCuts, opts) {
  const live = !!(opts && opts.live);
  if (live) return recentCuts > 1 ? 4 : 2;
  const seg = opts && opts.segDuration > 0 ? Math.min(15, Math.max(2, opts.segDuration)) : 0;
  const wanted = recentCuts <= 1
    ? 8
    : (recentCuts === 2
      ? Math.max(16, seg ? Math.round(seg * 1.6) : 16)
      : Math.max(26, seg ? Math.round(seg * 2.5) : 26));
  // Nunca pedir más de lo que cabe en el búfer ni de lo que queda de película.
  const room = opts && opts.maxBuffer > 0 ? opts.maxBuffer * 0.7 : wanted;
  const left = opts && opts.remaining > 0 ? Math.max(0.5, opts.remaining - 0.5) : wanted;
  return Math.max(0.5, Math.min(wanted, room, left));
}

/**
 * Qué hacer mientras el video está detenido (arrancando o en un corte):
 * 'wait' siguen llegando datos · 'kick' se vuelve a pedir el trozo · 'dead' la fuente no responde.
 */
export function createStallWatch() {
  let since = 0;
  let lastBytes = -1;
  let lastMoveAt = 0;
  let kicks = 0;
  return {
    begin(now, bytes) {
      if (since) return;
      since = now;
      lastMoveAt = now;
      lastBytes = bytes;
      kicks = 0;
    },
    end() { since = 0; },
    isActive() { return since > 0; },
    elapsed(now) { return since ? now - since : 0; },
    // info: { bytes, live, starting, canFailover }
    check(now, info) {
      if (!since) return 'none';
      if (info.bytes !== lastBytes) { lastBytes = info.bytes; lastMoveAt = now; }
      const idle = now - lastMoveAt;
      // Al abrir con respaldo disponible se espera menos; al retomar o adelantar en frío se da más margen.
      const idleMax = info.starting
        ? (info.canFailover ? (info.resuming ? 14000 : 9000) : (info.live ? 18000 : (info.resuming ? 32000 : 25000)))
        : (info.live ? 7000 : (info.seeking ? 18000 : 10000));
      if (idle >= idleMax) {
        if (!info.starting && kicks < 1) { kicks++; lastMoveAt = now; return 'kick'; }
        return 'dead';
      }
      // Tope total al arrancar: evita esperas de 90-180 s cuando el servidor gotea bytes o hls.js reintenta seg[0].
      if (info.starting) {
        const startCap = info.canFailover
          ? (info.resuming ? 28000 : 20000)
          : (info.live ? 22000 : (info.resuming ? 45000 : 35000));
        if (now - since >= startCap) return 'dead';
      }
      // Llegan datos, pero a cuentagotas: si hay otra fuente vale la pena probarla.
      if (info.canFailover && now - since >= (info.live ? 25000 : 60000)) return 'dead';
      return 'wait';
    }
  };
}

/** Cortes de los últimos 3 minutos (para decidir el colchón y el tope de calidad). */
export function createCutCounter() {
  let cuts = [];
  return {
    reset() { cuts = []; },
    add(now) {
      cuts = cuts.filter(t => now - t < 180000);
      cuts.push(now);
      return cuts.length;
    }
  };
}

/**
 * Detecta cuando la película se adelanta sola (nadie tocó ◀ ▶). Devuelve la posición a la que hay que volver, o null.
 * Solo se vuelve una vez por lugar: si el video insiste en saltar ahí es que ese pedazo no existe en la fuente.
 */
export function createJumpGuard() {
  const LIMIT = 2.5;
  let lastT = -1;
  let lastAt = 0;
  let allowUntil = 0;
  let returned = [];
  return {
    reset() { lastT = -1; lastAt = 0; allowUntil = 0; returned = []; },
    // Un salto pedido (control, "omitir intro", retomar): no se vigila durante un momento.
    allow(now, ms) { allowUntil = Math.max(allowUntil, now + (ms || 3000)); lastT = -1; },
    onTime(t, now, rate) {
      const prevT = lastT;
      const prevAt = lastAt;
      lastT = t;
      lastAt = now;
      if (prevT < 1 || now < allowUntil) return null;
      const advance = t - prevT;
      const wall = Math.max(0, (now - prevAt) / 1000) * (rate || 1);
      if (advance <= wall + LIMIT) return null;
      if (returned.some(p => Math.abs(p - prevT) < 12)) return null;
      returned.push(prevT);
      lastT = prevT;
      allowUntil = now + 3000;
      return prevT;
    }
  };
}

/**
 * Vigila el desfase entre la imagen y la voz. Recibe, una vez por segundo, la diferencia entre el reloj del audio y la hora
 * del cuadro que está en pantalla. Solo actúa si el desfase es claro y sostenido, y se rinde si resincronizar no ayuda.
 */
export function createSyncWatch() {
  const LIMIT = 0.35;
  let bad = 0;
  let fixes = 0;
  let lastFixAt = 0;
  let off = false;
  return {
    reset() { bad = 0; fixes = 0; lastFixAt = 0; off = false; },
    // fps: cuadros por segundo reales; con muy pocos (diapositivas, video trabado) la medición no sirve.
    push(driftSec, fps, now) {
      if (off || !isFinite(driftSec) || fps < 10) { bad = 0; return false; }
      // Más de 5 s no es desfase: es que el televisor no informa bien la hora del cuadro.
      if (Math.abs(driftSec) < LIMIT || Math.abs(driftSec) > 5) { bad = 0; return false; }
      bad++;
      if (bad < 5) return false;
      bad = 0;
      // Ya se corrigió hace nada y sigue igual: en este televisor no sirve, no se insiste.
      if (lastFixAt && now - lastFixAt < 20000) { off = true; return false; }
      if (fixes >= 3) { off = true; return false; }
      fixes++;
      lastFixAt = now;
      return true;
    }
  };
}

/**
 * Calcula a qué segundo saltar cuando falta o está dañado un segmento aislado (p. ej. seg0 = 404).
 * Devuelve -1 si no hay fragmento válido o si el salto caería ya en los créditos finales.
 */
export function skipTargetForFrag(frag, totalDuration) {
  if (!frag || !isFinite(frag.start)) return -1;
  const dur = (isFinite(frag.duration) && frag.duration > 0) ? frag.duration : 10;
  const target = frag.start + Math.max(4, Math.min(20, dur)) + 0.4;
  if (totalDuration > 0 && target >= totalDuration - 6) return -1;
  return target;
}

/**
 * Busca un punto seguro en el búfer tras un adelanto o bloqueo del decodificador:
 * - Si hay un pequeño hueco PTS justo delante (<= 2 s), salta al inicio real del trozo descargado.
 * - Si el decodificador quedó trabado dentro de un rango válido, avanza 150 ms al siguiente cuadro.
 */
export function findBufferGapTarget(ranges, t, maxGapSec) {
  if (!Array.isArray(ranges) || !ranges.length || !isFinite(t)) return null;
  const limit = (typeof maxGapSec === 'number' && maxGapSec > 0) ? maxGapSec : 2.0;
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    if (!r || !(r.end > r.start)) continue;
    if (r.start > t + 0.02 && r.start <= t + limit && r.end - r.start > 0.3) {
      return Math.round((r.start + 0.05) * 1000) / 1000;
    }
  }
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    if (!r || !(r.end > r.start)) continue;
    if (t >= r.start - 0.02 && t < r.end - 0.3) {
      return Math.round(Math.min(r.end - 0.1, t + 0.15) * 1000) / 1000;
    }
  }
  return null;
}

/**
 * Detecta el fallo típico de WebView/MediaCodec en Android TV tras un salto: el audio avanza
 * (`currentTime` sube >= 2.2 s) pero los cuadros de video decodificados (`totalVideoFrames`) siguen congelados.
 * Solo se activa si la TV reporta cuadros reales (> 0) y se limita a 3 recuperaciones por intento.
 */
export function createVideoFreezeWatch() {
  let seenFrames = false;
  let anchorT = -1;
  let anchorFrames = -1;
  let fixes = 0;
  let lastFixAt = 0;
  let framesAtFix = -1;
  return {
    reset() {
      seenFrames = false;
      anchorT = -1;
      anchorFrames = -1;
      fixes = 0;
      lastFixAt = 0;
      framesAtFix = -1;
    },
    pause() {
      anchorT = -1;
      anchorFrames = -1;
    },
    push(t, totalFrames, now) {
      if (!isFinite(t) || !(totalFrames >= 0)) return false;
      if (totalFrames > 0) seenFrames = true;
      if (!seenFrames) return false;
      if (fixes > 0 && framesAtFix >= 0 && totalFrames - framesAtFix >= 600) {
        fixes = 0;
        framesAtFix = -1;
      }
      if (anchorT < 0 || totalFrames !== anchorFrames || t < anchorT || t - anchorT > 10) {
        anchorT = t;
        anchorFrames = totalFrames;
        return false;
      }
      if (t - anchorT >= 2.2) {
        anchorT = t;
        anchorFrames = totalFrames;
        if (fixes >= 3 || (lastFixAt && now - lastFixAt < 12000)) return false;
        fixes++;
        lastFixAt = now;
        framesAtFix = totalFrames;
        return true;
      }
      return false;
    }
  };
}

/**
 * Corrige al vuelo un fallo del empaquetador fMP4 de EarnSharing/StreamWish/VidHide/Vidara:
 * escribe PTS[0] (trueDts + firstCto) tanto en sidx.earliest_presentation_time como en
 * moof/traf/tfdt.baseMediaDecodeTime. Con trun v0 (CTO sin signo) y firstCto > 0 eso es
 * matemáticamente imposible en un stream conforme a ISO/IEC 14496-12 (min(PTS) > baseDts).
 * Resta firstCto a tfdt in-place sin BigInt ni getBigUint64 para compatibilidad ES5/Chromium 38.
 */
export function normalizeFmp4Tfdt(data) {
  if (!data) return false;
  var buf, baseOff, len;
  if (data instanceof ArrayBuffer || Object.prototype.toString.call(data) === '[object ArrayBuffer]') {
    buf = data;
    baseOff = 0;
    len = data.byteLength;
  } else if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(data)) {
    buf = data.buffer;
    baseOff = data.byteOffset;
    len = data.byteLength;
  } else {
    return false;
  }
  if (len < 64) return false;
  var dv = new DataView(buf, baseOff, len);
  if (dv.getUint8(0) === 0x47) return false;

  function readU64(o) {
    return dv.getUint32(o) * 4294967296 + dv.getUint32(o + 4);
  }
  function findBox(start, end, a, b, c, d) {
    var o = start;
    while (o + 8 <= end) {
      var sz = dv.getUint32(o);
      var hdr = 8;
      if (sz === 1) {
        if (o + 16 > end) break;
        sz = readU64(o + 8);
        hdr = 16;
      } else if (sz === 0) {
        sz = end - o;
      }
      if (sz < hdr || o + sz > end) break;
      if (dv.getUint8(o + 4) === a && dv.getUint8(o + 5) === b && dv.getUint8(o + 6) === c && dv.getUint8(o + 7) === d) {
        return { data: o + hdr, end: o + sz };
      }
      o += sz;
    }
    return null;
  }

  var sidx = findBox(0, len, 115, 105, 100, 120);
  var moof = findBox(0, len, 109, 111, 111, 102);
  if (!sidx || !moof) return false;
  if (findBox(moof.end, len, 109, 111, 111, 102)) return false;

  var traf = findBox(moof.data, moof.end, 116, 114, 97, 102);
  if (!traf) return false;
  if (findBox(traf.end, moof.end, 116, 114, 97, 102)) return false;

  var tfdt = findBox(traf.data, traf.end, 116, 102, 100, 116);
  var trun = findBox(traf.data, traf.end, 116, 114, 117, 110);
  if (!tfdt || !trun) return false;

  if (sidx.data + 16 > sidx.end) return false;
  var sidxVer = dv.getUint8(sidx.data);
  if (sidxVer !== 0 && sidxVer !== 1) return false;
  var sidxTs = dv.getUint32(sidx.data + 8);
  if (!(sidxTs > 0)) return false;
  var sidxEpt;
  if (sidxVer === 1) {
    if (sidx.data + 20 > sidx.end) return false;
    sidxEpt = readU64(sidx.data + 12);
  } else {
    sidxEpt = dv.getUint32(sidx.data + 12);
  }

  if (tfdt.data + 8 > tfdt.end) return false;
  var tfdtVer = dv.getUint8(tfdt.data);
  if (tfdtVer !== 0 && tfdtVer !== 1) return false;
  var baseDts;
  if (tfdtVer === 1) {
    if (tfdt.data + 12 > tfdt.end) return false;
    baseDts = readU64(tfdt.data + 4);
  } else {
    baseDts = dv.getUint32(tfdt.data + 4);
  }

  if (sidxEpt !== baseDts) return false;

  if (trun.data + 8 > trun.end) return false;
  var trunVer = dv.getUint8(trun.data);
  if (trunVer !== 0) return false;
  var trunFlags = (dv.getUint8(trun.data + 1) << 16) | (dv.getUint8(trun.data + 2) << 8) | dv.getUint8(trun.data + 3);
  if ((trunFlags & 0x000800) === 0) return false;
  var sampleCount = dv.getUint32(trun.data + 4);
  if (sampleCount < 1) return false;

  var p = trun.data + 8;
  if (trunFlags & 0x000001) p += 4;
  if (trunFlags & 0x000004) p += 4;
  if (trunFlags & 0x000100) p += 4;
  if (trunFlags & 0x000200) p += 4;
  if (trunFlags & 0x000400) p += 4;
  if (p + 4 > trun.end) return false;
  var firstCto = dv.getUint32(p);
  if (!(firstCto > 0) || firstCto > sidxTs || baseDts < firstCto) return false;

  var fixedDts = baseDts - firstCto;
  if (tfdtVer === 1) {
    dv.setUint32(tfdt.data + 4, Math.floor(fixedDts / 4294967296));
    dv.setUint32(tfdt.data + 8, fixedDts >>> 0);
  } else {
    dv.setUint32(tfdt.data + 4, fixedDts >>> 0);
  }
  return true;
}

/**
 * Envuelve el loader de fragmentos de hls.js mediante composición pura ES5 (sin class extends)
 * para ejecutar normalizeFmp4Tfdt antes de entregar los bytes al demuxer/MSE.
 */
export function createFmp4FixLoader(BaseLoader, onFix) {
  function Fmp4FixLoader(config) {
    this._inner = new BaseLoader(config);
  }
  Object.defineProperty(Fmp4FixLoader.prototype, 'context', {
    get: function () { return this._inner ? this._inner.context : null; },
    set: function (v) { if (this._inner) this._inner.context = v; }
  });
  Object.defineProperty(Fmp4FixLoader.prototype, 'stats', {
    get: function () { return this._inner ? this._inner.stats : null; },
    set: function (v) { if (this._inner) this._inner.stats = v; }
  });
  Fmp4FixLoader.prototype.load = function (context, config, callbacks) {
    var origSuccess = callbacks && callbacks.onSuccess;
    var wrapped = {};
    if (callbacks) {
      for (var k in callbacks) {
        if (Object.prototype.hasOwnProperty.call(callbacks, k)) wrapped[k] = callbacks[k];
      }
    }
    wrapped.onSuccess = function (response, stats, ctx, networkDetails) {
      if (response && response.data) {
        var fixed = false;
        try { fixed = normalizeFmp4Tfdt(response.data); } catch (e) { fixed = false; }
        if (fixed && typeof onFix === 'function') {
          try { onFix(); } catch (e) {}
        }
      }
      if (origSuccess) return origSuccess(response, stats, ctx, networkDetails);
    };
    return this._inner.load(context, config, wrapped);
  };
  Fmp4FixLoader.prototype.abort = function () {
    if (this._inner && this._inner.abort) return this._inner.abort();
  };
  Fmp4FixLoader.prototype.destroy = function () {
    if (this._inner && this._inner.destroy) this._inner.destroy();
    this._inner = null;
  };
  Fmp4FixLoader.prototype.getCacheAge = function () {
    return this._inner && this._inner.getCacheAge ? this._inner.getCacheAge() : null;
  };
  Fmp4FixLoader.prototype.getResponseHeader = function (name) {
    return this._inner && this._inner.getResponseHeader ? this._inner.getResponseHeader(name) : null;
  };
  Fmp4FixLoader.prototype.getAllResponseHeaders = function () {
    return this._inner && this._inner.getAllResponseHeaders ? this._inner.getAllResponseHeaders() : null;
  };
  return Fmp4FixLoader;
}
