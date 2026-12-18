/* ================= CHECKLISTS ================= */
function renderChecklists() {
  const c = $('#content');
  c.innerHTML = `
    <div class="grid-2">
      ${CHECKLIST_TEMPLATES.map(tp => {
        const total = tp.groups.reduce((a, g) => a + g.items.length, 0);
        return `<div class="card kb-card" onclick="navigate('/checklists/${tp.id}')">
          <h4>${tp.kind === 'install' ? '🏗️' : '🔧'} ${esc(tp.title[LANG] || tp.title.fa)}</h4>
          <p>${esc(tp.desc[LANG] || tp.desc.fa)}</p>
          <div class="kb-tags">
            ${typeBadge(tp.type)}
            <span class="badge b-gray">${faNum(total)} ${LANG === 'fa' ? 'مورد' : 'items'}</span>
          </div>
        </div>`;
      }).join('')}
    </div>
    <p class="calc-note" style="margin-top:18px">📖 ${t('standardRef')}</p>`;
}
/* Critical-checklist safety gate: an explicit, recorded acknowledgement
   before safety-sensitive work. Dismissal returns to the checklist list.
   The ack is stored in sessionStorage (per browser session) and an entry
   is added to the offline safety log. */
function renderSafetyGate(tp, selectedProject, ackKey) {
  setTimeout(() => {
    const cb = document.getElementById('safetyAck');
    const btn = document.getElementById('safetyContinue');
    if (!cb || !btn) return;
    const sync = () => { btn.disabled = !cb.checked; };
    cb.addEventListener('change', sync); sync();
    wireElevatorPicker('#safetyProject', 'safetyElevWrap', 'safetyElevator');
    const sElevW = document.getElementById('safetyElevWrap');
    if (sElevW) sElevW.innerHTML = elevatorPickerHTML(selectedProject, '', 'safetyElevator');
    btn.onclick = async () => {
      if (!cb.checked) return;
      const sp = (document.getElementById('safetyProject') || {}).value || selectedProject || '';
      const seEl = document.getElementById('safetyElevator');
      const se = seEl ? (seEl.value || '') : ((elevatorsOfProject(sp)[0] || {}).id || '');
      if (sp) {
        try {
          const entry = {
            id: _lsUid(), checklistId: tp.id, projectId: sp, elevatorId: se,
            ts: Date.now(), technician: (state.user && state.user.name) || '',
            appVersion: APP_VERSION
          };
          const saved = await api('/safetyLogs', { method: 'POST', body: entry });
          if (!Array.isArray(state.safetyLogs)) state.safetyLogs = [];
          state.safetyLogs.unshift(saved && saved.item ? saved.item : entry);
        } catch (e) {
          // The acknowledgement still governs continuation, but logging failure
          // must not be silent or be mistaken for a persisted audit record.
          console.warn('[ZLift] safety acknowledgement log failed', e);
          toast(t('safetyLogFailed'), 'err');
        }
      } else {
        /* view-only acknowledgement: say plainly that nothing was logged,
           instead of a scary (and wrong) "storage failed" message */
        toast(t('safetyAckNoProject'), 'err');
      }
      try { sessionStorage.setItem(ackKey, '1'); } catch (e) {}
      navigate('/checklists/' + tp.id + (sp ? '?project=' + sp + (se ? '&elevator=' + se : '') : ''));
    };
  }, 0);
  return `
    <button class="btn btn-ghost btn-sm" onclick="navigate('/checklists')" style="margin-bottom:14px">${IC.back} ${t('checklists')}</button>
    <div class="card" style="border:2px solid var(--danger);max-width:560px;margin:0 auto">
      <div class="card-title" style="color:var(--danger)">⚠️ ${t('safetyTitle')} — ${esc(tp.title[LANG] || tp.title.fa)}</div>
      <div class="note-block" style="background:var(--danger-soft);border-color:var(--danger);margin-bottom:14px">
        <strong>${t('safetyCritical')}.</strong><br>
        ${esc(tp.desc[LANG] || tp.desc.fa)}
      </div>
      <ul style="font-size:13.5px;line-height:1.9;padding-inline-start:20px;margin:0 0 14px">
        <li>${LANG === 'fa' ? 'همیشه قبل از کار، برق اصلی را قطع، قفل و برچسب‌گذاری کنید (LOTO) و بی‌برقی را تأیید کنید.' : 'Always isolate, lock out and tag out (LOTO) the main supply before work and verify zero energy.'}</li>
        <li>${LANG === 'fa' ? 'هیچ مدار ایمنی یا وسیلهٔ حفاظتی را پل، بای‌پس یا از کار نیندازید. تجهیز ناایمن باید خارج از سرویس بماند.' : 'Never bridge, bypass or defeat a safety circuit or protective device. Unsafe equipment must remain out of service.'}</li>
        <li>${LANG === 'fa' ? 'از دستورالعمل سازنده و مقررات محلی پیروی کنید؛ این اپ جای قضاوت تخصصی شما نیست.' : 'Follow manufacturer instructions and local regulations; this app does not replace professional judgment.'}</li>
      </ul>
      <div class="field" style="margin-bottom:14px"><label>${t('chSelectProject')}</label>
        <select id="safetyProject">
          <option value="">${t('chNoProject')}</option>
          ${state.projects.filter(p => !p.archived && (p.elevatorType === tp.type || tp.type === 'both')).map(p => `<option value="${p.id}" ${selectedProject === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
        </select></div>
      <div id="safetyElevWrap" style="margin-bottom:14px"></div>
      <label style="display:flex;gap:10px;align-items:flex-start;font-size:13.5px;cursor:pointer;margin-bottom:14px">
        <input type="checkbox" id="safetyAck" style="width:20px;height:20px;margin-top:2px" />
        <span>${t('safetyAck')}</span>
      </label>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="btn btn-ghost" onclick="navigate('/checklists')">${t('safetyCancel')}</button>
        <button class="btn btn-danger" id="safetyContinue" disabled>${t('safetyContinue')}</button>
      </div>
    </div>`;
}

function renderChecklistDetail(idWithQuery) {
  const [tid, query] = idWithQuery.split('?');
  const params = new URLSearchParams(query || '');
  let selectedProject = params.get('project') || '';
  let selectedElevator = params.get('elevator') || '';
  const tp = CHECKLIST_TEMPLATES.find(x => x.id === tid);
  const c = $('#content');
  if (!tp) {
    c.innerHTML = `<div class="empty"><div class="e-icon">🔍</div><strong>${t('notFound')}</strong><p>${t('notFoundSub')}</p>
      <button class="btn btn-primary" onclick="navigate('/checklists')">${t('checklists')}</button></div>`;
    return;
  }
  // Critical checklists require an explicit safety acknowledgement once per session
  if (tp.riskLevel === 'critical') {
    const ackKey = 'zlift_safety_ack_' + tp.id;
    if (!sessionStorage.getItem(ackKey)) {
      c.innerHTML = renderSafetyGate(tp, selectedProject, ackKey);
      return;
    }
  }
  const eligible = state.projects.filter(p => (!p.archived || p.id === selectedProject) && (p.elevatorType === tp.type || tp.type === 'both'));
  if (selectedProject && !eligible.find(p => p.id === selectedProject)) selectedProject = '';

  function getInst() {
    /* Canonical identity lookup (js/data/checklist-data.js): project +
       elevator + template. No elevator picked => the legacy exact-1:1
       projection, so single-elevator buildings behave exactly as before. */
    return selectedProject ? findChecklistInstance(state.checklists, selectedProject, tid, selectedElevator || undefined) : null;
  }

  /* 4-state items: undefined/false=blank, true|'pass'=pass, 'fail'=fail, 'na'=N/A */
  const stateOf = v => v === true || v === 'pass' ? 'pass' : v === 'fail' ? 'fail' : v === 'na' ? 'na' : 'blank';
  const nextState = { blank: 'pass', pass: 'fail', fail: 'na', na: 'blank' };
  const stIcon = { blank: '⬜', pass: '✅', fail: '❗', na: '➖' };
  let viewChecked = {}; // for no-project view mode

  function counts(checked) {
    const total = tp.groups.reduce((a, g) => a + g.items.length, 0);
    let pass = 0, fail = 0, na = 0;
    tp.groups.forEach(g => g.items.forEach(it => {
      const s = stateOf(checked[it.id]);
      if (s === 'pass') pass++; else if (s === 'fail') fail++; else if (s === 'na') na++;
    }));
    const done = pass + fail + na;
    return { total, pass, fail, na, done, pct: total ? Math.round(done / total * 100) : 0 };
  }

  function draw() {
    const inst = getInst();
    const checked = inst ? inst.checked : viewChecked;
    const cn = counts(checked);
    /* Isolation gate (29.8.0). A checklist is where a technician *records*
       work on a lift; the dangerous part is that the record looks identical
       whether or not the equipment was dead. So for every template whose
       `hazard.isolation` is set, the answers cannot be changed until this run
       carries a lock-out/tag-out confirmation: energy isolated, locked, tagged,
       zero energy verified, and the isolation point written down. The
       confirmation is stored in `safetyLogs` and keyed to the run, so a new run
       needs its own — last month's isolation never unlocks this month's work. */
    const hz = checklistHazard(tp);
    const runNo = inst ? checklistRunNumber(inst) : 1;
    const elevKey = String(inst ? (inst.elevatorId || '') : (selectedElevator || selectedProject || ''));
    const loto = (hz.isolation && selectedProject) ? (lotoLogsFor(state.safetyLogs, tid, selectedProject, elevKey, runNo)[0] || null) : null;
    const lotoBlocked = !!(hz.isolation && selectedProject && !loto);
    const failedItems = [];
    tp.groups.forEach(g => g.items.forEach(it => { if (stateOf(checked[it.id]) === 'fail') failedItems.push(it); }));

    c.innerHTML = `
      <button class="btn btn-ghost btn-sm" onclick="navigate('/checklists')" style="margin-bottom:14px">${IC.back} ${t('checklists')}</button>
      <div class="detail-head">
        <div class="grow">
          <h2 style="font-size:19px">${tp.kind === 'install' ? '🏗️' : '🔧'} ${esc(tp.title[LANG] || tp.title.fa)}</h2>
          <div class="sub">${typeBadge(tp.type)}
            ${inst ? `<span class="badge b-blue">${t('chRun')} ${faNum(checklistRunNumber(inst))}</span>` : ''}
            ${inst ? `<span class="badge b-gray">${t('chLastUpdate')}: ${fmtDateTime(inst.updatedAt)}</span>` : ''}
          </div>
        </div>
        ${inst ? `<div class="actions">
          ${checklistHistoryOf(inst).length ? `<button class="btn btn-ghost btn-sm" onclick="chShowHistory()">🕘 ${t('chHistory')} (${faNum(checklistHistoryOf(inst).length)})</button>` : ''}
          <button class="btn btn-ghost btn-sm" onclick="chResetRun()">🔄 ${t('chReset')}</button>
        </div>` : ''}
      </div>
      <div class="card" style="margin-bottom:16px">
        <div class="field" style="margin-bottom:0">
          <label>${t('chSelectProject')}</label>
          <select id="chProject">
            <option value="">${t('chNoProject')}</option>
            ${eligible.map(p => `<option value="${p.id}" ${selectedProject === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
          </select>
        </div>
        ${elevatorsOfProject(selectedProject).length > 1 ? `<div class="field" style="margin-top:10px;margin-bottom:0">
          <label>🛗 ${t('selectElevator')}</label>
          <select id="chElevator">${elevatorOptsHTML(selectedProject, selectedElevator)}</select>
        </div>` : ''}
      </div>
      ${hz.isolation && selectedProject ? (loto ? `
        <div class="card" style="border-inline-start:4px solid var(--ok);margin-bottom:14px;padding:12px 14px">
          <div style="font-size:13px;font-weight:700;color:var(--text)">🔒 ${t('chLotoDone')}</div>
          <div style="font-size:12.3px;color:var(--text-2);margin-top:5px">
            ${esc(fmtDateTime(loto.ts))} · ${esc(loto.technician || '—')} ·
            ${LANG === 'fa' ? 'نقطهٔ ایزوله' : 'Isolation point'}: <b>${esc(loto.isolationPoint || '—')}</b>
          </div>
        </div>` : `
        <div class="card" style="border:2px solid var(--danger);margin-bottom:14px">
          <div class="card-title" style="color:var(--danger);margin-bottom:8px">🔒 ${t('chLotoTitle')}</div>
          <div class="note-block" style="background:var(--danger-soft);border-color:var(--danger);margin-bottom:12px;font-size:12.8px">
            ${t('chLotoIntro')}
            <div style="margin-top:6px">${(hz.energy || []).map(e => '⚠️ ' + esc((CHECKLIST_ENERGY_LABELS[e] || {})[LANG] || (CHECKLIST_ENERGY_LABELS[e] || {}).fa || e)).join('<br>')}</div>
          </div>
          ${[
            ['loto_c1', 'chLotoStep1'], ['loto_c2', 'chLotoStep2'], ['loto_c3', 'chLotoStep3'], ['loto_c4', 'chLotoStep4']
          ].map(([id, key]) => `<label style="display:flex;gap:10px;align-items:flex-start;font-size:13px;cursor:pointer;margin-bottom:9px">
            <input type="checkbox" id="${id}" style="width:19px;height:19px;margin-top:2px" /><span>${t(key)}</span>
          </label>`).join('')}
          <div class="field" style="margin:10px 0 12px"><label>${t('chLotoPoint')}</label>
            <input id="loto_point" placeholder="${LANG === 'fa' ? 'مثلاً: کلید اصلی موتورخانه، تابلو A' : 'e.g. machine-room main switch, panel A'}" />
          </div>
          <button class="btn btn-danger btn-sm" onclick="chLotoConfirm('${tid}')">🔒 ${t('chLotoRecord')}</button>
          <p class="calc-note" style="margin-top:8px">${t('chLotoLegal')}</p>
        </div>`)
        : ''}
      <div class="check-progress-wrap">
        <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:700;margin-bottom:7px;flex-wrap:wrap;gap:4px">
          <span>${t('chProgress')}</span>
          <span id="chStats">✅ ${faNum(cn.pass)} · ❗ ${faNum(cn.fail)} · ➖ ${faNum(cn.na)} — ${faNum(cn.pct)}٪</span>
        </div>
        <div class="mini-progress" style="height:9px;margin:0"><div class="fill" id="chFill" style="width:${cn.pct}%"></div></div>
        <div style="font-size:11.5px;color:var(--text-3);margin-top:7px">💡 ${t('chTapHint')}</div>
      </div>
      <div id="chFailedBox">${failedItems.length ? `
        <div class="card" style="border-inline-start:4px solid var(--danger);margin-bottom:14px">
          <div class="card-title" style="color:var(--danger);margin-bottom:8px">❗ ${t('chFailed')} (${faNum(failedItems.length)})</div>
          <ul style="padding-inline-start:20px;font-size:13.3px;color:var(--text-2)">${failedItems.map(it => `<li>${esc(it[LANG] || it.fa)}</li>`).join('')}</ul>
          ${selectedProject ? `<button class="btn btn-soft-danger btn-sm" style="margin-top:8px" onclick="chFailedToIssue('${tid}')">🔴 ${t('chFailToIssue')}</button>` : ''}
        </div>` : ''}</div>
      <div class="card">
        ${tp.groups.map(g => `
          <div class="check-group">
            <h4>${esc(g.title[LANG] || g.title.fa)}</h4>
            ${g.items.map(it => {
              const s = stateOf(checked[it.id]);
              return `<div class="check-item ci-${s}" data-item="${it.id}" role="button" tabindex="0" style="user-select:none">
                <span class="ci-state" style="font-size:17px;width:24px;text-align:center;flex-shrink:0">${stIcon[s]}</span>
                <span><span class="ci-text" style="${s === 'na' ? 'text-decoration:line-through;color:var(--text-3)' : s === 'fail' ? 'color:var(--danger);font-weight:600' : ''}">${esc(it[LANG] || it.fa)}</span>${it.ref ? `<span class="ci-ref">📖 ${esc(it.ref)} · <b>${esc(it.verificationStatus || STANDARD_VERIFICATION.UNVERIFIED)}</b></span>` : ''}</span>
              </div>`;
            }).join('')}
          </div>`).join('')}
        <p class="calc-note">📖 ${t('standardRef')}</p>
      </div>`;

    window._chCtx = { tid, selectedProject, selectedElevator, tp, getInst, viewChecked, loto, lotoBlocked, runNo, elevKey };
    $('#chProject').onchange = e => {
      selectedProject = e.target.value;
      selectedElevator = '';
      history.replaceState(null, '', '#/checklists/' + tid + (selectedProject ? '?project=' + selectedProject : ''));
      draw();
    };
    const chEl = $('#chElevator');
    if (chEl) chEl.onchange = e => {
      selectedElevator = e.target.value;
      history.replaceState(null, '', '#/checklists/' + tid + '?project=' + selectedProject + '&elevator=' + selectedElevator);
      draw();
    };

    const save = debounce(async () => {
      const inst2 = getInst();
      if (!inst2) return;
      try { await api('/checklists', { method: 'POST', body: {
        projectId: selectedProject, elevatorId: String(inst2.elevatorId || ''), templateId: tid, checked: inst2.checked
      } }); }
      catch (e) { toast(errMsg(e), 'err'); }
    }, 500);

    async function cycle(el) {
      const itemId = el.dataset.item;
      if (lotoBlocked) { toast(t('chLotoRequired'), 'err'); return; }
      let store;
      if (selectedProject) {
        let inst2 = getInst();
        if (!inst2) {
          /* create the real record first, then keep its reference —
             state.checklists and the storage share the same array,
             so pushing a temporary object would poison the DB with a
             fake id ('tmp') that gets persisted. */
          try {
            const d = await api('/checklists', { method: 'POST', body: { projectId: selectedProject, elevatorId: selectedElevator || selectedProject, templateId: tid, checked: {} } });
            inst2 = d.checklist;
            if (!state.checklists.includes(inst2)) state.checklists.push(inst2);
          } catch (e) {
            toast(errMsg(e), 'err');
            return;
          }
        }
        store = inst2.checked;
        inst2.updatedAt = Date.now();
      } else {
        /* view-only mode used to accept taps and then silently throw the
           whole filled-in checklist away — refuse the tap with a reason */
        toast(t('chNeedProject'), 'err');
        return;
      }
      const cur = stateOf(store[itemId]);
      const nxt = nextState[cur];
      if (nxt === 'blank') delete store[itemId];
      else store[itemId] = nxt;
      // update this row in place
      const s = nxt;
      el.className = 'check-item ci-' + s;
      el.querySelector('.ci-state').textContent = stIcon[s];
      const txt = el.querySelector('.ci-text');
      txt.style.cssText = s === 'na' ? 'text-decoration:line-through;color:var(--text-3)' : s === 'fail' ? 'color:var(--danger);font-weight:600' : '';
      // update stats
      const cn2 = counts(store);
      $('#chStats').textContent = `✅ ${faNum(cn2.pass)} · ❗ ${faNum(cn2.fail)} · ➖ ${faNum(cn2.na)} — ${faNum(cn2.pct)}٪`;
      $('#chFill').style.width = cn2.pct + '%';
      // update failed box
      const failed = [];
      tp.groups.forEach(g => g.items.forEach(it => { if (stateOf(store[it.id]) === 'fail') failed.push(it); }));
      const _chFb = $('#chFailedBox'); if (_chFb) _chFb.innerHTML = failed.length ? `
        <div class="card" style="border-inline-start:4px solid var(--danger);margin-bottom:14px">
          <div class="card-title" style="color:var(--danger);margin-bottom:8px">❗ ${t('chFailed')} (${faNum(failed.length)})</div>
          <ul style="padding-inline-start:20px;font-size:13.3px;color:var(--text-2)">${failed.map(it => `<li>${esc(it[LANG] || it.fa)}</li>`).join('')}</ul>
          ${selectedProject ? `<button class="btn btn-soft-danger btn-sm" style="margin-top:8px" onclick="chFailedToIssue('${tid}')">🔴 ${t('chFailToIssue')}</button>` : ''}
        </div>` : '';
      if (selectedProject) save();
    }

    c.querySelectorAll('.check-item[data-item]').forEach(el => {
      el.onclick = () => cycle(el);
      el.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cycle(el); } };
    });
  }
  draw();
}

