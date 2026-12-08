import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const PRODUCTION_CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function productionCspPlugin(): Plugin {
  return {
    name: 'exifzero-production-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<meta charset="UTF-8" />',
        `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${PRODUCTION_CSP}" />`,
      );
    },
  };
}

function heic2anyCspPatchPlugin(): Plugin {
  return {
    name: 'exifzero-heic2any-csp-patch',
    transform(code, id) {
      const norm = id.replace(/\\/g, '/');
      if (!norm.endsWith('heic2any/dist/heic2any.js')) {
        return null;
      }

      let patched = code;

      // 1. Replace first QA(A,e) new Function inside workerString
      const qa1Target =
        'function QA(A,e){return A=YA(A),new Function(\\"body\\",\\"return function \\"+A+\'() {\\\\n    \\"use strict\\";    return body.apply(this, arguments);\\\\n};\\\\n\')(e)}';
      const qa1Repl =
        'function QA(A,e){A=YA(A);var fn=function(){return e.apply(this,arguments)};try{Object.defineProperty(fn,\\"name\\",{value:A})}catch(_){}return fn}';
      if (!patched.includes(qa1Target)) {
        throw new Error('[heic2anyCspPatch] QA1 pattern not found in heic2any.js');
      }
      patched = patched.replace(qa1Target, qa1Repl);

      // 2. Replace second QA(A,e) new Function inside workerString
      const qa2Target =
        'function QA(A,e){return A=YA(A=A||\\"function_\\"+new Date),new Function(\\"body\\",\\"return function \\"+A+\'() {\\\\n    \\"use strict\\";    return body.apply(this, arguments);\\\\n};\\\\n\')(e)}';
      const qa2Repl =
        'function QA(A,e){A=YA(A=A||\\"function_\\"+new Date);var fn=function(){return e.apply(this,arguments)};try{Object.defineProperty(fn,\\"name\\",{value:A})}catch(_){}return fn}';
      if (!patched.includes(qa2Target)) {
        throw new Error('[heic2anyCspPatch] QA2 pattern not found in heic2any.js');
      }
      patched = patched.replace(qa2Target, qa2Repl);

      // 3. Replace dynCall new Function wrapper inside workerString
      const dynTarget =
        'A=function(A){for(var e=[],r=1;r<f.length;++r)e.push(\\"a\\"+r);var i=\\"return function \\"+(\\"dynCall_\\"+f+\\"_\\"+n)+\\"(\\"+e.join(\\", \\")+\\") {\\\\n\\";return i+=\\"    return dynCall(rawFunction\\"+(e.length?\\", \\":\\"\\")+e.join(\\", \\")+\\");\\\\n\\",i+=\\"};\\\\n\\",new Function(\\"dynCall\\",\\"rawFunction\\",i)(A,n)}(e)';
      const dynRepl =
        'A=function(A){return function(){for(var e=[n],r=0;r<arguments.length;++r)e.push(arguments[r]);return A.apply(null,e)}}(e)';
      if (!patched.includes(dynTarget)) {
        throw new Error('[heic2anyCspPatch] dynCall pattern not found in heic2any.js');
      }
      patched = patched.replace(dynTarget, dynRepl);

      // 4. Replace craftInvokerFunction xe(...) He(Function,d).apply(null,k) inside workerString
      const xeStart = 'function xe(A,e,r,i,f){';
      const xeEnd = 'He(Function,d).apply(null,k)}';
      const startIdx = patched.indexOf(xeStart);
      const endIdx = startIdx >= 0 ? patched.indexOf(xeEnd, startIdx) : -1;
      if (startIdx < 0 || endIdx < 0 || endIdx - startIdx > 2200) {
        throw new Error('[heic2anyCspPatch] xe() craftInvokerFunction pattern not found in heic2any.js');
      }
      const xeRepl =
        'function xe(A,e,r,i,f){var n=e.length;n<2&&HA(\\"argTypes array size mismatch! Must at least get return value and \'this\' types!\\");var t=null!==e[1]&&null!==r,o=!1,a;for(a=1;a<e.length;++a)if(null!==e[a]&&void 0===e[a].destructorFunction){o=!0;break}var c=\\"void\\"!==e[0].name,l=n-2,u=new Array(l),b=[],s=[];return QA(A,function(){if(arguments.length!==l)HA(\\"function \\"+A+\\" called with \\"+arguments.length+\\" arguments, expected \\"+l+\\" args!\\");s.length=0;var h;b.length=t?2:1;b[0]=f;if(t){h=e[1].toWireType(s,this);b[1]=h}for(var p=0;p<l;++p){u[p]=e[p+2].toWireType(s,p<arguments.length?arguments[p]:void 0);b.push(u[p])}var g=i.apply(null,b);if(o)CA(s);else for(var v=t?1:2;v<e.length;++v){var m=1===v?h:u[v-2];null!==e[v].destructorFunction&&e[v].destructorFunction(m)}if(c)return e[0].fromWireType(g)})}';
      patched =
        patched.slice(0, startIdx) +
        xeRepl +
        patched.slice(endIdx + xeEnd.length);

      // 5. Patch decodeBuffer to remove listeners and reject on worker error
      const decodeTargetRegex =
        /function decodeBuffer\(buffer\)\s*\{[\s\S]*?window\.__heic2any__worker\.addEventListener\("message",\s*function\s*\(message\)\s*\{[\s\S]*?\}\);\s*\}\);\s*\}/;
      if (!decodeTargetRegex.test(patched)) {
        throw new Error('[heic2anyCspPatch] decodeBuffer pattern not found in heic2any.js');
      }
      const decodeRepl = `function decodeBuffer(buffer) {
    return new Promise(function (resolve, reject) {
        var id = (Math.random() * new Date().getTime()).toString();
        var worker = window.__heic2any__worker;
        function cleanup() {
            worker.removeEventListener("message", onMessage);
            worker.removeEventListener("error", onError);
        }
        function onMessage(message) {
            if (message.data && message.data.id === id) {
                cleanup();
                if (message.data.error) {
                    return reject(message.data.error);
                }
                return resolve(message.data.imageDataArr);
            }
        }
        function onError(err) {
            cleanup();
            return reject(new Error(err && err.message ? err.message : "HEIC worker failed"));
        }
        worker.addEventListener("message", onMessage);
        worker.addEventListener("error", onError);
        worker.postMessage({ id: id, buffer: buffer });
    });
}`;
      patched = patched.replace(decodeTargetRegex, decodeRepl);

      return { code: patched, map: null };
    },
  };
}

