/* Z Lift — DEVICE RUN (real Chromium against a real, deliberately hostile origin)

   Why this file exists
   --------------------
   `docs/DEVICE_QA.md` §۱۱ lists the claims of 29.7.4–29.7.8 that only mean
   something outside jsdom, and the audit's last open item (B9) is that nobody had
   run them on hardware. A physical phone is still not something this sandbox has
   — but most of what "needs a phone" actually needs is a real browser engine, a
   real service worker and a real HTTP origin that can be made to misbehave. That
   much is here, so it is tested instead of being left as a promise.

   What is genuinely real in this run
     • Chromium 153 (the engine inside Chrome for Android) via puppeteer-core,
       Pixel 8 profile: mobile viewport, touch input, Android UA, Asia/Tehran.
     • A real Service Worker with a real CacheStorage serving a real navigation.
     • An origin that can be switched, mid-run, between healthy, hanging (accepts
       the request and never answers — a captive portal / dead-but-connected
       Wi-Fi) and down. The shell it serves carries a build marker, so "came from
       cache" and "came from network" are distinguishable by content, not by
       hope.
     • Real downloads to disk, real IndexedDB photo payloads, real long-task
       measurement for the "did the UI freeze" question.

   What is still not real, and is reported as SKIPPED rather than passed
     • camera hardware, home-screen install gesture, OS notification permission,
       TalkBack/screen-reader output, physical rotation / system font scale.

   Run:  npm run test:device      Exit 0 = every runnable expectation holds. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execSync } = require('child_process');
const puppeteer = require('puppeteer-core');
const chromium = require('@sparticuz/chromium').default;

const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'device-shots');
const DL = path.join(__dirname, 'device-downloads');
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(DL, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
let pass = 0, fail = 0, skipped = 0;
async function T(id, claim, fn) {
  /* called either as T('11.1a …', fn) or T('11.1a', 'claim', fn) */
  if (typeof claim === 'function') { fn = claim; claim = ''; }
  if (!claim) { const m = String(id).match(/^(\S+)\s+([\s\S]*)$/); if (m) { id = m[1]; claim = m[2]; } }
  try {
    const r = await fn();
    const ok = !!(r && r.ok);
    results.push({ id, claim, ok, evidence: String((r && r.evidence) || '') });
    if (ok) { pass++; console.log(`  ✓ [${id}] ${claim}`); }
    else { fail++; console.log(`  ✗ [${id}] ${claim}\n      ↳ ${(r && r.evidence) || ''}`); }
  } catch (e) {
    fail++; results.push({ id, claim, ok: false, evidence: 'EXCEPTION: ' + String((e && e.message) || e) });
    console.log(`  ✗ [${id}] ${claim}\n      ↳ EXCEPTION: ${String((e && e.message) || e)}`);
  }
}
const SKIP = (id, claim, why) => { skipped++; results.push({ id, claim, ok: null, evidence: 'SKIPPED: ' + why }); console.log(`  ⏭️  [${id}] ${claim} — ${why}`); };
const OK = evidence => ({ ok: true, evidence });
const BAD = evidence => ({ ok: false, evidence });

function ensureLibs() {
  const marker = '/tmp/al2023/lib/libnspr4.so';
  if (fs.existsSync(marker)) return '/tmp/al2023/lib';
  const tar = zlib.brotliDecompressSync(fs.readFileSync(path.join(ROOT, 'node_modules/@sparticuz/chromium/bin/al2023.tar.br')));
  fs.writeFileSync('/tmp/al2023.tar', tar);
  execSync('mkdir -p /tmp/al2023 && tar -xf /tmp/al2023.tar -C /tmp/al2023');
  return '/tmp/al2023/lib';
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json'
};

/* The origin under the app's feet. `mode` is the whole point: 'hang' accepts the
   connection and never replies, which is what a dead-but-connected Wi-Fi looks
   like to a service worker — and is the only way to exercise the 4 s deadline. */
