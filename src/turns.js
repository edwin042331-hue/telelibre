// Trabajos grandes sin trabar la TV y sin llenarle la memoria.

const TURN = 14;

// Leer de corrido una lista de 11,000 canales congelaba el control varios segundos. Por turnos, entre pedazo y pedazo
// la TV atiende el control y sigue dibujando. step() hace un poco y contesta si ya terminó.
export function inTurns(step) {
  return new Promise((resolve, reject) => {
    function turn() {
      const until = Date.now() + TURN;
      try {
        do {
          if (step()) { resolve(); return; }
        } while (Date.now() < until);
      } catch (e) { reject(e); return; }
      setTimeout(turn, 0);
    }
    turn();
  });
}

// Un texto sacado de una lista es por dentro un recorte del archivo: mientras quede uno vivo, la TV guarda el archivo
// entero (unos 27 MB entre todas). Copiándolos, los archivos se sueltan.
export function detach(data) {
  return JSON.parse(JSON.stringify(data));
}
