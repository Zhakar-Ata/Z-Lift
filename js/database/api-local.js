function _lsLoad() {
  if (_lsDB) return _lsDB;
  try { _lsDB = JSON.parse(localStorage.getItem('zlift_db')); } catch (e) { _lsDB = null; }
  if (!_lsDB || !_lsDB.users) {
    // primary lost — try the mirror before falling back to seed
    try {
      const mirror = JSON.parse(localStorage.getItem('zlift_db_mirror'));
      if (mirror && mirror.users && Array.isArray(mirror.projects)) {
        _lsDB = mirror;
        _lsSave();
      }
    } catch (e) {}
  }
  if (!_lsDB || !_lsDB.users) { _lsDB = _lsSeed(); _lsSave(); }
  if (!_lsDB.parts) _lsDB.parts = _lsSeed().parts.map(p => { const q = Object.assign({}, p); delete q._owner; return q; });
  if (!_lsDB.settings) _lsDB.settings = { company: 'Z Lift', phone: '', address: '' };
  ['elevators', 'diagSessions', 'calcSaves', 'issues', 'tools', 'photos', 'invoices', 'contracts', 'reminders', 'measurements', 'safetyLogs'].forEach(k => { if (!Array.isArray(_lsDB[k])) _lsDB[k] = []; });
  let _schemaChanged = false;
  if (!_lsDB.schemaVersion) { _lsDB.schemaVersion = 1; _schemaChanged = true; }
  if (+_lsDB.schemaVersion < DB_SCHEMA_VERSION) {
    _lsDB.schemaVersion = DB_SCHEMA_VERSION;
    /* schema v2 introduced an `archivedProjects` collection that no code
       path ever populated (archiving uses the project `archived` flag); it
       is no longer created. Legacy entries, if any, are folded back into
       projects below. */
    _schemaChanged = true;
  }
  /* Phase 2A load-time normalization (idempotent, no deletes):
     - fold any legacy archivedProjects entries into projects (archived:true)
     - clear dangling calcSaves/safetyLogs projectIds left by older builds */
  if (Array.isArray(_lsDB.archivedProjects) && _lsDB.archivedProjects.length &&
      typeof STRUCTURED_DB !== 'undefined' && STRUCTURED_DB.foldArchivedProjects(_lsDB)) _schemaChanged = true;
  if (typeof STRUCTURED_DB !== 'undefined' && STRUCTURED_DB.repairProjectRefs(_lsDB)) _schemaChanged = true;
  if (!_lsDB.sessions || typeof _lsDB.sessions !== 'object') _lsDB.sessions = {};
  if (!_lsDB._ownerSince) { _lsDB._ownerSince = Date.now(); _schemaChanged = true; }
  _lsPruneSessions();
  _lsMigrateServices();
  if (_schemaChanged) _lsSave();
  return _lsDB;
}

/* drop login sessions older than 180 days (and the current token is always kept) */
function _lsPruneSessions() {
  const db = _lsDB, keep = Date.now() - 180 * 86400000;
  let changed = false;
  Object.keys(db.sessions).forEach(tok => {
    const ss = db.sessions[tok];
    const alive = ss && (+ss.createdAt || 0) >= keep;
    if (!alive && tok !== state.token) { delete db.sessions[tok]; changed = true; }
  });
  return changed;
}

/* Migration: services = independent collection. Idempotent, no deletes, no duplicates. */
function _lsMigrateServices() {
  const db = _lsDB;
  if (!Array.isArray(db.services)) db.services = [];
  let changed = false;
  db.services.forEach(s => {
    if (s.customer === undefined) { s.customer = ''; changed = true; }
    if (s.elevatorInfo === undefined) { s.elevatorInfo = ''; changed = true; }
    if (s.projectId === undefined) { s.projectId = ''; changed = true; }
    if (s.projectId && (!s.customer || !s.elevatorInfo)) {
      const p = db.projects.find(x => x.id === s.projectId);
      if (p) {
        if (!s.customer && p.customer) { s.customer = p.customer; changed = true; }
        if (!s.elevatorInfo) { s.elevatorInfo = [p.name, p.elevatorType === 'hydraulic' ? 'هیدرولیک' : 'کششی'].filter(Boolean).join(' — '); changed = true; }
      } else { s.projectId = ''; changed = true; }
    }
  });
  db.projects.forEach(p => {
    if (Array.isArray(p.services) && p.services.length) {
      p.services.forEach(ns => {
        if (!db.services.find(x => x.id === ns.id)) {
          db.services.push(Object.assign({ projectId: p.id, customer: p.customer || '', elevatorInfo: p.name || '' }, ns));
        }
      });
      delete p.services;
      changed = true;
    }
  });
  // Older builds could leave optional links dangling after deleting a service or
  // photo. Detach those links without deleting the historical parent record.
  const serviceIds = new Set(db.services.map(x => x.id));
  const photoIds = new Set((db.photos || []).map(x => x.id));
  (db.invoices || []).forEach(x => { if (x.serviceId && !serviceIds.has(x.serviceId)) { x.serviceId = ''; changed = true; } });
  (db.measurements || []).forEach(x => {
    if (x.serviceId && !serviceIds.has(x.serviceId)) { x.serviceId = ''; changed = true; }
    if (x.photoId && !photoIds.has(x.photoId)) { x.photoId = ''; changed = true; }
  });
  if (changed) _lsSave();
}

var _lsMirrorTick = 0;
async function _lsSave(dbOverride) {
  const data = dbOverride || _lsDB;
  let raw;
  try { raw = JSON.stringify(data); }
  catch (e) { console.error('[ZLift] serialize failed', e); throw e; }

  /* IndexedDB is primary after migration. A successful call means the IDB
     transaction completed; the legacy localStorage source remains untouched as
     recovery evidence, rather than becoming a second diverging database. */
  if (STRUCTURED_DB.status().mode === 'pending') await STRUCTURED_DB.ready();
  if (STRUCTURED_DB.status().mode === 'indexedDB') {
    await STRUCTURED_DB.save(data);
    window._lsSaveFailed = false;
    try { localStorage.setItem('zlift_sync', String(Date.now())); } catch (e) {} // other tabs reload (see app.js)
    return true;
  }

  /* Safe fallback for browsers/private modes without usable IndexedDB. */
  try {
    localStorage.setItem('zlift_db', raw);
    window._lsSaveFailed = false;
    try { localStorage.setItem('zlift_sync', String(Date.now())); } catch (e) {} // other tabs reload (see app.js)
    if (++_lsMirrorTick % 10 === 1) {
      try { localStorage.setItem('zlift_db_mirror', raw); } catch (e2) {}
    }
    return true;
  } catch (e) {
    try {
      localStorage.removeItem('zlift_db_mirror');
      localStorage.setItem('zlift_db', raw);
      window._lsSaveFailed = false;
      try { localStorage.setItem('zlift_sync', String(Date.now())); } catch (e) {} // other tabs reload (see app.js)
      return true;
    } catch (e2) {}
    if (!window._lsSaveFailed) {
      window._lsSaveFailed = true;
      try { toast(t('storageFull'), 'err'); } catch (e3) { alert('Storage full! حافظه پر است — عکس‌های قدیمی را حذف و بکاپ بگیرید.'); }
    }
    throw e;
  }
}
function _lsUsage() {
  /* What the app itself holds. Deliberately avoids JSON.stringify(db): that
     allocated a second copy of the whole aggregate (photos included) just to
     measure it, on the one screen a technician opens when storage is already
     tight. The legacy localStorage copy is read as a string (cheap), and photo
     payloads that are still inline are counted separately. Photos kept in the
     separate IndexedDB photo database cannot be sized this way — Settings
     upgrades this figure with navigator.storage.estimate() when the browser
     offers it. */
  try {
    const db = _lsDB || {};
    const photos = Array.isArray(db.photos) ? db.photos : [];
    let inlinePhotoBytes = 0;
    photos.forEach(ph => { if (ph && typeof ph.data === 'string') inlinePhotoBytes += ph.data.length * 2; });
    let rawBytes = 0;
    try { rawBytes = (localStorage.getItem('zlift_db') || '').length * 2; } catch (e) { rawBytes = 0; }
    return { bytes: rawBytes + inlinePhotoBytes, photos: photos.length, inlinePhotoBytes };
  } catch (e) { return { bytes: 0, photos: 0, inlinePhotoBytes: 0 }; }
}
/* one-line storage summary shared by Settings and the backup sheet, so the two
   screens can never disagree about how much data is on the device */
function storageUsageText() {
  try {
    const u = _lsUsage();
    const mode = (typeof STRUCTURED_DB !== 'undefined' && STRUCTURED_DB.status().mode === 'indexedDB') ? 'IndexedDB · ' : 'localStorage · ';
    const mb = u.bytes / 1048576;
    return mode + (mb < 0.1 && mb > 0 ? '<0.1' : faNum(mb.toFixed(1))) + ' MB · ' + faNum(u.photos) + ' ' + t('storagePhotos');
  } catch (e) { return '—'; }
}
function normSvcParts(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.slice(0, 50).map(p => ({
    partId: p && p.partId ? String(p.partId) : '',
    name: p && p.name ? String(p.name).slice(0, 120) : '',
    qty: Math.max(1, Math.round(+(p && p.qty) || 1))
  })).filter(p => p.name);
}
function _lsErr(code, status) { const e = new Error(code); e.code = code; e.status = status || 400; return e; }
/* Phase 2B.0 BUG-2 — resolve a project reference destined for a NESTED
   historical row (parts.history[]). A reference written into history cannot be
   re-pointed later, so it is resolved once, at the seam where the row is
   created: an id that is not a live project becomes '' — the documented
   "no project context" value — instead of a string that merely looks like a
   project id and would dangle forever. Nothing is invented and nothing is
   reassigned to a different project. */
function resolveProjectRef(db, projectId) {
  const id = projectId == null ? '' : String(projectId);
  if (!id) return '';
  return (db.projects || []).some(p => p && p.id === id) ? id : '';
}
function invoicePartQuantities(items) {
  const totals = {};
  (Array.isArray(items) ? items : []).forEach(row => {
    if (!row || !row.partId) return;
    const qty = Math.max(0, Math.round(+row.qty || 0));
    if (qty) totals[String(row.partId)] = (totals[String(row.partId)] || 0) + qty;
  });
  return totals;
}
function _invoiceFiniteNonNegative(value) {
  const n = Number(value == null || value === '' ? 0 : value);
  return Number.isFinite(n) && n >= 0;
}
function validateInvoicePayloadInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw _lsErr('invalid_invoice');
  if (body.items != null && !Array.isArray(body.items)) throw _lsErr('invalid_invoice');
  if (body.payments != null && !Array.isArray(body.payments)) throw _lsErr('invalid_invoice');
  for (const row of (body.items || [])) {
    if (!row || typeof row !== 'object' || !_invoiceFiniteNonNegative(row.qty) || !_invoiceFiniteNonNegative(row.price)) throw _lsErr('invalid_invoice');
    if ((row.desc || row.partId || +row.price) && !(Number(row.qty) > 0)) throw _lsErr('invalid_invoice');
  }
  for (const pay of (body.payments || [])) {
    if (!pay || typeof pay !== 'object' || !_invoiceFiniteNonNegative(pay.amount) || !(Number(pay.amount) > 0)) throw _lsErr('invalid_invoice');
    if (pay.date != null && (!Number.isFinite(Number(pay.date)) || Number(pay.date) <= 0)) throw _lsErr('invalid_invoice');
  }
  for (const key of ['labor', 'discount']) if (!_invoiceFiniteNonNegative(body[key])) throw _lsErr('invalid_invoice');
  if (body.taxRate != null && (!Number.isFinite(Number(body.taxRate)) || Number(body.taxRate) < 0 || Number(body.taxRate) > 100)) throw _lsErr('invalid_invoice');
  if (body.date != null && (!Number.isFinite(Number(body.date)) || Number(body.date) <= 0)) throw _lsErr('invalid_invoice');
}
function normalizeInvoicePayload(body) {
  validateInvoicePayloadInput(body);
  const items = (Array.isArray(body.items) ? body.items : []).slice(0, 200).map(row => ({
    desc: String(row && row.desc || '').slice(0, 240),
    /* qty may be fractional (metres of cable, litres of oil); price is rials.
       Rounding qty here charged 2.5 m as 3 m — the shelf itself still counts
       whole units (invoicePartQuantities). */
    qty: Math.max(0, Number(row.qty) || 0),
    price: Math.round(Number(row.price)),
    partId: row && row.partId ? String(row.partId) : undefined
  })).filter(row => row.desc || row.price || row.partId);
  const payments = (Array.isArray(body.payments) ? body.payments : []).slice(0, 200).map(pay => ({
    amount: Math.max(0, Math.round(+(pay && pay.amount) || 0)),
    date: +(pay && pay.date) || Date.now(), note: String(pay && pay.note || '').slice(0, 240)
  })).filter(pay => pay.amount > 0);
  return Object.assign({}, body, {
    customer: String(body.customer || '').trim().slice(0, 240), items, payments,
    clientMutationId: String(body.clientMutationId || '').slice(0, 120),
    labor: Math.max(0, Math.round(+body.labor || 0)), discount: Math.max(0, Math.round(+body.discount || 0)),
    taxRate: body.taxExempt ? 0 : Math.max(0, Math.min(100, +body.taxRate || 0)), taxExempt: !!body.taxExempt
  });
}
function uniqueInvoiceNumber(db, requested, ignoreId) {
  const used = new Set((db.invoices || []).filter(x => x && x.id !== ignoreId && x.number != null).map(x => String(x.number).trim()).filter(Boolean));
  if (requested != null && String(requested).trim()) {
    const value = String(requested).trim().slice(0, 80);
    if (used.has(value)) throw _lsErr('duplicate_invoice_number');
    return value;
  }
  let seq = Math.max(0, Math.floor(+((db.settings || {}).invoiceSeq) || 0));
  do { seq++; } while (used.has(String(seq)));
  return { number: String(seq), seq };
}
function applyInvoiceInventory(db, beforeItems, afterItems, invoiceId, projectId, effectVersion) {
  const before = invoicePartQuantities(beforeItems), after = invoicePartQuantities(afterItems);
  const ids = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changes = [];
  // Validate every increase before mutating anything.
  ids.forEach(id => {
    const delta = (after[id] || 0) - (before[id] || 0);
    const part = db.parts.find(p => p.id === id);
    if (!part) throw _lsErr('invoice_part_not_found');
    if (delta > 0 && (+part.qty || 0) < delta) throw _lsErr('insufficient_stock');
    changes.push({ part, delta });
  });
  changes.forEach(({ part, delta }) => {
    if (!delta) return;
    const prevQty = Math.max(0, +part.qty || 0);
    part.qty = prevQty - delta; // validated above; negative delta returns stock
    part.updatedAt = Date.now();
    if (!Array.isArray(part.history)) part.history = [];
    part.history.unshift({
      id: _lsUid(), qty: -delta, date: Date.now(), projectId: resolveProjectRef(db, projectId), serviceId: '',
      invoiceId: String(invoiceId), effectKey: 'invoice:' + invoiceId + ':v' + effectVersion,
      note: delta > 0 ? 'invoice consumption' : 'invoice return', prevQty, newQty: part.qty
    });
    if (part.history.length > 100) part.history.length = 100;
  });
  return changes.map(x => x.part);
}

