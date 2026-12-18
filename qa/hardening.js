/* Z Lift — HARDENING suite (jsdom)

   Pins the invariants behind the safety-critical paths that the other suites
   exercise only indirectly:

     A) backup digest   — the checksum written into every file on a
                          technician's phone is a CONTRACT. This suite proves the
                          streaming implementation produces byte-identical digests
                          to the old clone-and-stringify one, that enrich never
                          deep-clones the payload, and that tampering is caught.
     B) import boundary — identifiers and photo payloads arriving inside a backup
                          file (a supported way to move data between phones) are
                          validated before they can reach generated markup, and
                          prototype-pollution keys are refused.
     C) Jalali contract — known date anchors, leap Esfand, and a full 21-year
                          round-trip; every due date and reminder depends on it.
     D) destructive gate— "clear all data" requires the account password.
     E) storage truth   — the usage figure counts photo payloads.
     F) shell statics   — CSP present and sane; the service-worker reload is
                          guarded so a first install cannot reload the app.

   Run:  node qa/hardening.js        Exit 0 = every expectation holds. */
const { JSDOM, VirtualConsole } = require('jsdom');
const { IDBFactory, IDBKeyRange } = require('fake-indexeddb');
const { webcrypto } = require('node:crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const rawHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const readSrc = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
function inlineScripts(htmlStr) {
  return htmlStr.replace(/<script\s+src="([^"]+)"[^>]*><\/script>/g, (m, src) => {
    const fp = path.join(ROOT, src);
    return fs.existsSync(fp) ? '<script>\n' + fs.readFileSync(fp, 'utf8') + '\n</script>' : '<script>/*MISSING*/</script>';
  });
}
const html = inlineScripts(rawHtml);

let pass = 0, fail = 0;
const failures = [];
async function T(name, cond, info) {
  let c = cond;
  if (typeof c === 'function') c = await c();
  else if (c && typeof c.then === 'function') c = await c;
  if (c) { pass++; console.log('  ✓ ' + name); }
  else { fail++; failures.push(name + (info ? ' — ' + info : '')); console.log('  ✗ ' + name + (info ? ' — ' + info : '')); }
}

/* ---------------- boot a fresh app instance (same harness as qa/platform.js) ---------------- */
async function bootApp() {
  const errs = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => {
    const m = String((e && e.detail && e.detail.message) || (e && e.message) || e);
    if (/canvas|getContext|Could not parse CSS|Not implemented|scrollTo|navigation/i.test(m)) return;
    errs.push(m.split('\n')[0].slice(0, 220));
  });
  const dom = new JSDOM(html, {
    url: 'http://localhost:4173/index.html',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(window) {
      window.indexedDB = new IDBFactory();
      window.IDBKeyRange = IDBKeyRange;
      try { Object.defineProperty(window, 'crypto', { value: webcrypto, configurable: true }); } catch (e) {}
      if (!window.TextEncoder) window.TextEncoder = TextEncoder;
      if (!window.TextDecoder) window.TextDecoder = TextDecoder;
    }
  });
  const w = dom.window;
  w.scrollTo = () => {};
  w.print = () => {};
  w.addEventListener('error', e => errs.push('window.error: ' + String(e.message || '').slice(0, 180)));
  const ev = expr => w.eval(expr);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const waitUntil = async (cond, ms = 15000, label = 'condition') => {
    const t0 = Date.now();
    for (;;) { try { if (await cond()) return true; } catch (e) {} if (Date.now() - t0 > ms) throw new Error('timeout: ' + label); await wait(50); }
  };
  const $ = s => w.document.querySelector(s);
  const loadWait = async () => {
    await waitUntil(() => { const c = $('#content'); return c && c.innerHTML.length > 0 && !c.innerHTML.includes('page-loading'); }, 15000, 'page render');
    await wait(300);
  };
  const typeIn = (sel, val) => { const el = $(sel); el.focus(); el.value = val; ['input', 'change'].forEach(t => el.dispatchEvent(new w.Event(t, { bubbles: true, cancelable: true }))); return el; };
  const A = { w, ev, wait, waitUntil, $, loadWait, typeIn, errs };
  await waitUntil(() => ev(`typeof init === 'function'`), 15000, 'boot');
  await ev(`localStorage.setItem('zlift_last_external_backup', String(Date.now()))`);
  await ev(`localStorage.setItem('zlift_backup_snooze', String(Date.now() + 30 * 86400000))`);
  return A;
}
async function registerAs(A, name, user, pass) {
  await A.waitUntil(() => A.ev(`!document.querySelector('#authView').classList.contains('hidden') || !document.querySelector('#appView').classList.contains('hidden')`), 15000, 'auth/app');
  A.$('#tabRegister').click();
  A.typeIn('#authName', name); A.typeIn('#authUsername', user); A.typeIn('#authPassword', pass);
  A.$('#authForm').dispatchEvent(new A.w.Event('submit', { bubbles: true, cancelable: true }));
  await A.waitUntil(() => A.ev(`!document.querySelector('#appView').classList.contains('hidden')`), 15000, 'register');
  await A.loadWait();
}

/* a minimal, DOM-free context that loads ONLY the data layer — proves the
   backup audit never depends on a page module being present */
function dataLayerOnly() {
  const ctx = {
    console, Date, JSON, Math, Number, Object, Array, String, Set, Map, isFinite, parseInt, parseFloat,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    DB_SCHEMA_VERSION: 3, APP_VERSION: '29.7.3', BACKUP_FORMAT_VERSION: 8, LANG: 'fa',
    _lsUid: () => 'testuid', checklistIdentityConflicts: () => []
  };
  vm.createContext(ctx);
  vm.runInContext(readSrc('js/database/backup.js'), ctx);
  return ctx;
}

