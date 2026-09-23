// Jason's Sprunkiverse service worker.
// Bump VERSION on EVERY deploy (it is what makes clients pick up a
// consistent new build atomically). Stale-while-revalidate on code/data
// is the safety net if a deploy ever forgets the bump.
const VERSION = 'sprunkiverse-v8';

// strict shell — install fails (and the old version keeps serving) if any of
// these is missing, so list only files that always ship
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './fonts.css',     // GITATO Design System v2.1 self-hosted faces — before ds.css
  './fonts/orbitron-800.woff2',
  './fonts/chakra-petch-500.woff2',
  './fonts/chakra-petch-600.woff2',
  './fonts/chakra-petch-700.woff2',
  './fonts/barlow-400.woff2',
  './fonts/barlow-500.woff2',
  './fonts/barlow-600.woff2',
  './fonts/barlow-700.woff2',
  './ds.css',        // GITATO Design System v2.1 — loaded before css/style.css
  './icons.svg',     // gi-* icon sprite, referenced by <use href="icons.svg#…">
  './css/style.css',
  './js/main.js',
  './js/audio.js',
  './js/characters.js',
  './js/sprites3d.js',
  './js/core/utils.js',
  './js/core/engine.js',
  './js/core/post.js',
  './js/core/save.js',
  './js/modes/menu.js',
  './js/modes/world.js',
  './js/modes/world/cast.js',
  './js/modes/world/missions.js',
  './js/modes/world/battle.js',
  './js/modes/world/collide.js',
  './js/modes/world/concert.js',
  './js/modes/world/lore.js',
  './js/modes/world/scenery.js',
  './js/modes/god.js',
  './js/modes/god/terrain.js',
  './js/modes/god/research.js',
  './js/modes/god/events.js',
  './js/modes/god/hud.js',
  './js/modes/god/voice.js',
  './js/modes/god/scenery.js',
  './js/modes/god/nature.js',
  './js/modes/god/buildings.js',
  './js/modes/mixer.js',
  './js/modes/mixer/stage-camera.js',
  './js/modes/mixer/wet-floor.js',
  './js/modes/mixer/eq-wall.js',
  './js/modes/mixer/mix-code.js',
  './js/modes/mixer/record.js',
  './js/modes/aquarium.js',
  './js/modes/aquarium/water.js',
  './js/modes/aquarium/seabed.js',
  './js/modes/aquarium/bubbles.js',
  './js/modes/aquarium/school.js',
  './js/modes/aquarium/life.js',
  './js/modes/wars.js',
  './js/modes/wars/data.js',
  './js/modes/wars/rules.js',
  './js/modes/wars/minimap.js',
  './js/modes/wars/fog.js',
  './js/modes/wars/gfx.js',
  './assets/voice/jason_hello.mp3',   // GOD MODE's Jason lines (from the JasonBox 3D bank)
  './assets/voice/jason_bless.mp3',
  './assets/voice/jason_smite.mp3',
  './assets/sprunki/sprites.json',
  './assets/sprunki/sounds/sounds.json',
  './assets/icons/icon-180.png',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
];
// tools/check-precache.mjs diffs SHELL and CDN against every file the app
// imports or references; run it before each deploy.

// best-effort bulk (install succeeds even if some fail): the three.js modules
// the import map pulls, plus every sprite/sound the manifests list — this is
// what makes the installed app fully playable offline
const CDN = [
  'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/controls/OrbitControls.js',
  // every addon the modules import (engine.js + core/post.js, mixer.js,
  // sprites3d.js) plus the files those addons pull in themselves — without them
  // an offline launch dies on the first static import
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/postprocessing/EffectComposer.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/postprocessing/UnrealBloomPass.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/postprocessing/ShaderPass.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/postprocessing/Pass.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/postprocessing/MaskPass.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/shaders/CopyShader.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/shaders/LuminosityHighPassShader.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/shaders/FXAAShader.js',   // MED antialiasing
  // ULTRA's ambient occlusion, loaded with import() on first use
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/postprocessing/GTAOPass.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/shaders/GTAOShader.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/shaders/PoissonDenoiseShader.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/math/SimplexNoise.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/environments/RoomEnvironment.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/objects/Reflector.js',
  'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/loaders/SVGLoader.js',
  './assets/sprunki/backdrop_backdrop.svg',
  './assets/sprunki/backdrop_backdropevil.svg',
  './assets/sprunki/backdrop_scary-dark.png',
  './assets/sprunki/backdrop_backdropcute.svg',   // STUDIO's SPRUNK MODE wall
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // cache:'reload' bypasses the HTTP cache so a bumped version can never
    // freeze stale files into the new cache
    await cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })));

    const bulk = [...CDN];
    const collect = (node) => {
      if (typeof node === 'string') {
        if (/\.(svg|png|mp3)$/.test(node)) bulk.push('./' + node.replace(/^\.?\//, ''));
      } else if (node && typeof node === 'object') {
        Object.values(node).forEach(collect);
      }
    };
    try { collect(await (await cache.match('./assets/sprunki/sprites.json')).json()); } catch {}
    try { collect(await (await cache.match('./assets/sprunki/sounds/sounds.json')).json()); } catch {}
    await Promise.allSettled(bulk.map(async (u) => {
      if (await cache.match(u)) return;
      const res = await fetch(u);
      if (res.ok) await cache.put(u, res);
    }));
    // no skipWaiting: the new version takes over on the next launch, so a
    // running game is never handed a different build's caches mid-session
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const isShellNav = (url) => url.pathname === '/' || url.pathname.endsWith('/index.html');

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // navigations: network first so a new deploy lands immediately; only a real
  // shell navigation may refresh the cached shell (a navigated-to .svg/.mp3
  // must never overwrite it); cached shell serves offline launches
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && isShellNav(url)) {
            const copy = res.clone();
            e.waitUntil(caches.open(VERSION).then((c) => c.put('./index.html', copy)));
          }
          return res;
        })
        .catch(() => caches.match('./index.html')),
    );
    return;
  }

  // icons.svg is design-system CODE, not content: the sprite changes whenever
  // a glyph is added or fixed. In the immutable-media branch below it would be
  // served cache-first and never revalidated, so a design-system update would
  // stay invisible until the next VERSION bump. It belongs with css/js.
  const isSprite = /(^|\/)icons\.svg$/.test(url.pathname);

  // media + CDN modules: effectively immutable — cache first
  if (url.origin !== location.origin
      || (/\.(svg|png|mp3|wav|jpg|webp)$/.test(url.pathname) && !isSprite)) {
    e.respondWith(
      caches.match(req).then((hit) => hit ?? fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          e.waitUntil(caches.open(VERSION).then((c) => c.put(req, copy)));
        }
        return res;
      })),
    );
    return;
  }

  // code & data (js/css/json): stale-while-revalidate — instant loads, and
  // even a deploy that forgot the VERSION bump heals on the following visit
  e.respondWith((async () => {
    const cached = await caches.match(req);
    const refresh = fetch(req)
      .then(async (res) => {
        if (res.ok) {
          const copy = res.clone();
          await caches.open(VERSION).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => null);
    e.waitUntil(refresh);
    return cached ?? (await refresh) ?? Response.error();
  })());
});