/* Deleting a service report hands its consumed parts back to the shelf.
   The hand-back is capped at what this service actually took (a consumption
   may have been short: requested 5, shelf held 2), using the prev/new
   quantities recorded on the part history rows that carry this serviceId. */
function _svcStockReturn(db, svc) {
  const changed = [];
  const used = {};
  (Array.isArray(svc.partsUsed) ? svc.partsUsed : []).forEach(p => {
    if (p && p.partId) used[p.partId] = (used[p.partId] || 0) + Math.max(0, Math.round(+p.qty || 0));
  });
  Object.keys(used).forEach(partId => {
    const part = (db.parts || []).find(x => x.id === partId);
    if (!part || !used[partId]) return;
    let give = used[partId];
    const hist = (Array.isArray(part.history) ? part.history : []).filter(h => h && h.serviceId === svc.id);
    if (hist.length) {
      let net = 0;
      hist.forEach(h => {
        const a = +h.prevQty || 0, bn = +h.newQty || 0;
        if ((+h.qty || 0) < 0) net += Math.max(0, a - bn);
        else if ((+h.qty || 0) > 0) net -= Math.max(0, bn - a);
      });
      give = Math.min(give, Math.max(0, net));
    }
    if (!give) return;
    const prevQty = Math.max(0, +part.qty || 0);
    part.qty = prevQty + give;
    part.updatedAt = Date.now();
    if (!Array.isArray(part.history)) part.history = [];
    part.history.unshift({ id: _lsUid(), qty: give, date: Date.now(), projectId: resolveProjectRef(db, svc.projectId), serviceId: svc.id, note: 'service deleted — returned to stock', prevQty, newQty: part.qty });
    if (part.history.length > 100) part.history.length = 100;
    changed.push(part);
  });
  return changed;
}

/* Contract payments are keyed by calendar month ('1404-7'). Editing the
   start date must slide the stream with the contract ("month 3 paid" stays
   month 3 paid) instead of silently orphaning collected payments. */
function _ctMonthKeys(startTs, months) {
  if (typeof tsToJalali !== 'function') return [];
  let cur = tsToJalali(+startTs || Date.now());
  let jy = cur.jy, jm = cur.jm;
  const n = Math.max(1, Math.min(120, Math.round(+months || 12)));
  const out = [];
  for (let i = 0; i < n; i++) { out.push(jy + '-' + jm); jm++; if (jm > 12) { jm = 1; jy++; } }
  return out;
}
function _ctRemapPaid(item, b) {
  if (b.startTs === undefined || typeof tsToJalali !== 'function') return;
  const oldStart = +item.startTs || +item.createdAt || Date.now();
  const newStart = +b.startTs || oldStart;
  const o = tsToJalali(oldStart), nw = tsToJalali(newStart);
  if (o.jy === nw.jy && o.jm === nw.jm) return;
  const paid = (b.paid && typeof b.paid === 'object') ? b.paid : (item.paid || {});
  const oldKeys = _ctMonthKeys(oldStart, item.months);
  const newKeys = _ctMonthKeys(newStart, b.months !== undefined ? b.months : item.months);
  const remapped = {};
  oldKeys.forEach((k, i) => { if (paid[k] && newKeys[i]) remapped[newKeys[i]] = true; });
  newKeys.forEach(k => { if (paid[k]) remapped[k] = true; });
  b.paid = remapped;
}

/* Per-user settings (v29.4): company profile, default technician, tax rate
   and notification/backup preferences belong to the account, not the device
   — two companies sharing one workshop tablet must not issue invoices on
   each other's letterhead. Stored INSIDE db.settings (`.byUser`) so the
   structured persistence of the settings value carries it unchanged;
   document sequences (invoiceSeq/reportSeq) stay device-level on purpose. */
var _USER_SETTING_FIELDS = ['company', 'phone', 'address', 'defaultTech', 'taxRate', 'autoBackup', 'notify'];
function _userSettings(db, me, claim) {
  db.settings = db.settings || {};
  if (!me) return db.settings;
  if (!db.settings.byUser || typeof db.settings.byUser !== 'object') db.settings.byUser = {};
  if (!db.settings.byUser[me.id]) {
    db.settings.byUser[me.id] = {};
    /* the first account to arrive after this split inherits the profile
       that older builds kept at device level (then it is gone from there) */
    if (claim && Object.keys(db.settings.byUser).length === 1) {
      let moved = false;
      _USER_SETTING_FIELDS.forEach(f => {
        if (db.settings[f] !== undefined) { db.settings.byUser[me.id][f] = db.settings[f]; delete db.settings[f]; moved = true; }
      });
      if (moved) { try { _lsSave(); } catch (e) {} }
    }
  }
  return db.settings.byUser[me.id];
}
function _settingsView(db, me) {
  return Object.assign({ company: 'Z Lift', phone: '', address: '' }, _userSettings(db, me, true));
}

/* ---- LOCAL PERSISTENCE — the actual data-access implementation ----
   Mimics a REST API but resolves entirely against localStorage/IndexedDB. */
/* ================= PHASE 2B.2 — ELEVATOR-AWARE API BOUNDARY =================
   The data model's canonical relationship is a pair: projectId + elevatorId.
   These helpers are deliberately centralized so every owned collection applies
   the same validation, legacy 1:1 rule and error vocabulary. */
const API_ELEVATOR_OWNED_COLLECTIONS = Object.freeze([
  'services', 'measurements', 'diagSessions', 'checklists', 'issues', 'safetyLogs'
]);
const API_STANDALONE_CREATE_COLLECTIONS = Object.freeze([
  /* Historical workshop/bench records. They are genuinely standalone only when
     BOTH ownership identifiers are absent; an elevatorId is never accepted
     without its projectId. */
  'services', 'measurements', 'diagSessions'
]);

function _apiContextError(code, message, details) {
  const err = new Error(message || code);
  err.name = 'ApiContextError';
  err.code = code;
  if (details) err.details = details;
  return err;
}
function _apiHas(source, key) {
  return source instanceof URLSearchParams ? source.has(key) : !!(source && Object.prototype.hasOwnProperty.call(source, key));
}
function _apiValue(source, key) {
  return String(source instanceof URLSearchParams ? (source.get(key) || '') : ((source && source[key]) || '')).trim();
}
function _apiHasContext(source) { return _apiHas(source, 'projectId') || _apiHas(source, 'elevatorId'); }
function _apiProject(db, projectId) { return (db.projects || []).find(p => p && p.id === projectId) || null; }
function _apiProjectElevators(db, projectId) {
  return (db.elevators || []).filter(e => e && e.projectId === projectId);
}
function _apiProjectOnlyId(db, source) {
  const projectId = _apiValue(source, 'projectId');
  const elevatorId = _apiValue(source, 'elevatorId');
  if (!projectId && !elevatorId) return '';
  if (!projectId) throw _apiContextError('PROJECT_CONTEXT_REQUIRED', 'projectId is required');
  if (!_apiProject(db, projectId)) throw _apiContextError('PROJECT_NOT_FOUND', 'Project does not exist', { projectId });
  if (elevatorId) _apiResolveContext(db, { projectId, elevatorId }, {});
  return projectId;
}
function _apiResolveContext(db, source, options) {
  options = options || {};
  const projectId = _apiValue(source, 'projectId');
  const elevatorId = _apiValue(source, 'elevatorId');

  if (!projectId && !elevatorId && options.allowStandalone) {
    return { projectId: '', elevatorId: '', project: null, elevator: null, standalone: true, legacy: false };
  }
  if (!projectId) {
    throw _apiContextError('ELEVATOR_CONTEXT_REQUIRED', 'projectId and elevatorId are required for an elevator-owned record');
  }
  const project = _apiProject(db, projectId);
  if (!project) throw _apiContextError('PROJECT_NOT_FOUND', 'Project does not exist', { projectId });

  if (elevatorId) {
    const elevator = (db.elevators || []).find(e => e && e.id === elevatorId) || null;
    if (!elevator) throw _apiContextError('ELEVATOR_NOT_FOUND', 'Elevator does not exist', { projectId, elevatorId });
    if (elevator.projectId !== projectId) {
      throw _apiContextError('ELEVATOR_PROJECT_MISMATCH', 'Elevator does not belong to the requested project', {
        projectId, elevatorId, actualProjectId: elevator.projectId
      });
    }
    return { projectId, elevatorId, project, elevator, standalone: false, legacy: false };
  }

  /* A missing elevator identifier is never replaced by the first/default row.
     The sole temporary wrapper is deterministic only for an exact 1:1 project. */
  const elevators = _apiProjectElevators(db, projectId);
  if (elevators.length === 0) {
    throw _apiContextError('ELEVATOR_NOT_FOUND', 'Project has no elevator context', { projectId });
  }
  if (elevators.length > 1) {
    throw _apiContextError('ELEVATOR_CONTEXT_AMBIGUOUS', 'elevatorId is required because the project has multiple elevators', {
      projectId, elevatorCount: elevators.length
    });
  }
  return { projectId, elevatorId: elevators[0].id, project, elevator: elevators[0], standalone: false, legacy: true };
}
function _apiStoredContext(db, record, allowStandalone) {
  const projectId = String(record && record.projectId || '').trim();
  const elevatorId = String(record && record.elevatorId || '').trim();
  if (!projectId && !elevatorId && allowStandalone) {
    return { projectId: '', elevatorId: '', project: null, elevator: null, standalone: true, legacy: false };
  }
  if (!projectId || !elevatorId) {
    /* A pre-2B.2 linked record can be repaired only through the exact-one
       compatibility rule. No first elevator or project-id fallback is used. */
    if (projectId && !elevatorId) return _apiResolveContext(db, { projectId }, {});
    throw _apiContextError('RECORD_CONTEXT_INVALID', 'Stored record has an incomplete elevator relationship', {
      recordId: record && record.id, projectId, elevatorId
    });
  }
  return _apiResolveContext(db, { projectId, elevatorId }, {});
}
function _apiAuthorizeRecord(db, record, source, allowStandalone) {
  const stored = _apiStoredContext(db, record, allowStandalone);
  let requested;
  if (_apiHasContext(source)) requested = _apiResolveContext(db, source, { allowStandalone });
  else if (stored.standalone) requested = stored;
  else requested = _apiResolveContext(db, { projectId: stored.projectId }, {}); // legacy item wrapper; exact 1:1 only
  if (stored.projectId !== requested.projectId || stored.elevatorId !== requested.elevatorId) {
    throw _apiContextError('RECORD_CONTEXT_MISMATCH', 'Record does not belong to the requested project/elevator', {
      recordId: record && record.id,
      recordProjectId: stored.projectId, recordElevatorId: stored.elevatorId,
      requestedProjectId: requested.projectId, requestedElevatorId: requested.elevatorId
    });
  }
  return requested;
}
function _apiOwnedList(db, collection, query) {
  const rows = db[collection] || [];
  if (!_apiHasContext(query)) return rows.slice(); // aggregate-sync compatibility used by loadAll()
  const context = _apiResolveContext(db, query, {});
  return rows.filter(r => r && r.projectId === context.projectId && r.elevatorId === context.elevatorId);
}
function _apiCreateContext(db, collection, body) {
  return _apiResolveContext(db, body, { allowStandalone: API_STANDALONE_CREATE_COLLECTIONS.includes(collection) });
}
function _apiApplyContext(record, context) {
  record.projectId = context.projectId;
  record.elevatorId = context.elevatorId;
  return record;
}
function _apiOwnedLink(db, collection, id, context) {
  if (!id) return null;
  const record = (db[collection] || []).find(r => r && r.id === String(id));
  if (!record) throw _apiContextError('RELATED_RECORD_NOT_FOUND', 'Related elevator-owned record does not exist', { collection, id: String(id) });
  const stored = _apiStoredContext(db, record, API_STANDALONE_CREATE_COLLECTIONS.includes(collection));
  if (stored.projectId !== context.projectId || stored.elevatorId !== context.elevatorId) {
    throw _apiContextError('RELATED_RECORD_CONTEXT_MISMATCH', 'Related record belongs to another project/elevator', {
      collection, id: String(id), projectId: stored.projectId, elevatorId: stored.elevatorId
    });
  }
  return record;
}
function _apiAuthorizeProjectRecord(db, record, source) {
  if (!_apiHasContext(source)) return String(record && record.projectId || ''); // legacy item wrapper
  const requestedProjectId = _apiProjectOnlyId(db, source);
  if (String(record && record.projectId || '') !== requestedProjectId) {
    throw _apiContextError('RECORD_CONTEXT_MISMATCH', 'Record does not belong to the requested project', {
      recordId: record && record.id, recordProjectId: String(record && record.projectId || ''), requestedProjectId
    });
  }
  return requestedProjectId;
}
function _apiNormalizeInvoiceOwnership(db, payload) {
  const requestedProjectId = _apiValue(payload, 'projectId');
  /* Preserve the established invoice/inventory seam: a stale project reference
     is normalized to the documented detached value instead of being written
     into parts.history. An explicitly supplied elevator still requires a real
     canonical pair, and linked services are checked against the normalized
     project immediately below. */
  payload.projectId = _apiValue(payload, 'elevatorId')
    ? _apiProjectOnlyId(db, payload)
    : (_apiProject(db, requestedProjectId) ? requestedProjectId : '');
  delete payload.elevatorId; // invoices are project-owned, never elevator-owned
  payload.serviceId = payload.serviceId ? String(payload.serviceId) : '';
  if (!payload.serviceId) return payload;
  const service = (db.services || []).find(row => row && row.id === payload.serviceId);
  if (!service) throw _apiContextError('RELATED_RECORD_NOT_FOUND', 'Related service does not exist', { collection: 'services', id: payload.serviceId });
  const serviceContext = _apiStoredContext(db, service, true);
  if (serviceContext.projectId !== payload.projectId) {
    throw _apiContextError('RELATED_RECORD_CONTEXT_MISMATCH', 'Invoice and service must belong to the same project', {
      collection: 'services', id: payload.serviceId, projectId: serviceContext.projectId, elevatorId: serviceContext.elevatorId
    });
  }
  return payload;
}
function _apiMutationContexts(db, collection, existing, body, query) {
  /* Deleted-project history can be detached in every owned collection. That
     existing history remains addressable; create permissions stay narrower. */
  const allowStandalone = true;
  const queryHasContext = _apiHasContext(query);
  const stored = _apiStoredContext(db, existing, allowStandalone);
  /* Historical editor compatibility: assigning a genuinely standalone record
     to a project uses the body as target. A linked record still treats a body
     pair as access context unless the canonical query identifies its owner. */
  const standaloneAssignment = !queryHasContext && stored.standalone && _apiHasContext(body);
  const accessSource = standaloneAssignment ? {} : (queryHasContext ? query : (_apiHasContext(body) ? body : {}));
  const access = _apiAuthorizeRecord(db, existing, accessSource, allowStandalone);
  let target = standaloneAssignment ? _apiResolveContext(db, body, { allowStandalone }) : access;

  const hasTarget = _apiHas(body, 'targetProjectId') || _apiHas(body, 'targetElevatorId');
  if (hasTarget) {
    target = _apiResolveContext(db, {
      projectId: _apiValue(body, 'targetProjectId'),
      elevatorId: _apiValue(body, 'targetElevatorId')
    }, { allowStandalone });
  } else if (queryHasContext && _apiHasContext(body)) {
    /* Canonical reassignment: query identifies/authorizes the current owner;
       the body pair is the validated new owner. */
    target = _apiResolveContext(db, body, { allowStandalone });
  }
  return { access, target };
}
function _apiSafeOwnedMerge(existing, body, context) {
  const patch = Object.assign({}, body || {});
  ['id', 'createdAt', 'targetProjectId', 'targetElevatorId'].forEach(k => delete patch[k]);
  const out = Object.assign({}, existing, patch);
  out.id = existing.id;
  out.createdAt = existing.createdAt;
  out.updatedAt = Date.now();
  return _apiApplyContext(out, context);
}
function _apiBuildElevator(project, id, contextOnly) {
  if (id === project.id && typeof buildElevatorFromProject === 'function') return buildElevatorFromProject(project);
  const now = Date.now();
  return {
    id, projectId: project.id, name: String(id), number: '', status: project.status || 'active',
    archived: !!project.archived, contextOnly: !!contextOnly,
    createdAt: +project.createdAt || now, updatedAt: +project.updatedAt || now
  };
}
/* Sanitize an independent (non-legacy) elevator's technical specs from a
   request body — same whitelist/coercion the project write applies to the
   legacy mirror row, so every elevator row carries one consistent shape. */
