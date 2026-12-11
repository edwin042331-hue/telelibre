// Fondo difuminado de la portada y de las fichas. Desenfocar por CSS una imagen a pantalla completa es de lo más pesado
// que se le puede pedir a una TV (lo repite en cada cuadro). Aquí la imagen se pinta en un lienzo diminuto y, al estirarlo
// hasta su tamaño, sale difuminada sola.
import { h } from './dom.js';

const W = 160;
const H = 90;
const SOFT = [[8, 0], [-8, 0], [0, 8], [0, -8], [4, 4], [-4, -4]];

// ratio: ancho entre alto del espacio que ocupa en pantalla.
export function createBackdrop(cls, ratio) {
  const el = h('canvas', { class: cls, width: String(W), height: String(H) });
  const tiny = h('canvas', { width: '32', height: '18' });
  const big = el.getContext('2d');
  const small = tiny.getContext('2d');
  let wanted = null;

  function clear() {
    big.globalAlpha = 1;
    big.clearRect(0, 0, W, H);
  }

  // Pinta una imagen que ya cargó, recortando lo que sobre para no deformarla.
  function paint(img) {
    const w = img.naturalWidth;
    const t = img.naturalHeight;
    clear();
    if (!w || !t) return;
    const sw = Math.min(w, t * ratio);
    const sh = Math.min(t, w / ratio);
    try {
      big.drawImage(img, (w - sw) / 2, (t - sh) / 2, sw, sh, 0, 0, W, H);
      small.clearRect(0, 0, 32, 18);
      small.drawImage(el, 0, 0, 32, 18);
      clear();
      big.drawImage(tiny, 0, 0, W, H);
      // Unas pasadas corridas para que no se note la cuadrícula al estirarlo.
      big.globalAlpha = 0.4;
      SOFT.forEach(d => big.drawImage(el, d[0], d[1]));
    } catch (e) {
      clear();
    }
  }

  // Trae una imagen y la pinta.
  function load(url) {
    clear();
    wanted = url || null;
    if (!url) return;
    const img = new Image();
    img.onload = () => { if (wanted === url) paint(img); };
    img.src = url;
  }

  return { el, paint, load, clear };
}
