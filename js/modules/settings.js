/* ================= SETTINGS HUB (v26) ================= */
function renderSettings() {
  const c = $('#content');
  const s = state.settings || {};
  const theme = document.documentElement.getAttribute('data-theme') || 'light';
  const notifyOn = !!s.notify;
  const canNotify = notifySupported();
  const perm = canNotify ? (Notification.permission || 'default') : 'unsupported';
  /* the figure is painted immediately from the local estimate and then
     upgraded in place by the browser's own origin quota (photos live in a
     separate IndexedDB database, which the local estimate cannot size) */
  let usage = storageUsageText();
  const permBadge = perm === 'granted' ? `<span class="badge b-green">${t('setNotifyGranted')}</span>`
    : perm === 'denied' ? `<span class="badge b-red">${t('setNotifyDenied')}</span>`
    : perm === 'unsupported' ? `<span class="badge b-gray">—</span>`
    : `<span class="badge b-amber">${t('setNotifyAsk')}</span>`;
  c.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <div class="card-title">🏢 ${t('setCompany')}</div>
        <div class="field"><label>${t('setCompany')}</label><input id="st_company" value="${esc(s.company || '')}" /></div>
        <div class="form-grid">
          <div class="field"><label>${t('setPhone')}</label><input id="st_phone" value="${esc(s.phone || '')}" /></div>
          <div class="field"><label>${t('setAddress')}</label><input id="st_address" value="${esc(s.address || '')}" /></div>
        </div>
        <button class="btn btn-primary btn-sm" id="stSaveCompany">💾 ${t('save')}</button>
      </div>
      <div class="card">
        <div class="card-title">🔧 ${t('setSvcDefaults')}</div>
        <div class="field"><label>${t('setDefaultTech')}</label><input id="st_defaulttech" value="${esc(s.defaultTech || '')}" placeholder="${esc((state.user && state.user.name) || '')}" /></div>
        <p class="hint">${t('setDefaultTechHint')}</p>
        <div class="field" style="max-width:160px;margin-top:6px"><label>${t('invTaxRate')}</label><input id="st_taxrate" inputmode="decimal" value="${Math.max(0, Math.min(100, Math.round(+(s.taxRate != null ? s.taxRate : 0) || 0)))}" /></div>
        <button class="btn btn-primary btn-sm" id="stSaveSvc" style="margin-top:8px">💾 ${t('save')}</button>
      </div>
    </div>
    <div class="grid-2" style="margin-top:16px">
      <div class="card">
        <div class="card-title">🎨 ${t('setAppearance')}</div>
        <div class="seg" style="margin-bottom:12px">
          <button class="seg-btn ${theme === 'light' ? 'active' : ''}" onclick="setTheme('light')">☀️ ${t('setLight')}</button>
          <button class="seg-btn ${theme === 'dark' ? 'active' : ''}" onclick="setTheme('dark')">🌙 ${t('setDark')}</button>
        </div>
        <div class="seg">
          <button class="seg-btn ${LANG === 'fa' ? 'active' : ''}" onclick="setLang('fa')">فارسی</button>
          <button class="seg-btn ${LANG === 'en' ? 'active' : ''}" onclick="setLang('en')">English</button>
        </div>
      </div>
      <div class="card">
        <div class="card-title">🔔 ${t('setNotifications')}</div>
        ${canNotify ? `
        <div class="due-item" style="align-items:center">
          <div class="grow"><strong>${t('setNotifyEnable')}</strong><div class="d-sub">${t('setNotifyHint')}</div></div>
          <div class="seg" style="max-width:170px">
            <button class="seg-btn ${notifyOn ? 'active' : ''}" onclick="toggleNotify(true)">${t('setOn')}</button>
            <button class="seg-btn ${!notifyOn ? 'active' : ''}" onclick="toggleNotify(false)">${t('setOff')}</button>
          </div>
        </div>
        <div style="margin-top:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          ${permBadge}
          ${perm === 'default' ? `<button class="btn btn-ghost btn-sm" onclick="enableNotifications()">${t('setNotifyRequest')}</button>` : ''}
        </div>` : `<p class="hint">${t('setNotifyUnsupported')}</p>`}
      </div>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-title">🔐 ${t('setSecurity')}</div>
      <div class="form-grid">
        <div class="field"><label>${t('curPass')}</label><input id="st_curpass" type="password" autocomplete="current-password" /></div>
        <div class="field"><label>${t('newPass')}</label><input id="st_newpass" type="password" autocomplete="new-password" /></div>
      </div>
      <button class="btn btn-primary btn-sm" onclick="changePassword()">🔑 ${t('changePass')}</button>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-title">💾 ${t('setData')}</div>
      <div class="kv-cell" style="margin-bottom:12px"><div class="k">📊 ${t('storageUsage')}</div><div class="v" id="st_usage_value">${usage}</div>
        <div class="k" style="margin-top:6px">🕓 ${t('backupStatus')}: ${backupStatusBadge()} <span class="badge b-green" style="font-size:10.5px">JSON</span></div></div>
      <label style="display:flex;gap:10px;align-items:center;font-size:13px;margin-bottom:12px;cursor:pointer">
        <input type="checkbox" id="st_autobackup" ${(s.autoBackup !== false) ? 'checked' : ''} style="width:20px;height:20px" />
        <span>${t('backupAutoOn')}</span>
      </label>
      <div style="display:flex;gap:9px;flex-wrap:wrap">
        <button class="btn btn-primary" onclick="openBackupModal()">💾 ${t('backup')}</button>
        <button class="btn btn-soft-danger" onclick="clearAllData()">${IC.trash} ${t('setClearAll')}</button>
      </div>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-title">${t('setShortcuts')}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-ghost" onclick="navigate('/notes')">${IC.note} ${t('notes')}</button>
        <button class="btn btn-ghost" onclick="navigate('/tools')">${IC.wrench} ${t('tools')}</button>
        <button class="btn btn-ghost" onclick="navigate('/issues')">${IC.alert} ${t('issues')}</button>
      </div>
    </div>
    <div class="card" style="margin-top:16px;text-align:center">
      <div style="font-size:32px;margin-bottom:4px">🛗</div>
      <strong style="font-size:17px">Z Lift</strong>
      <div style="color:var(--text-3);font-size:12.5px;margin-top:4px">
        v${esc(APP_VERSION)} · DB v${faNum(DB_SCHEMA_VERSION)} · Backup v${faNum(BACKUP_FORMAT_VERSION)} · ${esc(APP_BUILD)}
      </div>
      <div style="color:var(--text-3);font-size:11.5px;margin-top:2px">${t('tagline')}</div>
      <button class="btn btn-ghost btn-sm" style="margin-top:12px;color:#2AABEE" onclick="openTgChannel()">${IC.telegram} ${t('tgChannel')}</button>
    </div>`;
  /* precise usage when the browser exposes it (Chrome/Android and Safari both
     do): origin-wide bytes, so a technician finally sees the photos that are
     actually filling the phone */
  (async () => {
    try {
      if (!navigator.storage || typeof navigator.storage.estimate !== 'function') return;
      const est = await navigator.storage.estimate();
      if (!est || !est.usage) return;
      const el = document.getElementById('st_usage_value');
      if (!el || typeof faNum !== 'function') return;
      const mode = (STRUCTURED_DB.status().mode === 'indexedDB' ? 'IndexedDB · ' : 'localStorage · ');
      el.textContent = mode + faNum((est.usage / 1048576).toFixed(1)) + ' MB'
        + (est.quota ? ' / ' + faNum((est.quota / 1048576).toFixed(0)) + ' MB' : '')
        + ' · ' + faNum((state.photos || []).length) + ' ' + t('storagePhotos');
    } catch (e) {}
  })();
  $('#stSaveCompany').onclick = guard('#stSaveCompany', async () => {
    try { const d = await api('/settings', { method: 'PUT', body: { company: $('#st_company').value, phone: $('#st_phone').value, address: $('#st_address').value } }); state.settings = d.settings; toast(t('saved')); }
    catch (e) { toast(errMsg(e), 'err'); }
  });
  $('#stSaveSvc').onclick = guard('#stSaveSvc', async () => {
    try { const d = await api('/settings', { method: 'PUT', body: { defaultTech: $('#st_defaulttech').value, taxRate: Math.max(0, Math.min(100, Math.round(numVal($('#st_taxrate').value)))) } }); state.settings = d.settings; toast(t('saved')); }
    catch (e) { toast(errMsg(e), 'err'); }
  });
  const ab = document.getElementById('st_autobackup');
  if (ab) ab.onchange = async () => {
    try { const d = await api('/settings', { method: 'PUT', body: { autoBackup: ab.checked } }); state.settings = d.settings; if (ab.checked) runAutoBackup(); toast(t('saved')); }
    catch (e) { toast(errMsg(e), 'err'); }
  };
}

async function changePassword() {
  const cur = $('#st_curpass').value, nw = $('#st_newpass').value;
  if (!cur) { fieldError('#st_curpass', 'errWeakPass'); return; }
  if (!nw || nw.length < 6) { fieldError('#st_newpass', 'errWeakPass'); return; }
  try {
    await api('/auth/change-password', { method: 'POST', body: { current: cur, next: nw } });
    $('#st_curpass').value = ''; $('#st_newpass').value = '';
    toast(t('passChanged'));
  } catch (e) { toast(errMsg(e), 'err'); }
}