function _apiElevatorSpecs(b, base) {
  const v = base || {};
  const num = f => b[f] !== undefined ? Math.max(0, +b[f] || 0) : (v[f] !== undefined ? v[f] : 0);
  const str = f => b[f] !== undefined ? String(b[f]) : (v[f] !== undefined ? String(v[f]) : '');
  return {
    elevatorType: (b.elevatorType !== undefined ? b.elevatorType : v.elevatorType) === 'hydraulic' ? 'hydraulic' : 'traction',
    capacityKg: num('capacityKg'), persons: num('persons'), floors: num('floors'), stops: num('stops'),
    speed: num('speed'), nominalVoltage: num('nominalVoltage'), serviceIntervalDays: num('serviceIntervalDays'),
    voltageTolerance: b.voltageTolerance !== undefined
      ? (b.voltageTolerance == null || b.voltageTolerance === '' ? null : Math.max(0, +b.voltageTolerance || 0))
      : (v.voltageTolerance !== undefined ? v.voltageTolerance : null),
    controller: str('controller'), motor: str('motor'), drive: str('drive'), doorOperator: str('doorOperator'),
    roping: (b.roping !== undefined ? b.roping : v.roping) === '2:1' ? '2:1' : '1:1',
    encoder: str('encoder'), brake: str('brake')
  };
}
/* Backup v8 (a format contract pinned by the Phase-2B suite) carries no
   elevator rows: restore re-derives them from projects + child pairs. So a
   mirror of each independent elevator rides inside its PROJECT record
   (project rows export whole) and _apiNormalizeRestoreOwnership folds it
   back into the re-derived row — a cross-device restore keeps the second
   shaft's label and specs. The mirror is restore-only bookkeeping; live
   reads always come from db.elevators. */
function _apiSyncElevatorProfile(db, elevator) {
  const p = (db.projects || []).find(x => x && x.id === elevator.projectId);
  if (!p || elevator.id === p.id) return; // the legacy elevator derives from the project itself
  if (!p.elevatorProfiles || typeof p.elevatorProfiles !== 'object') p.elevatorProfiles = {};
  const prof = { name: elevator.name || '', number: elevator.number != null ? elevator.number : '' };
  (typeof ELEVATOR_SPEC_FIELDS !== 'undefined' ? ELEVATOR_SPEC_FIELDS : []).forEach(f => { if (elevator[f] !== undefined) prof[f] = elevator[f]; });
  p.elevatorProfiles[elevator.id] = prof;
}
function _apiDropElevatorProfile(db, projectId, elevatorId) {
  const p = (db.projects || []).find(x => x && x.id === projectId);
  if (p && p.elevatorProfiles) delete p.elevatorProfiles[elevatorId];
}
function _apiProjectContext(db, projectId, query) {
  if (_apiHas(query, 'projectId') && _apiValue(query, 'projectId') !== projectId) {
    throw _apiContextError('RECORD_CONTEXT_MISMATCH', 'URL project does not match query projectId', { projectId });
  }
  const source = { projectId };
  if (_apiHas(query, 'elevatorId')) source.elevatorId = _apiValue(query, 'elevatorId');
  return _apiResolveContext(db, source, {});
}
function _apiDateInRange(record, query) {
  const from = +(_apiValue(query, 'from') || 0);
  const to = +(_apiValue(query, 'to') || 0);
  const at = +(record && (record.ts || record.date || record.createdAt || record.updatedAt)) || 0;
  return (!from || at >= from) && (!to || at <= to);
}
function _apiNormalizeRestoreOwnership(candidate) {
  const projects = new Map((candidate.projects || []).filter(Boolean).map(p => [p.id, p]));
  const elevatorOwners = new Map();
  const elevators = [];
  projects.forEach(project => {
    elevatorOwners.set(project.id, project.id);
    elevators.push(_apiBuildElevator(project, project.id, false));
  });

  API_ELEVATOR_OWNED_COLLECTIONS.forEach(collection => {
    (candidate[collection] || []).forEach(record => {
      const projectId = String(record && record.projectId || '');
      let elevatorId = String(record && record.elevatorId || '');
      if (!projectId) {
        /* Legitimate standalone/detached history has neither identifier. The
           backup audit already rejects an original elevator-without-project. */
        record.projectId = ''; record.elevatorId = '';
        return;
      }
      const project = projects.get(projectId);
      if (!project) throw _apiContextError('RESTORE_PROJECT_RELATION_INVALID', 'Restore contains a dangling project relationship', { collection, recordId: record.id, projectId });
      if (!elevatorId) elevatorId = projectId; // exact legacy 1:1 derivation
      const owner = elevatorOwners.get(elevatorId);
      if (owner && owner !== projectId) {
        throw _apiContextError('RESTORE_ELEVATOR_CONTEXT_AMBIGUOUS', 'Elevator id is associated with multiple projects in backup', {
          collection, recordId: record.id, elevatorId, projectId, actualProjectId: owner
        });
      }
      if (!owner) {
        elevatorOwners.set(elevatorId, projectId);
        elevators.push(_apiBuildElevator(project, elevatorId, true));
      }
      record.projectId = projectId; record.elevatorId = elevatorId;
    });
  });
  ['invoices', 'contracts', 'reminders', 'photos', 'calcSaves', 'notes', 'tools'].forEach(collection => {
    (candidate[collection] || []).forEach(record => { if (record) delete record.elevatorId; });
  });
  /* Independent elevators re-derived above start as bare context stubs.
     Fold each project's elevatorProfiles mirror back in (real label/specs),
     and materialize profiled elevators that have no child records yet, so a
     restore never silently drops a building's second shaft. Child pairs
     always win over a mirror whose claim conflicts with them. */
  {
    const byId = new Map(elevators.map(e => [e.id, e]));
    projects.forEach(project => {
      const profs = (project.elevatorProfiles && typeof project.elevatorProfiles === 'object') ? project.elevatorProfiles : {};
      Object.keys(profs).forEach(eid => {
        if (!eid || eid === project.id) return;
        const claimedBy = elevatorOwners.get(eid);
        if (claimedBy && claimedBy !== project.id) return;
        let row = byId.get(eid);
        if (!row) {
          row = _apiBuildElevator(project, eid, true);
          elevators.push(row); byId.set(eid, row); elevatorOwners.set(eid, project.id);
        }
        const prof = profs[eid] || {};
        Object.assign(row, _apiElevatorSpecs(prof, {}), {
          name: String(prof.name || ''), number: prof.number != null ? prof.number : '',
          contextOnly: false
        });
      });
    });
  }
  candidate.elevators = elevators;
  if (typeof validateElevatorRelationships === 'function') {
    const validation = validateElevatorRelationships(candidate);
    if (!validation.ok || validation.warnings.some(w => /dangling-elevatorId|missing-elevatorId/.test(String(w)))) {
      throw _apiContextError('RESTORE_ELEVATOR_RELATION_INVALID', 'Restore elevator relationship validation failed', validation);
    }
  }
  return candidate;
}