/* Record the isolation confirmation for THIS run. Every box is mandatory and
   the isolation point must be written down: an unticked box is a hazard that
   has not been dealt with, and a bare "yes" with no location cannot be checked
   by anyone afterwards. */
async function chLotoConfirm(tid) {
  const ctx = window._chCtx;
  if (!ctx || ctx.tid !== tid) return;
  const ids = ['loto_c1', 'loto_c2', 'loto_c3', 'loto_c4'];
  const boxes = ids.map(i => document.getElementById(i));
  if (boxes.some(b => !b || !b.checked)) { toast(t('chLotoSteps'), 'err'); return; }
  const point = String((document.getElementById('loto_point') || {}).value || '').trim();
  if (!point) { toast(t('chLotoNeedPoint'), 'err'); return; }
  const inst = ctx.getInst();
  const elevKey = String(inst ? (inst.elevatorId || '') : (ctx.selectedElevator || ctx.selectedProject || ''));
  const runNo = inst ? checklistRunNumber(inst) : 1;
  const entry = {
    id: _lsUid(), kind: 'loto', checklistId: tid,
    projectId: ctx.selectedProject, elevatorId: elevKey, runNumber: runNo,
    runKey: checklistRunKey(tid, ctx.selectedProject, elevKey, runNo),
    isolationPoint: point.slice(0, 160),
    energy: checklistHazard(ctx.tp).energy,
    steps: { informed: true, isolated: true, lockedTagged: true, zeroEnergyVerified: true },
    technician: (state.user && state.user.name) || '',
    appVersion: APP_VERSION, ts: Date.now()
  };
  try {
    const saved = await api('/safetyLogs', { method: 'POST', body: entry });
    if (!Array.isArray(state.safetyLogs)) state.safetyLogs = [];
    state.safetyLogs.unshift(saved && saved.item ? saved.item : entry);
    toast(t('chLotoSaved'));
    navigate('/checklists/' + tid + (ctx.selectedProject ? '?project=' + ctx.selectedProject + (ctx.selectedElevator ? '&elevator=' + ctx.selectedElevator : '') : ''));
  } catch (e) { toast(errMsg(e), 'err'); }
}