(async () => {

  /* ==================================================================
     A) backup digest contract
     ================================================================== */
  console.log('\n== A) قرارداد checksum بکاپ (سازگاری با فایل‌های موجود) ==');
  const App = await bootApp();
  await registerAs(App, 'تکنسین هاردنینگ', 'hardtech', '123456');

  /* the reference implementation: the deep clone + stable string the digest
     used to be computed from. Kept alive in the suite (not in the app) so any
     future change to the streaming walk fails here instead of on a phone. */
  const referenceChecksum = App.ev(`(function (bk) {
    const clone = JSON.parse(JSON.stringify(bk || {}));
    if (clone.integrity) delete clone.integrity;
    if (clone.metadata && clone.metadata.integrity) delete clone.metadata.integrity;
    const s = stableBackupString(clone);
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return 'fnv1a32-' + h.toString(16).padStart(8, '0');
  })`);

  const fixtures = [
    ['empty', `{}`],
    ['plain backup', `{app:'zlift',formatVersion:8,projects:[{id:'a1',name:'x',createdAt:1}],services:[],photos:[]}`],
    ['undefined + fractional values', `{app:'zlift',projects:[{id:'a1'}],invoices:[{id:'i1',items:[{desc:'d',qty:2.5,price:1000,partId:undefined},{desc:'',qty:0,price:0}]}]}`],
    ['nested history + shortQty', `{app:'zlift',parts:[{id:'p',qty:1,history:[{id:'h',qty:-1,shortQty:undefined,note:'n',prevQty:3,newQty:2}]}]}`],
    ['existing integrity blocks', `{app:'zlift',integrity:{algorithm:'fnv1a32-stable-json',checksum:'zzz'},metadata:{a:1,integrity:{checksum:'x'}},projects:[]}`],
    ['numeric edge cases', `{app:'zlift',nums:[0,-0,NaN,Infinity,1e21,1.5,-2],nested:{z:null,t:true,s:'q'}}`]
  ];
  let digestMismatch = '';
  for (const [label, src] of fixtures) {
    const fixture = App.ev('(' + src + ')');
    App.w.__fixture = fixture;
    const live = App.ev('backupChecksum(__fixture)');
    const ref = await referenceChecksum(fixture);
    if (live !== ref) digestMismatch = label + ': ' + live + ' vs ' + ref;
  }
  await T('A1 digest matches the legacy clone-and-stringify implementation for every fixture', digestMismatch === '', digestMismatch);

  const mutation = App.ev(`(function () {
    const bk = { app: 'zlift', formatVersion: 8, projects: [{ id: 'p1', name: 'x' }], photos: [{ id: 'ph1', data: 'data:image/jpeg;base64,AAAA' }] };
    const before = JSON.stringify(bk);
    backupChecksum(bk);
    enrichBackupMetadata(bk);
    return before === JSON.stringify(bk);
  })()`);
  await T('A2 neither the digest nor enrich mutates the caller\'s backup', mutation);

  const shallow = App.ev(`(function () {
    const bk = { app: 'zlift', formatVersion: 8, projects: [{ id: 'p1' }], photos: [{ id: 'ph1', data: 'data:image/jpeg;base64,AAAA' }, { id: 'ph2', data: 'data:image/jpeg;base64,BBBB' }] };
    const out = enrichBackupMetadata(bk);
    /* a deep clone would hand back new arrays/records; the payload must be
       shared by reference, which is what keeps peak memory at ~1x */
    return out.photos === bk.photos && out.projects === bk.projects && out.metadata !== bk.metadata;
  })()`);
  await T('A3 enrich shares the payload by reference (no deep clone) but replaces metadata', shallow);

  const tampered = App.ev(`(function () {
    const bk = { app: 'zlift', formatVersion: 8, exportedAt: 1700000000000, projects: [{ id: 'p1', name: 'in', createdAt: 1, updatedAt: 2 }] };
    const signed = enrichBackupMetadata(bk);
    const clean = validateBackup(signed);
    signed.projects[0].name = 'tampered';
    const dirty = validateBackup(signed);
    return { cleanOk: clean.ok, dirtyOk: dirty.ok, why: dirty.why };
  })()`);
  await T('A4 a clean backup validates and a tampered one is rejected with `checksum`',
    tampered.cleanOk === true && tampered.dirtyOk === false && tampered.why === 'checksum', JSON.stringify(tampered));

  const roundTrip = App.ev(`(async function () {
    const d = await api('/backup');
    const signed = enrichBackupMetadata(d.backup);
    const v = validateBackup(signed);
    /* the digest must survive a JSON round-trip through a file on disk */
    const fromDisk = JSON.parse(JSON.stringify(signed));
    return { ok: v.ok, why: v.why || '', fileOk: validateBackup(fromDisk).ok };
  })()`, );
  const rt = await roundTrip;
  await T('A5 a real export from this device validates, and still validates after a file round-trip',
    rt.ok === true && rt.fileOk === true, JSON.stringify(rt));

  /* ==================================================================
     B) import boundary
     ================================================================== */
  console.log('\n== B) مرز ایمپورت (شناسه‌ها، عکس، آلودگی prototype) ==');
  const badIds = App.ev(`(function () {
    const base = () => ({ app: 'zlift', formatVersion: 8, projects: [], notes: [], photos: [] });
    const out = {};
    const tryId = (label, row, coll) => {
      const bk = base();
      bk[coll || 'notes'] = [row];
      const a = auditBackupData(bk, {});
      out[label] = a.errors.join('|');
    };
    tryId('quote', { id: "x');alert(1);//", title: 't' });
    tryId('angle', { id: '<img src=x onerror=alert(1)>', title: 't' });
    tryId('space', { id: 'a b', title: 't' });
    tryId('contextQuote', { id: 'n1', title: 't', projectId: "p1');alert(1);//" });
    return out;
  })()`);
  await T('B1 an id containing a quote is refused (`id-charset`)', /notes:id-charset/.test(badIds.quote), badIds.quote);
  await T('B2 an id containing markup is refused', /notes:id-charset/.test(badIds.angle), badIds.angle);
  await T('B3 an id containing whitespace is refused', /notes:id-charset/.test(badIds.space), badIds.space);
  await T('B4 a context id (projectId) containing a quote is refused', /projectId-charset/.test(badIds.contextQuote), badIds.contextQuote);

  const goodIds = App.ev(`(function () {
    const bk = { app: 'zlift', formatVersion: 8, exportedAt: 1,
      projects: [{ id: '9f2c1ab34de5f607', name: 'B', createdAt: 1, updatedAt: 2 }],
      notes: [{ id: '9f2c1ab34de5f608', title: 't', projectId: '9f2c1ab34de5f607' }],
      services: [{ id: '9f2c1ab34de5f609', projectId: '9f2c1ab34de5f607', elevatorId: '9f2c1ab34de5f607', date: 1 }],
      photos: [{ id: 'auto-1700000000000-9f2c1ab3', projectId: '9f2c1ab34de5f607', data: 'data:image/jpeg;base64,AAAA' }] };
    const a = auditBackupData(bk, {});
    return { ok: a.ok, errors: a.errors };
  })()`);
  await T('B5 real app-shaped ids (hex, auto-…, dotted) still pass', goodIds.ok === true, JSON.stringify(goodIds.errors));

  const proto = App.ev(`(function () {
    const bk = { app: 'zlift', formatVersion: 8, projects: [{ id: 'p1' }], notes: [] };
    bk.notes.push(JSON.parse('{"id":"n1","title":"t","__proto__":{"polluted":true}}'));
    return auditBackupData(bk, {}).errors.join('|');
  })()`);
  await T('B6 a record carrying a `__proto__` key is refused (`unsafe keys`)', /unsafe keys/.test(proto), proto);

  const photoScheme = App.ev(`(function () {
    const bk = { app: 'zlift', formatVersion: 8, projects: [], photos: [{ id: 'ph1', data: 'data:text/html;base64,PHNjcmlwdD4=' }] };
    return auditBackupData(bk, {}).errors.join('|');
  })()`);
  await T('B7 a photo payload that is not an image data URL is refused', /photos:data/.test(photoScheme), photoScheme);

  const isolated = dataLayerOnly();
  const isolatedResult = isolated.auditBackupData(
    { app: 'zlift', formatVersion: 8, projects: [], photos: [{ id: 'ph1', data: 'data:text/html;base64,PHNjcmlwdD4=' }] }, {});
  await T('B8 the data layer validates a backup with no page module loaded (no ReferenceError)',
    isolatedResult.ok === false && isolatedResult.errors.join('|').indexOf('photos:data') !== -1,
    JSON.stringify(isolatedResult.errors));

  const mergeRejected = await App.ev(`(async function () {
    const before = (await api('/projects')).projects.length;
    const hostile = { app: 'zlift', formatVersion: 8, exportedAt: Date.now(),
      projects: [{ id: "p');window.__pwned=1;//", name: 'hostile', createdAt: Date.now(), updatedAt: Date.now() }],
      notes: [], photos: [], services: [] };
    let code = '';
    try { await api('/backup', { method: 'PUT', body: { backup: hostile } }); }
    catch (e) { code = String(e && e.code || e && e.message || e); }
    const after = (await api('/projects')).projects.length;
    return { code, unchanged: before === after, pwned: window.__pwned === 1 };
  })()`);
  await T('B9 a hostile backup is refused by the import API and nothing is written',
    /bad_backup/.test(mergeRejected.code) && mergeRejected.unchanged === true && mergeRejected.pwned === false,
    JSON.stringify(mergeRejected));

  /* ==================================================================
     C) Jalali calendar contract
     ================================================================== */
  console.log('\n== C) قرارداد تقویم جلالی ==');
  const anchors = App.ev(`(function () {
    const at = (y, m, d) => new Date(y, m - 1, d, 12, 0, 0).getTime();
    const j = ts => { const x = tsToJalali(ts); return x.jy + '/' + x.jm + '/' + x.jd; };
    return {
      dec2026: j(at(2026, 12, 15)),
      nowruz1403: j(at(2024, 3, 20)),
      lastDay1402: j(at(2024, 3, 19)),
      y2000: j(at(2000, 1, 1)),
      revolution: j(at(1979, 2, 11)),
      back1405: (function () { const d = new Date(jalaliToTs(1405, 9, 24)); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); })()
    };
  })()`);
  await T('C1 known date anchors convert correctly',
    anchors.dec2026 === '1405/9/24' && anchors.nowruz1403 === '1403/1/1' && anchors.lastDay1402 === '1402/12/29' &&
    anchors.y2000 === '1378/10/11' && anchors.revolution === '1357/11/22' && anchors.back1405 === '2026-12-15',
    JSON.stringify(anchors));

  const leaps = App.ev(`[1399,1400,1403,1404,1407,1408].map(y => [y, jalDaysInMonth(y, 12)])`);
  /* leap years around the current decade: 1399, 1403, 1408 (Esfand 30);
     1400, 1404, 1407 are common years (Esfand 29) */
  await T('C2 Esfand is 30 days exactly in leap years (1399, 1403, 1408) and 29 otherwise',
    JSON.stringify(leaps) === JSON.stringify([[1399, 30], [1400, 29], [1403, 30], [1404, 29], [1407, 29], [1408, 30]]),
    JSON.stringify(leaps));

  const roundTripCount = App.ev(`(function () {
    let checked = 0, bad = 0;
    for (let jy = 1395; jy <= 1415; jy++) {
      for (let jm = 1; jm <= 12; jm++) {
        const days = jalDaysInMonth(jy, jm);
        for (let jd = 1; jd <= days; jd++) {
          checked++;
          const b = tsToJalali(jalaliToTs(jy, jm, jd));
          if (b.jy !== jy || b.jm !== jm || b.jd !== jd) bad++;
        }
      }
    }
    return { checked, bad };
  })()`);
  await T('C3 every day of 1395–1415 round-trips (ts → jalali → ts)', roundTripCount.bad === 0 && roundTripCount.checked > 7000,
    JSON.stringify(roundTripCount));

  const monthSpan = App.ev(`(function () {
    const r = jalMonthRange(1403, 12);
    return { days: Math.round((r.to - r.from) / 86400000) };
  })()`);
  await T('C4 a leap month spans exactly 30 days as a range', monthSpan.days === 30, JSON.stringify(monthSpan));

  /* ==================================================================
     D) destructive action gate
     ================================================================== */
  console.log('\n== D) دروازهٔ عملیات بازگشت‌ناپذیر ==');
  const gateOpens = await App.ev(`(function () {
    clearAllData();
    const modal = document.getElementById('modalOverlay');
    return { open: !!modal, hasPassword: !!document.getElementById('clr_pass'), stillHasData: _lsDB !== null };
  })()`);
  await T('D1 clear-all opens a password gate and touches no data yet',
    gateOpens.open === true && gateOpens.hasPassword === true && gateOpens.stillHasData === true, JSON.stringify(gateOpens));

  const wrongPass = await App.ev(`(async function () {
    const input = document.getElementById('clr_pass');
    input.value = 'definitely-wrong';
    document.getElementById('clrGo').click();
    await new Promise(r => setTimeout(r, 400));
    let apiCode = '';
    try { await api('/auth/verify', { method: 'POST', body: { password: 'definitely-wrong' } }); }
    catch (e) { apiCode = String(e && e.code || ''); }
    return { wiped: _lsDB === null, apiCode, appStillThere: !!document.querySelector('#appView') && !document.querySelector('#appView').classList.contains('hidden') };
  })()`);
  await T('D2 a wrong password erases nothing and /auth/verify rejects it',
    wrongPass.wiped === false && wrongPass.apiCode === 'invalid_credentials',
    JSON.stringify(wrongPass));

  const rightPass = await App.ev(`(async function () {
    await api('/auth/verify', { method: 'POST', body: { password: '123456' } });
    const verified = true;
    document.getElementById('clr_pass').value = '123456';
    document.getElementById('clrGo').click();
    await new Promise(r => setTimeout(r, 1200));
    return { verified, cleared: _lsDB === null, loggedOut: document.querySelector('#authView') && !document.querySelector('#authView').classList.contains('hidden') };
  })()`);
  await T('D3 the correct password passes /auth/verify and clears the device', rightPass.cleared === true && rightPass.loggedOut === true,
    JSON.stringify(rightPass));

  await T('D4 no uncaught error escaped the destructive flow', App.errs.length === 0, App.errs.slice(0, 3).join(' | '));

  /* ==================================================================
     E) storage reporting
     ================================================================== */
  console.log('\n== E) گزارش صادقانهٔ فضای مصرفی ==');
  const E = await bootApp();
  await E.typeIn('#authUsername', 'tech'); E.typeIn('#authPassword', '123456');
  E.$('#authForm').dispatchEvent(new E.w.Event('submit', { bubbles: true, cancelable: true }));
  await E.waitUntil(() => E.ev(`!document.querySelector('#appView').classList.contains('hidden')`), 15000, 'demo login');
  await E.loadWait();

  const usage = E.ev(`(function () {
    const before = _lsUsage();
    /* a payload that only exists inline must show up in the figure */
    _lsDB.photos.push({ id: 'phx', data: 'data:image/jpeg;base64,' + 'A'.repeat(500) });
    const after = _lsUsage();
    const text = storageUsageText();
    return { gained: after.bytes - before.bytes, texts: text };
  })()`);
  await T('E1 an inline photo payload is counted in the usage figure', usage.gained >= 1000, JSON.stringify(usage));
  await T('E2 the usage line reports MB and a photo count', /MB/.test(usage.texts) && /[0-9۰-۹]/.test(usage.texts), usage.texts);

  await E.ev(`navigate('/settings')`); await E.loadWait();
  const settingsUsage = E.ev(`(function () {
    const el = document.getElementById('st_usage_value');
    return { present: !!el, text: el ? el.textContent.trim() : '' };
  })()`);
  await T('E3 Settings renders the storage figure', settingsUsage.present === true && settingsUsage.text.length > 0, JSON.stringify(settingsUsage));

  /* ==================================================================
     G) elevator lifecycle: no shaft may outlive its building
     ================================================================== */
  console.log('\n== G) چرخهٔ عمر شفت (هیچ شفتی بدون ساختمان نمی‌ماند) ==');
  const G = await bootApp();
  await registerAs(G, 'تکنسین شفت', 'guy', '123456');
  const orphan = await G.ev(`(async function () {
    const p = await api('/projects', { method: 'POST', body: { name: 'برج شفت‌دار', floors: 9 } });
    const pid = p.project.id;
    const second = await api('/projects/' + pid + '/elevators', { method: 'POST', body: { name: 'شفت جنوبی', floors: 9 } });
    const eid = second.elevator.id;
    const created = await api('/services', { method: 'POST', body: { projectId: pid, elevatorId: eid, serviceType: 'maintenance', date: 1796850000000, workDone: 'سرویس شفت جنوبی' } });
    const sid = created.service.id;
    const before = { elevators: (_lsDB.elevators || []).filter(e => e.projectId === pid).length };
    await api('/projects/' + pid, { method: 'DELETE' });
    const gone = (_lsDB.elevators || []).filter(e => e.projectId === pid);
    const svc = (_lsDB.services || []).filter(x => x.id === sid)[0] || {};
    let verify = '';
    try { await STRUCTURED_DB.verifyAggregate(_lsDB); } catch (e) { verify = String(e.message || e); }
    return { before, goneCount: gone.length, keptService: !!svc.id, serviceProjectId: svc.projectId,
             elevatorInfo: String(svc.elevatorInfo || ''), verify };
  })()`);
  await T('G1 deleting a building removes exactly its shaft rows (no dangling elevator)',
    orphan.before.elevators === 2 && orphan.goneCount === 0, JSON.stringify(orphan));
  await T('G2 shaft service history survives the delete and keeps its context stamp',
    orphan.keptService === true && orphan.serviceProjectId === '' && orphan.elevatorInfo.length > 0, JSON.stringify(orphan));
  await T('G3 the stored aggregate is still internally consistent afterwards',
    orphan.verify === '', orphan.verify);

  const dangling = await G.ev(`(function () {
    const bad = JSON.parse(JSON.stringify(_lsDB));
    bad.elevators.push({ id: 'ghost-shaft', projectId: 'no-such-project', name: 'شفت یتیم', floors: 3 });
    const refused = STRUCTURED_DB.validate(bad);
    const repaired = STRUCTURED_DB.repairProjectRefs(bad);
    const ghost = bad.elevators.filter(e => e.id === 'ghost-shaft')[0] || {};
    const after = STRUCTURED_DB.validate(bad);
    return { refusedOk: !!refused.ok, why: String(refused.why || ''), repaired: !!repaired,
             kept: !!ghost.id, ghostProjectId: ghost.projectId, detachedFrom: String(ghost.detachedFrom || ''),
             afterOk: !!after.ok };
  })()`);
  await T('G4 a shaft pointing at a missing building is refused before any write',
    dangling.refusedOk === false && dangling.why.indexOf('elevator-dangling') === 0, JSON.stringify(dangling));
  await T('G5 the recovery pass detaches that shaft instead of deleting it',
    dangling.repaired === true && dangling.kept === true && dangling.ghostProjectId === '' &&
    dangling.detachedFrom === 'projectId:no-such-project' && dangling.afterOk === true, JSON.stringify(dangling));

  /* ==================================================================
     F) shell statics
     ================================================================== */
  console.log('\n== F) سخت‌سازی شِل ==');
  const csp = (rawHtml.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/) || [])[1] || '';
  await T('F1 index.html declares a Content-Security-Policy', csp.length > 0, csp.slice(0, 80));
  await T('F2 the policy allows no eval and no wildcard sources',
    csp.length > 0 && !/unsafe-eval/.test(csp) && !/(^|[\s;])\*([\s;]|$)/.test(csp) && !/\*/.test(csp), csp);
  await T('F3 the policy restricts scripts and objects to the origin',
    /script-src 'self'/.test(csp) && /object-src 'none'/.test(csp) && /base-uri 'none'/.test(csp), csp);

  const pwa = readSrc('js/pwa.js');
  await T('F4 the service-worker reload is ignored on a first install',
    /_swHadController/.test(pwa) && /if \(!_swHadController\) return;/.test(pwa), '');
  await T('F5 a first install shows no phantom "update ready" banner',
    /if \(!_swHadController\) return; showUpdateBanner\(\)/.test(pwa), '');

  const sw = readSrc('sw.js');
  await T('F6 the worker never caches a partial or non-200 response',
    /response.status !== 200/.test(sw) && /response.type === 'opaqueredirect'/.test(sw), '');
  await T('F7 precache has a per-asset deadline so one stalled file cannot block install',
    /ASSET_TIMEOUT/.test(sw) && /precacheOne/.test(sw) && /withTimeout\(fetchFresh\(url\)/.test(sw) && !/addAll\(CORE\)/.test(sw), '');
  await T('F8 static assets fall back to the cached copy on a stalled network',
    /withTimeout\(fetch\(req\)[\s\S]{0,260}caches\.match\(req\)/.test(sw) && /markNavResult\(false\);\s*\/\/.*hanging/.test(sw), '');
  await T('F9 an asset cache miss fails fast instead of retrying the hanging network',
    !/hit \|\| fetch\(req\)/.test(sw) && /caches\.match\(req\)\.then\(hit => hit \|\| Response\.error\(\)\)/.test(sw), '');
  await T('F10 known-bad network serves assets cache-first (found by qa/device-run.js)',
    /if \(!navNetworkHealthy\) \{\s*e\.respondWith\(\s*caches\.match\(req\)/.test(sw), '');

  /* ==================================================================
     H) hostile record fields cannot inject markup
     ================================================================== */
  console.log('\n== H) فیلدهای دستکاری‌شده نمی‌توانند HTML/کد تزریق کنند ==');
  const H = await bootApp();
  await registerAs(H, 'تکنسین تزریق', 'inj', '123456');
  const HOSTILE = '" ><img src=x data-xss=1>';
  const injected = await H.ev(`(async function () {
    const P = ${JSON.stringify(HOSTILE)};
    const now = Date.now();
    const bk = JSON.parse(JSON.stringify((await api('/backup', { method: 'GET' })).backup));
    const fill = v => (typeof v === 'string' ? v.split('__P__').join(P) : v);
    const row = o => { const r = {}; Object.keys(o).forEach(k => { r[k] = fill(o[k]); }); return r; };
    bk.projects = [row({ id: 'pjx', name: '__P__', customer: '__P__', location: '__P__', elevatorType: '__P__', status: '__P__', notes: '__P__', progress: '__P__', floors: '__P__', capacityKg: '__P__', persons: '__P__', stops: '__P__', speed: '__P__', createdAt: now, updatedAt: now })];
    bk.parts = [row({ id: 'ptx', name: '__P__', category: '__P__', unit: '__P__', qty: '__P__', minQty: '__P__', price: '__P__', history: [], updatedAt: now })];
    bk.services = [row({ id: 'svx', projectId: 'pjx', title: '__P__', customer: '__P__', workDone: '__P__', reportNo: '__P__', serviceType: '__P__', finalStatus: '__P__', date: now, createdAt: now, updatedAt: now })];
    ['notes','checklists','diagSessions','calcSaves','issues','tools','photos','invoices','contracts','reminders','measurements','safetyLogs','archivedProjects'].forEach(k => { bk[k] = []; });
    bk.integrity = { algorithm: 'fnv1a32-stable-json', checksum: backupChecksum(bk) };
    if (bk.metadata) bk.metadata.integrity = bk.integrity;
    let err = '';
    try { await api('/backup', { method: 'PUT', body: { backup: bk } }); } catch (e) { err = String(e && (e.code || e.message)); }
    const per = {};
    for (const r of ['/dashboard', '/projects', '/projects/pjx', '/inventory', '/services']) {
      navigate(r);
      await new Promise(res => setTimeout(res, 450));
      per[r] = document.querySelectorAll('[data-xss]').length;
    }
    const widths = [...document.querySelectorAll('.mini-progress .fill, .bar .fill, #progBar')].map(el => el.style.width);
    navigate('/projects');
    return { err, per, widths, total: Object.values(per).reduce((a, b) => a + b, 0) };
  })()`);
  await T('H1 a crafted backup still restores (fields are data, not code)', injected.err === '', injected.err);
  await T('H2 no injected element survives on any rendered route', injected.total === 0, JSON.stringify(injected.per));
  await T('H3 progress renders as a clamped number, never as markup', injected.widths.every(w => /^([0-9]{1,3})%$/.test(w)), JSON.stringify(injected.widths.slice(0, 5)));

  const helpers = H.ev(`(function () {
    return { pctHostile: pct(${JSON.stringify(HOSTILE)}), pctNeg: pct(-5), pctBig: pct(150), pctNum: pct('45'),
             faNumHostile: faNum('<img src=x>'), faNumDigits: faNum(1250), faNumMoney: faNum('12,500'), faNumPersian: faNum('۱۲۵۰') };
  })()`);
  await T('H4 pct() clamps any value into 0–100', helpers.pctHostile === 0 && helpers.pctNeg === 0 && helpers.pctBig === 100 && helpers.pctNum === 45, JSON.stringify(helpers));
  await T('H5 faNum() escapes markup but keeps numbers and separators intact',
    /&lt;img/.test(helpers.faNumHostile) && helpers.faNumDigits === '۱۲۵۰' && helpers.faNumMoney === '۱۲,۵۰۰' && helpers.faNumPersian === '۱۲۵۰',
    JSON.stringify(helpers));

  /* ==================================================================
     I) a second account cannot export the first account's records
     ================================================================== */
  console.log('\n== I) خروجی بکاپ فقط دادهٔ همان حساب است ==');
  const I = await bootApp();
  const scope = await I.ev(`(async function () {
    const a = await api('/auth/register', { method: 'POST', body: { username: 'owner', password: '123456', name: 'A' } });
    state.token = a.token; state.user = a.user;
    const p = await api('/projects', { method: 'POST', body: { name: 'برج حساب اول', floors: 7, capacityKg: 630 } });
    await api('/services', { method: 'POST', body: { projectId: p.project.id, serviceType: 'maintenance', date: Date.now(), workDone: 'سرویس' } });
    const aExp = (await api('/backup', { method: 'GET' })).backup;
    const b = await api('/auth/register', { method: 'POST', body: { username: 'intruder', password: '123456', name: 'B' } });
    state.token = b.token; state.user = b.user;
    const bList = await api('/projects');
    const bExp = (await api('/backup', { method: 'GET' })).backup;
    return { aProjects: aExp.projects.length, aServices: aExp.services.length,
             bListProjects: bList.projects.length, bExportProjects: bExp.projects.length,
             bExportServices: (bExp.services || []).length, bExportParts: (bExp.parts || []).length };
  })()`);
  await T('I1 the owner still exports his own buildings and history',
    scope.aProjects === 1 && scope.aServices === 1, JSON.stringify(scope));
  await T('I2 a second account sees none of them in the list',
    scope.bListProjects === 0, JSON.stringify(scope));
  await T('I3 …and cannot smuggle them into a backup file either',
    scope.bExportProjects === 0 && scope.bExportServices === 0, JSON.stringify(scope));

  /* the pathological case the filter has to survive: a row of the second
     account that points at the first account's building (today's API accepts
     that reference). The export must stay a VALID backup — files that cannot
     be restored are worse than a missing link — without pulling the other
     account's building in. */
  const crossOwner = await I.ev(`(async function () {
    const a = (await api('/auth/login', { method: 'POST', body: { username: 'owner', password: '123456' } }));
    state.token = a.token; state.user = a.user;
    const aProject = (await api('/projects')).projects[0].id;
    const b = (await api('/auth/login', { method: 'POST', body: { username: 'intruder', password: '123456' } }));
    state.token = b.token; state.user = b.user;
    /* A record written by a build that predates the write-side guard: injected
       straight into the aggregate, which is exactly what an upgraded device
       carries. (Since v29.7.5 the API refuses to create this row at all — J1.) */
    const legacyRow = { id: 'legacy-cross-owner', typeId: 'temp', kind: 'numeric', value: 31,
      projectId: aProject, point: 'x', ts: Date.now(), _owner: b.user.id, createdAt: Date.now(), updatedAt: Date.now() };
    _lsDB.measurements.push(legacyRow);
    await _lsSave();
    const writeErr = '';
    const bk = (await api('/backup', { method: 'GET' })).backup;
    const audit = auditBackupData(bk, { requireTimestamps: false });
    const row = (bk.measurements || [])[0] || {};
    return { writeErr, auditOk: audit.ok, auditErr: (audit.errors || [])[0] || '',
             projects: (bk.projects || []).length, measurements: (bk.measurements || []).length,
             rowProject: String(row.projectId || ''), rowStamp: String(row.projectInfo || ''), hasA: (bk.projects || []).some(p => p.id === aProject) };
  })()`);
  await T('I4 a LEGACY record pointing at another account\'s building keeps the file restorable (link detached, no foreign row)',
    crossOwner.auditOk === true && crossOwner.hasA === false && crossOwner.rowProject === '' && crossOwner.measurements === 1,
    JSON.stringify(crossOwner));

  /* ==================================================================
     J) write-side context guard: no writing into a building you cannot see
     ================================================================== */
  console.log('\n== J) نوشتن در ساختمانِ حساب دیگر ممنوع است ==');
  const J = await bootApp();
  const guard = await J.ev(`(async function () {
    const a = await api('/auth/register', { method: 'POST', body: { username: 'ownera', password: '123456', name: 'A' } });
    state.token = a.token; state.user = a.user;
    const aProject = (await api('/projects', { method: 'POST', body: { name: 'برج حساب اول', floors: 8 } })).project;
    const aMeasBefore = ((await api('/measurements')).items || []).length;

    const b = await api('/auth/register', { method: 'POST', body: { username: 'ownerb', password: '123456', name: 'B' } });
    state.token = b.token; state.user = b.user;
    const bProject = (await api('/projects', { method: 'POST', body: { name: 'برج حساب دوم', floors: 4 } })).project;

    const write = async (body) => {
      try { await api('/measurements', { method: 'POST', body }); return 'accepted'; }
      catch (e) { return String(e && (e.code || e.message)); }
    };
    const crossProject = await write({ typeId: 'temp', kind: 'numeric', value: 30, projectId: aProject.id, ts: Date.now() });
    const ownProject = await write({ typeId: 'temp', kind: 'numeric', value: 31, projectId: bProject.id, ts: Date.now() });
    const unknownProject = await write({ typeId: 'temp', kind: 'numeric', value: 32, projectId: 'no-such-project', ts: Date.now() });

    /* the seam policy is unchanged: an unknown id is accepted and simply not stored */
    const seam = await (async () => {
      const part = (await api('/parts', { method: 'POST', body: { name: 'seam part J', qty: 5, price: 10 } })).part;
      try { await api('/parts-consume', { method: 'POST', body: { partId: part.id, qty: 1, projectId: 'no-such-project', note: 'x' } }); return 'accepted'; }
      catch (e) { return String(e && (e.code || e.message)); }
    })();

    /* back to A: his building must be untouched and free of B's rows */
    state.token = a.token; state.user = a.user;
    const aMeasAfter = ((await api('/measurements')).items || []).length;
    const bMeasCount = ((await (async () => { state.token = b.token; state.user = b.user; return api('/measurements'); })()).items || []).length;
    return { crossProject, ownProject, unknownProject, seam, aMeasBefore, aMeasAfter, bMeasCount, aProject: aProject.id, bProject: bProject.id };
  })()`);
  await T('J1 a record cannot be attached to another account\'s building', guard.crossProject === 'not_found', JSON.stringify(guard));
  await T('J2 the caller\'s own building still accepts the write', guard.ownProject === 'accepted', JSON.stringify(guard));
  await T('J3 nothing leaked into the other account (counts unchanged on both sides)',
    guard.aMeasBefore === 0 && guard.aMeasAfter === 0 && guard.bMeasCount === 1, JSON.stringify(guard));
  await T('J4 an unknown id keeps each handler\'s existing policy (dropped, or rejected by its own resolver)',
    (guard.unknownProject === 'PROJECT_NOT_FOUND' || guard.unknownProject === 'accepted') && guard.seam === 'accepted',
    JSON.stringify(guard));

  /* ==================================================================
     K) calculator contract: never a non-finite number in a result
     ================================================================== */
  console.log('\n== K) قرارداد ماشین‌حساب‌ها: هیچ نتیجهٔ غیرمتناهی ==');
  const calcs = J.ev(`(function () {
    const probe = (calc, build) => {
      const vals = {}; calc.inputs.forEach(i => { vals[i.id] = build(i); });
      try {
        const rows = calc.compute(vals);
        /* the rendered value can carry Persian digits and units, so the contract
           is checked on the text: a non-finite number always shows up as
           NaN / Infinity / ∞ in whatever locale */
        const bad = (rows || []).filter(r => r && /(NaN|Infinity|∞)/.test(String(r.val)));
        return bad.length ? 'non-finite:' + bad.map(r => r.val).join('|') : 'ok';
      } catch (e) { return 'threw'; }
    };
    const bad = [];
    CALCULATORS.forEach(calc => {
      const zero = probe(calc, () => 0);
      const neg = probe(calc, () => -1);
      const huge = probe(calc, () => 1e9);
      [zero, neg, huge].forEach(res => { if (res.indexOf('non-finite') === 0) bad.push(calc.id + ':' + res); });
    });
    return { count: CALCULATORS.length, bad };
  })()`);
  await T('K1 every calculator either computes a finite number or throws for degenerate input',
    calcs.bad.length === 0 && calcs.count >= 26, JSON.stringify(calcs));

  /* ==================================================================
     L) standards provenance: nothing becomes "verified" by itself
     ================================================================== */
  console.log('\n== L) منبع استاندارد: هیچ بندی خودبه‌خود تأییدشده نمی‌شود ==');
  const L = await bootApp();
  await registerAs(L, 'تکنسین استاندارد', 'stdtech', '123456');
  const prov = await L.ev(`(function () {
    const shipped = STANDARD_RECORDS.map(r => ({ id: r.id, edition: r.edition, source: r.source, status: r.verificationStatus }));
    const allUnverified = shipped.every(r => r.status === STANDARD_VERIFICATION.UNVERIFIED && !r.edition && !r.source);
    const anyVerified = shipped.some(r => r.status === STANDARD_VERIFICATION.VERIFIED);
    const article = STD_SETS[0].list[0];
    const record = standardRecord(article, STD_SETS[0]);
    const before = stdStatusOf(record);
    const partial = saveStdSource(record.id, { edition: 'EN 81-20:2020', source: '' });      // incomplete -> refused
    const saved = saveStdSource(record.id, { edition: 'EN 81-20:2020', source: 'خریداری‌شده — سند شمارهٔ ۱۲', page: '§5.2.1.4.1' });
    const after = stdStatusOf(record);
    const shippedStatusUntouched = record.verificationStatus;
    const badge = stdStatusBadge(record);
    const stored = stdSourceOf(record.id);
    const cleared = clearStdSource(record.id);
    const afterClear = stdStatusOf(record);
    return { count: shipped.length, allUnverified, anyVerified, before, partial, saved, after,
             shippedStatusUntouched, badge, storedEdition: stored && stored.edition, cleared, afterClear };
  })()`);
  await T('L1 every shipped record is UNVERIFIED with no edition/source', prov.allUnverified === true && prov.anyVerified === false, JSON.stringify({ count: prov.count, anyVerified: prov.anyVerified }));
  await T('L2 a note needs both edition and source', prov.partial === false && prov.saved === true, JSON.stringify(prov));
  await T('L3 a recorded note shows as USER-RECORDED, never VERIFIED',
    prov.before === 'UNVERIFIED' && prov.after === 'USER-RECORDED' && !/VERIFIED(?!\s*‐)/.test(prov.badge.replace('UNVERIFIED', '')) && prov.badge.indexOf('USER-RECORDED') !== -1,
    JSON.stringify({ before: prov.before, after: prov.after, badge: prov.badge }));
  await T('L4 recording never rewrites the shipped verification status',
    prov.shippedStatusUntouched === 'UNVERIFIED' && prov.storedEdition === 'EN 81-20:2020', JSON.stringify(prov));
  await T('L5 removing the note returns the record to UNVERIFIED', prov.cleared === true && prov.afterClear === 'UNVERIFIED', JSON.stringify(prov));

  const provUi = await L.ev(`(function () {
    navigate('/standards');
    const first = STD_SETS[0].list[0];
    const record = standardRecord(first, STD_SETS[0]);
    openStdArticle(first.id);
    const modalBefore = (document.querySelector('#modalOverlay') || {}).innerHTML || '';
    saveStdSource(record.id, { edition: 'EN 81-20:2020', source: 'سند آزمون', page: 'p.1' });
    openStdArticle(first.id);
    const modalAfter = (document.querySelector('#modalOverlay') || {}).innerHTML || '';
    clearStdSource(record.id);
    return { hasButton: /stdSourceBtn|stdSourceEditBtn/.test(modalBefore) || modalBefore.indexOf('📝') !== -1,
             hintBefore: modalBefore.indexOf('فقط این دستگاه') !== -1 || modalBefore.indexOf('this device only') !== -1,
             hintAfter: modalAfter.indexOf('فقط این دستگاه') !== -1 || modalAfter.indexOf('this device only') !== -1,
             showsEdition: modalAfter.indexOf('EN 81-20:2020') !== -1 };
  })()`);
  await T('L6 the article sheet offers recording and shows the note with a device-only warning',
    provUi.hasButton === true && provUi.hintAfter === true && provUi.showsEdition === true, JSON.stringify(provUi));

  /* ==================================================================
     M) service worker: cache-first after a failure (audit B6)
     ------------------------------------------------------------------
     sw.js is executed for real inside a vm with a stubbed CacheStorage and a
     network that can be switched to down / hanging. Every claim below is a
     measured behaviour of the shipped file, not a regex over its source.
     ================================================================== */
  console.log('\n== M) سرویس‌ورکر: پس از یک شکست، پوسته فوراً از کش ==');
  const makeSwHarness = () => {
    const state = { mode: 'up', fetches: 0, listeners: {} };
    const store = new Map();
    const abs = x => {
      const raw = typeof x === 'string' ? x : (x && x.url) || String(x);
      try { return new URL(raw, 'https://app.test/').href; } catch (e) { return raw; }
    };
    class FakeResponse {
      constructor(body, status, type) { this._body = body; this.status = status === undefined ? 200 : status; this.type = type || 'basic'; this.ok = this.status >= 200 && this.status < 300; }
      clone() { return new FakeResponse(this._body, this.status, this.type); }
      text() { return Promise.resolve(String(this._body)); }
      static error() { return new FakeResponse('', 0, 'error'); }
    }
    const cacheObj = {
      put(req, res) { store.set(abs(req), res); return Promise.resolve(); },
      match(req) { return Promise.resolve(store.get(abs(req))); },
      keys() { return Promise.resolve([...store.keys()]); }
    };
    const cachesApi = {
      open: () => Promise.resolve(cacheObj),
      match: x => Promise.resolve(store.get(abs(x))),
      keys: () => Promise.resolve(['zlift-pwa-test']),
      delete: () => { store.clear(); return Promise.resolve(true); }
    };
    const fetchImpl = input => {
      state.fetches++;
      if (state.mode === 'hang') return new Promise(() => {});
      if (state.mode === 'down') return Promise.reject(new TypeError('Failed to fetch'));
      return Promise.resolve(new FakeResponse('NET'));
    };
    const selfObj = {
      location: { origin: 'https://app.test', href: 'https://app.test/sw.js' },
      addEventListener: (type, fn) => { state.listeners[type] = fn; },
      skipWaiting: () => Promise.resolve(),
      clients: { claim: () => Promise.resolve(), matchAll: () => Promise.resolve([]) }
    };
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8'), vm.createContext({
      self: selfObj, caches: cachesApi, fetch: fetchImpl, Response: FakeResponse, URL,
      Promise, setTimeout, clearTimeout, console, Date, JSON, Object, Array, String,
      Number, Error, TypeError, RegExp, Map, Set, Math
    }), { filename: 'sw.js' });
    const dispatch = (url, mode) => new Promise((resolve, reject) => {
      let responded = null;
      const event = {
        request: { url: abs(url), method: 'GET', mode: mode || 'no-cors' },
        respondWith: p => { responded = Promise.resolve(p); }
      };
      try { state.listeners.fetch(event); } catch (e) { reject(e); return; }
      if (!responded) { resolve(undefined); return; }
      responded.then(resolve, reject);
    });
    const seed = (url, body) => store.set(abs(url), new FakeResponse(body));
    const seedShell = body => seed('./index.html', body);
    const message = data => { if (state.listeners.message) state.listeners.message({ data }); };
    return { state, dispatch, seed, seedShell, message, fetches: () => state.fetches, setMode: m => { state.mode = m; } };
  };
  const body = async res => (res && res.text ? await res.text() : String(res));
  const ms = async fn => { const t = Date.now(); const r = await fn(); return { r, dt: Date.now() - t }; };

  const sw1 = makeSwHarness();
  sw1.seedShell('CACHED');
  const navUp = await body(await sw1.dispatch('./', 'navigate'));
  await T('M1 a healthy navigation is served by the network, not the cache', navUp === 'NET', navUp);

  const sw2 = makeSwHarness();
  sw2.seedShell('CACHED');
  sw2.setMode('down');
  const navDown = await body(await sw2.dispatch('./', 'navigate'));
  await T('M2 a dead network still opens the app from the cached shell', navDown === 'CACHED', navDown);

  sw2.setMode('up');
  const second = await ms(() => sw2.dispatch('./', 'navigate'));
  const secondBody = await body(second.r);
  await T('M3 after one failure the next open is answered from cache at once (B6)',
    secondBody === 'CACHED' && second.dt < 400, JSON.stringify({ body: secondBody, ms: second.dt }));
  const third = await body(await sw2.dispatch('./', 'navigate'));
  await T('M4 the background revalidation heals the shell without a reload', third === 'NET', third);

  const sw3 = makeSwHarness();
  sw3.seedShell('CACHED');
  sw3.setMode('down');
  await sw3.dispatch('./', 'navigate');
  sw3.setMode('up');
  sw3.message({ type: 'NET_ONLINE' });
  const afterOnline = await body(await sw3.dispatch('./', 'navigate'));
  await T('M5 the window reporting "online" goes straight back to network-first', afterOnline === 'NET', afterOnline);

  const sw4 = makeSwHarness();
  sw4.seedShell('CACHED');
  sw4.setMode('hang');
  const stalled = await ms(() => sw4.dispatch('./', 'navigate'));
  const stalledBody = await body(stalled.r);
  const reopened = await ms(() => sw4.dispatch('./', 'navigate'));
  const reopenedBody = await body(reopened.r);
  await T('M6 a stalled (not failed) network costs the timeout once, then never again',
    stalledBody === 'CACHED' && stalled.dt >= 3500 && reopenedBody === 'CACHED' && reopened.dt < 400,
    JSON.stringify({ firstOpenMs: stalled.dt, secondOpenMs: reopened.dt }));

  const sw5 = makeSwHarness();
  sw5.seedShell('CACHED');
  sw5.seed('./css/app.css', 'CSS');
  const assetUp = await body(await sw5.dispatch('./css/app.css'));
  const sw6 = makeSwHarness();                 // fresh cache: nothing from the network yet
  sw6.seedShell('CACHED');
  sw6.seed('./css/app.css', 'CSS');
  sw6.setMode('down');
  const assetDown = await body(await sw6.dispatch('./css/app.css'));
  await T('M7 static assets stay network-first and keep their own offline fallback',
    assetUp === 'NET' && assetDown === 'CSS', JSON.stringify({ assetUp, assetDown }));

  /* ==================================================================
     N) export: same bytes, built in chunks (audit B7)
     ------------------------------------------------------------------
     The export file is a contract with every device that already holds one, so
     the chunked encoder must produce EXACTLY what JSON.stringify(v, null, 2)
     produced. Equivalence is asserted on nasty values and on a real backup,
     then the export path is driven end-to-end through the backup sheet.
     ================================================================== */
  console.log('\n== N) خروجی بکاپ: همان بایت‌ها، این بار تکه‌تکه ==');
  const N = await bootApp();
  await registerAs(N, 'تکنسین خروجی', 'exp', '123456');
  const eq = await N.ev(`(async function () {
    const cases = [
      { a: 1, b: 'x' },
      { nested: { arr: [1, 2, { d: null }], empty: {}, list: [] } },
      { fa: 'سلام «تست»  نیم‌فاصله', q: 'he said "hi"\\nnew line\\tand / slash </script>' },
      { bools: [true, false, null], nums: [0, -1, 1.5, 1e21, -0.000001] },
      [ [], {}, [ [] ], { k: [] } ],
      { undef: undefined, fn: function () {}, keep: 'x' },
      { 'کلید فارسی': 'مقدار', 'k"ey': 'v' },
      {},
      []
    ];
    const out = [];
    for (const c of cases) {
      const parts = await stringifyChunked(c);
      const got = parts.join('');
      const want = JSON.stringify(c, null, 2);
      out.push({ same: got === want, got: got.length > 220 ? got.slice(0, 60) : got, want: want.length > 220 ? want.slice(0, 60) : want });
    }
    return out;
  })()`);
  const eqBad = eq.filter(x => !x.same);
  await T('N1 chunked output is byte-identical to JSON.stringify(v, null, 2)',
    eqBad.length === 0, JSON.stringify(eqBad.slice(0, 2)));

  const realBk = await N.ev(`(async function () {
    const d = await api('/backup');
    const backup = enrichBackupMetadata(d.backup);
    const parts = await stringifyChunked(backup);
    const text = parts.join('');
    const want = JSON.stringify(backup, null, 2);
    const parsed = JSON.parse(text);
    return { same: text === want, roundTrip: !!parsed && parsed.app === backup.app,
             checksumSame: backupChecksum(parsed) === backupChecksum(backup),
             checksum: String(parsed.checksum || '').slice(0, 12), parts: parts.length };
  })()`);
  await T('N2 a real backup serialises identically and still round-trips + checksums',
    realBk.same === true && realBk.roundTrip === true && realBk.checksumSame === true, JSON.stringify(realBk));

  const chunked = await N.ev(`(async function () {
    const v = { big: 'x'.repeat(1200000), tail: 'end' };
    const parts = await stringifyChunked(v);
    const ticks = { n: 0, calls: 0 };
    const iv = setInterval(() => { ticks.n++; }, 0);
    const p2 = await stringifyChunked({ big: 'y'.repeat(1200000) }, () => { ticks.calls++; });
    clearInterval(iv);
    const full = parts.slice(0, -1);
    return { parts: parts.length, same: parts.join('') === JSON.stringify(v, null, 2),
             fullChunks: full.filter(x => x.length >= 512 * 1024).length,
             progressCalls: ticks.calls, timerTicks: ticks.n, size: p2.join('').length };
  })()`);
  await T('N3 a payload larger than the chunk size really is split into full chunks',
    chunked.parts >= 2 && chunked.fullChunks >= 1 && chunked.same === true, JSON.stringify(chunked));
  await T('N4 the event loop runs during serialisation (no frozen screen)',
    chunked.progressCalls >= 2 && chunked.timerTicks >= 1, JSON.stringify(chunked));

  const exportUi = await N.ev(`(async function () {
    const captured = { blob: null, name: '' };
    const orig = window.downloadBlob;
    window.downloadBlob = (blob, name) => { captured.blob = blob; captured.name = name; };
    openBackupModal();
    const btn = document.querySelector('#bkExport');
    if (!btn) { window.downloadBlob = orig; return { ok: false, why: 'no #bkExport' }; }
    btn.click();
    let overlayDuring = !!document.querySelector('#bkExportProgress');
    for (let i = 0; i < 240 && !captured.blob; i++) {
      if (document.querySelector('#bkExportProgress')) overlayDuring = true;
      await new Promise(r => setTimeout(r, 25));
    }
    window.downloadBlob = orig;
    if (!captured.blob) return { ok: false, why: 'export produced no file' };
    const text = await new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result));
      fr.onerror = () => rej(fr.error);
      fr.readAsText(captured.blob);
    });
    let parsed = null;
    try { parsed = JSON.parse(text); } catch (e) { parsed = null; }
    return { ok: true, overlayDuring, overlayGone: !document.querySelector('#bkExportProgress'),
             name: captured.name, parsed: !!parsed, app: parsed && parsed.app,
             hasChecksum: !!(parsed && parsed.integrity && /^fnv1a32/.test(String(parsed.integrity.algorithm || '')) && parsed.integrity.checksum),
             pretty: text.indexOf(String.fromCharCode(10) + '  "') !== -1 };
  })()`);
  await T('N5 a small backup exports a valid file and shows no flashing progress card',
    exportUi.ok === true && exportUi.overlayDuring === false && exportUi.overlayGone === true
      && /^Z-Lift-Backup-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}\.json$/.test(exportUi.name || '') && exportUi.parsed === true && exportUi.hasChecksum === true && exportUi.pretty === true,
    JSON.stringify(exportUi));

  const bigExport = await N.ev(`(async function () {
    const captured = { blob: null, seen: false };
    const orig = window.downloadBlob;
    const origChunk = BACKUP_CHUNK_CHARS;
    window.downloadBlob = (blob, name) => { captured.blob = blob; captured.name = name; };
    BACKUP_CHUNK_CHARS = 64;                       // force the chunked path on a small payload
    openBackupModal();
    document.querySelector('#bkExport').click();
    for (let i = 0; i < 240 && !captured.blob; i++) {
      if (document.querySelector('#bkExportProgress')) captured.seen = true;
      await new Promise(r => setTimeout(r, 25));
    }
    BACKUP_CHUNK_CHARS = origChunk;
    window.downloadBlob = orig;
    const text = await new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result));
      fr.onerror = () => rej(fr.error);
      fr.readAsText(captured.blob);
    });
    const parsed = JSON.parse(text);
    return { seen: captured.seen, gone: !document.querySelector('#bkExportProgress'), ok: !!parsed.app,
             length: text.length, pretty: text.indexOf(String.fromCharCode(10) + '  "') !== -1 };
  })()`);
  await T('N6 when the payload is chunked the progress card appears and is removed afterwards',
    bigExport.seen === true && bigExport.gone === true && bigExport.ok === true && bigExport.pretty === true, JSON.stringify(bigExport));

  console.log('\n\nRESULT: ' + pass + ' passed, ' + fail + ' failed');
  if (fail) { console.log('\nFAILURES:'); failures.forEach(f => console.log('  - ' + f)); }
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('\nSUITE CRASHED: ' + (e && e.stack || e));
  process.exit(1);
});