async function _apiLocalCore(path, opts = {}) {
  await STRUCTURED_DB.ready();
  const db = _lsLoad();
  const method = (opts.method || 'GET').toUpperCase();
  const b = opts.body || {};
  const rawPath = String(path || '');
  const query = new URLSearchParams(rawPath.includes('?') ? rawPath.slice(rawPath.indexOf('?') + 1) : '');
  path = rawPath.split('?')[0];
  const parts = path.split('/').filter(Boolean);

  /* auth */
  if (path === '/auth/login' && method === 'POST') {
    const uname = String(b.username || '').trim().toLowerCase();
    const u = db.users.find(x => x.username === uname);
    /* Progressive anti-guessing delay (per username, device-local): 3 free
       tries, then 5s, 10s, 20s … capped at 60s. Deliberately NOT a hard
       lockout — this password is the only door into an offline app with no
       reset channel, so a CORRECT password is always accepted (and resets
       the counter); only wrong guesses are pushed back with a growing wait. */
    if (!db.settings || typeof db.settings !== 'object') db.settings = {};
    if (!db.settings.loginGuard || typeof db.settings.loginGuard !== 'object') db.settings.loginGuard = {};
    const guard = db.settings.loginGuard;
    const now = Date.now();
    if (Object.keys(guard).length > 50) Object.keys(guard).forEach(k => { if ((guard[k].until || 0) < now && k !== uname) delete guard[k]; });
    if (!u || !(await _lsVerifyAsync(String(b.password || ''), u.password))) {
      const g = guard[uname] || { fails: 0, until: 0 };
      g.fails = (+g.fails || 0) + 1;
      if (g.fails >= 3) g.until = now + Math.min(60, 5 * Math.pow(2, g.fails - 3)) * 1000;
      guard[uname] = g;
      await _lsSave();
      if ((g.until || 0) > now) { const e = _lsErr('too_many_attempts', 429); e.retryAfter = Math.ceil((g.until - now) / 1000); throw e; }
      throw _lsErr('invalid_credentials', 401);
    }
    if (guard[uname]) delete guard[uname];
    if (_lsHashNeedsUpgrade(u.password)) u.password = await _lsHashV3(String(b.password || '')); // silent hash upgrade (legacy→v2→PBKDF2)
    const token = _lsUid() + _lsUid();
    db.sessions[token] = { userId: u.id, createdAt: Date.now() };
    await _lsSave();
    return { token, user: { id: u.id, username: u.username, name: u.name, role: u.role } };
  }
  if (path === '/auth/register' && method === 'POST') {
    const username = String(b.username || '').trim().toLowerCase();
    if (!username || username.length < 3) throw _lsErr('bad_username');
    if (String(b.password || '').length < 6) throw _lsErr('weak_password');
    if (db.users.find(x => x.username === username)) throw _lsErr('username_taken', 409);
    const u = { id: _lsUid(), username, name: String(b.name || '').trim() || username, password: await _lsHashV3(String(b.password)), role: 'technician', createdAt: Date.now() };
    db.users.push(u);
    if (db.settings && db.settings.loginGuard) delete db.settings.loginGuard[username]; // a brand-new account starts with a clean guessing slate
    const token = _lsUid() + _lsUid();
    db.sessions[token] = { userId: u.id, createdAt: Date.now() };
    await _lsSave();
    return { token, user: { id: u.id, username: u.username, name: u.name, role: u.role } };
  }

  const sess = state.token && db.sessions[state.token];
  const me = sess ? db.users.find(u => u.id === sess.userId) : null;
  if (!me && !path.startsWith('/auth/')) { doLocalLogout(); throw _lsErr('unauthorized', 401); }

  if (path === '/auth/logout') { if (state.token) delete db.sessions[state.token]; await _lsSave(); return { ok: true }; }
  if (path === '/auth/me') {
    if (!me) throw _lsErr('unauthorized', 401);
    return { user: { id: me.id, username: me.username, name: me.name, role: me.role } };
  }
  if (path === '/auth/change-password' && method === 'POST') {
    if (!me) throw _lsErr('unauthorized', 401);
    if (!(await _lsVerifyAsync(String(b.current || ''), me.password))) throw _lsErr('invalid_credentials', 401);
    if (String(b.next || '').length < 6) throw _lsErr('weak_password');
    me.password = await _lsHashV3(String(b.next));
    await _lsSave();
    return { ok: true };
  }
  /* re-authentication for destructive actions (clear all data). It proves the
     person holding the phone is the owner of the account whose workspace is
     about to disappear — a shared tablet has several accounts on it and one
     confirmation tap was not a strong enough gate. */
  if (path === '/auth/verify' && method === 'POST') {
    if (!me) throw _lsErr('unauthorized', 401);
    if (!(await _lsVerifyAsync(String(b.password || ''), me.password))) throw _lsErr('invalid_credentials', 401);
    return { ok: true };
  }

  /* Context-preserving search. Unscoped use is the documented global mode;
     every elevator-owned result carries its stored pair. */
  if (path === '/search' && method === 'GET') {
    const scoped = _apiHasContext(query);
    const context = scoped ? _apiResolveContext(db, query, {}) : null;
    const term = _apiValue(query, 'q').toLocaleLowerCase();
    const matches = record => !term || JSON.stringify(record || {}).toLocaleLowerCase().includes(term);
    const results = [];
    API_ELEVATOR_OWNED_COLLECTIONS.forEach(collection => {
      (db[collection] || []).forEach(record => {
        if (!record || !matches(record)) return;
        if (context && (record.projectId !== context.projectId || record.elevatorId !== context.elevatorId)) return;
        results.push({
          collection, id: record.id, scope: record.projectId ? 'elevator' : 'standalone',
          projectId: String(record.projectId || ''), elevatorId: String(record.elevatorId || ''),
          context: { projectId: String(record.projectId || ''), elevatorId: String(record.elevatorId || '') },
          title: String(record.title || record.name || record.reportNo || record.templateId || record.typeId || record.id), record
        });
      });
    });
    const projectCollections = ['projects', 'invoices', 'contracts', 'reminders', 'photos', 'calcSaves', 'notes', 'tools'];
    projectCollections.forEach(collection => {
      (db[collection] || []).forEach(record => {
        if (!record || !matches(record)) return;
        const projectId = collection === 'projects' ? record.id : String(record.projectId || '');
        if (context && projectId !== context.projectId) return;
        results.push({
          collection, id: record.id, scope: projectId ? 'project' : 'global', projectId, elevatorId: '',
          context: { projectId, elevatorId: null },
          title: String(record.title || record.name || record.number || record.id), record
        });
      });
    });
    return { query: term, context: context ? { projectId: context.projectId, elevatorId: context.elevatorId } : null, results: results.slice(0, 500) };
  }

  /* Canonical data-only report adapter. Existing report UI remains unchanged;
     callers that need one elevator must provide and validate the full pair. */
  if (path === '/reports/elevator' && method === 'GET') {
    const context = _apiResolveContext(db, query, {});
    const collections = {};
    API_ELEVATOR_OWNED_COLLECTIONS.forEach(collection => {
      collections[collection] = (db[collection] || []).filter(record => record && record.projectId === context.projectId && record.elevatorId === context.elevatorId && _apiDateInRange(record, query));
    });
    const shared = {};
    ['photos', 'invoices', 'contracts', 'reminders', 'calcSaves', 'notes', 'tools'].forEach(collection => {
      shared[collection] = (db[collection] || []).filter(record => record && record.projectId === context.projectId && _apiDateInRange(record, query));
    });
    return {
      project: context.project, elevator: context.elevator,
      context: { projectId: context.projectId, elevatorId: context.elevatorId },
      range: { from: +(_apiValue(query, 'from') || 0), to: +(_apiValue(query, 'to') || 0) },
      collections, shared,
      counts: Object.fromEntries(Object.entries(collections).map(([key, rows]) => [key, rows.length]))
    };
  }

  /* projects */
  if (path === '/projects' && method === 'GET') return { projects: [...db.projects].sort((a, c) => c.updatedAt - a.updatedAt) };
  if (path === '/projects' && method === 'POST') {
    if (!b.name || !String(b.name).trim()) throw _lsErr('name_required');
    const p = {
      id: _lsUid(), name: String(b.name).trim(), customer: String(b.customer || ''), phone: String(b.phone || ''),
      location: String(b.location || ''), elevatorType: b.elevatorType === 'hydraulic' ? 'hydraulic' : 'traction',
      capacityKg: Math.max(0, +b.capacityKg || 0), persons: Math.max(0, +b.persons || 0), floors: Math.max(0, +b.floors || 0), stops: Math.max(0, +b.stops || 0),
      speed: Math.max(0, +b.speed || 0), nominalVoltage: Math.max(0, +b.nominalVoltage || 0), certDue: Math.max(0, +b.certDue || 0),
      voltageTolerance: b.voltageTolerance == null || b.voltageTolerance === '' ? null : Math.max(0, +b.voltageTolerance || 0),
      controller: String(b.controller || ''), motor: String(b.motor || ''),
      drive: String(b.drive || ''), doorOperator: String(b.doorOperator || ''),
      roping: b.roping === '2:1' ? '2:1' : '1:1', encoder: String(b.encoder || ''), brake: String(b.brake || ''),
      status: b.status || 'contract', progress: Math.max(0, Math.min(100, +b.progress || 0)),
      serviceIntervalDays: Math.max(0, +b.serviceIntervalDays || 0), notes: String(b.notes || ''),
      createdAt: Date.now(), updatedAt: Date.now()
    };
    db.projects.push(p);
    if (!Array.isArray(db.elevators)) db.elevators = [];
    /* writeAggregate derives this row in its clone, but the live aggregate must
       see it immediately so the next API call can validate context reliably. */
    const legacyElevator = _apiBuildElevator(p, p.id, false);
    if (me) legacyElevator._owner = me.id;
    db.elevators.push(legacyElevator);
    await _lsSave();
    return { project: p, elevator: legacyElevator };
  }
  /* elevators of a project — the multi-elevator building model. The legacy
     elevator (id === projectId) mirrors the project fields and keeps being
     managed through the project itself; these routes manage the independent
     rows. Per-user access to the parent project is enforced by the _apiLocal
     pre-check on segs[1], exactly like every other /projects/:id route. */
  if (parts[0] === 'projects' && parts[1] && parts[2] === 'elevators') {
    const p = db.projects.find(x => x.id === parts[1]);
    if (!p) throw _lsErr('not_found', 404);
    if (!Array.isArray(db.elevators)) db.elevators = [];
    const mine = () => db.elevators.filter(e => e && e.projectId === p.id);
    if (!parts[3]) {
      if (method === 'GET') return { elevators: [...mine()].sort((a, c) => (a.id === p.id ? -1 : c.id === p.id ? 1 : (+a.createdAt || 0) - (+c.createdAt || 0))) };
      if (method === 'POST') {
        /* a new shaft starts from the building's own specs — usually a twin */
        const el = Object.assign({
          id: _lsUid(), projectId: p.id,
          name: String(b.name || '').trim(),
          number: b.number != null && b.number !== '' ? b.number : (mine().length + 1),
          status: 'active', archived: !!p.archived,
          createdAt: Date.now(), updatedAt: Date.now()
        }, _apiElevatorSpecs(b, p));
        if (me) el._owner = me.id;
        db.elevators.push(el);
        _apiSyncElevatorProfile(db, el);
        await _lsSave();
        return { elevator: el };
      }
      throw _lsErr('not_found', 404);
    }
    const el = db.elevators.find(e => e && e.id === parts[3] && e.projectId === p.id);
    if (!el) throw _lsErr('not_found', 404);
    if (method === 'GET') return { elevator: el };
    if (el.id === p.id) throw _lsErr('elevator_legacy_mirrored', 400);
    if (method === 'PUT') {
      if (b.name !== undefined) el.name = String(b.name).trim();
      if (b.number !== undefined) el.number = b.number;
      Object.assign(el, _apiElevatorSpecs(b, el));
      el.contextOnly = false; // editing a restore stub materializes it
      el.updatedAt = Date.now();
      _apiSyncElevatorProfile(db, el);
      await _lsSave();
      return { elevator: el };
    }
    if (method === 'DELETE') {
      /* an elevator with technical history is never destroyed (same policy
         as project delete) — its records would lose their home */
      const hasRecords = API_ELEVATOR_OWNED_COLLECTIONS.some(k => (db[k] || []).some(r => r && r.elevatorId === el.id));
      if (hasRecords) throw _lsErr('elevator_has_records', 409);
      if (mine().length <= 1) throw _lsErr('elevator_last', 400);
      db.elevators = db.elevators.filter(e => e.id !== el.id);
      _apiDropElevatorProfile(db, p.id, el.id);
      await _lsSave();
      return { ok: true };
    }
    throw _lsErr('not_found', 404);
  }
  if (path === '/elevators' && method === 'GET') return { elevators: [...(db.elevators || [])] };
  if (parts[0] === 'projects' && parts[1]) {
    const p = db.projects.find(x => x.id === parts[1]);
    if (!p) throw _lsErr('not_found', 404);
    if (method === 'GET') {
      const context = _apiProjectContext(db, p.id, query);
      const owned = {};
      API_ELEVATOR_OWNED_COLLECTIONS.forEach(k => {
        owned[k] = (db[k] || []).filter(r => r && r.projectId === context.projectId && r.elevatorId === context.elevatorId);
      });
      return Object.assign({ project: p, elevator: context.elevator }, owned);
    }
    if (method === 'PUT') {
      ['name', 'customer', 'phone', 'location', 'elevatorType', 'controller', 'motor', 'drive', 'doorOperator', 'roping', 'encoder', 'brake', 'status', 'notes'].forEach(f => { if (b[f] !== undefined) p[f] = String(b[f]); });
      ['capacityKg', 'persons', 'floors', 'stops', 'speed', 'serviceIntervalDays', 'nominalVoltage', 'certDue'].forEach(f => { if (b[f] !== undefined) p[f] = Math.max(0, +b[f] || 0); });
      if (b.voltageTolerance !== undefined) p.voltageTolerance = b.voltageTolerance == null || b.voltageTolerance === '' ? null : Math.max(0, +b.voltageTolerance || 0);
      if (b.progress !== undefined) p.progress = Math.max(0, Math.min(100, +b.progress || 0));
      /* archive flags are persisted explicitly through the API path — the
         client must never depend on shared object references for archival
         (reference-based persistence breaks under cloning, rehydration or
         multi-tab use). Omitting the fields (normal edit) preserves state. */
      if (b.archived !== undefined) p.archived = !!b.archived;
      if (b.archivedAt !== undefined) p.archivedAt = +b.archivedAt || Date.now();
      if (p.elevatorType !== 'hydraulic') p.elevatorType = 'traction';
      p.updatedAt = Date.now();
      /* Only the legacy compatibility elevator is a project-field mirror.
         Independent elevator rows must never be overwritten by a project edit. */
      const legacyElevator = (db.elevators || []).find(e => e && e.id === p.id && e.projectId === p.id);
      if (legacyElevator) Object.assign(legacyElevator, _apiBuildElevator(p, p.id, false));
      await _lsSave();
      return { project: p };
    }
    if (method === 'DELETE') {
      /* Historical technical records are NEVER destroyed with the project:
         they are detached but stamped with the elevator/project context so the
         service history stays logically connected to the correct elevator. */
      const pInfo = [p.name, p.customer, p.location].filter(Boolean).join(' — ');
      const elevatorById = new Map((db.elevators || []).filter(e => e && e.projectId === p.id).map(e => [e.id, e]));
      const stampProject = (rec) => { if (!rec.projectInfo) rec.projectInfo = pInfo; rec.projectId = ''; };
      const stampOwned = (rec) => {
        const oldElevatorId = String(rec.elevatorId || '');
        const elevator = elevatorById.get(oldElevatorId);
        if (!rec.projectInfo) rec.projectInfo = pInfo;
        if (!rec.elevatorInfo) {
          rec.elevatorInfo = [elevator && (elevator.name || elevator.number || elevator.id), p.name, p.location].filter(Boolean).join(' — ') || ('elevatorId:' + oldElevatorId);
        }
        /* Detach the full ownership pair together. Historical display context
           survives in projectInfo/elevatorInfo; no record is deleted. */
        rec.projectId = '';
        rec.elevatorId = '';
        if (typeof detachChecklistElevatorRef === 'function' && rec.templateId) detachChecklistElevatorRef(rec, oldElevatorId);
      };

      API_ELEVATOR_OWNED_COLLECTIONS.forEach(k => {
        (Array.isArray(db[k]) ? db[k] : []).forEach(rec => {
          if (!rec || rec.projectId !== p.id) return;
          if (k === 'services' && !rec.customer) rec.customer = p.customer || p.name || '';
          stampOwned(rec);
        });
      });
      /* Project-owned and shared application data is detached independently of
         elevator identity. tools/notes are included because they can carry an
         optional project link; parts.history remains project-level below. */
      ['photos', 'invoices', 'contracts', 'reminders', 'calcSaves', 'tools', 'notes'].forEach(k => {
        (Array.isArray(db[k]) ? db[k] : []).forEach(rec => { if (rec && rec.projectId === p.id) stampProject(rec); });
      });
      if (Array.isArray(db.elevators)) db.elevators = db.elevators.filter(e => !e || e.projectId !== p.id);
      /* Phase 2B.0 BUG-2 — nested inventory history references are detached and
         stamped through the SAME canonical iterator the recovery repair uses,
         so the two paths cannot drift. The history entry itself is preserved
         (quantity, date, note, running totals, id untouched); only the link to
         the project that no longer exists is replaced by the context stamp. */
      if (typeof STRUCTURED_DB !== 'undefined' && STRUCTURED_DB.eachNestedProjectRef) {
        STRUCTURED_DB.eachNestedProjectRef(db, entry => { if (entry.projectId === p.id) stampProject(entry); });
      }
      db.projects = db.projects.filter(x => x.id !== p.id);
      await _lsSave();
      return { ok: true };
    }
  }

  /* services — elevator-owned; standalone workshop history is retained. */
  if (path === '/services' && method === 'GET') {
    return { services: _apiOwnedList(db, 'services', query).sort((a, c) => c.date - a.date) };
  }
  if (path === '/services' && method === 'POST') {
    const context = _apiCreateContext(db, 'services', b);
    if (context.standalone && !String(b.customer || '').trim()) throw _lsErr('customer_required');
    db.settings = db.settings || {};
    const seq = Math.max(1, (+db.settings.reportSeq || 0) + 1);
    db.settings.reportSeq = seq;
    const s = _apiApplyContext({
      id: _lsUid(), reportNo: 'SR-' + String(seq).padStart(4, '0'), customer: String(b.customer || ''), elevatorInfo: String(b.elevatorInfo || ''), date: +b.date || Date.now(),
      technician: String(b.technician || (me && me.name) || ''),
      serviceType: ['maintenance', 'repair', 'emergency', 'inspection'].includes(b.serviceType) ? b.serviceType : 'maintenance',
      complaint: String(b.complaint || ''), problem: String(b.problem || ''), diagnosis: String(b.diagnosis || ''),
      measurements: String(b.measurements || ''), workDone: String(b.workDone || ''), partsReplaced: String(b.partsReplaced || ''),
      partsUsed: normSvcParts(b.partsUsed),
      recommendations: String(b.recommendations || ''), followUpDate: +b.followUpDate || 0,
      finalStatus: ['ok', 'followup', 'outoforder'].includes(b.finalStatus) ? b.finalStatus : 'ok',
      signTech: String(b.signTech || ''), signCustomer: String(b.signCustomer || ''),
      createdAt: Date.now(), updatedAt: Date.now()
    }, context);
    db.services.push(s); await _lsSave();
    return { service: s };
  }
  if (parts[0] === 'services' && parts[1]) {
    const s = db.services.find(x => x.id === parts[1]);
    if (!s) throw _lsErr('not_found', 404);
    if (method === 'GET') {
      _apiAuthorizeRecord(db, s, query, true);
      return { service: s };
    }
    if (method === 'PUT') {
      const contexts = _apiMutationContexts(db, 'services', s, b, query);
      ['technician', 'customer', 'elevatorInfo', 'complaint', 'problem', 'diagnosis', 'measurements', 'workDone', 'partsReplaced', 'recommendations'].forEach(f => { if (b[f] !== undefined) s[f] = String(b[f]); });
      if (b.followUpDate !== undefined) s.followUpDate = +b.followUpDate || 0;
      if (b.date !== undefined) s.date = +b.date || s.date;
      if (b.serviceType && ['maintenance', 'repair', 'emergency', 'inspection'].includes(b.serviceType)) s.serviceType = b.serviceType;
      if (b.finalStatus && ['ok', 'followup', 'outoforder'].includes(b.finalStatus)) s.finalStatus = b.finalStatus;
      if (b.signTech !== undefined) s.signTech = String(b.signTech || '');
      if (b.signCustomer !== undefined) s.signCustomer = String(b.signCustomer || '');
      if (Array.isArray(b.partsUsed)) s.partsUsed = normSvcParts(b.partsUsed);
      _apiApplyContext(s, contexts.target); s.updatedAt = Date.now();
      await _lsSave();
      return { service: s };
    }
    if (method === 'DELETE') {
      _apiAuthorizeRecord(db, s, query, true);
      /* parts this report consumed go back on the shelf (same policy as
         invoice delete) — otherwise every mistaken report eats stock */
      const changedParts = _svcStockReturn(db, s);
      db.services = db.services.filter(x => x.id !== s.id);
      (db.invoices || []).forEach(x => { if (x.serviceId === s.id) x.serviceId = ''; });
      (db.measurements || []).forEach(x => { if (x.serviceId === s.id) x.serviceId = ''; });
      await _lsSave(); return { ok: true, changedParts };
    }
  }

  /* notes */
  if (path === '/notes' && method === 'GET') return { notes: [...db.notes].sort((a, c) => c.createdAt - a.createdAt) };
  if (path === '/notes' && method === 'POST') {
    if (!b.title || !String(b.title).trim()) throw _lsErr('title_required');
    const n = { id: _lsUid(), title: String(b.title).trim(), content: String(b.content || ''), tags: Array.isArray(b.tags) ? b.tags.map(String).slice(0, 10) : [], createdAt: Date.now() };
    db.notes.push(n); await _lsSave();
    return { note: n };
  }
  if (parts[0] === 'notes' && parts[1]) {
    const n = db.notes.find(x => x.id === parts[1]);
    if (!n) throw _lsErr('not_found', 404);
    if (method === 'PUT') {
      if (b.title !== undefined) n.title = String(b.title);
      if (b.content !== undefined) n.content = String(b.content);
      if (Array.isArray(b.tags)) n.tags = b.tags.map(String).slice(0, 10);
      await _lsSave();
      return { note: n };
    }
    if (method === 'DELETE') { db.notes = db.notes.filter(x => x.id !== n.id); await _lsSave(); return { ok: true }; }
  }

  /* checklists — logical identity is project + elevator + template.
     A record holds the CURRENT run in `checked` and every closed run in
     `history[]` (29.8.0). `startNewRun` is the only way to close a run: it
     archives the answers first. Plain autosave (`checked` only) still upserts
     the same identity exactly as before, so old callers and old backups are
     unaffected — but no code path can drop a run without saying so. */
  if (path === '/checklists' && method === 'GET') return { checklists: _apiOwnedList(db, 'checklists', query) };
  if (path === '/checklists' && method === 'POST') {
    if (!b.templateId) throw _lsErr('bad_request');
    const context = _apiCreateContext(db, 'checklists', b);
    let c = findChecklistInstance(db.checklists, context.projectId, String(b.templateId), context.elevatorId);
    let archived = null;
    if (!c) {
      c = _apiApplyContext({ id: _lsUid(), templateId: String(b.templateId), checked: {}, runNumber: 1, runStartedAt: Date.now(), history: [], createdAt: Date.now(), updatedAt: Date.now() }, context);
      db.checklists.push(c);
    } else {
      _apiApplyContext(c, context); // stamps a deterministic pre-2B.2 1:1 row
    }
    if (b.startNewRun === true) {
      archived = checklistStartNewRun(c, { reason: b.reason || 'new-run', by: (state.user && state.user.name) || '' });
    }
    if (b.checked && typeof b.checked === 'object') c.checked = b.checked;
    c.updatedAt = Date.now(); await _lsSave();
    return { checklist: c, archived: archived };
  }
  if (parts[0] === 'checklists' && parts[1]) {
    const c = db.checklists.find(x => x.id === parts[1]);
    if (!c) throw _lsErr('not_found', 404);
    if (method === 'GET') { _apiAuthorizeRecord(db, c, query, true); return { checklist: c }; }
    if (method === 'PUT') {
      const contexts = _apiMutationContexts(db, 'checklists', c, b, query);
      const templateId = b.templateId !== undefined ? String(b.templateId) : c.templateId;
      const collision = findChecklistInstance(db.checklists.filter(x => x.id !== c.id), contexts.target.projectId, templateId, contexts.target.elevatorId);
      if (collision) throw _apiContextError('CHECKLIST_IDENTITY_CONFLICT', 'Checklist identity already exists', { checklistId: collision.id });
      c.templateId = templateId;
      if (b.checked && typeof b.checked === 'object') c.checked = b.checked;
      _apiApplyContext(c, contexts.target); c.updatedAt = Date.now();
      await _lsSave(); return { checklist: c };
    }
    if (method === 'DELETE') {
      _apiAuthorizeRecord(db, c, query, true);
      db.checklists = db.checklists.filter(x => x.id !== c.id); await _lsSave(); return { ok: true };
    }
  }

  /* parts */
  if (path === '/parts' && method === 'GET') return { parts: [...db.parts].sort((a, c) => a.name.localeCompare(c.name, 'fa')) };
  if (path === '/parts' && method === 'POST') {
    if (!b.name || !String(b.name).trim()) throw _lsErr('name_required');
    const part = { id: _lsUid(), name: String(b.name).trim(), category: String(b.category || 'عمومی'), unit: String(b.unit || 'عدد'), qty: Math.max(0, +b.qty || 0), minQty: Math.max(0, +b.minQty || 0), price: Math.max(0, +b.price || 0), location: String(b.location || ''), note: String(b.note || ''), supplier: String(b.supplier || ''), code: String(b.code || ''), updatedAt: Date.now() };
    db.parts.push(part); await _lsSave();
    return { part };
  }
  if (parts[0] === 'parts' && parts[1]) {
    const part = db.parts.find(x => x.id === parts[1]);
    if (!part) throw _lsErr('not_found', 404);
    if (method === 'PUT') {
      ['name', 'category', 'unit', 'location', 'note', 'supplier', 'code'].forEach(f => { if (b[f] !== undefined) part[f] = String(b[f]); });
      const prevQty = part.qty;
      ['qty', 'minQty', 'price'].forEach(f => { if (b[f] !== undefined) part[f] = Math.max(0, +b[f] || 0); });
      if (b.qty !== undefined && part.qty !== prevQty) {
        if (!Array.isArray(part.history)) part.history = [];
        part.history.unshift({ id: _lsUid(), qty: part.qty - prevQty, date: Date.now(), projectId: '', serviceId: '', note: 'adjustment', prevQty, newQty: part.qty });
        if (part.history.length > 100) part.history.length = 100;
      }
      part.updatedAt = Date.now(); await _lsSave();
      return { part };
    }
    if (method === 'DELETE') { db.parts = db.parts.filter(x => x.id !== part.id); await _lsSave(); return { ok: true }; }
  }



  /* invoices + inventory: one logical mutation and one atomic IDB commit.
     effectVersion/effectKey make repeated identical edits idempotent (delta=0)
     and provide an auditable consumption/return trail. */
  if (path === '/invoices' && method === 'GET') {
    const projectId = _apiHasContext(query) ? _apiProjectOnlyId(db, query) : null;
    const rows = projectId === null ? db.invoices : db.invoices.filter(item => item && String(item.projectId || '') === projectId);
    return { items: [...rows].sort((a, c) => (c.createdAt || 0) - (a.createdAt || 0)) };
  }
  if (path === '/invoices' && method === 'POST') {
    const payload = _apiNormalizeInvoiceOwnership(db, normalizeInvoicePayload(b));
    if (!payload.customer) throw _lsErr('customer_required');
    /* Retry-safe create: a stable caller mutation id may only create one invoice.
       The duplicate response has no changed parts because the original atomic
       transaction already owns the inventory effect. */
    if (payload.clientMutationId) {
      const existing = db.invoices.find(x => x.clientMutationId === payload.clientMutationId);
      if (existing) {
        if (String(existing.projectId || '') !== payload.projectId) {
          throw _apiContextError('RECORD_CONTEXT_MISMATCH', 'Invoice mutation id belongs to another project', { recordId: existing.id });
        }
        return { item: existing, changedParts: [], duplicate: true };
      }
    }
    db.settings = db.settings || {};
    const oldSeq = +db.settings.invoiceSeq || 0;
    const numberResult = uniqueInvoiceNumber(db, b.number, null);
    const invoiceNumber = typeof numberResult === 'string' ? numberResult : numberResult.number;
    const seq = typeof numberResult === 'string' ? oldSeq : numberResult.seq;
    const item = Object.assign({}, payload, {
      id: _lsUid(), number: invoiceNumber,
      taxRate: payload.taxExempt ? 0 : Math.max(0, Math.min(100, +(b.taxRate != null ? b.taxRate : _userSettings(db, me, true).taxRate) || 0)),
      inventoryApplied: true, inventoryEffectVersion: 1,
      createdAt: Date.now(), updatedAt: Date.now()
    });
    const partsSnapshot = JSON.parse(JSON.stringify(db.parts));
    try {
      const changedParts = applyInvoiceInventory(db, [], item.items, item.id, item.projectId, 1);
      db.settings.invoiceSeq = seq;
      db.invoices.unshift(item);
      await _lsSave();
      return { item, changedParts };
    } catch (e) {
      db.parts = partsSnapshot; db.settings.invoiceSeq = oldSeq;
      db.invoices = db.invoices.filter(x => x.id !== item.id);
      throw e;
    }
  }
  if (parts[0] === 'invoices' && parts[1]) {
    const item = db.invoices.find(x => x.id === parts[1]);
    if (!item) throw _lsErr('not_found', 404);
    if (method === 'GET') { _apiAuthorizeProjectRecord(db, item, query); return { item }; }
    if (method === 'PUT') {
      _apiAuthorizeProjectRecord(db, item, query);
      const payload = _apiNormalizeInvoiceOwnership(db, normalizeInvoicePayload(Object.assign({}, item, b)));
      if (!payload.customer) throw _lsErr('customer_required');
        const before = JSON.parse(JSON.stringify(item));
      const partsSnapshot = JSON.parse(JSON.stringify(db.parts));
      const version = Math.max(0, +item.inventoryEffectVersion || 0) + 1;
      try {
        const changedParts = applyInvoiceInventory(db, item.items || [], payload.items || [], item.id, payload.projectId, version);
        Object.keys(payload).forEach(k => { if (k !== 'id' && k !== 'createdAt' && k !== 'number') item[k] = payload[k]; });
        item.inventoryApplied = true; item.inventoryEffectVersion = version;
        if (!item.number) {
          const generated = uniqueInvoiceNumber(db, null, item.id);
          db.settings.invoiceSeq = generated.seq;
          item.number = generated.number;
        }
        item.taxRate = item.taxExempt ? 0 : Math.max(0, Math.min(100, +item.taxRate || 0));
        item.updatedAt = Date.now();
        await _lsSave();
        return { item, changedParts };
      } catch (e) {
        db.parts = partsSnapshot; Object.keys(item).forEach(k => delete item[k]); Object.assign(item, before); throw e;
      }
    }
    if (method === 'DELETE') {
      _apiAuthorizeProjectRecord(db, item, query);
      const beforeIndex = db.invoices.indexOf(item);
      const partsSnapshot = JSON.parse(JSON.stringify(db.parts));
      try {
        const version = Math.max(0, +item.inventoryEffectVersion || 0) + 1;
        const changedParts = item.inventoryApplied === false ? [] : applyInvoiceInventory(db, item.items || [], [], item.id, item.projectId, version);
        db.invoices.splice(beforeIndex, 1);
        await _lsSave();
        return { ok: true, changedParts };
      } catch (e) {
        db.parts = partsSnapshot;
        if (!db.invoices.find(x => x.id === item.id)) db.invoices.splice(Math.max(0, beforeIndex), 0, item);
        throw e;
      }
    }
  }

  /* measurements — normalise Persian/Arabic numerals and compute status */
  if (parts[0] === 'measurements') {
    if (!parts[1] && method === 'GET') return { items: _apiOwnedList(db, 'measurements', query).sort((a, c) => (c.ts || c.createdAt || 0) - (a.ts || a.createdAt || 0)) };
    if (!parts[1] && method === 'POST') {
      const ownerContext = _apiCreateContext(db, 'measurements', b);
      const typeId = String(b.typeId || '');
      const field = (typeof MEASURE_FIELDS_BY_ID !== 'undefined') ? MEASURE_FIELDS_BY_ID[typeId] : null;
      let value = b.value;
      if (field && !field.state && !field.text) {
        const n = parseNum(b.value); if (n == null) throw _lsErr('invalid_measurement'); value = n;
      }
      const expectedMin = parseNum(b.expectedMin != null ? b.expectedMin : b.expectedRange && b.expectedRange.min);
      const expectedMax = parseNum(b.expectedMax != null ? b.expectedMax : b.expectedRange && b.expectedRange.max);
      const item = {
        id: _lsUid(), typeId, kind: b.kind === 'state' ? 'state' : (field && field.text ? 'text' : 'numeric'),
        value, unit: field ? String(field.unit || '') : String(b.unit || '').slice(0, 30),
        point: String(b.point || b.measurementPoint || '').slice(0, 120), measurementPoint: String(b.measurementPoint || b.point || '').slice(0, 120),
        location: String(b.location || '').slice(0, 120), mode: String(b.mode || '').slice(0, 120),
        component: String(b.component || b.equipment || '').slice(0, 120), equipment: String(b.equipment || b.component || '').slice(0, 120),
        manufacturer: String(b.manufacturer || '').slice(0, 120), model: String(b.model || '').slice(0, 120),
        configuration: String(b.configuration || '').slice(0, 300), testMethod: String(b.testMethod || '').slice(0, 300),
        testVoltage: parseNum(b.testVoltage), expectedMin, expectedMax,
        expectedRange: { min: expectedMin, max: expectedMax, unit: field ? field.unit : String((b.expectedRange && b.expectedRange.unit) || '') },
        reference: String(b.reference || '').slice(0, 300), thresholdClass: (field && field.thresholdClass) || THRESHOLD_CLASS.UNKNOWN,
        context: b.context && typeof b.context === 'object' ? Object.assign({}, b.context) : {},
        condition: String(b.condition || '').slice(0, 200), observation: String(b.observation || b.technicianNote || '').slice(0, 500),
        note: String(b.note || '').slice(0, 500), technicianNote: String(b.technicianNote || b.observation || '').slice(0, 500),
        refType: ['tech', 'standard', 'manual'].includes(b.refType) ? b.refType : 'tech',
        projectId: ownerContext.projectId, elevatorId: ownerContext.elevatorId,
        serviceId: b.serviceId ? String(b.serviceId) : '',
        /* Preserve a supplied id long enough to validate it below. Silently
           coercing a nonexistent attachment to '' would hide a broken link. */
        photoId: b.photoId ? String(b.photoId) : '',
        diagSessionId: b.diagSessionId ? String(b.diagSessionId) : '',
        technician: String(b.technician || (me && me.name) || ''),
        ts: +b.ts || +b.timestamp || Date.now(), timestamp: +b.timestamp || +b.ts || Date.now(),
        status: 'unknown', reason: null, nextStep: null, createdAt: Date.now(), updatedAt: Date.now()
      };
      if (item.serviceId) _apiOwnedLink(db, 'services', item.serviceId, ownerContext);
      if (item.diagSessionId) _apiOwnedLink(db, 'diagSessions', item.diagSessionId, ownerContext);
      if (item.photoId) {
        const photo = db.photos.find(x => x && x.id === item.photoId);
        if (!photo) throw _apiContextError('RELATED_RECORD_NOT_FOUND', 'Related photo does not exist', { collection: 'photos', id: item.photoId });
        if (String(photo.projectId || '') !== ownerContext.projectId) throw _apiContextError('RELATED_RECORD_CONTEXT_MISMATCH', 'Photo belongs to another project', { id: item.photoId });
      }
      try { const result = evalMeasurement(item); item.status = result.status || 'unknown'; item.reason = result.reason || null; item.nextStep = result.next || null; } catch (e) {}
      db.measurements.push(item); await _lsSave();
      return { item };
    }
    if (parts[1]) {
      const item = db.measurements.find(x => x.id === parts[1]);
      if (!item) throw _lsErr('not_found', 404);
      if (method === 'GET') { _apiAuthorizeRecord(db, item, query, true); return { item }; }
      if (method === 'PUT') {
        const contexts = _apiMutationContexts(db, 'measurements', item, b, query);
        /* Stage the patch so a bad service/diagnostic/photo link cannot mutate
           the live aggregate before validation throws. */
        const next = JSON.parse(JSON.stringify(item));
        if (b.typeId !== undefined) next.typeId = String(b.typeId);
        const field = (typeof MEASURE_FIELDS_BY_ID !== 'undefined') ? MEASURE_FIELDS_BY_ID[next.typeId] : null;
        if (b.value !== undefined) {
          if (field && !field.state && !field.text) { const n = parseNum(b.value); next.value = n == null ? next.value : n; }
          else next.value = b.value;
        }
        ['point', 'measurementPoint', 'location', 'mode', 'component', 'equipment', 'manufacturer', 'model', 'configuration', 'testMethod', 'reference', 'condition', 'observation', 'note', 'technicianNote', 'refType'].forEach(k => { if (b[k] !== undefined) next[k] = String(b[k]).slice(0, k === 'note' || k === 'observation' || k === 'technicianNote' ? 500 : 300); });
        next.unit = field ? String(field.unit || '') : String(b.unit || next.unit || '').slice(0, 30);
        ['testVoltage', 'expectedMin', 'expectedMax'].forEach(k => { if (b[k] !== undefined) next[k] = parseNum(b[k]); });
        if (b.expectedRange && typeof b.expectedRange === 'object') next.expectedRange = { min: parseNum(b.expectedRange.min), max: parseNum(b.expectedRange.max), unit: String(b.expectedRange.unit || (field && field.unit) || '') };
        else next.expectedRange = { min: next.expectedMin, max: next.expectedMax, unit: (field && field.unit) || '' };
        next.thresholdClass = (field && field.thresholdClass) || THRESHOLD_CLASS.UNKNOWN;
        if (b.context && typeof b.context === 'object') next.context = Object.assign({}, b.context);
        if (b.serviceId !== undefined) next.serviceId = b.serviceId ? String(b.serviceId) : '';
        if (b.photoId !== undefined) next.photoId = b.photoId ? String(b.photoId) : '';
        if (b.diagSessionId !== undefined) next.diagSessionId = b.diagSessionId ? String(b.diagSessionId) : '';
        if (b.ts !== undefined || b.timestamp !== undefined) { next.ts = +(b.ts || b.timestamp) || next.ts; next.timestamp = next.ts; }
        _apiApplyContext(next, contexts.target);
        if (next.serviceId) _apiOwnedLink(db, 'services', next.serviceId, contexts.target);
        if (next.diagSessionId) _apiOwnedLink(db, 'diagSessions', next.diagSessionId, contexts.target);
        if (next.photoId) {
          const photo = db.photos.find(x => x && x.id === next.photoId);
          if (!photo) throw _apiContextError('RELATED_RECORD_NOT_FOUND', 'Related photo does not exist', { collection: 'photos', id: next.photoId });
          if (String(photo.projectId || '') !== contexts.target.projectId) throw _apiContextError('RELATED_RECORD_CONTEXT_MISMATCH', 'Photo belongs to another project', { id: next.photoId });
        }
        try { const result = evalMeasurement(next); next.status = result.status || 'unknown'; next.reason = result.reason || null; next.nextStep = result.next || null; } catch (e) {}
        next.updatedAt = Date.now();
        Object.keys(item).forEach(k => delete item[k]); Object.assign(item, next);
        await _lsSave();
        return { item };
      }
      if (method === 'DELETE') {
        _apiAuthorizeRecord(db, item, query, true);
        db.measurements = db.measurements.filter(x => x.id !== item.id); await _lsSave(); return { ok: true };
      }
    }
  }

  /* Remaining elevator-owned collections share the canonical CRUD boundary. */
  if (parts[0] && ['diagSessions', 'issues', 'safetyLogs'].includes(parts[0])) {
    const collection = parts[0];
    const coll = db[collection];
    const allowStandalone = true; // detached historical rows remain addressable
    if (!parts[1] && method === 'GET') return { items: _apiOwnedList(db, collection, query).sort((a, c) => (c.createdAt || 0) - (a.createdAt || 0)) };
    if (!parts[1] && method === 'POST') {
      const context = _apiCreateContext(db, collection, b);
      const item = Object.assign({}, b, { id: _lsUid(), createdAt: Date.now(), updatedAt: Date.now() });
      delete item.targetProjectId; delete item.targetElevatorId;
      _apiApplyContext(item, context);
      coll.push(item); await _lsSave();
      return { item };
    }
    if (parts[1]) {
      const item = coll.find(x => x.id === parts[1]);
      if (!item) throw _lsErr('not_found', 404);
      if (method === 'GET') { _apiAuthorizeRecord(db, item, query, allowStandalone); return { item }; }
      if (method === 'PUT') {
        const contexts = _apiMutationContexts(db, collection, item, b, query);
        const next = _apiSafeOwnedMerge(item, b, contexts.target);
        Object.keys(item).forEach(k => delete item[k]); Object.assign(item, next);
        await _lsSave(); return { item };
      }
      if (method === 'DELETE') {
        _apiAuthorizeRecord(db, item, query, allowStandalone);
        db[collection] = coll.filter(x => x.id !== item.id); await _lsSave(); return { ok: true };
      }
    }
  }

  /* project-owned generic collections; they never receive elevatorId. */
  const GENERIC = ['calcSaves', 'tools', 'photos', 'contracts'];
  if (parts[0] && GENERIC.includes(parts[0])) {
    const coll = db[parts[0]];
    if (!parts[1] && method === 'GET') {
      const projectId = _apiHasContext(query) ? _apiProjectOnlyId(db, query) : '';
      const rows = projectId ? coll.filter(x => x && x.projectId === projectId) : coll;
      return { items: [...rows].sort((a, c) => (c.createdAt || 0) - (a.createdAt || 0)) };
    }
    if (!parts[1] && method === 'POST') {
      if (parts[0] === 'photos' && String(b.data || '').length > 2500000) throw _lsErr('too_large', 413);
      const item = Object.assign({}, b, { id: _lsUid(), createdAt: Date.now(), updatedAt: Date.now() });
      if (parts[0] === 'contracts') { item.amount = Math.max(0, Math.round(+item.amount || 0)); item.months = Math.max(1, Math.min(120, Math.round(+item.months || 12))); }
      item.projectId = _apiProjectOnlyId(db, b);
      delete item.elevatorId;
      if (parts[0] === 'photos' && typeof item.data === 'string' && item.data) {
        /* offload the payload to IndexedDB; keep inline on any failure */
        try {
          await IDB_PHOTOS.put(item.id, item.data);
          item.inIdb = true; item.data = '';
        } catch (e) { item.inIdb = false; }
      }
      coll.push(item); await _lsSave();
      return { item };
    }
    if (parts[1]) {
      const item = coll.find(x => x.id === parts[1]);
      if (!item) throw _lsErr('not_found', 404);
      const requestedProjectId = _apiHasContext(query) ? _apiProjectOnlyId(db, query) : null;
      if (requestedProjectId !== null && String(item.projectId || '') !== requestedProjectId) {
        throw _apiContextError('RECORD_CONTEXT_MISMATCH', 'Record does not belong to the requested project', { recordId: item.id });
      }
      if (method === 'GET') return { item };
      if (method === 'PUT') {
        if (parts[0] === 'contracts') _ctRemapPaid(item, b);
        const targetProjectId = _apiHasContext(b) ? _apiProjectOnlyId(db, b) : String(item.projectId || '');
        Object.keys(b).forEach(k => { if (!['id', 'createdAt', 'projectId', 'elevatorId'].includes(k)) item[k] = b[k]; });
        if (parts[0] === 'contracts' && b.amount !== undefined) item.amount = Math.max(0, Math.round(+b.amount || 0));
        item.projectId = targetProjectId; delete item.elevatorId;
        item.updatedAt = Date.now(); await _lsSave();
        return { item };
      }
      if (method === 'DELETE') {
        if (parts[0] === 'photos') {
          if (item.inIdb && IDB_PHOTOS.available()) { try { await IDB_PHOTOS.del(item.id); } catch (e) {} }
          (db.measurements || []).forEach(x => { if (x.photoId === item.id) x.photoId = ''; });
        }
        db[parts[0]] = coll.filter(x => x.id !== item.id); await _lsSave(); return { ok: true };
      }
    }
  }

  /* parts consumption */
  if (path === '/parts-consume' && method === 'POST') {
    const part = db.parts.find(x => x.id === b.partId);
    if (!part) throw _lsErr('not_found', 404);
    const historyProjectId = _apiValue(b, 'elevatorId') ? _apiProjectOnlyId(db, b) : resolveProjectRef(db, b.projectId);
    const linkedServiceId = b.serviceId ? String(b.serviceId) : '';
    if (linkedServiceId) {
      const linkedService = (db.services || []).find(service => service && service.id === linkedServiceId);
      if (!linkedService) throw _apiContextError('RELATED_RECORD_NOT_FOUND', 'Related service does not exist', { collection: 'services', id: linkedServiceId });
      const serviceContext = _apiStoredContext(db, linkedService, true);
      if (serviceContext.projectId !== historyProjectId) {
        throw _apiContextError('RELATED_RECORD_CONTEXT_MISMATCH', 'Part history and service must belong to the same project', {
          collection: 'services', id: linkedServiceId, projectId: serviceContext.projectId, elevatorId: serviceContext.elevatorId
        });
      }
    }
    const qty = Math.max(1, +b.qty || 1);
    const prevQ = Math.max(0, +part.qty || 0);
    /* stock never goes negative; when the request exceeds what is on the shelf the
       shortage is recorded and surfaced (shortQty) instead of being silently swallowed */
    const shortQty = Math.max(0, qty - prevQ);
    part.qty = Math.max(0, prevQ - qty);
    part.updatedAt = Date.now();
    if (!Array.isArray(part.history)) part.history = [];
    part.history.unshift({ id: _lsUid(), qty: -qty, shortQty: shortQty || undefined, date: Date.now(), projectId: historyProjectId, serviceId: linkedServiceId, note: String(b.note || ''), prevQty: prevQ, newQty: part.qty });
    if (part.history.length > 100) part.history.length = 100;
    await _lsSave();
    return { part, shortQty: shortQty || 0, stock: part.qty };
  }

  /* reminders */
  if (path === '/reminders' && method === 'GET') return { reminders: [...db.reminders].sort((a, c) => a.due - c.due) };
  if (path === '/reminders' && method === 'POST') {
    if (!b.title || !String(b.title).trim()) throw _lsErr('name_required');
    const r = {
      id: _lsUid(), title: String(b.title).trim(), due: +b.due || (Date.now() + 7 * 86400000),
      kind: b.kind === 'periodic' || b.kind === 'followup' ? b.kind : 'custom', projectId: String(b.projectId || ''),
      done: !!b.done, doneTs: b.done ? Date.now() : 0, createdAt: Date.now(), updatedAt: Date.now()
    };
    db.reminders.push(r); await _lsSave();
    return { reminder: r };
  }
  if (parts[0] === 'reminders' && parts[1]) {
    const r = db.reminders.find(x => x.id === parts[1]);
    if (!r) throw _lsErr('not_found', 404);
    if (method === 'PUT') {
      if (b.title !== undefined) r.title = String(b.title).trim();
      if (b.due !== undefined) r.due = +b.due || r.due;
      if (b.kind !== undefined) r.kind = b.kind === 'periodic' || b.kind === 'followup' ? b.kind : 'custom';
      if (b.projectId !== undefined) r.projectId = String(b.projectId || '');
      if (b.done !== undefined) { r.done = !!b.done; r.doneTs = r.done ? Date.now() : 0; }
      r.updatedAt = Date.now(); await _lsSave();
      return { reminder: r };
    }
    if (method === 'DELETE') { db.reminders = db.reminders.filter(x => x.id !== r.id); await _lsSave(); return { ok: true }; }
  }

  /* backup / restore */
  if (path === '/backup' && method === 'GET') {
    /* The export is scoped to the caller, exactly like every list read.
       Why: on a shared workshop tablet two technicians have separate accounts;
       the UI hides the other account's buildings and service history, but the
       backup used to serialize every row in the device database — so exporting
       was a way to obtain exactly what the UI refuses to show. Rows without
       `_owner` follow the same rule as _recVisible, so a device that predates
       the ownership feature loses nothing.

       Filtering can orphan a link (a row of mine pointing at a building of
       someone else's). Instead of pulling the other account's rows in, the file
       is repaired against the SAME audit that restore uses: whatever the audit
       rejects is detached with the app's own convention (stamp + blank, exactly
       like repairProjectRefs on delete) in a shallow copy, so live rows are
       never touched and photo payloads are never duplicated. A backup must
       always restore; that invariant is what the whole flow is built on. */
    const keep = list => (Array.isArray(list) ? list.filter(r => _recVisible(db, me, r)) : []);
    const scoped = {
      projects: keep(db.projects), archivedProjects: keep(db.archivedProjects),
      services: keep(db.services), notes: keep(db.notes), checklists: keep(db.checklists),
      parts: keep(db.parts), diagSessions: keep(db.diagSessions), calcSaves: keep(db.calcSaves),
      issues: keep(db.issues), tools: keep(db.tools), photos: keep(db.photos),
      invoices: keep(db.invoices), contracts: keep(db.contracts), reminders: keep(db.reminders),
      measurements: keep(db.measurements), safetyLogs: keep(db.safetyLogs)
    };
    /* photo bytes live in a separate store; hydrate only the exported rows */
    try {
      if (IDB_PHOTOS.available() && scoped.photos.some(p => p && p.inIdb && !p.data)) {
        scoped.photos = await Promise.all(scoped.photos.map(async p => {
          if (!p || !p.inIdb || p.data) return p;
          try { const d = await IDB_PHOTOS.get(p.id); return Object.assign({}, p, { data: d || '' }); }
          catch (e) { return p; }
        }));
      }
    } catch (e) { /* keep inline metadata; the audit reports missing payloads */ }

    /* --- detach whatever the restore audit would refuse (2 passes max) --- */
    const detachForErrors = (errors) => {
      const rowsOf = coll => (Array.isArray(scoped[coll]) ? scoped[coll] : []);
      const replace = (coll, id, patch) => {
        scoped[coll] = rowsOf(coll).map(row => (row && row.id === id) ? Object.assign({}, row, patch(row)) : row);
      };
      const blankProject = row => { const patch = { projectId: '', elevatorId: '' }; if (!row.projectInfo) patch.projectInfo = 'projectId:' + row.projectId; if (!row.elevatorInfo && row.elevatorId) patch.elevatorInfo = 'elevatorId:' + row.elevatorId; return patch; };
      errors.forEach(err => {
        const parts = String(err).split(':');
        const coll = parts[0], kind = parts[1], id = parts[2];
        if (!coll || !rowsOf(coll).length) return;
        if (kind === 'project-relation') replace(coll, id, blankProject);
        else if (kind === 'service-relation') replace(coll, id, () => ({ serviceId: '' }));
        else if (kind === 'diagnostic-relation') replace(coll, id, () => ({ diagSessionId: '' }));
        else if (kind === 'photo-relation') replace(coll, id, () => ({ photoId: '' }));
        else if (kind === 'service-project-mismatch' || kind === 'service-context-mismatch') replace(coll, id, () => ({ serviceId: '' }));
        else if (kind === 'diagnostic-context-mismatch') replace(coll, id, () => ({ diagSessionId: '' }));
        else if (kind === 'photo-project-mismatch') replace(coll, id, () => ({ photoId: '' }));
        else if (kind === 'part-relation') {
          scoped.invoices = rowsOf('invoices').map(inv => {
            if (!inv || inv.id !== id || !Array.isArray(inv.items)) return inv;
            return Object.assign({}, inv, { items: inv.items.map(it => it && it.partId ? Object.assign({}, it, { partId: '' }) : it) });
          });
        }
      });
    };
    const safeSettings = {};
    const _mineSet = _userSettings(db, me, true);
    _USER_SETTING_FIELDS.forEach(k => { if (_mineSet[k] !== undefined) safeSettings[k] = _mineSet[k]; });
    if (db.settings && db.settings.invoiceSeq !== undefined) safeSettings.invoiceSeq = db.settings.invoiceSeq;
    const build = () => enrichBackupMetadata({
      app: 'zlift',
      version: BACKUP_FORMAT_VERSION,
      formatVersion: BACKUP_FORMAT_VERSION,
      appVersion: APP_VERSION,
      dbSchemaVersion: DB_SCHEMA_VERSION,
      storage: { primary: STRUCTURED_DB.status().mode, structuredMigrationVersion: STRUCTURED_DB.migrationVersion, photoStore: IDB_PHOTOS.available() ? 'indexedDB' : 'inline-fallback' },
      exportedAt: Date.now(),
      language: (typeof LANG !== 'undefined' ? LANG : 'fa'),
      relationships: { projectElevatorModel: 'projectId+elevatorId', projectKey: 'projectId', elevatorKey: 'elevatorId', elevatorRestorePolicy: 'derive-from-explicit-child-pairs-or-exact-legacy-project', serviceHistoryPolicy: 'detach-and-stamp-on-project-delete' },
      projects: scoped.projects, archivedProjects: scoped.archivedProjects,
      services: scoped.services, notes: scoped.notes, checklists: scoped.checklists, parts: scoped.parts,
      settings: safeSettings, diagSessions: scoped.diagSessions, calcSaves: scoped.calcSaves,
      issues: scoped.issues, tools: scoped.tools, photos: scoped.photos, invoices: scoped.invoices,
      contracts: scoped.contracts, reminders: scoped.reminders, measurements: scoped.measurements,
      safetyLogs: scoped.safetyLogs
    });
    let out = build();
    for (let pass = 0; pass < 2; pass++) {
      const audit = auditBackupData(out, { requireTimestamps: false });
      if (audit.ok) break;
      detachForErrors(audit.errors);
      out = build();
    }
    return { backup: out };
  }
  if (path === '/backup' && method === 'PUT') {
    const bk = b.backup || b;
    const valid = validateBackup(bk);
    if (!valid.ok) throw _lsErr('bad_backup:' + valid.why);

    /* Stage a complete candidate without mutating live data. Authentication and
       active sessions remain device-local; application collections come from
       the validated backup. */
    const candidate = JSON.parse(JSON.stringify(db));
    candidate.projects = JSON.parse(JSON.stringify(bk.projects));
    candidate.archivedProjects = Array.isArray(bk.archivedProjects) ? JSON.parse(JSON.stringify(bk.archivedProjects)) : [];
    candidate.services = Array.isArray(bk.services) ? JSON.parse(JSON.stringify(bk.services)) : [];
    candidate.notes = Array.isArray(bk.notes) ? JSON.parse(JSON.stringify(bk.notes)) : [];
    candidate.checklists = Array.isArray(bk.checklists) ? JSON.parse(JSON.stringify(bk.checklists)) : [];
    candidate.parts = Array.isArray(bk.parts) ? JSON.parse(JSON.stringify(bk.parts)) : [];
    if (bk.settings && typeof bk.settings === 'object') {
      /* the exported profile belongs to whoever restores it (per-user
         settings); device-level leftovers (sequences) stay on db.settings */
      const srcSet = JSON.parse(JSON.stringify(bk.settings));
      const restoredMine = {};
      _USER_SETTING_FIELDS.forEach(f => { if (srcSet[f] !== undefined) restoredMine[f] = srcSet[f]; delete srcSet[f]; });
      const mineNow = _userSettings(db, me, false);
      if (mineNow.autoBackup !== undefined && restoredMine.autoBackup === undefined) restoredMine.autoBackup = mineNow.autoBackup;
      delete srcSet.byUser;
      candidate.settings = Object.assign({}, candidate.settings, srcSet);
      candidate.settings.byUser = Object.assign({}, (candidate.settings && candidate.settings.byUser) || {}, { [me.id]: restoredMine });
      _USER_SETTING_FIELDS.forEach(f => { delete candidate.settings[f]; });
    }
    ['diagSessions', 'calcSaves', 'issues', 'tools', 'photos', 'invoices', 'contracts', 'reminders', 'measurements', 'safetyLogs'].forEach(k => {
      candidate[k] = Array.isArray(bk[k]) ? JSON.parse(JSON.stringify(bk[k])) : [];
    });
    candidate.schemaVersion = DB_SCHEMA_VERSION;

    /* Backup v8 does not carry elevator rows. They are rebuilt below from exact
       child pairs (or the deterministic legacy project-id pair), never copied
       from stale live state and never selected by array order. */
    candidate.elevators = [];

    /* Phase 2A restore normalization (same policies as live operation, applied
       BEFORE the verified atomic commit): fold legacy archivedProjects entries
       into projects (archived:true) and detach dangling calcSaves/safetyLogs
       refs that older builds could export. Without this, a perfectly usable
       legacy backup would be rejected by strict relationship verification. */
    if (typeof STRUCTURED_DB !== 'undefined') {
      STRUCTURED_DB.foldArchivedProjects(candidate);
      STRUCTURED_DB.repairProjectRefs(candidate);
    }
    _apiNormalizeRestoreOwnership(candidate);

    /* Restoring a backup on this device makes the restored workspace the
       restoring user's own (per-user workspaces must not hide it from them). */
    ['projects', 'services', 'notes', 'checklists', 'parts', 'diagSessions', 'calcSaves', 'issues', 'tools', 'photos', 'invoices', 'contracts', 'reminders', 'measurements', 'safetyLogs']
      .forEach(k => (candidate[k] || []).forEach(r => { if (r) r._owner = me.id; }));
    (candidate.elevators || []).forEach(e => { if (e) e._owner = me.id; });
    if (!candidate._ownerSince) candidate._ownerSince = db._ownerSince || Date.now();

    /* Keep restored photo bytes inline in the staged aggregate until the atomic
       structured commit is verified. Writing same-id blobs before that commit
       could corrupt live photos if the structured transaction then failed. */
    candidate.photos.forEach(p => { if (p && p.data) p.inIdb = false; });

    // Atomic structured write, then full content/count/relationship verification.
    await _lsSave(candidate);
    const verifiedCandidate = STRUCTURED_DB.status().mode === 'indexedDB'
      ? await STRUCTURED_DB.verifyAggregate(candidate)
      : candidate;
    _lsDB = verifiedCandidate;

    /* Offload large restored photos only after activation. The migration keeps
       inline bytes unless every copy verifies, so a photo-store failure is a
       safe inline fallback rather than a partial restore. */
    const photosOffloaded = await _migratePhotosToIdb();
    return { ok: true, verified: true, photosOffloaded: !!photosOffloaded, counts: valid.counts || {} };
  }
  if (path === '/backup/merge' && method === 'POST') {
    /* Merge (not replace) a backup file into the live workspace — the
       two-device workflow (technician phone + workshop tablet) without a
       server. Rules, all reported back to the UI:
       - unknown id          -> added (re-owned by the importing user)
       - known id, newer     -> replaces the local copy (updated)
       - known id, older     -> local copy kept (skipped)
       - same timestamp but different content -> local kept, listed as conflict
       - elevator-owned row whose building exists neither locally nor in the
         file -> not imported (orphaned), never silently re-homed
       - an imported invoice whose number another invoice already carries
         gets a "-B" suffix so the unique-number invariant survives
       Settings and user accounts are never merged. The merged candidate goes
       through the exact restore pipeline (fold/repair/normalize/verify), so
       a structurally impossible merge aborts before anything is written. */
    const bk = b.backup || b;
    const valid = validateBackup(bk);
    if (!valid.ok) throw _lsErr('bad_backup:' + valid.why);
    const MERGE_COLLS = ['projects', 'archivedProjects', 'services', 'notes', 'checklists', 'parts', 'diagSessions', 'calcSaves', 'issues', 'tools', 'photos', 'invoices', 'contracts', 'reminders', 'measurements', 'safetyLogs'];
    const ELEV_OWNED = ['services', 'measurements', 'diagSessions', 'checklists', 'issues', 'safetyLogs'];
    const report = { added: {}, updated: {}, skipped: {}, conflicts: [], orphaned: [], renumbered: [], historyMerged: [] };
    const candidate = JSON.parse(JSON.stringify(db));
    const rowTs = r => +((r && (r.updatedAt || r.createdAt || r.date || r.ts)) || 0);
    const stableOf = r => {
      const c = Object.assign({}, r); delete c._owner;
      return (typeof stableBackupString === 'function') ? stableBackupString(c) : JSON.stringify(c);
    };
    const knownProjectIds = new Set(
      [...(candidate.projects || []), ...(candidate.archivedProjects || []), ...(bk.projects || []), ...(bk.archivedProjects || [])]
        .filter(Boolean).map(p => p.id));
    const touched = new Set(); // "coll:id" of imported/updated rows -> re-owned by me
    const localArchivedIds = new Set((candidate.archivedProjects || []).filter(Boolean).map(p => p.id));
    MERGE_COLLS.forEach(coll => {
      report.added[coll] = 0; report.updated[coll] = 0; report.skipped[coll] = 0;
      if (!Array.isArray(candidate[coll])) candidate[coll] = [];
      const idx = new Map(candidate[coll].filter(Boolean).map(r => [r.id, r]));
      (Array.isArray(bk[coll]) ? bk[coll] : []).forEach(raw => {
        if (!raw || !raw.id) { report.skipped[coll]++; return; }
        const row = JSON.parse(JSON.stringify(raw));
        if (coll === 'projects' && localArchivedIds.has(row.id)) {
          /* the file has this building active while this device archived it:
             un-archive it here and let the normal merge decide the copy */
          candidate.archivedProjects = candidate.archivedProjects.filter(p => p && p.id !== row.id);
          localArchivedIds.delete(row.id);
          report.conflicts.push({ collection: coll, id: row.id, why: 'archived-here-active-in-file' });
        }
        if (coll === 'archivedProjects' && (candidate.projects || []).some(p => p && p.id === row.id)) {
          report.conflicts.push({ collection: coll, id: row.id, why: 'active-here-archived-in-file' });
          report.skipped[coll]++;
          return;
        }
        if (ELEV_OWNED.includes(coll) && row.projectId && !knownProjectIds.has(row.projectId)) {
          report.orphaned.push({ collection: coll, id: row.id, projectId: row.projectId });
          return;
        }
        const cur = idx.get(row.id);
        if (!cur) {
          candidate[coll].push(row); idx.set(row.id, row);
          touched.add(coll + ':' + row.id); report.added[coll]++;
          return;
        }
        const ti = rowTs(row), tc = rowTs(cur);
        if (ti === tc && stableOf(cur) !== stableOf(row)) {
          report.conflicts.push({ collection: coll, id: row.id, why: 'same-timestamp' });
          report.skipped[coll]++;
          return;
        }
        /* Checklists are the one collection whose OLD versions are still worth
           something: the other phone may hold runs this one never saw (two
           technicians, one lift, same month). Last-write-wins on the whole row
           would delete those, so the run history is unioned by run number while
           the newer row still owns the live answers. */
        if (coll === 'checklists') {
          const newer = ti > tc ? row : cur;
          const older = newer === row ? cur : row;
          const union = mergeChecklistHistory(newer, older);
          const grew = union.length > checklistHistoryOf(newer).length;
          if (grew) {
            const combined = Object.assign({}, newer, { history: union });
            combined.runNumber = Math.max(checklistRunNumber(newer), checklistRunNumber(older), union.reduce((m, e) => Math.max(m, +e.runNumber || 0), 0));
            candidate[coll][candidate[coll].indexOf(cur)] = combined; idx.set(row.id, combined);
            touched.add(coll + ':' + row.id);
            report.updated[coll]++;
            report.historyMerged.push({ id: row.id, runs: union.length, templateId: combined.templateId || '' });
            return;
          }
        }
        if (ti > tc) {
          candidate[coll][candidate[coll].indexOf(cur)] = row; idx.set(row.id, row);
          touched.add(coll + ':' + row.id); report.updated[coll]++;
        } else report.skipped[coll]++;
      });
    });
    /* imported/updated rows belong to the importing user, like a restore */
    MERGE_COLLS.forEach(coll => (candidate[coll] || []).forEach(r => {
      if (r && touched.has(coll + ':' + r.id)) r._owner = me.id;
    }));
    /* invoice numbers are unique device-wide: a merged invoice that carries
       a number already used by a DIFFERENT invoice keeps its data but gets
       a visible suffix (its printed copy stays traceable in the report) */
    {
      const usedNums = new Map();
      (candidate.invoices || []).filter(Boolean).forEach(inv => {
        const num = String(inv.number == null ? '' : inv.number).trim();
        if (num && !usedNums.has(num)) usedNums.set(num, inv.id);
      });
      (candidate.invoices || []).filter(Boolean).forEach(inv => {
        const num = String(inv.number == null ? '' : inv.number).trim();
        if (!num || usedNums.get(num) === inv.id || !touched.has('invoices:' + inv.id)) return;
        let cand = num + '-B', n = 2;
        while (usedNums.has(cand)) { cand = num + '-B' + n; n++; }
        usedNums.set(cand, inv.id);
        report.renumbered.push({ id: inv.id, from: num, to: cand });
        inv.number = cand;
      });
    }
    /* document sequences must never reissue a merged-in number */
    {
      let maxInv = 0, maxSr = 0;
      (candidate.invoices || []).forEach(i => { const n = parseInt(String(i && i.number || ''), 10); if (n > maxInv) maxInv = n; });
      (candidate.services || []).forEach(sv => { const m = /^SR-(\d+)$/.exec(String(sv && sv.reportNo || '')); if (m && +m[1] > maxSr) maxSr = +m[1]; });
      if (!candidate.settings || typeof candidate.settings !== 'object') candidate.settings = {};
      candidate.settings.invoiceSeq = Math.max(+candidate.settings.invoiceSeq || 0, +(bk.settings && bk.settings.invoiceSeq) || 0, maxInv);
      candidate.settings.reportSeq = Math.max(+candidate.settings.reportSeq || 0, maxSr);
    }
    const oldElevatorOwners = new Map((db.elevators || []).filter(Boolean).map(e => [e.id, e._owner]));
    candidate.elevators = [];
    if (typeof STRUCTURED_DB !== 'undefined') {
      STRUCTURED_DB.foldArchivedProjects(candidate);
      STRUCTURED_DB.repairProjectRefs(candidate);
    }
    _apiNormalizeRestoreOwnership(candidate); // rebuilds elevators; throws pre-save on impossible structure
    /* an elevator belongs to whoever owns its building (never blindly to the
       importer — other accounts on this device keep their shafts) */
    (candidate.elevators || []).forEach(e => {
      const pr = (candidate.projects || []).find(p => p && p.id === e.projectId);
      e._owner = (pr && pr._owner) || oldElevatorOwners.get(e.id) || me.id;
    });
    if (!candidate._ownerSince) candidate._ownerSince = db._ownerSince || Date.now();
    candidate.photos.forEach(p => { if (p && p.data) p.inIdb = false; });
    await _lsSave(candidate);
    const verifiedCandidate = STRUCTURED_DB.status().mode === 'indexedDB'
      ? await STRUCTURED_DB.verifyAggregate(candidate)
      : candidate;
    _lsDB = verifiedCandidate;
    await _migratePhotosToIdb();
    return { ok: true, verified: true, report };
  }

  /* settings — per-user profile (company/tax/preferences); see _userSettings */
  if (path === '/settings' && method === 'GET') return { settings: _settingsView(db, me) };
  if (path === '/settings' && method === 'PUT') {
    const mine = _userSettings(db, me, true);
    ['company', 'phone', 'address', 'defaultTech'].forEach(f => { if (b[f] !== undefined) mine[f] = String(b[f]); });
    if (b.taxRate !== undefined) mine.taxRate = Math.max(0, Math.min(100, Math.round(+b.taxRate || 0)));
    if (b.autoBackup !== undefined) mine.autoBackup = b.autoBackup !== false;
    if (b.notify !== undefined) mine.notify = !!b.notify;
    await _lsSave();
    return { settings: _settingsView(db, me) };
  }

  throw _lsErr('not_found', 404);
}