async function chFailedToIssue(tid) {
  const ctx = window._chCtx;
  if (!ctx || ctx.tid !== tid || !ctx.selectedProject) return;
  const inst = ctx.getInst();
  const checked = inst ? inst.checked : ctx.viewChecked;
  const stOf = v => v === true || v === 'pass' ? 'pass' : v === 'fail' ? 'fail' : v === 'na' ? 'na' : 'blank';
  const failed = [];
  ctx.tp.groups.forEach(g => g.items.forEach(it => { if (stOf(checked[it.id]) === 'fail') failed.push(it.fa); }));
  if (!failed.length) return;
  try {
    const d = await api('/issues', { method: 'POST', body: {
      title: (ctx.tp.title.fa || '') + ' — ' + faNum(failed.length) + ' ' + t('chFailed'),
      kind: 'open',
      projectId: ctx.selectedProject, elevatorId: inst ? String(inst.elevatorId || '') : (ctx.selectedElevator || ctx.selectedProject),
      note: failed.map((f, i) => faNum(i + 1) + '. ' + f).join('\n'),
      closed: false
    } });
    state.issues.unshift(d.item);
    toast(t('created'));
  } catch (e) { reportError(e, 'chFailedToIssue'); }
}

/* Start a fresh run of the same template for the same elevator.
   The previous run is ARCHIVED on the same record (`history[]`) and stays
   viewable — it used to be overwritten in place, which quietly destroyed the
   answers a customer or an auditor would ask for next month. */
