import { defineConfig } from 'vite';
import legacy from '@vitejs/plugin-legacy';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { transformSync } from '@babel/core';
import { minify } from 'terser';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const TARGET = 'chrome >= 38';

function createBootLegacyCode(entrySrc, version, build) {
  const base = 'https://edwin042331-hue.github.io/telelibre/';
  return [
    '(function(){',
    'var LOCAL_ENTRY=' + JSON.stringify(entrySrc) + ';',
    'var LOCAL_VER=' + JSON.stringify(version) + ';',
    'var LOCAL_BUILD=' + Number(build || 0) + ';',
    'var BASE=' + JSON.stringify(base) + ';',
    'var ENTRY_RE=/^assets\\/index-legacy-[A-Za-z0-9_-]+\\.js$/;',
    'var booted=false,fellBack=false,wd=null;',
    'function rm(k){try{localStorage.removeItem(k);}catch(e){}}',
    'function clearOta(){rm("telelibre:ota");rm("telelibre:ota:fails");rm("telelibre:ota:justUpdated");}',
    'function pv(v){var p=String(v||"").split(".");return[parseInt(p[0],10)||0,parseInt(p[1],10)||0,parseInt(p[2],10)||0];}',
    'function newer(rv,rb,lv,lb){var a=pv(rv),b=pv(lv),i;for(i=0;i<3;i++)if(a[i]!==b[i])return a[i]>b[i];return lb>0&&rb>lb;}',
    'window.__telelibreBootCancelOta=false;',
    'window.__telelibreBootOk=function(){booted=true;if(wd){clearTimeout(wd);wd=null;}rm("telelibre:ota:fails");rm("telelibre:ota:justUpdated");};',
    'function bootLocal(){if(booted||fellBack||window.__telelibreStarted)return;fellBack=true;window.__telelibreBootCancelOta=true;if(wd){clearTimeout(wd);wd=null;}window.__telelibreOta=null;try{var el=document.getElementById("app");if(el)el.innerHTML="";}catch(e){}System.import(LOCAL_ENTRY);}',
    'if(location.protocol==="http:"||location.protocol==="https:"){System.import(LOCAL_ENTRY);return;}',
    'var raw=null;try{raw=localStorage.getItem("telelibre:ota");}catch(e){}',
    'if(!raw){System.import(LOCAL_ENTRY);return;}',
    'var ota=null;try{ota=JSON.parse(raw);}catch(e){}',
    'var fails=0;try{fails=parseInt(localStorage.getItem("telelibre:ota:fails")||"0",10)||0;}catch(e){}',
    'if(!ota||!ENTRY_RE.test(ota.entry||"")||!newer(ota.version,Number(ota.build||0),LOCAL_VER,LOCAL_BUILD)||fails>=2){clearOta();System.import(LOCAL_ENTRY);return;}',
    'var justUp=false;try{justUp=localStorage.getItem("telelibre:ota:justUpdated")==="1";localStorage.setItem("telelibre:ota:fails",String(fails+1));}catch(e){}',
    'window.__telelibreOta={active:true,version:String(ota.version||""),build:Number(ota.build||0),entry:ota.entry,localVersion:LOCAL_VER,justUpdated:justUp};',
    'wd=setTimeout(bootLocal,8000);',
    'System.import(BASE+ota.entry).then(null,bootLocal);',
    '})();\n'
  ].join('\n');
}

// Ajustes finales sobre los archivos ya escritos en dist/ (el plugin legacy inyecta sus <script> al final):
// 1. Quita "crossorigin" de index.html: las apps de TV lo abren desde file:// y ahí puede bloquearse por CORS.
// 2. Saca el script inline de SystemJS a assets/boot-legacy.js (Tizen bloquea inline por CSP) con soporte OTA y respaldo automático.
// 3. Pasa todo el JS a ES5 real. El empaquetador de Vite 8 deja comillas invertidas y funciones flecha en su
//    propio código (helpers, polyfills) aunque el plugin legacy transpile la app; webOS 3 (Chromium 38) no las entiende.
function tvCompat() {
  let outDir = null;
  return {
    name: 'tv-compat',
    enforce: 'post',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const html = join(outDir, 'index.html');
      const assets = join(outDir, 'assets');
      if (existsSync(html)) {
        let doc = readFileSync(html, 'utf8').replace(/\s+crossorigin(="[^"]*")?/g, '');
        // Tizen bloquea scripts inline por CSP (script-src 'self'): sacamos el arranque de SystemJS a un archivo .js externo.
        doc = doc.replace(
          /<script\b[^>]*id="vite-legacy-entry"[^>]*data-src="([^"]+)"[^>]*>[\s\S]*?<\/script>/,
          (_, entrySrc) => {
            if (existsSync(assets)) {
              const buildNum = parseInt(process.env.VERSION_CODE || process.env.GITHUB_RUN_NUMBER || '0', 10) || 0;
              writeFileSync(join(assets, 'boot-legacy.js'), createBootLegacyCode(entrySrc, pkg.version, buildNum));
            }
            return '<script id="vite-legacy-entry" src="./assets/boot-legacy.js"></script>';
          }
        );
        writeFileSync(html, doc);
      }
      // El JSON fuente sigue legible; el APK carga una copia compacta con idénticos datos.
      const catalog = join(outDir, 'poseidon.json');
      if (existsSync(catalog)) writeFileSync(catalog, JSON.stringify(JSON.parse(readFileSync(catalog, 'utf8'))));
      if (!existsSync(assets)) return;
      for (const name of readdirSync(assets).filter(f => f.endsWith('.js'))) {
        const file = join(assets, name);
        const es5 = transformSync(readFileSync(file, 'utf8'), {
          babelrc: false,
          configFile: false,
          sourceType: 'script',
          compact: true,
          comments: false,
          presets: [['@babel/preset-env', { targets: TARGET, modules: false, bugfixes: true }]]
        });
        const min = await minify(es5.code, { ecma: 5, compress: { passes: 2 }, mangle: true, format: { ecma: 5, comments: false } });
        writeFileSync(file, min.code);
      }
    }
  };
}

export default defineConfig({
  // Rutas relativas: la app empaquetada se abre desde file:// en la TV.
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_BUILD__: JSON.stringify(parseInt(process.env.VERSION_CODE || '0', 10) || 0)
  },
  plugins: [
    // Solo build "legacy" (polyfills + SystemJS, sin <script type=module>): webOS 3 / Tizen 3 usan Chromium 38-47.
    legacy({ targets: [TARGET], renderModernChunks: false }),
    tvCompat()
  ],
  build: { outDir: 'dist', assetsInlineLimit: 0, chunkSizeWarningLimit: 1200 },
  server: { port: 5173 }
});