function startServer() {
  return new Promise(resolve => {
    const state = { mode: 'up', build: 'build-1' };
    const hung = new Set();
    const srv = http.createServer((req, res) => {
      if (state.mode === 'hang') { hung.add(req.socket); return; }        // answer never comes
      if (state.mode === 'down') { req.socket.destroy(); return; }        // instant failure
      const p0 = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const p = p0 === '/' ? '/index.html' : p0;
      const fp = path.join(ROOT, p);
      if (!fp.startsWith(ROOT) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404); return res.end('nf'); }
      const type = MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream';
      if (/\.html$/.test(fp)) {
        /* a marker the run can read back: proves whether a navigation came from
           the network (fresh build) or from the service worker's cache (old) */
        const html = fs.readFileSync(fp, 'utf8').replace('</head>', `<meta name="qa-build" content="${state.build}"></head>`);
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
        return res.end(html);
      }
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      fs.createReadStream(fp).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve({
      srv, base: 'http://127.0.0.1:' + srv.address().port, state,
      setMode(m) {
        state.mode = m;
        if (m !== 'hang') { for (const s of hung) { try { s.destroy(); } catch (e) {} } hung.clear(); }
      },
      setBuild(b) { state.build = b; }
    }));
  });
}

const PIXEL8 = {
  viewport: { width: 412, height: 915, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, isLandscape: false },
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
};

async function newPhone(browser, base) {
  const ctx = browser.createBrowserContext ? await browser.createBrowserContext() : await browser.createIncognitoBrowserContext();
  const page = await ctx.newPage();
  await page.emulate(PIXEL8);
  const cdp = await page.createCDPSession();
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Tehran' }).catch(() => {});
  await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DL }).catch(() => {});
  const errors = [];
  page.on('pageerror', e => errors.push(String((e && e.message) || e).slice(0, 200)));
  const P = {
    page, errors,
    ev: (fn, ...a) => page.evaluate(fn, ...a),
    tf: (fn, t = 20000, ...a) => page.waitForFunction(fn, { timeout: t }, ...a),
    tap: async sel => { await page.waitForSelector(sel, { visible: true, timeout: 20000 }); await page.tap(sel); },
    type: async (sel, text) => {
      await page.waitForSelector(sel, { visible: true, timeout: 20000 });
      await page.tap(sel);
      await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
      await page.keyboard.press('Backspace');
      await page.keyboard.type(text, { delay: 5 });
    },
    shot: name => page.screenshot({ path: path.join(SHOTS, name + '.png') }),
    /* one navigation, measured. DOMContentLoaded is the honest stopwatch: the SW
       has answered by then, and the shell is on screen. */
    navigate: async (url, timeout = 40000) => {
      const t0 = Date.now();
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
      return Date.now() - t0;
    },
    buildMarker: () => page.evaluate(() => (document.querySelector('meta[name="qa-build"]') || {}).content || ''),
    waitApp: async () => { await P.tf(() => { const a = document.querySelector('#appView'); return a && !a.classList.contains('hidden') && !document.getElementById('bootSplash'); }, 30000); await sleep(400); },
    waitAuth: async () => { await P.tf(() => { const a = document.querySelector('#authView'); return a && !a.classList.contains('hidden') && !document.getElementById('bootSplash'); }, 30000); await sleep(300); }
  };
  return P;
}

async function register(P, name, user, pw) {
  await P.waitAuth();
  await P.tap('#tabRegister'); await sleep(200);
  await P.type('#authName', name);
  await P.type('#authUsername', user);
  await P.type('#authPassword', pw);
  await P.tap('#authSubmit');
  await P.waitApp();
}

/* newest file dropped into the download folder, waiting for it to finish */
async function waitForDownload(since, timeout = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const files = fs.readdirSync(DL).filter(f => !/\.crdownload$/.test(f) && fs.statSync(path.join(DL, f)).mtimeMs >= since);
    if (files.length) {
      const f = files.sort((a, b) => fs.statSync(path.join(DL, b)).mtimeMs - fs.statSync(path.join(DL, a)).mtimeMs)[0];
      const full = path.join(DL, f);
      const size = fs.statSync(full).size;
      await sleep(150);
      if (fs.statSync(full).size === size && size > 0) return { name: f, path: full, size };
    }
    await sleep(200);
  }
  return null;
}