function chResetRun() {
  const ctx = window._chCtx;
  if (!ctx) return;
  const inst = ctx.getInst();
  if (!inst) return;
  const answered = checklistAnswered(inst.checked);
  confirmDialog(t('chReset'),
    answered
      ? (LANG === 'fa'
        ? 'پاسخ‌های این دوره (' + faNum(answered) + ' مورد) در تاریخچه ذخیره می‌شود و دورهٔ تازه خالی شروع می‌شود. ادامه؟'
        : 'This run\'s ' + faNum(answered) + ' answers will be archived in the history and a fresh run will start empty. Continue?')
      : (LANG === 'fa' ? 'این دوره هنوز پاسخی ندارد؛ فقط شمارهٔ دوره به‌روز می‌شود.' : 'This run has no answers yet; only the run number is refreshed.'),
    async () => {
      try {
        const d = await api('/checklists', { method: 'POST', body: {
          projectId: ctx.selectedProject, elevatorId: String(inst.elevatorId || ''),
          templateId: ctx.tid, startNewRun: true
        } });
        if (d && d.checklist) Object.assign(inst, d.checklist);
        closeModal();
        toast(d && d.archived ? t('chRunArchived') : t('saved'));
        navigate('/checklists/' + ctx.tid + (ctx.selectedProject ? '?project=' + ctx.selectedProject + (ctx.selectedElevator ? '&elevator=' + ctx.selectedElevator : '') : ''));
      } catch (e) { toast(errMsg(e), 'err'); }
    });
}

