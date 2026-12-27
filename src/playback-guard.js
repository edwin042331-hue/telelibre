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
  return {
    reset() {
      seenFrames = false;
      anchorT = -1;
      anchorFrames = -1;
      fixes = 0;
      lastFixAt = 0;
    },
    pause() {
      anchorT = -1;
      anchorFrames = -1;
    },
    push(t, totalFrames, now) {
      if (!isFinite(t) || !(totalFrames >= 0)) return false;
      if (totalFrames > 0) seenFrames = true;
      if (!seenFrames) return false;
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
        return true;
      }
      return false;
    }
  };
}