(async () => {
  const libPath = ensureLibs();
  const srvBox = await startServer();
  const { base } = srvBox;
  console.log('device-run against ' + base + ' (origin can be switched to hang / down)');
  let browser = null;
  try {
    browser = await puppeteer.launch({
      args: [...chromium.args.filter(a => a !== '--single-process'), '--no-sandbox', '--disable-dev-shm-usage'],
      executablePath: await chromium.executablePath(), headless: true,
      env: { ...process.env, LD_LIBRARY_PATH: libPath }
    });
    console.log('browser: ' + (await browser.version()) + ' · Pixel 8 (412×915 @2.625, touch, Asia/Tehran)\n');

    const P = await newPhone(browser, base);
    await P.navigate(base + '/index.html');
    await register(P, 'تکنسین دستگاه', 'devrun', '123456');
    await P.shot('00-home');

    /* ---------- the service worker is real, and so is the hostile origin ---------- */
    console.log('== 11.1/11.2) شبکهٔ «وصل ولی بی‌اینترنت» ==');
    await P.tf(() => !!navigator.serviceWorker.controller, 30000);
    const controlled = await P.ev(() => !!navigator.serviceWorker.controller);

    await T('11.1a a healthy origin serves a fresh build', async () => {
      srvBox.setMode('up'); srvBox.setBuild('build-1');
      const ms = await P.navigate(base + '/index.html');
      await P.waitApp();
      const marker = await P.buildMarker();
      return marker === 'build-1' ? OK(`build=${marker}, ${ms} ms, controlled=${controlled}`) : BAD(`marker=${marker}`);
    });

    await T('11.1b first open on a hanging origin costs the 4 s deadline, not more', async () => {
      srvBox.setMode('hang');
      const ms = await P.navigate(base + '/index.html', 30000).catch(() => -1);
      const marker = await P.buildMarker();
      const alive = await P.ev(() => !!document.querySelector('#content, #appView, #authView'));
      await P.shot('01-hanging-first-open');
      return (ms >= 3500 && ms < 12000 && alive && marker === 'build-1')
        ? OK(`${ms} ms, served shell build=${marker}`)
        : BAD(`ms=${ms} marker=${marker} alive=${alive}`);
    });

    await T('11.1c the NEXT open on the same hanging origin is instant (B6)', async () => {
      const ms = await P.navigate(base + '/index.html').catch(() => -1);
      const alive = await P.ev(() => !!document.querySelector('#qa-build, #content, #appView, #authView'));
      return (ms >= 0 && ms < 1200 && alive) ? OK(`${ms} ms`) : BAD(`ms=${ms} alive=${alive}`);
    });

    await T('11.2a the background revalidation heals the shell without a reload', async () => {
      srvBox.setMode('up'); srvBox.setBuild('build-2');
      const first = await P.navigate(base + '/index.html');
      const staleMarker = await P.buildMarker();          // still the cached build: that IS cache-first
      await sleep(900);                                   // let the background revalidation land
      const second = await P.navigate(base + '/index.html');
      await P.waitApp();
      const freshMarker = await P.buildMarker();
      return (staleMarker === 'build-1' && freshMarker === 'build-2')
        ? OK(`cache-first=${first} ms (build=${staleMarker}) → healed ${second} ms (build=${freshMarker})`)
        : BAD(`stale=${staleMarker} fresh=${freshMarker}`);
    });

    await T('11.2b the window reporting online returns the worker to network-first at once', async () => {
      srvBox.setMode('hang');
      await P.navigate(base + '/index.html').catch(() => {});
      srvBox.setMode('up'); srvBox.setBuild('build-3');
      const posted = await P.ev(() => {
        try { window.dispatchEvent(new Event('online')); return true; } catch (e) { return false; }
      });
      await sleep(400);
      await P.navigate(base + '/index.html');
      const marker = await P.buildMarker();
      return (posted && marker === 'build-3') ? OK(`build=${marker} right after 'online'`) : BAD(`build=${marker} posted=${posted}`);
    });

    /* ---------- 11.5 calculators: a hostile number must not print NaN ---------- */
    console.log('\n== 11.5) ورودی نامعتبر ماشین‌حساب ==');
    await T('11.5 zero / empty input never renders NaN or ∞', async () => {
      await P.ev(() => navigate('/calculations'));
      await sleep(700);
      const out = await P.ev(async () => {
        const res = {};
        for (const id of ['c4', 'c5', 'c10', 'c11']) {
          const btns = [...document.querySelectorAll('[data-calc="' + id + '"]')];
          if (!btns.length) { res[id] = 'missing'; continue; }
          const inputs = [...document.querySelectorAll('input[data-calc-input="' + id + '"]')];
          for (const value of ['0', '']) {
            inputs.forEach(inp => { inp.value = value; inp.dispatchEvent(new Event('input', { bubbles: true })); });
            btns[0].click();
            await new Promise(r => setTimeout(r, 120));
          }
          const box = document.getElementById('calcResult_' + id);
          res[id] = (box && box.textContent || '').slice(0, 90);
        }
        return res;
      });
      const bad = Object.keys(out).filter(k => /NaN|Infinity|∞/.test(out[k]));
      await P.shot('02-calc-zero');
      return bad.length === 0 ? OK(JSON.stringify(out).slice(0, 220)) : BAD(JSON.stringify({ bad, out }));
    });

    /* ---------- 11.7 hostile names through the real renderer ---------- */
    console.log('\n== 11.7) نام خراب‌کار روی موتور واقعی ==');
    const HOSTILE = '"><img src=x data-qa=pwn>';
    const created = await P.ev(async h => {
      try {
        const r = await api('/projects', { method: 'POST', body: { name: h, address: 'خیابان تست', contact: '۰۹۱۲۰۰۰۰۰۰۰' } });
        return { ok: true, id: (r.item || r.project || {}).id || '', name: (r.item || r.project || {}).name || '' };
      } catch (e) { return { ok: false, err: String((e && e.message) || e) }; }
    }, HOSTILE);
    await T('11.7 a hostile building name stays text (no element is created)', async () => {
      /* the app hydrates state itself; a raw api() POST does not, so ask for a
         forced reload exactly like the UI does after a form save */
      await P.ev(async () => { await loadAll(true); navigate('/projects'); });
      await sleep(1200);
      const diag = await P.ev(async () => {
        const d = await api('/projects');
        return { apiNames: (d.projects || d.items || []).map(x => x.name), contentLen: (document.querySelector('#content') || {}).innerHTML ? document.querySelector('#content').innerHTML.length : 0, stateNames: (state.projects || []).map(x => x.name) };
      });
      const r = await P.ev(h => ({
        route: state.route,
        injected: document.querySelectorAll('[data-qa="pwn"]').length,
        brokenImgs: [...document.querySelectorAll('img')].filter(i => i.getAttribute('src') === 'x').length,
        textSeen: (document.body.textContent || '').includes(h)
      }), HOSTILE);
      await P.shot('03-hostile-name');
      return (r.injected === 0 && r.brokenImgs === 0 && r.textSeen)
        ? OK(JSON.stringify(Object.assign({ created }, r)))
        : BAD(JSON.stringify({ created, r, diag }));
    });

    /* ---------- 11.3 / 11.4 standards note: on device, and out of the backup ---------- */
    console.log('\n== 11.3/11.4) یادداشت منبع استاندارد ==');
    await P.ev(() => navigate('/standards'));
    await sleep(700);
    await T('11.3 a source note is recorded through the UI and survives a reload', async () => {
      const card = await P.page.$('#stdList .kb-card');
      if (!card) return BAD('no standards card rendered');
      await card.tap();
      await P.page.waitForSelector('.modal-foot button', { visible: true, timeout: 10000 });
      const label = await P.ev(() => {
        const b = [...document.querySelectorAll('.modal-foot button')].find(x => /📝/.test(x.textContent));
        if (!b) return null;
        b.click(); return true;
      });
      if (!label) return BAD('no record-source button in the article sheet');
      await P.page.waitForSelector('#std_edition', { visible: true, timeout: 10000 });
      await P.type('#std_edition', 'EN 81-20:2020');
      await P.type('#std_source', 'سند آزمون ۱۴۰۵/۱۲');
      await P.type('#std_page', '§5.2.1');
      await P.ev(() => [...document.querySelectorAll('.modal-foot button')].find(b => /💾|Save|ذخیره/.test(b.textContent)).click());
      await sleep(700);
      const badge = await P.ev(() => {
        const byTitle = [...document.querySelectorAll('[title="USER-RECORDED"]')].map(x => x.textContent.trim());
        if (byTitle.length) return byTitle[0];
        const byText = [...document.querySelectorAll('.badge')].map(x => x.textContent.trim()).filter(x => /USER-RECORDED|ثبت‌شده توسط کاربر/.test(x));
        return byText.length ? byText[0] : '';
      });
      await P.shot('04-standards-note');
      const diagSheet = await P.ev(() => ({
        modalOpen: !!document.querySelector('#modalOverlay'),
        titles: [...document.querySelectorAll('[title]')].map(x => x.getAttribute('title')).filter(t => /RECORDED|VERIFIED|PRACTICE|DEPENDENT/.test(t || '')),
        badges: [...document.querySelectorAll('.badge')].map(x => x.textContent.trim()).slice(0, 6),
        stored: Object.keys(loadStdSources()).length
      }));
      await P.navigate(base + '/index.html');
      await P.waitApp();
      await P.ev(() => navigate('/standards'));
      await sleep(800);
      const persisted = await P.ev(() => Object.values(loadStdSources()).some(n => n && n.edition === 'EN 81-20:2020'));
      return (!!badge && persisted) ? OK(`badge="${badge}" persisted=true`) : BAD(JSON.stringify({ badge, persisted, diagSheet }));
    });

    /* ---------- 11.6 export with a photo library, measured ---------- */
    console.log('\n== 11.6) خروجی بکاپ با کتابخانهٔ عکس ==');
    const seeded = await P.ev(async () => {
      const proj = await api('/projects', { method: 'POST', body: { name: 'ساختمان خروجی', address: 'تست', contact: '۰۹۱۲۰۰۰۰۰۰۱' } });
      const pid = proj.item ? proj.item.id : (proj.project && proj.project.id);
      /* a real base64 JPEG-ish payload of ~60 KB each: the export path, not the
         upload path, is what this row is about (4.2 covers the file picker) */
      const chunk = 'data:image/jpeg;base64,' + 'A'.repeat(60000);
      let n = 0;
      for (let i = 0; i < 40; i++) {
        await api('/photos', { method: 'POST', body: { projectId: pid, label: 'عکس ' + (i + 1), data: chunk } });
        n++;
      }
      state.photos = (await api('/photos')).items || [];
      return { n, count: (state.photos || []).length };
    });
    await T('11.6a the photo library is big enough to matter', async () => {
      return seeded.count >= 30 ? OK(JSON.stringify(seeded)) : BAD(JSON.stringify(seeded));
    });

    const exportRun = await P.ev(async () => {
      navigate('/settings');
      await new Promise(r => setTimeout(r, 600));
      window.__lt = [];
      try { new PerformanceObserver(l => l.getEntries().forEach(e => window.__lt.push(Math.round(e.duration)))).observe({ entryTypes: ['longtask'] }); } catch (e) {}
      const orig = window.BACKUP_CHUNK_CHARS;
      BACKUP_CHUNK_CHARS = 64 * 1024;             // force the chunked path on this payload
      const cards = [];
      const obs = new MutationObserver(() => { if (document.querySelector('#bkExportProgress')) cards.push(1); });
      obs.observe(document.body, { childList: true, subtree: true });
      openBackupModal();
      await new Promise(r => setTimeout(r, 300));
      document.querySelector('#bkExport').click();
      await new Promise(r => setTimeout(r, 400));
      const big = document.querySelector('#bkBigGo');
      if (big) big.click();
      for (let i = 0; i < 400 && !document.querySelector('#bkExportProgress') && i < 40; i++) await new Promise(r => setTimeout(r, 25));
      const startedAt = Date.now();
      let sawCard = !!document.querySelector('#bkExportProgress');
      while (Date.now() - startedAt < 45000) {
        if (document.querySelector('#bkExportProgress')) sawCard = true;
        if (!document.querySelector('#bkExportProgress') && sawCard) break;
        if (!document.querySelector('#bkExportProgress') && Date.now() - startedAt > 3000 && !sawCard) break;
        await new Promise(r => setTimeout(r, 50));
      }
      await new Promise(r => setTimeout(r, 800));
      obs.disconnect();
      BACKUP_CHUNK_CHARS = orig;
      return { sawCard, cardMutations: cards.length, longTasks: (window.__lt || []).slice(), photos: (state.photos || []).length };
    });
    const dl = await waitForDownload(Date.now() - 120000);
    await T('11.6b the export shows progress, does not freeze the UI, and writes a real file', async () => {
      if (!dl) return BAD('no download landed in ' + DL);
      const text = fs.readFileSync(dl.path, 'utf8');
      let parsed = null;
      try { parsed = JSON.parse(text); } catch (e) { parsed = null; }
      const maxTask = exportRun.longTasks.length ? Math.max(...exportRun.longTasks) : 0;
      const okFile = !!parsed && parsed.app === 'zlift' && !!(parsed.integrity && parsed.integrity.checksum) && parsed.photos.length >= 30;
      const okFreeze = maxTask < 400;
      await P.shot('05-export-done');
      return (okFile && okFreeze && exportRun.sawCard)
        ? OK(`${(dl.size / 1048576).toFixed(2)} MB, ${parsed.photos.length} photos, progress card seen, longest main-thread task ${maxTask} ms`)
        : BAD(JSON.stringify({ okFile, okFreeze, sawCard: exportRun.sawCard, maxTask, size: dl.size, name: dl.name }));
    });

    await T('11.4 the device-only source note is NOT inside the exported file', async () => {
      if (!dl) return BAD('no export to inspect');
      const text = fs.readFileSync(dl.path, 'utf8');
      const leaked = /EN 81-20:2020/.test(text) || /سند آزمون/.test(text);
      return leaked ? BAD('the standards note leaked into the backup') : OK('note absent from the export');
    });

    /* ---------- 11.9 isolation gate: blocked, then unlocked, in a real browser ---------- */
    console.log('\n== 11.9) دروازهٔ ایزوله (LOTO) روی مرورگر واقعی ==');
    await T('11.9 isolation gate blocks recording until confirmed, then lets it through', async () => {
      const pid = await P.ev(async () => {
        const p = await api('/projects', { method: 'POST', body: { name: 'ساختمان LOTO', elevatorType: 'traction', floors: 5 } });
        await loadAll(true);
        navigate('/checklists/traction-maint?project=' + p.project.id);
        await new Promise(r => setTimeout(r, 800));
        return p.project.id;
      });
      await P.page.waitForSelector('#loto_c1', { visible: true, timeout: 15000 });
      const before = await P.ev(() => {
        const ctx = window._chCtx || {};
        const inst = ctx.getInst && ctx.getInst();
        return { blocked: !!ctx.lotoBlocked, items: document.querySelectorAll('.check-item[data-item]').length, checked: inst ? Object.keys(inst.checked || {}).length : 0, passMarks: document.querySelectorAll('.check-item.ci-pass').length };
      });
      /* a real tap on an item while gated must change nothing */
      const item = await P.page.$('.check-item[data-item]');
      await item.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await item.tap();
      await sleep(300);
      const afterBlockedTap = await P.ev(() => {
        const ctx = window._chCtx || {};
        const inst = ctx.getInst && ctx.getInst();
        return { checked: inst ? Object.keys(inst.checked || {}).length : 0, passMarks: document.querySelectorAll('.check-item.ci-pass').length };
      });
      await P.shot('07-loto-gate');
      /* confirm with real taps */
      for (const id of ['#loto_c1', '#loto_c2', '#loto_c3', '#loto_c4']) { await P.tap(id); await sleep(80); }
      await P.type('#loto_point', 'کلید اصلی موتورخانه — تابلو A');
      await P.page.click('button[onclick*="chLotoConfirm"]');
      await sleep(900);
      const afterConfirm = await P.ev(() => {
        const ctx = window._chCtx || {};
        const logs = (state.safetyLogs || []).filter(l => l.kind === 'loto');
        return { blocked: !!ctx.lotoBlocked, gate: !!document.querySelector('#loto_c1'), logs: logs.length, point: logs[0] && logs[0].isolationPoint, runs: logs[0] && logs[0].runNumber };
      });
      const item2 = await P.page.$('.check-item[data-item]');
      await item2.tap();
      await sleep(400);
      const afterUnlockedTap = await P.ev(() => {
        const ctx = window._chCtx || {};
        const inst = ctx.getInst && ctx.getInst();
        return inst ? Object.values(inst.checked || {}).length : -1;
      });
      await P.shot('08-loto-recorded');
      const ok = before.blocked === true && before.items > 0 && before.passMarks === 0
        && afterBlockedTap.checked === 0 && afterBlockedTap.passMarks === 0
        && afterConfirm.blocked === false && afterConfirm.gate === false && afterConfirm.logs === 1
        && !!afterConfirm.point && afterUnlockedTap >= 1;
      return ok
        ? OK(`items=${before.items}, blocked tap wrote nothing, isolation recorded (run ${afterConfirm.runs}), tap after = ${JSON.stringify(afterUnlockedTap)}`)
        : BAD(JSON.stringify({ before, afterBlockedTap, afterConfirm, afterUnlockedTap, pid }));
    });

    /* ---------- 11.8 account boundary, on the same phone ---------- */
    console.log('\n== 11.8) مرز حساب ==');
    await T('11.8 a second account cannot see the first account\'s buildings', async () => {
      await P.ev(async () => { await api('/auth/logout', { method: 'POST' }); });
      await P.navigate(base + '/index.html');
      await register(P, 'تکنسین دوم', 'devrun2', '123456');
      const seen = await P.ev(async () => {
        const d = await api('/projects');
        return (d.projects || d.items || []).map(x => x.name);
      });
      await P.ev(() => navigate('/projects'));
      await sleep(900);
      const domSeen = await P.ev(() => (document.body.textContent || '').includes('ساختمان خروجی'));
      await P.shot('06-second-account');
      return (seen.length === 0 && domSeen === false)
        ? OK(`api=${JSON.stringify(seen)} domLeak=${domSeen}`)
        : BAD(`api=${JSON.stringify(seen)} domLeak=${domSeen}`);
    });

    await T('E1 no uncaught page error during the whole run', async () => {
      return P.errors.length === 0 ? OK('0 pageerror') : BAD(JSON.stringify(P.errors.slice(0, 3)));
    });

    /* ---------- what a browser cannot stand in for ---------- */
    console.log('\n== آنچه واقعاً گوشی می‌خواهد (در این ران ✅ حساب نمی‌شود) ==');
    SKIP('1.1', 'home-screen install gesture', 'needs the OS install UI');
    SKIP('4.1', 'camera capture', 'needs camera hardware (the file picker path is covered by android-sim 4.2)');
    SKIP('9.1', 'OS notification permission', 'needs the system permission dialog');
    SKIP('10.3/10.4', 'system font scale & physical rotation', 'needs OS-level settings');
    SKIP('—', 'TalkBack / screen-reader output', 'needs a real device with a screen reader');
    SKIP('—', 'Safari / iOS engine', 'needs WebKit hardware');
  } catch (e) {
    fail++;
    console.log('SUITE CRASHED: ' + String((e && e.stack) || e));
  } finally {
    try { srvBox.setMode('up'); srvBox.srv.close(); } catch (e) {}
    if (browser) await browser.close().catch(() => {});
  }
  const json = { generatedAt: new Date().toISOString(), pass, fail, skipped, results };
  fs.writeFileSync(path.join(__dirname, 'device-run-results.json'), JSON.stringify(json, null, 2));
  console.log(`\nDEVICE-RUN RESULT: ${pass} passed, ${fail} failed, ${skipped} skipped`);
  console.log('screenshots → qa/device-shots/ · details → qa/device-run-results.json');
  process.exit(fail ? 1 : 0);
})();