function offlineSwGeneratorPlugin(): Plugin {
  return {
    name: 'exifzero-offline-sw-generator',
    apply: 'build',
    closeBundle() {
      const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'dist');
      const assetsDir = path.join(distDir, 'assets');
      if (!fs.existsSync(distDir) || !fs.existsSync(assetsDir)) return;

      const assetFiles = fs.readdirSync(assetsDir).sort();
      const coreAssets: string[] = [
        './',
        './index.html',
        './favicon.svg',
        './manifest.webmanifest',
      ];
      const optionalWarmAssets: string[] = [];

      for (const file of assetFiles) {
        const rel = `./assets/${file}`;
        if (file.startsWith('heic2any')) {
          optionalWarmAssets.push(rel);
        } else if (
          file.endsWith('.js') ||
          file.endsWith('.css') ||
          file.endsWith('.wasm') ||
          (file.includes('-latin-') && file.endsWith('.woff2'))
        ) {
          coreAssets.push(rel);
        }
      }

      const hash = crypto
        .createHash('sha256')
        .update(JSON.stringify({ coreAssets, optionalWarmAssets, assetFiles }))
        .digest('hex')
        .slice(0, 10);

      const swSource = `const CACHE_NAME = 'exifzero-offline-${hash}';
const CORE_PRECACHE_URLS = ${JSON.stringify(coreAssets, null, 2)};
const OPTIONAL_WARM_URLS = ${JSON.stringify(optionalWarmAssets, null, 2)};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
        ),
      )
      .then(() => {
        if (OPTIONAL_WARM_URLS.length > 0) {
          caches.open(CACHE_NAME).then((cache) => cache.addAll(OPTIONAL_WARM_URLS)).catch(() => {});
        }
        return self.clients.claim();
      }),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/sw.js')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy1 = response.clone();
            const copy2 = response.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, copy1);
              cache.put('./index.html', copy2);
            });
          }
          return response;
        })
        .catch(() =>
          caches
            .match(request)
            .then((cached) => cached || caches.match('./index.html'))
            .then((res) => res || new Response('Offline', { status: 503 })),
        ),
    );
    return;
  }

  const isHashedAsset = url.pathname.includes('/assets/');
  if (isHashedAsset) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request)
          .then((response) => {
            if (response.ok && response.type === 'basic') {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
            }
            return response;
          })
          .catch(() => new Response('Offline', { status: 503, statusText: 'Service Unavailable' }));
      }),
    );
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() =>
        caches
          .match(request)
          .then((cached) => cached || new Response('Offline', { status: 503 })),
      ),
  );
});
`;

      fs.writeFileSync(path.join(distDir, 'sw.js'), swSource, 'utf8');
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    heic2anyCspPatchPlugin(),
    productionCspPlugin(),
    offlineSwGeneratorPlugin(),
  ],
  optimizeDeps: {
    exclude: ['exifzero-wasm'],
  },
  worker: {
    format: 'es',
  },
  server: {
    fs: {
      allow: ['.'],
    },
  },
});
