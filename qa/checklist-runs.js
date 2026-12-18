/* Z Lift — CHECKLIST RUN HISTORY + ISOLATION GATE (jsdom)

   Why this suite exists
   --------------------
   `chResetRun()` used to POST `{ checked: {} }`, and `POST /checklists` finds the
   existing record by (project, elevator, template) and updates `checked` in
   place. Starting a new run therefore DESTROYED the previous run's answers —
   while `docs/AUDIT_2026-12-16.md` §C4 claimed "checklist runs are stored per
   run". It was the one claim in that document that did not match the code.

   This suite is the fix's contract:

     C1–C5   a new run archives the old answers; an empty run archives nothing;
             a pre-29.8.0 record (no history/runNumber) is archived as run 1
     C6–C9   history survives storage, backup/restore and a two-device merge
     C10–C12 multi-elevator isolation, project deletion, legacy stamping
     C13–C17 the lock-out/tag-out gate: answers cannot change until isolation is
             recorded for THIS run, and a new run needs its own confirmation
     C18     every installation/maintenance template declares its hazard

   Run:  node qa/checklist-runs.js      Exit 0 = every expectation holds. */
const { JSDOM, VirtualConsole } = require('jsdom');
const { IDBFactory, IDBKeyRange } = require('fake-indexeddb');
const { webcrypto } = require('node:crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function inlineScripts(htmlStr) {
  return htmlStr.replace(/<script\s+src="([^"]+)"[^>]*><\/script>/g, (m, src) => {
    const fp = path.join(ROOT, src);
    return fs.existsSync(fp) ? '<script>\n' + fs.readFileSync(fp, 'utf8') + '\n</script>' : '<script>/*MISSING*/</script>';
  });
}
const html = inlineScripts(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'));

let pass = 0, fail = 0;
const failures = [];
async function T(name, cond, info) {
  let c = cond;
  if (typeof c === 'function') c = await c();
  else if (c && typeof c.then === 'function') c = await c;
  if (c) { pass++; console.log('  ✓ ' + name); }
  else { fail++; failures.push(name + (info ? ' — ' + info : '')); console.log('  ✗ ' + name + (info ? ' — ' + info : '')); }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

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
    await wait(250);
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

(async () => {
  console.log('== Z Lift · checklist run history & isolation gate ==\n');
  const A = await bootApp();
  await registerAs(A, 'تکنسین چک‌لیست', 'chk', '123456');

  /* ---------- fixture: one traction building with a second shaft ---------- */
  const fx = await A.ev(`(async () => {
    const p = await api('/projects', { method: 'POST', body: { name: 'ساختمان چک‌لیست', elevatorType: 'traction', floors: 8 } });
    const pid = p.project.id;
    const e = await api('/projects/' + pid + '/elevators', { method: 'POST', body: { name: 'شرقی' } });
    return { pid, west: pid, east: e.elevator.id, tid: CHECKLIST_TEMPLATES[0].id };
  })()`);
  assert(fx.pid && fx.east, 'fixture failed: ' + JSON.stringify(fx));
  const { pid, east, tid } = fx;

  /* ================= C1–C5: starting a run never destroys answers ============ */
  console.log('-- C1–C5) شروع دورهٔ تازه، پاسخ‌های قبلی را نابود نمی‌کند');

  const c1 = await A.ev(`(async () => {
    const body = { projectId: '${pid}', elevatorId: '${pid}', templateId: '${tid}' };
    const a = await api('/checklists', { method: 'POST', body: Object.assign({}, body, { checked: { t1: 'pass', t2: 'fail', t3: 'na' } }) });
    const b = await api('/checklists', { method: 'POST', body: Object.assign({}, body, { checked: { t1: 'pass', t2: 'fail', t3: 'na', t4: 'pass' } }) });
    const rows = (await api('/checklists')).checklists.filter(c => c.projectId === '${pid}' && c.templateId === '${tid}');
    return { sameId: a.checklist.id === b.checklist.id, rows: rows.length, history: (b.checklist.history || []).length, runNumber: b.checklist.runNumber };
  })()`);
  await T('C1 autosave still upserts one record per identity (no duplicate rows)', c1.sameId === true && c1.rows === 1, JSON.stringify(c1));
  await T('C2 autosave alone never creates history entries', c1.history === 0, JSON.stringify(c1));

  const c3 = await A.ev(`(async () => {
    const d = await api('/checklists', { method: 'POST', body: { projectId: '${pid}', elevatorId: '${pid}', templateId: '${tid}', startNewRun: true } });
    const c = d.checklist;
    const run1 = (c.history || [])[0];
    return {
      archived: !!d.archived, history: (c.history || []).length, runNumber: c.runNumber,
      checkedEmpty: Object.keys(c.checked || {}).length === 0,
      run1Number: run1 && run1.runNumber,
      run1Checked: run1 && run1.checked,
      run1Summary: run1 && run1.summary,
      run1HasClosedAt: !!(run1 && run1.closedAt),
      archivedAnswered: d.archived && d.archived.answered
    };
  })()`);
  await T('C3 a new run archives the previous answers instead of deleting them',
    c3.archived === true && c3.history === 1 && JSON.stringify(c3.run1Checked) === JSON.stringify({ t1: 'pass', t2: 'fail', t3: 'na', t4: 'pass' }),
    JSON.stringify(c3));
  await T('C4 the archived run keeps its own number, timestamp and pass/fail summary',
    c3.run1Number === 1 && c3.run1Summary && c3.run1Summary.pass === 2 && c3.run1Summary.fail === 1 && c3.run1Summary.na === 1 && c3.run1HasClosedAt === true,
    JSON.stringify(c3));
  await T('C5 the new run starts empty at run 2', c3.checkedEmpty === true && c3.runNumber === 2, JSON.stringify(c3));

  const c6 = await A.ev(`(async () => {
    /* fill run 2, then start a third: run 1 must still be untouched */
    await api('/checklists', { method: 'POST', body: { projectId: '${pid}', elevatorId: '${pid}', templateId: '${tid}', checked: { t5: 'pass' } } });
    const d = await api('/checklists', { method: 'POST', body: { projectId: '${pid}', elevatorId: '${pid}', templateId: '${tid}', startNewRun: true } });
    const h = d.checklist.history || [];
    return { len: h.length, run1: h[0].checked, run2: h[1].checked, runNumbers: h.map(x => x.runNumber), current: d.checklist.runNumber };
  })()`);
  await T('C7 closed runs are append-only: older entries never change',
    c6.len === 2 && JSON.stringify(c6.run1) === JSON.stringify({ t1: 'pass', t2: 'fail', t3: 'na', t4: 'pass' })
      && JSON.stringify(c6.run2) === JSON.stringify({ t5: 'pass' })
      && JSON.stringify(c6.runNumbers) === '[1,2]' && c6.current === 3,
    JSON.stringify(c6));

  const c8 = await A.ev(`(async () => {
    const d = await api('/checklists', { method: 'POST', body: { projectId: '${pid}', elevatorId: '${pid}', templateId: '${tid}', startNewRun: true } });
    return { history: (d.checklist.history || []).length, archived: d.archived, runNumber: d.checklist.runNumber };
  })()`);
  await T('C8 starting a run on an unanswered checklist creates no junk history and keeps the run number',
    c8.history === 2 && c8.archived === null && c8.runNumber === 3, JSON.stringify(c8));

  const c9 = await A.ev(`(async () => {
    /* a record written by a pre-29.8.0 build: answers, no runNumber, no history.
       It gets its own identity (second template) so nothing else can match it. */
    const tid2 = CHECKLIST_TEMPLATES[1].id;
    const legacy = { id: 'legacy-run', templateId: tid2, projectId: '${pid}', elevatorId: '${pid}', checked: { h1: 'fail' }, createdAt: 1000, updatedAt: 1000, _owner: (state.user && state.user.id) || '' };
    _lsDB.checklists = _lsDB.checklists.filter(c => c.id !== 'legacy-run');
    _lsDB.checklists.push(legacy);
    await _lsSave();
    state.checklists = (await api('/checklists')).checklists;
    const d = await api('/checklists', { method: 'POST', body: { projectId: '${pid}', elevatorId: '${pid}', templateId: tid2, startNewRun: true } });
    const live = state.checklists.find(c => c.id === 'legacy-run') || d.checklist;
    return { id: live && live.id, history: (live && live.history || []).length, first: live && live.history && live.history[0] && live.history[0].checked, runNumber: live && live.runNumber };
  })()`);
  await T('C9 a pre-29.8.0 record (no history/runNumber) is archived as run 1, then becomes run 2',
    c9.id === 'legacy-run' && c9.history === 1 && JSON.stringify(c9.first) === JSON.stringify({ h1: 'fail' }) && c9.runNumber === 2,
    JSON.stringify(c9));

  /* ================= C10–C12: storage, backup, merge ======================== */
  console.log('\n-- C10–C14) تاریخچه از ذخیره‌سازی، بکاپ و ادغام جان سالم به در می‌برد');

  const c10 = await A.ev(`(async () => {
    /* read the storage engine the app actually writes to (IndexedDB after the
       Phase 2 migration; localStorage only as the no-IDB fallback) */
    const readStore = () => new Promise((resolve, reject) => {
      const req = indexedDB.open('zlift-data', 3);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('checklists')) { db.close(); return resolve(null); }
        const tx = db.transaction('checklists', 'readonly');
        const all = tx.objectStore('checklists').getAll();
        all.onsuccess = () => { db.close(); resolve(all.result || []); };
        all.onerror = () => { db.close(); reject(all.error); };
      };
    });
    let rows = null;
    try { rows = await readStore(); } catch (e) { rows = null; }
    let fromDisk = -1, idb = !!rows;
    if (rows) { const row = rows.find(c => c.id === 'legacy-run'); fromDisk = row ? (row.history || []).length : -1; }
    if (!idb) {   /* localStorage fallback mode */
      const raw = JSON.parse(localStorage.getItem('zlift_db') || '{}');
      const row = (raw.checklists || []).find(c => c.id === 'legacy-run');
      fromDisk = row ? (row.history || []).length : -1;
    }
    const mem = (state.checklists.find(c => c.id === 'legacy-run') || {}).history;
    return { fromDisk, idb, mem: Array.isArray(mem) ? mem.length : -1, mode: STRUCTURED_DB.status().mode };
  })()`);
  await T('C10 the archived runs are on disk, not just in memory',
    c10.fromDisk === 1 && c10.mem === 1, JSON.stringify(c10));

  const c11 = await A.ev(`(async () => {
    const d = await api('/backup');
    const bk = d.backup;
    const row = (bk.checklists || []).find(c => c.id === 'legacy-run');
    window.__bkRuns = bk;
    return { hasRow: !!row, history: row ? (row.history || []).length : -1, first: row && row.history && row.history[0] && row.history[0].checked, valid: validateBackup(bk).ok };
  })()`);
  await T('C11 the backup file carries the run history and still validates',
    c11.hasRow === true && c11.history === 1 && JSON.stringify(c11.first) === JSON.stringify({ h1: 'fail' }) && c11.valid === true,
    JSON.stringify(c11));

  const c12 = await A.ev(`(async function () {
    const bk = JSON.parse(JSON.stringify(window.__bkRuns));
    /* replace-restore through the real pipeline */
    const audit = auditBackupData(bk, { requireTimestamps: true });
    if (!audit.ok) return { step: 'audit', errors: audit.errors };
    const r = await api('/backup', { method: 'PUT', body: { backup: bk, mode: 'replace' } });
    await loadAll(true);
    const row = state.checklists.find(c => c.id === 'legacy-run');
    return { ok: true, restored: !!r, history: row ? (row.history || []).length : -1, first: row && row.history && row.history[0] && row.history[0].checked };
  })()`);
  await T('C12 restore keeps every archived run',
    c12.ok === true && c12.history === 1 && JSON.stringify(c12.first) === JSON.stringify({ h1: 'fail' }), JSON.stringify(c12));

  const c13 = await A.ev(`(async () => {
    /* two phones, same lift. B has runs this device never saw. Last-write-wins
       on the whole row would delete them; the merge must union instead. */
    const local = state.checklists.find(c => c.id === 'legacy-run');
    const file = JSON.parse(JSON.stringify(window.__bkRuns));
    const row = file.checklists.find(c => c.id === 'legacy-run');
    row.updatedAt = (local.updatedAt || 0) + 5000;
    row.runNumber = 4;
    row.checked = { t2: 'pass' };
    row.history = [
      /* only run 3 — run 1 exists on this device and must survive the merge */
      { runNumber: 3, startedAt: 3, closedAt: 4, closedReason: 'new-run', closedBy: 'B', answered: 1, summary: { pass: 1, fail: 0, na: 0, done: 1 }, checked: { t9: 'pass' } }
    ];
    /* the file must carry a valid checksum — recompute it like any real export */
    file.integrity = { algorithm: 'fnv1a32-stable-json', checksum: backupChecksum(file) };
    if (file.metadata) file.metadata.integrity = file.integrity;
    const m = await api('/backup/merge', { method: 'POST', body: { backup: file } });
    await loadAll(true);
    const merged = state.checklists.find(c => c.id === 'legacy-run');
    return {
      historyMerged: (m.report.historyMerged || []).length,
      runs: (merged.history || []).map(x => x.runNumber),
      current: merged.checked, runNumber: merged.runNumber
    };
  })()`);
  await T('C13 merging a second phone unions the run history instead of deleting it',
    c13.historyMerged === 1 && JSON.stringify(c13.runs) === '[1,3]',
    JSON.stringify(c13));
  await T('C14 after the merge the newer device still owns the live answers',
    JSON.stringify(c13.current) === JSON.stringify({ t2: 'pass' }) && c13.runNumber === 4, JSON.stringify(c13));

  /* ================= C15–C17: multi-elevator, delete, hazard data =========== */
  console.log('\n-- C15–C17) چند آسانسور، حذف پروژه و متادیتای خطر');

  const c15 = await A.ev(`(async () => {
    const mk = async (elev) => api('/checklists', { method: 'POST', body: { projectId: '${pid}', elevatorId: elev, templateId: '${tid}', checked: { t1: 'pass' } } });
    await mk('${east}');
    await mk('${pid}');
    const westId = (state.checklists.find(c => c.projectId === '${pid}' && c.templateId === '${tid}' && c.elevatorId === '${pid}') || {}).id;
    const westBefore = JSON.stringify((state.checklists.find(c => c.id === westId) || {}).history || []);
    const westCheckedBefore = JSON.stringify((state.checklists.find(c => c.id === westId) || {}).checked || {});
    const dEast = await api('/checklists', { method: 'POST', body: { projectId: '${pid}', elevatorId: '${east}', templateId: '${tid}', startNewRun: true } });
    const west = state.checklists.find(c => c.id === westId);
    return {
      eastRuns: (dEast.checklist.history || []).length,
      eastId: dEast.checklist.id,
      westUnchanged: JSON.stringify((west && west.history) || []) === westBefore,
      westCheckedSame: JSON.stringify((west && west.checked) || {}) === westCheckedBefore,
      westChecked: west && west.checked,
      different: dEast.checklist.id !== westId
    };
  })()`);
  await T('C15 a new run on one shaft leaves the other shaft exactly as it was',
    c15.eastRuns >= 1 && c15.westUnchanged === true && c15.westCheckedSame === true && c15.different === true,
    JSON.stringify(c15));

  const c16 = await A.ev(`(async () => {
    const before = state.checklists.filter(c => c.projectId === '${pid}').length;
    await api('/projects/${pid}', { method: 'DELETE' });
    await loadAll(true);
    const rows = state.checklists.filter(c => c.templateId === '${tid}' && (c.history || []).length);
    const kept = rows.find(c => (c.history || []).length === 1);
    return { before, kept: !!kept, runs: kept ? kept.history.length : 0, detached: !!(kept && (kept.projectInfo || kept.projectId === '${pid}' ? kept.projectInfo : null)) };
  })()`);
  await T('C16 deleting the building keeps the run history on the detached records',
    c16.kept === true && c16.runs === 1 && c16.detached === true, JSON.stringify(c16));

  const c17 = await A.ev(`(function () {
    const bad = CHECKLIST_TEMPLATES.filter(tp => {
      const h = checklistHazard(tp);
      return !h.isolation || !h.energy.length;
    }).map(tp => tp.id);
    const unknown = CHECKLIST_TEMPLATES.filter(tp => checklistHazard(tp).energy.some(e => !CHECKLIST_ENERGY_LABELS[e])).map(tp => tp.id);
    return { total: CHECKLIST_TEMPLATES.length, bad, unknown, critical: CHECKLIST_TEMPLATES.filter(tp => tp.riskLevel === 'critical').length };
  })()`);
  await T('C17 every installation and maintenance template declares isolation + known energy types',
    c17.total === 5 && c17.bad.length === 0 && c17.unknown.length === 0, JSON.stringify(c17));

  /* ================= C18–C22: the isolation gate ============================ */
  console.log('\n-- C18–C22) دروازهٔ ایزوله (LOTO): تا ثبت نشود، پاسخ‌ها تغییر نمی‌کنند');

  const g = await A.ev(`(async () => {
    const p = await api('/projects', { method: 'POST', body: { name: 'ساختمان ایمنی', elevatorType: 'traction', floors: 6 } });
    const pid2 = p.project.id;
    await loadAll(true);                      // the checklist page reads state.projects
    const tp = CHECKLIST_TEMPLATES.find(x => x.id === 'traction-maint');
    /* every template now opens behind an explicit acknowledgement page */
    sessionStorage.setItem('zlift_safety_ack_' + tp.id, '1');
    navigate('/checklists/' + tp.id + '?project=' + pid2);
    for (let i = 0; i < 60 && !document.querySelector('#loto_c1'); i++) await new Promise(r => setTimeout(r, 50));
    const ctx = window._chCtx || {};
    const before = (ctx.getInst && ctx.getInst()) ? ctx.getInst().checked : null;
    const item = document.querySelector('.check-item[data-item]');
    if (item) item.click();
    await new Promise(r => setTimeout(r, 300));
    const inst = ctx.getInst && ctx.getInst();
    return {
      pid2, blocked: ctx.lotoBlocked, gateRendered: !!document.querySelector('#loto_c1'),
      before, after: inst ? inst.checked : null,
      checkedEmpty: !inst || Object.keys(inst.checked || {}).length === 0
    };
  })()`);
  await T('C18 the gate is rendered and blocks changes before any isolation is recorded',
    g.blocked === true && g.gateRendered === true, JSON.stringify(g));
  await T('C19 a blocked tap changes nothing (no silent pass mark)', g.checkedEmpty === true, JSON.stringify(g));

  const g2 = await A.ev(`(async () => {
    const ctx = window._chCtx;
    if (!ctx || !document.getElementById('loto_c1')) return { missingGate: true };
    const tid = ctx.tid;
    /* three of four boxes */
    ['loto_c1', 'loto_c2', 'loto_c3'].forEach(id => { const el = document.getElementById(id); el.checked = true; });
    document.getElementById('loto_point').value = 'کلید اصلی موتورخانه';
    await chLotoConfirm(tid);
    await new Promise(r => setTimeout(r, 300));
    const partial = (state.safetyLogs || []).filter(l => l.kind === 'loto' && l.projectId === '${g.pid2}').length;
    /* now all four */
    document.getElementById('loto_c4').checked = true;
    await chLotoConfirm(tid);
    await new Promise(r => setTimeout(r, 500));
    const logs = (state.safetyLogs || []).filter(l => l.kind === 'loto' && l.projectId === '${g.pid2}');
    const ctx2 = window._chCtx || {};
    return {
      partial, total: logs.length, runNumber: logs[0] && logs[0].runNumber,
      runKey: logs[0] && logs[0].runKey, point: logs[0] && logs[0].isolationPoint,
      steps: logs[0] && logs[0].steps, energy: logs[0] && logs[0].energy,
      blockedNow: ctx2.lotoBlocked, done: !!document.querySelector('#loto_c1')
    };
  })()`);
  await T('C20 a partial confirmation is refused (all four steps are mandatory)', g2.missingGate !== true && g2.partial === 0, JSON.stringify(g2));
  await T('C21 a full confirmation is stored against the run with its isolation point',
    g2.total === 1 && g2.runNumber === 1 && /\\|1$/.test(String(g2.runKey)) && g2.point === 'کلید اصلی موتورخانه'
      && g2.steps && g2.steps.zeroEnergyVerified === true && Array.isArray(g2.energy) && g2.energy.length === 3,
    JSON.stringify(g2));
  await T('C22 after confirming, the gate opens (answers can be recorded)', g2.blockedNow === false && g2.done === false, JSON.stringify(g2));

  const g3 = await A.ev(`(async () => {
    const ctx = window._chCtx;
    const item = document.querySelector('.check-item[data-item]');
    if (item) item.click();
    await new Promise(r => setTimeout(r, 400));
    const inst = ctx.getInst();
    const afterConfirm = inst ? Object.keys(inst.checked || {}).length : -1;
    const d = await api('/checklists', { method: 'POST', body: { projectId: '${g.pid2}', elevatorId: '${g.pid2}', templateId: ctx.tid, startNewRun: true } });
    navigate('/checklists/' + ctx.tid + '?project=${g.pid2}');
    await new Promise(r => setTimeout(r, 800));
    const ctx2 = window._chCtx || {};
    const oldLogs = (state.safetyLogs || []).filter(l => l.kind === 'loto' && l.projectId === '${g.pid2}');
    return { afterConfirm, runNumber: d.checklist.runNumber, blockedAgain: ctx2.lotoBlocked, oldLogsKept: oldLogs.length, gateBack: !!document.querySelector('#loto_c1') };
  })()`);
  await T('C23 the isolation unlocks recording for the current run only',
    g3.afterConfirm >= 1, JSON.stringify(g3));
  await T('C24 a NEW run needs its own confirmation (last month\'s lock does not unlock today)',
    g3.runNumber === 2 && g3.blockedAgain === true && g3.gateBack === true && g3.oldLogsKept === 1,
    JSON.stringify(g3));

  const g4 = await A.ev(`(async () => {
    const d = await api('/backup');
    const bk = d.backup;
    const loto = (bk.safetyLogs || []).filter(l => l.kind === 'loto');
    const row = (bk.checklists || []).find(c => c.projectId === '${g.pid2}');
    return { loto: loto.length, runKey: loto[0] && !!loto[0].runKey, history: row ? (row.history || []).length : -1, valid: validateBackup(bk).ok };
  })()`);
  await T('C25 the isolation log and the run history both travel in the backup',
    g4.loto === 1 && g4.runKey === true && g4.history === 1 && g4.valid === true, JSON.stringify(g4));

  await T('C26 no uncaught page error during the whole suite', A.errs.length === 0, JSON.stringify(A.errs.slice(0, 3)));

  console.log('\n\nRESULT: ' + pass + ' passed, ' + fail + ' failed');
  if (fail) { console.log('\nFAILURES:'); failures.forEach(f => console.log('  - ' + f)); }
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('SUITE CRASHED: ' + (e && e.stack || e)); process.exit(1); });