/* ================= PER-USER WORKSPACES (v29.3) =================
   Every business record carries `_owner` = the user id that created it.
   List reads only ever return the caller's own records; a second account
   registered on the same device starts empty and cannot see, edit or
   delete the first account's data. Records without `_owner` predate this
   feature: they stay visible to accounts that already existed when it was
   introduced (`db._ownerSince`) so no installed device loses its data.
   Company/tax settings are per-user since v29.4 (db.settings.byUser);
   only document sequences stay device-level. */
var _OWNER_COLLECTIONS = ['projects', 'services', 'notes', 'checklists', 'parts', 'invoices', 'contracts', 'reminders', 'measurements', 'diagSessions', 'issues', 'safetyLogs', 'calcSaves', 'tools', 'photos'];
function _apiMe(db) {
  const sess = state.token && db.sessions && db.sessions[state.token];
  return sess ? (db.users || []).find(u => u.id === sess.userId) || null : null;
}
function _recVisible(db, me, rec) {
  if (!me || !rec || typeof rec !== 'object') return true;
  if (rec._owner) return rec._owner === me.id;
  return (+me.createdAt || 0) <= (+db._ownerSince || Infinity); // legacy account + legacy row
}
async function _apiLocal(path, opts = {}) {
  const method = (opts.method || 'GET').toUpperCase();
  const cleanPath = String(path || '').split('?')[0];
  const segs = cleanPath.split('/').filter(Boolean);
  if (cleanPath.startsWith('/auth/')) return _apiLocalCore(path, opts);

  /* pre-check: never let one account touch another account's record by id */
  if (segs[1] && _OWNER_COLLECTIONS.includes(segs[0])) {
    await STRUCTURED_DB.ready();
    const db = _lsLoad(); const me = _apiMe(db);
    if (me) {
      const rec = (db[segs[0]] || []).find(r => r && r.id === segs[1]);
      if (rec && !_recVisible(db, me, rec)) throw _lsErr('not_found', 404);
    }
  }
  if (cleanPath === '/parts-consume' && opts.body && opts.body.partId) {
    await STRUCTURED_DB.ready();
    const db = _lsLoad(); const me = _apiMe(db);
    if (me) {
      const part = (db.parts || []).find(r => r && r.id === opts.body.partId);
      if (part && !_recVisible(db, me, part)) throw _lsErr('not_found', 404);
    }
  }
  /* Write-side context guard (audit B3). Reads already refuse to show another
     account's building, but a POST/PUT body was free to attach a record to any
     projectId: the row then belonged to the caller while pointing at a building
     it could not see. That produced dead context rows and, before 29.7.4, an
     export that had to be repaired on the way out. The rule now matches the read
     rule: a context you cannot see is a context you cannot write into. */
  if ((method === 'POST' || method === 'PUT') && opts.body && typeof opts.body === 'object' && !Array.isArray(opts.body)) {
    const pid = typeof opts.body.projectId === 'string' ? opts.body.projectId.trim() : '';
    const eid = typeof opts.body.elevatorId === 'string' ? opts.body.elevatorId.trim() : '';
    if (pid || eid) {
      await STRUCTURED_DB.ready();
      const db = _lsLoad(); const me = _apiMe(db);
      if (me) {
        if (pid) {
          /* Only a building that EXISTS and belongs to another account is
             refused here. An id that does not exist at all keeps its old
             behaviour: the handler accepts the write and simply never stores
             the dangling reference (the seam pinned by the P2B0 tests). */
          const project = (db.projects || []).find(r => r && r.id === pid);
          if (project && !_recVisible(db, me, project)) throw _lsErr('not_found', 404);
        }
        if (eid) {
          const elevator = (db.elevators || []).find(r => r && r.id === eid);
          if (elevator && elevator.projectId) {
            const owner = (db.projects || []).find(r => r && r.id === elevator.projectId);
            if (!owner || !_recVisible(db, me, owner)) throw _lsErr('not_found', 404);
          }
        }
      }
    }
  }

  const result = await _apiLocalCore(path, opts);
  if (!result || typeof result !== 'object') return result;
  const db = _lsLoad(); const me = _apiMe(db);
  if (!me) return result;

  /* stamp the creator on fresh records (handlers return the live object) */
  if (method === 'POST' && !segs[1] && _OWNER_COLLECTIONS.includes(segs[0])) {
    const rec = result.project || result.service || result.note || result.checklist || result.part || result.item || result.reminder;
    if (rec && typeof rec === 'object' && !rec._owner) {
      rec._owner = me.id;
      try { await _lsSave(); } catch (e) {}
    }
    return result;
  }
  /* scope every list-shaped read to the caller (backup export is a nested
     object, deliberately untouched: a device backup stays complete) */
  if (method === 'GET') {
    Object.keys(result).forEach(k => {
      if (Array.isArray(result[k])) result[k] = result[k].filter(r => _recVisible(db, me, r && r.record ? r.record : r));
      else if (result[k] && typeof result[k] === 'object' && (k === 'collections' || k === 'shared')) {
        Object.keys(result[k]).forEach(ck => { if (Array.isArray(result[k][ck])) result[k][ck] = result[k][ck].filter(r => _recVisible(db, me, r)); });
      }
    });
  }
  return result;
}