/* Read-only view of every closed run on this checklist. Deliberately not
   editable: a closed run is a record of what was found that day. */
function chShowHistory() {
  const ctx = window._chCtx;
  if (!ctx) return;
  const inst = ctx.getInst();
  if (!inst) return;
  const hist = checklistHistoryOf(inst).slice().sort((a, b) => (+b.runNumber) - (+a.runNumber));
  const itemText = id => {
    for (const g of ctx.tp.groups) {
      const hit = g.items.find(it => it.id === id);
      if (hit) return hit[LANG] || hit.fa;
    }
    return id;
  };
  openModal(`
    <div class="modal-head"><h3>🕘 ${t('chHistory')} — ${esc(ctx.tp.title[LANG] || ctx.tp.title.fa)}</h3><button class="icon-btn" onclick="closeModal()">✕</button></div>
    <div class="modal-body">
      ${hist.length ? hist.map(run => {
        const sum = run.summary || checklistRunSummary(run.checked);
        const fails = Object.keys(run.checked || {}).filter(k => run.checked[k] === 'fail');
        return `<div class="card" style="margin-bottom:10px;padding:12px 14px;background:var(--bg-soft)">
          <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;font-weight:800;font-size:13.5px">
            <span>${t('chRun')} ${faNum(run.runNumber || '?')}</span>
            <span style="font-size:11.5px;color:var(--text-3);font-weight:600">${esc(fmtDateTime(run.closedAt))}</span>
          </div>
          <div style="font-size:12.5px;color:var(--text-2);margin-top:5px">
            ✅ ${faNum(sum.pass || 0)} · ❗ ${faNum(sum.fail || 0)} · ➖ ${faNum(sum.na || 0)}
            ${run.closedBy ? ` · 👤 ${esc(run.closedBy)}` : ''}
          </div>
          ${fails.length ? `<div style="margin-top:7px;font-size:12.3px;color:var(--danger)">
            <b>${t('chFailed')}:</b> ${fails.slice(0, 6).map(f => esc(itemText(f))).join(' · ')}${fails.length > 6 ? ' …' : ''}
          </div>` : ''}
        </div>`;
      }).join('') : `<div class="empty"><div class="e-icon">🕘</div><strong>${t('chNoHistory')}</strong></div>`}
      <p class="calc-note">${t('chHistoryNote')}</p>
    </div>
    <div class="modal-foot"><button class="btn btn-primary" onclick="closeModal()">${t('close')}</button></div>`, { size: 'md' });
}
