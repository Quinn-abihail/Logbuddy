/* LogBuddy — SIWES logbook helper. All data lives in this browser (localStorage). */
(() => {
  'use strict';

  // ---------------- Storage ----------------
  const KEY = 'logbuddy-data-v1';
  const DEFAULT = {
    profile: { name: '', matric: '', institution: '', department: '', company: '', supervisor: '', start: '', end: '' },
    settings: { weekOffset: 0, workDays: 5, passcode: '' },
    entries: {},   // 'YYYY-MM-DD' -> { date, note, answers, activities, skills, savedAt }
    weekly: {},    // week Monday -> { summary, savedAt }
    deleted: {},   // 'YYYY-MM-DD' -> time deleted (so deletions sync between phones)
    meta: { profileAt: 0, owner: null },
    draft: null
  };
  const clone = (o) => JSON.parse(JSON.stringify(o));
  function normalise(d) {
    d = d && typeof d === 'object' ? d : {};
    return {
      profile: { ...DEFAULT.profile, ...(d.profile || {}) },
      settings: { ...DEFAULT.settings, ...(d.settings || {}) },
      entries: d.entries || {},
      weekly: d.weekly || {},
      deleted: d.deleted || {},
      meta: { ...DEFAULT.meta, ...(d.meta || {}) },
      draft: d.draft || null
    };
  }
  function load() {
    try { return normalise(JSON.parse(localStorage.getItem(KEY))); } catch { return clone(DEFAULT); }
  }
  let S = load();
  function save(fromSync) {
    try { localStorage.setItem(KEY, JSON.stringify(S)); }
    catch { toast('Could not save — your browser storage may be full. Download a backup from Profile.'); }
    if (!fromSync) scheduleSync();
  }
  let saveTimer;
  const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(save, 250); };
  window.addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', () => { if (document.hidden) { save(true); if (dirty) syncNow(true); } });
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  // ---------------- Accounts & cloud sync (Supabase) ----------------
  // Works offline-first: the logbook always lives on the phone; when logged in it is merged with the cloud copy.
  const SESSION_KEY = 'logbuddy-session', CONFIG_KEY = 'logbuddy-config', LASTSYNC_KEY = 'logbuddy-lastsync';
  const readJSON = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  const writeJSON = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  let CFG = readJSON(CONFIG_KEY) || { accounts: false };
  let SESSION = readJSON(SESSION_KEY);
  const syncInfo = { state: 'idle', at: Number(localStorage.getItem(LASTSYNC_KEY)) || 0, error: '' };
  const accountsOn = () => !!(CFG && CFG.accounts && CFG.supabaseUrl && CFG.supabaseKey);
  const loggedIn = () => !!(SESSION && SESSION.access_token && SESSION.user && SESSION.user.id);

  async function loadConfig() {
    try {
      const r = await fetch('/api/config', { cache: 'no-store' });
      if (r.ok) { CFG = await r.json(); writeJSON(CONFIG_KEY, CFG); }
    } catch {} // offline: keep the cached config
  }

  function authMsg(d, status) {
    const code = d.error_code || d.code || d.error || '';
    const raw = d.error_description || d.msg || d.message || '';
    if (code === 'invalid_credentials' || /invalid login/i.test(raw)) return 'Wrong email or password.';
    if (code === 'email_not_confirmed' || /not confirmed/i.test(raw)) return 'Please confirm your email first. Check your inbox (and spam folder) for the link.';
    if (code === 'user_already_exists' || /already (registered|exists)/i.test(raw)) return 'An account with this email already exists. Try logging in instead.';
    if (code === 'weak_password') return raw || 'That password is too weak. Use at least 8 characters.';
    if (status === 429 || /rate limit/i.test(code + raw)) return 'Too many attempts. Please wait a few minutes and try again.';
    return raw || 'Something went wrong. Please try again.';
  }
  async function authFetch(path, { method = 'POST', body, bearer, query = '' } = {}) {
    const r = await fetch(`${CFG.supabaseUrl}/auth/v1/${path}${query}`, {
      method,
      headers: { 'content-type': 'application/json', apikey: CFG.supabaseKey, ...(bearer ? { authorization: 'Bearer ' + bearer } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    let data = {};
    try { data = await r.json(); } catch {}
    if (!r.ok) throw Object.assign(new Error(authMsg(data, r.status)), { status: r.status });
    return data;
  }
  function setSession(d) {
    if (!d || !d.access_token) SESSION = null;
    else SESSION = {
      access_token: d.access_token,
      refresh_token: d.refresh_token,
      expires_at: Number(d.expires_at) || Math.floor(Date.now() / 1000) + (Number(d.expires_in) || 3600),
      user: d.user ? { id: d.user.id, email: d.user.email } : (SESSION && SESSION.user) || null
    };
    writeJSON(SESSION_KEY, SESSION);
  }
  // A fresh access token, refreshing it when it is about to expire.
  async function accessToken() {
    if (!loggedIn()) return null;
    if (SESSION.expires_at - 60 > Date.now() / 1000) return SESSION.access_token;
    try {
      setSession(await authFetch('token', { query: '?grant_type=refresh_token', body: { refresh_token: SESSION.refresh_token } }));
      return SESSION && SESSION.access_token;
    } catch (e) {
      if (e instanceof TypeError) return null; // offline: keep the session and try later
      setSession(null); toast('Your login has expired. Please log in again.'); render();
      return null;
    }
  }
  const redirectTo = () => '?redirect_to=' + encodeURIComponent(location.origin + '/');

  // ---- Merging two copies of the logbook (this phone + cloud) ----
  function mergeData(a, b) {
    a = normalise(a); b = normalise(b);
    const deleted = { ...a.deleted };
    for (const [k, v] of Object.entries(b.deleted)) deleted[k] = Math.max(deleted[k] || 0, v);
    const pick = (x, y) => (!x ? y : !y ? x : (y.savedAt || 0) > (x.savedAt || 0) ? y : x);
    const entries = {};
    for (const k of new Set([...Object.keys(a.entries), ...Object.keys(b.entries)])) {
      const e = pick(a.entries[k], b.entries[k]);
      if (!(deleted[k] >= (e.savedAt || 0))) entries[k] = e;
    }
    const weekly = {};
    for (const k of new Set([...Object.keys(a.weekly), ...Object.keys(b.weekly)])) weekly[k] = pick(a.weekly[k], b.weekly[k]);
    const newer = (b.meta.profileAt || 0) > (a.meta.profileAt || 0) ? b : a;
    return {
      profile: { ...newer.profile },
      settings: { ...newer.settings, passcode: a.settings.passcode }, // passcode stays on the device
      entries, weekly, deleted,
      meta: { ...a.meta, profileAt: Math.max(a.meta.profileAt || 0, b.meta.profileAt || 0) },
      draft: a.draft
    };
  }
  function cloudCopy(d) {
    const { draft, ...rest } = d;
    return { ...rest, settings: { ...rest.settings, passcode: '' }, meta: { profileAt: rest.meta.profileAt || 0 } };
  }

  async function restErr(r) {
    let d = {};
    try { d = await r.json(); } catch {}
    if (r.status === 404 || d.code === 'PGRST205' || d.code === '42P01') return 'The cloud table is missing. Run supabase.sql in your Supabase project (see README).';
    if (r.status === 401 || r.status === 403) return 'The cloud refused access. Try logging out and in again.';
    return d.message || 'Sync failed. Please try again.';
  }

  let syncing = null, dirty = false, syncTimer;
  function scheduleSync() {
    if (!accountsOn() || !loggedIn()) return;
    dirty = true; clearTimeout(syncTimer); syncTimer = setTimeout(() => syncNow(true), 4000);
  }
  function syncNow(quiet) {
    if (!accountsOn() || !loggedIn()) return Promise.resolve();
    if (!navigator.onLine) { syncInfo.state = 'offline'; renderSync(); return Promise.resolve(); }
    if (syncing) return syncing;
    syncing = (async () => {
      syncInfo.state = 'syncing'; syncInfo.error = ''; renderSync();
      let changed = false;
      try {
        const t = await accessToken();
        if (!t) throw new Error('Please log in again.');
        const url = `${CFG.supabaseUrl}/rest/v1/logbooks`;
        const h = { apikey: CFG.supabaseKey, authorization: 'Bearer ' + t, 'content-type': 'application/json' };
        const r = await fetch(`${url}?select=data&user_id=eq.${SESSION.user.id}`, { headers: h });
        if (!r.ok) throw new Error(await restErr(r));
        const rows = await r.json();
        if (rows[0] && rows[0].data) {
          const before = JSON.stringify(cloudCopy(S));
          S = mergeData(S, rows[0].data);
          changed = JSON.stringify(cloudCopy(S)) !== before;
        }
        S.meta.owner = SESSION.user.id;
        save(true);
        const u = await fetch(url, {
          method: 'POST',
          headers: { ...h, prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify({ user_id: SESSION.user.id, data: cloudCopy(S), updated_at: new Date().toISOString() })
        });
        if (!u.ok) throw new Error(await restErr(u));
        dirty = false; syncInfo.state = 'ok'; syncInfo.at = Date.now();
        try { localStorage.setItem(LASTSYNC_KEY, String(syncInfo.at)); } catch {}
      } catch (e) {
        syncInfo.state = 'error';
        syncInfo.error = e instanceof TypeError ? 'Could not reach the cloud. Your logbook is safe on this phone.' : e.message;
      }
      syncing = null;
      const typing = document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
      if (!quiet || (changed && !typing)) render(); else renderSync();
    })();
    return syncing;
  }
  function syncText() {
    if (syncInfo.state === 'syncing') return '⟳ Syncing…';
    if (syncInfo.state === 'offline') return '☁ Offline. Changes will sync when you reconnect.';
    if (syncInfo.state === 'error') return '⚠ ' + syncInfo.error;
    if (syncInfo.at) return '✓ Synced ' + new Date(syncInfo.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    return 'Not synced yet.';
  }
  function renderSync() {
    const el = document.getElementById('syncStatus');
    if (el) { el.textContent = syncText(); el.className = 'hint sync ' + syncInfo.state; }
    const dot = document.getElementById('acctBtn');
    if (dot) dot.dataset.state = loggedIn() ? syncInfo.state : 'out';
  }

  // ---- After logging in: decide what to do with a logbook already on this phone ----
  function choose(title, text, options) {
    return new Promise((resolve) => {
      openModal(title, `<p>${text}</p><div class="stack">${options.map((o, i) =>
        `<button class="btn ${o.style || ''}" data-choice="${i}">${esc(o.label)}</button>`).join('')}</div>`);
      $('#modalBody').querySelectorAll('[data-choice]').forEach((b) =>
        b.addEventListener('click', () => { closeModal(); resolve(options[Number(b.dataset.choice)].value); }));
    });
  }
  async function afterLogin(isNewAccount, name) {
    const uid = SESSION.user.id;
    const localCount = Object.keys(S.entries).length;
    if (S.meta.owner && S.meta.owner !== uid && localCount) {
      const c = await choose('Another logbook is on this phone',
        `This phone has ${localCount} entr${localCount === 1 ? 'y' : 'ies'} from a different account. What should happen to them?`,
        [{ label: 'Replace them with my account\'s logbook', value: 'replace', style: 'gold' },
         { label: 'Cancel and log out', value: 'cancel', style: 'ghost' }]);
      if (c === 'cancel') { await logout(true, true); return; }
      S = { ...clone(DEFAULT), draft: null };
    } else if (!S.meta.owner && localCount && !isNewAccount) {
      const c = await choose('Keep entries on this phone?',
        `You have ${localCount} entr${localCount === 1 ? 'y' : 'ies'} saved on this phone without an account.`,
        [{ label: 'Add them to my account', value: 'merge', style: 'gold' },
         { label: 'Remove them, use my account only', value: 'replace', style: 'ghost' }]);
      if (c === 'replace') S = { ...clone(DEFAULT), draft: S.draft };
    }
    if (name && !S.profile.name) { S.profile.name = name; S.meta.profileAt = Date.now(); }
    S.meta.owner = uid; save(true);
    await syncNow();
    if (S.profile.start) tab = 'write';
    render();
  }

  async function logout(removeLocal, silent) {
    if (dirty && navigator.onLine) await syncNow(true);
    const t = SESSION && SESSION.access_token;
    setSession(null);
    if (t && navigator.onLine) authFetch('logout', { bearer: t }).catch(() => {});
    syncInfo.state = 'idle'; syncInfo.at = 0;
    try { localStorage.removeItem(LASTSYNC_KEY); } catch {}
    if (removeLocal) S = clone(DEFAULT);
    save(true); render();
    if (!silent) toast(removeLocal ? 'Logged out and removed the logbook from this phone.' : 'Logged out. Your logbook is still on this phone.');
  }

  // ---- Auth screens (shown in the bottom sheet) ----
  function authForm(mode) {
    const pw = (id, ac) => `<div class="pw-wrap"><input id="${id}" type="password" required minlength="8" autocomplete="${ac}" /><button type="button" class="pw-toggle" data-act="pwToggle" data-for="${id}">Show</button></div>`;
    const titles = { signup: 'Create your account', login: 'Log in', forgot: 'Reset your password', newpw: 'Choose a new password' };
    const forms = {
      signup: `<p class="hint" style="margin-top:0">Free. Backs up your logbook and lets you use it on any phone.</p>
        <label for="a_name">Full name</label><input id="a_name" autocomplete="name" required />
        <label for="a_email">Email</label><input id="a_email" type="email" inputmode="email" autocomplete="email" required />
        <label for="a_pw">Password <span class="opt">(at least 8 characters)</span></label>${pw('a_pw', 'new-password')}
        <div id="authErr"></div>
        <button class="btn" type="submit" style="margin-top:14px">Create account</button>
        <p class="hint center">Already have an account? <a href="#" data-act="authMode" data-mode="login">Log in</a></p>`,
      login: `<label for="a_email">Email</label><input id="a_email" type="email" inputmode="email" autocomplete="email" required />
        <label for="a_pw">Password</label>${pw('a_pw', 'current-password')}
        <div id="authErr"></div>
        <button class="btn" type="submit" style="margin-top:14px">Log in</button>
        <p class="hint center"><a href="#" data-act="authMode" data-mode="forgot">Forgot password?</a> · <a href="#" data-act="authMode" data-mode="signup">Create an account</a></p>`,
      forgot: `<p class="hint" style="margin-top:0">We'll email you a link to set a new password.</p>
        <label for="a_email">Email</label><input id="a_email" type="email" inputmode="email" autocomplete="email" required />
        <div id="authErr"></div>
        <button class="btn" type="submit" style="margin-top:14px">Send reset link</button>
        <p class="hint center"><a href="#" data-act="authMode" data-mode="login">Back to log in</a></p>`,
      newpw: `<label for="a_pw">New password <span class="opt">(at least 8 characters)</span></label>${pw('a_pw', 'new-password')}
        <div id="authErr"></div>
        <button class="btn" type="submit" style="margin-top:14px">Save new password</button>`
    };
    openModal(titles[mode], `<form id="authForm" data-mode="${mode}" novalidate>${forms[mode]}</form>`);
    setTimeout(() => { const f = $('#authForm input'); if (f) f.focus(); }, 50);
  }
  function authError(msg, ok) { const el = $('#authErr'); if (el) el.innerHTML = `<div class="notice ${ok ? 'ok' : 'err'}">${esc(msg)}</div>`; }

  async function submitAuth(form) {
    const mode = form.dataset.mode;
    const v = (id) => { const el = form.querySelector('#' + id); return el ? el.value.trim() : ''; };
    const email = v('a_email'), password = form.querySelector('#a_pw') ? form.querySelector('#a_pw').value : '', name = v('a_name');
    if (mode !== 'newpw' && !/^\S+@\S+\.\S+$/.test(email)) return authError('Enter a valid email address.');
    if ((mode === 'signup' || mode === 'newpw' || mode === 'login') && !password) return authError('Enter your password.');
    if ((mode === 'signup' || mode === 'newpw') && password.length < 8) return authError('Use at least 8 characters for your password.');
    if (mode === 'signup' && !name) return authError('Enter your name.');
    if (!navigator.onLine) return authError("You're offline. Connect to the internet to " + (mode === 'login' ? 'log in.' : 'continue.'));
    const btn = form.querySelector('button[type=submit]'); const label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Please wait…';
    try {
      if (mode === 'signup') {
        const d = await authFetch('signup', { query: redirectTo(), body: { email, password, data: { full_name: name } } });
        if (d.access_token) { setSession(d); closeModal(); toast('Welcome to LogBuddy!'); await afterLogin(true, name); }
        else {
          if (!S.profile.name) { S.profile.name = name; S.meta.profileAt = Date.now(); save(true); }
          form.innerHTML = `<div class="notice ok"><b>Check your email.</b><br>We sent a confirmation link to ${esc(email)}. Open it on this phone to finish creating your account. Check your spam folder if you can't find it.</div>
            <button class="btn ghost" type="button" data-act="authMode" data-mode="login">I've confirmed — log in</button>`;
        }
      } else if (mode === 'login') {
        const d = await authFetch('token', { query: '?grant_type=password', body: { email, password } });
        setSession(d); closeModal(); toast('Logged in.'); await afterLogin(false);
      } else if (mode === 'forgot') {
        await authFetch('recover', { query: redirectTo(), body: { email } });
        authError('If an account exists for that email, a reset link is on its way. Open it on this phone.', true);
      } else if (mode === 'newpw') {
        await authFetch('user', { method: 'PUT', bearer: await accessToken(), body: { password } });
        closeModal(); toast('Password updated. You are logged in.'); await afterLogin(false);
      }
    } catch (e) {
      authError(e instanceof TypeError ? 'Could not reach the account server. Check your connection.' : e.message);
    } finally { if (btn.isConnected) { btn.disabled = false; btn.textContent = label; } }
  }

  // Links from confirmation / reset emails come back as  /#access_token=...&type=signup|recovery
  async function handleAuthRedirect() {
    if (!location.hash || !/access_token=|error=/.test(location.hash)) return;
    const p = new URLSearchParams(location.hash.slice(1));
    closeModal();
    history.replaceState(null, '', location.pathname + location.search);
    if (p.get('error')) { toast((p.get('error_description') || 'That link is invalid or has expired.').replace(/\+/g, ' ')); return; }
    if (!accountsOn()) return;
    setSession({ access_token: p.get('access_token'), refresh_token: p.get('refresh_token'), expires_at: p.get('expires_at'), expires_in: p.get('expires_in') });
    try { const u = await authFetch('user', { method: 'GET', bearer: SESSION.access_token }); SESSION.user = { id: u.id, email: u.email }; writeJSON(SESSION_KEY, SESSION); }
    catch { setSession(null); toast('That link has expired. Please log in.'); return; }
    if (p.get('type') === 'recovery') { tab = 'profile'; render(); authForm('newpw'); }
    else { toast('Email confirmed. You are logged in!'); await afterLogin(true); }
  }

  function accountCard() {
    if (!accountsOn()) {
      return `<div class="card"><h2>Account</h2><p class="hint" style="margin-top:0">Accounts aren't switched on for this copy of LogBuddy yet. The app owner can turn them on by adding Supabase settings (see README). Until then your logbook is saved on this phone. Use Backup below to keep it safe.</p></div>`;
    }
    if (!loggedIn()) {
      return `<div class="card account-card"><h2>Account</h2>
        <p class="hint" style="margin-top:0">Create a free account to back up your logbook and use it on more than one phone. You can keep using LogBuddy without one.</p>
        <div class="row"><button class="btn" data-act="authOpen" data-mode="signup">Create account</button><button class="btn ghost" data-act="authOpen" data-mode="login">Log in</button></div>
      </div>`;
    }
    return `<div class="card account-card"><h2>Account</h2>
      <p style="margin:0">Logged in as <b>${esc(SESSION.user.email)}</b></p>
      <div id="syncStatus" class="hint sync ${syncInfo.state}">${esc(syncText())}</div>
      <div class="row" style="margin-top:12px"><button class="btn subtle sm" data-act="syncNow">⟳ Sync now</button><button class="btn ghost sm" data-act="logout">Log out</button></div>
      <button class="btn danger sm" style="margin-top:10px;width:100%" data-act="deleteCloud">Delete my cloud copy</button>
    </div>`;
  }

  // ---------------- Dates & weeks ----------------
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const today = () => iso(new Date());
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
  const monday = (s) => { const d = parse(s); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return iso(d); };
  const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);
  const longDate = (s) => parse(s).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const shortDate = (s) => parse(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const dayName = (s) => parse(s).toLocaleDateString('en-GB', { weekday: 'short' });

  function startDate() {
    if (S.profile.start) return S.profile.start;
    const dates = Object.keys(S.entries).sort();
    return dates[0] || today();
  }
  const weekIndex = (s) => Math.floor(daysBetween(monday(startDate()), monday(s)) / 7);
  const weekNo = (s) => weekIndex(s) + 1 + S.settings.weekOffset;
  const firstWeekNo = () => 1 + S.settings.weekOffset;
  const weekMonday = (n) => addDays(monday(startDate()), (n - 1 - S.settings.weekOffset) * 7);
  const weekDays = (n) => Array.from({ length: Number(S.settings.workDays) === 6 ? 6 : 5 }, (_, i) => addDays(weekMonday(n), i));
  const weekRange = (n) => { const d = weekDays(n); return `${shortDate(d[0])} – ${shortDate(d[d.length - 1])} ${parse(d[d.length - 1]).getFullYear()}`; };
  const wkKey = (n) => weekMonday(n); // weekly summaries are keyed by the week's Monday, so renumbering never loses them
  const inTraining = (s) => !((S.profile.start && s < S.profile.start) || (S.profile.end && s > S.profile.end));

  function dayStatus(s) {
    const e = S.entries[s];
    if (e && e.activities) return 'done';
    if (e) return 'note';
    if (!inTraining(s)) return 'na';
    if (s > today()) return 'future';
    return 'missing';
  }
  function lastWeekNo() {
    let lastDay = today();
    if (S.profile.end && S.profile.end < lastDay) lastDay = S.profile.end;
    let n = Math.max(firstWeekNo(), weekNo(lastDay));
    for (const d of Object.keys(S.entries)) n = Math.max(n, weekNo(d));
    return n;
  }
  function nextWorkDay(s) {
    let d = addDays(s, 1);
    const six = Number(S.settings.workDays) === 6;
    while (parse(d).getDay() === 0 || (!six && parse(d).getDay() === 6)) d = addDays(d, 1);
    return d;
  }

  // ---------------- Helpers ----------------
  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const words = (s) => (String(s || '').trim().match(/\S+/g) || []).length;
  let toastTimer;
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
  }
  function getPath(path) { return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), S); }
  function setPath(path, value) {
    const keys = path.split('.'); let o = S;
    keys.slice(0, -1).forEach((k) => { if (o[k] == null) o[k] = {}; o = o[k]; });
    o[keys[keys.length - 1]] = value;
  }

  // ---------------- AI ----------------
  async function ai(payload) {
    if (!navigator.onLine) throw new Error("You're offline. Your note is safe — generate the entry when you're back online.");
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    try {
      const r = await fetch('/api/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-app-passcode': S.settings.passcode || '', ...(loggedIn() ? { authorization: 'Bearer ' + ((await accessToken()) || '') } : {}) },
        body: JSON.stringify(payload),
        signal: ctrl.signal
      });
      let data = {};
      try { data = await r.json(); } catch {}
      if (!r.ok) {
        if (r.status === 404 || r.status === 405) throw new Error('The AI server could not be found. Run the app with "node server.js" or deploy it (see README).');
        throw new Error(data.error || 'Something went wrong. Please try again.');
      }
      return data;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('The AI took too long to answer. Check your connection and try again.');
      if (e instanceof TypeError) throw new Error('Could not reach the server. Check your internet connection and try again.');
      throw e;
    } finally { clearTimeout(timer); }
  }
  function recentOpenings(exceptDate) {
    return Object.values(S.entries)
      .filter((e) => e.activities && e.date !== exceptDate)
      .sort((a, b) => (a.date < b.date ? 1 : -1))
      .slice(0, 5)
      .map((e) => e.activities.split(/(?<=[.!?])\s/)[0].split(/\s+/).slice(0, 14).join(' '));
  }
  function payloadFor(d, extra) {
    return { note: d.note, answers: d.answers || {}, date: d.date, dateLabel: longDate(d.date), avoid: recentOpenings(d.date), ...extra };
  }

  // ---------------- Draft flow ----------------
  function newDraft(date) {
    return { date: date || today(), note: '', answers: { tools: '', problem: '', learned: '' }, step: 'note', activities: '', skills: '', editing: false };
  }
  function ensureDraft() { if (!S.draft) S.draft = newDraft(); return S.draft; }
  let busy = false; let lastError = '';

  async function generate(mode, tone) {
    const d = S.draft;
    if (!d || !d.note.trim()) { toast('Type a note first.'); return; }
    d.step = 'review'; busy = true; lastError = ''; save(); render();
    try {
      const out = mode === 'rewrite'
        ? await ai(payloadFor(d, { action: 'rewrite', tone, current: { activities: d.activities, skills: d.skills } }))
        : await ai(payloadFor(d, { action: 'daily', tone }));
      d.activities = out.activities; d.skills = out.skills;
    } catch (e) { lastError = e.message; }
    busy = false; save(); render();
  }

  function saveEntry() {
    const d = S.draft;
    if (!d.activities.trim()) { toast('The entry is empty.'); return; }
    S.entries[d.date] = { date: d.date, note: d.note, answers: d.answers, activities: d.activities.trim(), skills: d.skills.trim(), savedAt: Date.now() };
    const saved = d.date;
    S.draft = { ...newDraft(nextWorkDay(saved)), justSaved: saved };
    save(); render(); window.scrollTo(0, 0);
  }
  function saveNoteOnly() {
    const d = S.draft;
    if (!d.note.trim()) { toast('Type a note first.'); return; }
    const prev = S.entries[d.date];
    if (prev && prev.activities && !confirm('This will replace the saved entry for this date with just your note. Continue?')) return;
    S.entries[d.date] = { date: d.date, note: d.note, answers: d.answers, activities: '', skills: '', savedAt: Date.now() };
    S.draft = { ...newDraft(nextWorkDay(d.date)), justSaved: d.date, noteOnly: true };
    lastError = ''; save(); render();
  }
  function openEntry(date, thenGenerate) {
    const e = S.entries[date];
    if (S.draft && S.draft.note && S.draft.date !== date && !S.draft.editing && !confirm('You have an unsaved note for ' + longDate(S.draft.date) + '. Replace it?')) return;
    S.draft = e
      ? { date, note: e.note || '', answers: { tools: '', problem: '', learned: '', ...(e.answers || {}) }, activities: e.activities, skills: e.skills, step: e.activities ? 'review' : 'questions', editing: true }
      : newDraft(date);
    lastError = '';
    go('write');
    if (thenGenerate) generate('daily');
  }

  // ---------------- Speech ----------------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null;
  function toggleMic(btn) {
    const field = document.getElementById(btn.dataset.mic);
    if (!SR) { toast("Voice typing isn't supported in this browser. Try Chrome on Android."); return; }
    if (rec) { rec.stop(); return; }
    rec = new SR(); rec.lang = 'en-NG'; rec.interimResults = true; rec.continuous = true;
    const base = field.value.trim(); let finalText = '';
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript.trim() + ' '; else interim += r[0].transcript;
      }
      field.value = (base ? base + ' ' : '') + finalText + interim;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    rec.onerror = (e) => { if (e.error === 'not-allowed') toast('Microphone permission was denied.'); else if (e.error !== 'aborted' && e.error !== 'no-speech') toast('Voice typing stopped: ' + e.error); };
    rec.onend = () => { rec = null; btn.classList.remove('on'); btn.textContent = '🎤'; };
    try { rec.start(); btn.classList.add('on'); btn.textContent = '■'; } catch { rec = null; }
  }
  const micBtn = (id) => `<button class="mic" type="button" data-act="mic" data-mic="${id}" aria-label="Voice typing">🎤</button>`;

  // ---------------- Views ----------------
  let tab = 'write';
  function go(t) { tab = t; if (rec) rec.stop(); render(); window.scrollTo(0, 0); }

  function stepsBar(n) { return `<div class="steps">${[1, 2, 3].map((i) => `<span class="${i <= n ? 'on' : ''}"></span>`).join('')}</div>`; }

  function viewWrite() {
    const d = ensureDraft();
    let html = '';
    if (d.justSaved) {
      html += `<div class="notice ok">${d.noteOnly ? 'Note saved for' : 'Entry saved for'} <b>${esc(longDate(d.justSaved))}</b>.${d.noteOnly ? ' Generate it from the Logbook when you are online.' : ''}</div>`;
    }
    if (!S.profile.start) html += `<div class="notice warn">Set your training start date on the <a href="#" data-act="tab" data-tab="profile">Profile</a> page so your weeks line up.</div>`;

    if (d.step === 'note') {
      const existing = S.entries[d.date];
      html += heroCard();
      html += `<h1>What did you do today?</h1><p class="sub">A few words is enough. LogBuddy turns it into a proper logbook entry.</p>
      ${stepsBar(1)}
      <div class="card">
        <label for="date">Date</label>
        <input type="date" id="date" data-bind="draft.date" data-rerender value="${esc(d.date)}" max="${addDays(today(), 7)}" />
        <div class="hint">${esc(longDate(d.date))} · Week ${weekNo(d.date)}</div>
        ${existing ? `<div class="notice warn">You already saved ${existing.activities ? 'an entry' : 'a note'} for this day. Saving again will replace it. <a href="#" data-act="open" data-date="${d.date}">Open the saved one</a></div>` : ''}
        <label for="note">Your note</label>
        <div class="note-wrap">
          <textarea id="note" data-bind="draft.note" placeholder="e.g. picture verification, audio verification, wrote scripts, tested scripts">${esc(d.note)}</textarea>
          ${micBtn('note')}
        </div>
        <div class="hint">Tap 🎤 to speak instead of typing. Your note saves automatically.</div>
      </div>
      <button class="btn" data-act="toQuestions">Next</button>`;
    }

    if (d.step === 'questions') {
      const a = d.answers;
      html += `<h1>A few quick questions</h1><p class="sub">All optional. Answers make your entry more specific. Skip any you like.</p>
      ${stepsBar(2)}
      <div class="card">
        <div class="hint" style="margin-top:0"><b>${esc(longDate(d.date))}</b> — “${esc(d.note)}”</div>
        <label for="q1">Which tools or software did you use? <span class="opt">(optional)</span></label>
        <div class="note-wrap"><input id="q1" data-bind="draft.answers.tools" value="${esc(a.tools)}" placeholder="e.g. Python, Excel, Audacity" />${micBtn('q1')}</div>
        <label for="q2">Any problem you ran into, and how you solved it? <span class="opt">(optional)</span></label>
        <div class="note-wrap"><textarea id="q2" data-bind="draft.answers.problem" style="min-height:80px" placeholder="e.g. some audio files were corrupted, so I flagged them and re-requested them">${esc(a.problem)}</textarea>${micBtn('q2')}</div>
        <label for="q3">What did you learn? <span class="opt">(optional)</span></label>
        <div class="note-wrap"><textarea id="q3" data-bind="draft.answers.learned" style="min-height:80px" placeholder="e.g. how to check image metadata">${esc(a.learned)}</textarea>${micBtn('q3')}</div>
      </div>
      <div class="stack">
        <button class="btn" data-act="generate">✨ Write my entry</button>
        <div class="row">
          <button class="btn ghost" data-act="toNote">Back</button>
          <button class="btn subtle" data-act="noteOnly">Save note for later</button>
        </div>
      </div>`;
    }

    if (d.step === 'review') {
      html += `<h1>${d.editing ? 'Edit entry' : 'Review your entry'}</h1><p class="sub">Read it carefully. Your supervisor signs off on this, so make sure it matches what you actually did.</p>
      ${stepsBar(3)}`;
      if (busy) {
        html += `<div class="card loading"><div class="spinner"></div>Writing your logbook entry…<br><small>This usually takes a few seconds.</small></div>`;
      } else if (lastError && !d.activities) {
        html += `<div class="notice err"><b>Couldn't write the entry.</b><br>${esc(lastError)}</div>
        <p class="sub">Don't worry, your note is saved.</p>
        <div class="stack">
          <button class="btn" data-act="generate">Try again</button>
          <button class="btn subtle" data-act="noteOnly">Save note for later</button>
          <button class="btn ghost" data-act="toNote">Back to my note</button>
        </div>`;
      } else {
        if (lastError) html += `<div class="notice err">${esc(lastError)} Your current text is unchanged.</div>`;
        html += `<div class="card">
          <div class="entry-head"><h2>${esc(longDate(d.date))}</h2><span class="wc">Week ${weekNo(d.date)}</span></div>
          <label for="act">Activities <span class="wc" id="wc">${words(d.activities)} words</span></label>
          <textarea id="act" class="big" data-bind="draft.activities" data-wc="wc">${esc(d.activities)}</textarea>
          <label for="skl">Skills and knowledge gained</label>
          <textarea id="skl" data-bind="draft.skills" style="min-height:70px">${esc(d.skills)}</textarea>
          <label>Adjust with AI</label>
          <div class="chips">
            <button class="chip" data-act="tone" data-tone="formal">More formal</button>
            <button class="chip" data-act="tone" data-tone="simpler">Simpler</button>
            <button class="chip" data-act="tone" data-tone="shorter">Shorter</button>
            <button class="chip" data-act="tone" data-tone="longer">Longer</button>
            <button class="chip gold" data-act="generate">↻ Regenerate</button>
          </div>
          <div class="hint">Your note: “${esc(d.note)}” · <a href="#" data-act="toNote">edit note</a></div>
        </div>
        <div class="stack">
          <button class="btn gold" data-act="saveEntry">✓ Save entry</button>
          ${d.editing && S.entries[d.date] ? `<div class="row">
            <button class="btn subtle sm" data-act="exportPdf" data-scope="day" data-date="${d.date}">PDF</button>
            <button class="btn subtle sm" data-act="exportText" data-scope="day" data-date="${d.date}">Copy text</button>
            <button class="btn danger sm" data-act="deleteEntry" data-date="${d.date}">Delete</button>
          </div>` : ''}
          <button class="btn ghost" data-act="discard">${d.editing ? 'Close without saving' : 'Discard'}</button>
        </div>`;
      }
    }
    return html;
  }

  // Greeting card with a ring showing how many days of this week are logged.
  function heroCard() {
    const first = (S.profile.name || '').trim().split(/\s+/)[0];
    const n = weekNo(today());
    const days = weekDays(n).filter((d) => dayStatus(d) !== 'na');
    const done = days.filter((d) => dayStatus(d) === 'done').length;
    const total = days.length || 5;
    let missing = 0;
    for (let w = firstWeekNo(); w <= n; w++) weekDays(w).forEach((d) => { if (dayStatus(d) === 'missing') missing++; });
    const hour = new Date().getHours();
    const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
    const C = 2 * Math.PI * 46, off = C * (1 - Math.min(1, done / total));
    return `<div class="hero">
      <div class="hero-text">
        <p class="hi">${esc(greet)}${first ? ', ' + esc(first) : ''} 👋</p>
        <p class="when">${esc(parse(today()).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }))} · Week ${n}</p>
        ${S.profile.start
          ? `<a class="hero-pill" href="#" data-act="tab" data-tab="progress">${missing ? `${missing} day${missing > 1 ? 's' : ''} to catch up →` : 'All caught up ✓'}</a>`
          : `<a class="hero-pill" href="#" data-act="tab" data-tab="profile">Set your start date →</a>`}
      </div>
      <div class="ring" aria-label="${done} of ${total} days logged this week">
        <svg viewBox="0 0 108 108"><circle class="track" cx="54" cy="54" r="46" fill="none" stroke-width="10"/>
          <circle class="val" cx="54" cy="54" r="46" fill="none" stroke-width="10" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}"/></svg>
        <div class="num"><b>${done}/${total}</b><small>this week</small></div>
      </div>
    </div>`;
  }

  function viewLogbook() {
    const dates = Object.keys(S.entries).sort();
    let html = `<h1>Logbook</h1><p class="sub">Your entries grouped by training week. Tap an entry to edit it.</p>`;
    if (!dates.length) {
      return html + `<div class="card"><p>No entries yet.</p><button class="btn" data-act="tab" data-tab="write">Write your first entry</button></div>`;
    }
    html += `<div class="row" style="margin-bottom:14px">
      <button class="btn subtle sm" data-act="exportPdf" data-scope="all">⤓ Whole logbook PDF</button>
      <button class="btn subtle sm" data-act="exportText" data-scope="all">Copy all as text</button>
    </div>`;
    const weeks = {};
    dates.forEach((d) => { (weeks[weekNo(d)] ||= []).push(d); });
    Object.keys(weeks).map(Number).sort((a, b) => b - a).forEach((n) => {
      const list = weeks[n];
      const done = list.filter((d) => S.entries[d].activities);
      const w = S.weekly[wkKey(n)];
      html += `<div class="card week">
        <div class="week-head"><div><h3>Week ${n}</h3><div class="range">${esc(weekRange(n))}</div></div>
          <span class="tag ${done.length >= weekDays(n).length ? 'ok' : 'warn'}">${done.length}/${weekDays(n).length} days</span></div>
        <div class="week-body">
          ${list.map((d) => {
            const e = S.entries[d];
            return `<div class="day-item">
              <div class="title"><a href="#" data-act="open" data-date="${d}">${esc(longDate(d))}</a>
                ${e.activities ? '<span class="tag ok">Done</span>' : '<span class="tag warn">Note only</span>'}</div>
              <div class="preview">${esc(e.activities || '“' + e.note + '”')}</div>
              ${e.activities
                ? `<div class="chips"><button class="chip" data-act="open" data-date="${d}">Edit</button><button class="chip" data-act="exportPdf" data-scope="day" data-date="${d}">PDF</button><button class="chip" data-act="exportText" data-scope="day" data-date="${d}">Text</button></div>`
                : `<button class="btn sm" data-act="openGen" data-date="${d}">✨ Generate entry</button>`}
            </div>`;
          }).join('')}
          ${done.length ? `<div class="summary-box">
            <div class="entry-head"><h3>Weekly summary</h3>${w ? `<span class="wc" id="wwc${n}">${words(w.summary)} words</span>` : ''}</div>
            ${w ? `<textarea data-bind="weekly.${wkKey(n)}.summary" data-wc="wwc${n}" style="margin-top:8px;min-height:150px">${esc(w.summary)}</textarea>
                   <div class="hint">Supervisor's comment: ____________________ (left blank for your supervisor)</div>` : `<p class="hint">Generate a summary paragraph from this week's saved entries.</p>`}
            <div class="chips" style="margin-top:10px">
              <button class="chip gold" data-act="weekly" data-week="${n}" ${busyWeek === n ? 'disabled' : ''}>${busyWeek === n ? 'Writing…' : w ? '↻ Regenerate summary' : '✨ Generate weekly summary'}</button>
              <button class="chip" data-act="exportPdf" data-scope="week" data-week="${n}">Week PDF</button>
              <button class="chip" data-act="exportText" data-scope="week" data-week="${n}">Week text</button>
            </div>
            ${weekErr[n] ? `<div class="notice err">${esc(weekErr[n])}</div>` : ''}
          </div>` : ''}
        </div></div>`;
    });
    return html;
  }

  let busyWeek = null; const weekErr = {};
  async function genWeekly(n) {
    const entries = Object.values(S.entries).filter((e) => e.activities && weekNo(e.date) === n).sort((a, b) => (a.date < b.date ? -1 : 1));
    if (!entries.length) return;
    busyWeek = n; delete weekErr[n]; render();
    try {
      const out = await ai({ action: 'weekly', week: n, entries: entries.map((e) => ({ dateLabel: longDate(e.date), activities: e.activities, skills: e.skills })) });
      S.weekly[wkKey(n)] = { summary: out.summary, savedAt: Date.now() }; save();
    } catch (e) { weekErr[n] = e.message; }
    busyWeek = null; render();
  }

  function viewProgress() {
    let html = `<h1>Progress</h1><p class="sub">See which days are done and which are still missing.</p>`;
    if (!S.profile.start) {
      html += `<div class="notice warn">Set your training start date on the <a href="#" data-act="tab" data-tab="profile">Profile</a> page to see your progress by week.</div>`;
      if (!Object.keys(S.entries).length) return html;
    }
    const first = firstWeekNo(), last = lastWeekNo();
    let expected = 0, done = 0, notes = 0;
    const rows = [];
    for (let n = last; n >= first; n--) {
      const chips = weekDays(n).map((d) => {
        const st = dayStatus(d);
        if (st !== 'na' && st !== 'future') expected++;
        if (st === 'done') done++;
        if (st === 'note') notes++;
        const label = `<span>${dayName(d)}</span><small>${parse(d).getDate()}</small>`;
        return st === 'na' ? `<span class="dchip na">${label}</span>` : `<button class="dchip ${st}" data-act="open" data-date="${d}" title="${esc(longDate(d))}">${label}</button>`;
      }).join('');
      const cur = weekNo(today()) === n;
      rows.push(`<div class="pweek ${cur ? 'current' : ''}"><div class="wl">Week ${n}<small>${cur ? 'this week' : shortDate(weekMonday(n))}</small></div><div class="days">${chips}</div></div>`);
    }
    const pct = expected ? Math.round((done / expected) * 100) : 0;
    const missing = Math.max(0, expected - done - notes);
    const curNo = weekNo(today());
    html += `<div class="stats">
      <div class="stat"><b>${done}</b><span>days done</span></div>
      <div class="stat"><b>${missing}</b><span>missing</span></div>
      <div class="stat"><b>${curNo}</b><span>current week</span></div>
    </div>
    <div class="bar"><i style="width:${pct}%"></i></div>
    ${notes ? `<div class="notice warn">${notes} day${notes > 1 ? 's have' : ' has'} a note but no entry yet. Tap the gold days to generate them.</div>` : ''}
    <div class="card">${rows.join('')}
      <div class="legend"><span><i style="background:var(--grad)"></i>Done</span><span><i style="background:var(--gold)"></i>Note only</span><span><i style="background:var(--bad-soft);border:1px dashed var(--bad)"></i>Missing</span><span><i style="background:var(--future-bg)"></i>Upcoming</span></div>
      <div class="hint">Tap any day to write or edit it.</div>
    </div>
    <div class="card">
      <h2>Week numbering</h2>
      <p class="hint" style="margin-top:0">If your official logbook says you're in a later week than shown (for example, you're starting from Week 2), set it here.</p>
      <label for="curweek">I am currently in Week</label>
      <div class="row"><input id="curweek" type="number" min="1" max="60" inputmode="numeric" value="${curNo}" /><button class="btn sm" data-act="setWeek">Apply</button></div>
      <div class="hint">Your start date's week is counted as Week ${firstWeekNo()}.</div>
    </div>`;
    return html;
  }

  function viewProfile() {
    const p = S.profile, st = S.settings;
    const f = (key, label, type = 'text', ph = '') => `<label for="p_${key}">${label}</label><input id="p_${key}" type="${type}" data-bind="profile.${key}" ${type === 'date' ? 'data-rerender-blur' : ''} value="${esc(p[key])}" placeholder="${esc(ph)}" />`;
    return `<h1>Profile</h1><p class="sub">Used on your exports.${loggedIn() ? ' Synced to your account.' : ' Saved on this device.'}</p>
    ${accountCard()}
    <div class="card">
      ${f('name', 'Full name', 'text', 'e.g. Adaeze Okafor')}
      ${f('matric', 'Matric number', 'text', 'e.g. ENG/2021/045')}
      ${f('institution', 'Institution', 'text', 'e.g. University of Lagos')}
      ${f('department', 'Department', 'text', 'e.g. Computer Engineering')}
      ${f('company', 'Company / place of attachment')}
      ${f('supervisor', "Industry supervisor's name")}
    </div>
    <div class="card">
      <h2>Training period</h2>
      ${f('start', 'Training start date', 'date')}
      ${f('end', 'Training end date', 'date')}
      <label for="workdays">Working days</label>
      <select id="workdays" data-bind="settings.workDays" data-num data-rerender>
        <option value="5" ${Number(st.workDays) !== 6 ? 'selected' : ''}>Monday – Friday</option>
        <option value="6" ${Number(st.workDays) === 6 ? 'selected' : ''}>Monday – Saturday</option>
      </select>
    </div>
    <div class="card">
      <h2>Appearance</h2>
      <label for="theme">Theme</label>
      <select id="theme">
        ${[['system', 'Match my phone'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<option value="${v}" ${themeChoice() === v ? 'selected' : ''}>${l}</option>`).join('')}
      </select>
      <div class="hint">You can also switch any time with the ☾ / ☀ button at the top.</div>
    </div>
    <div class="card">
      <h2>AI access</h2>
      <label for="pass">App passcode <span class="opt">(only if you set APP_PASSCODE on your server)</span></label>
      <input id="pass" type="password" autocomplete="off" data-bind="settings.passcode" value="${esc(st.passcode)}" />
    </div>
    <div class="card">
      <h2>Backup</h2>
      <p class="hint" style="margin-top:0">Your logbook is stored in this browser. Download a backup now and then, especially before clearing your browser or changing phones.</p>
      <div class="stack">
        <button class="btn subtle" data-act="backup">⤓ Download backup</button>
        <label class="btn ghost" style="margin:10px 0 0">⤒ Restore from backup<input type="file" id="restore" accept="application/json,.json" hidden /></label>
        <button class="btn danger" data-act="wipe">Erase all data on this device</button>
      </div>
    </div>`;
  }

  function render() {
    const views = { write: viewWrite, logbook: viewLogbook, progress: viewProgress, profile: viewProfile };
    $('#view').innerHTML = views[tab]();
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  }

  // ---------------- Export ----------------
  function exportModel(scope, opts) {
    let dates = Object.keys(S.entries).filter((d) => S.entries[d].activities).sort();
    if (scope === 'day') dates = dates.filter((d) => d === opts.date);
    if (scope === 'week') dates = dates.filter((d) => weekNo(d) === opts.week);
    const weeks = [];
    dates.forEach((d) => {
      const n = weekNo(d);
      let w = weeks.find((x) => x.n === n);
      if (!w) { w = { n, days: [], summary: scope === 'day' ? '' : (S.weekly[wkKey(n)]?.summary || '') }; weeks.push(w); }
      w.days.push(S.entries[d]);
    });
    return weeks;
  }
  function profileLines() {
    const p = S.profile;
    return [['Name', p.name], ['Matric No.', p.matric], ['Institution', p.institution], ['Department', p.department],
      ['Company', p.company], ['Industry Supervisor', p.supervisor],
      ['Training Period', p.start ? `${longDate(p.start)}${p.end ? ' to ' + longDate(p.end) : ''}` : '']].filter((r) => r[1]);
  }
  function toText(scope, opts) {
    const weeks = exportModel(scope, opts);
    if (!weeks.length) return '';
    const out = ['SIWES LOGBOOK', ''];
    profileLines().forEach(([k, v]) => out.push(`${k}: ${v}`));
    weeks.forEach((w) => {
      out.push('', '========================================', `WEEK ${w.n} (${weekRange(w.n)})`, '========================================');
      w.days.forEach((e) => {
        out.push('', longDate(e.date).toUpperCase(), e.activities, '', `Skills and knowledge gained: ${e.skills}`);
      });
      if (scope !== 'day') {
        out.push('', '--- WEEKLY SUMMARY ---', w.summary || '(not yet written)', '', "Supervisor's comment: ______________________________", '', 'Signature & date: ______________________________');
      }
    });
    return out.join('\n');
  }
  function toPrintHTML(scope, opts) {
    const weeks = exportModel(scope, opts);
    const prof = profileLines().map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('');
    return `<div class="p-cover"><h1>SIWES Logbook${scope === 'week' ? ' — Week ' + opts.week : ''}</h1><table>${prof}</table></div>` +
      weeks.map((w, i) => `<section class="p-week ${i === 0 ? 'first' : ''}">
        <h2>Week ${w.n} <span style="font-weight:normal;font-size:11pt">(${esc(weekRange(w.n))})</span></h2>
        ${w.days.map((e) => `<div class="p-day"><h3>${esc(longDate(e.date))}</h3><p>${esc(e.activities)}</p><p class="p-skills"><b>Skills and knowledge gained:</b> ${esc(e.skills)}</p></div>`).join('')}
        ${scope !== 'day' ? `<div class="p-summary"><h3>Weekly Summary</h3><p>${esc(w.summary || '')}</p>
          <div class="p-sign"><b>Supervisor's comment:</b><div class="line"></div><div class="line"></div><b>Signature &amp; date:</b><div class="line"></div></div></div>` : ''}
      </section>`).join('');
  }
  function exportPdf(scope, opts) {
    const html = toPrintHTML(scope, opts);
    if (!exportModel(scope, opts).length) { toast('No finished entries to export yet.'); return; }
    $('#print-root').innerHTML = html;
    const oldTitle = document.title;
    document.title = scope === 'day' ? `LogBuddy-${opts.date}` : scope === 'week' ? `LogBuddy-Week-${opts.week}` : 'LogBuddy-Logbook';
    const restore = () => { document.title = oldTitle; window.removeEventListener('afterprint', restore); };
    window.addEventListener('afterprint', restore);
    toast('Choose "Save as PDF" in the print dialog.');
    setTimeout(() => window.print(), 300);
  }
  function exportText(scope, opts) {
    const text = toText(scope, opts);
    if (!text) { toast('No finished entries to export yet.'); return; }
    openModal('Copy as text', `<p class="hint" style="margin-top:0">Copy this and transcribe it into your official logbook.</p>
      <textarea class="export-text" id="exportText" readonly>${esc(text)}</textarea>
      <div class="row" style="margin-top:10px"><button class="btn" data-act="copy">Copy to clipboard</button></div>`);
  }
  function openModal(title, body) { $('#modalTitle').textContent = title; $('#modalBody').innerHTML = body; $('#modal').hidden = false; }
  function closeModal() { $('#modal').hidden = true; $('#modalBody').innerHTML = ''; }

  // ---------------- Events ----------------
  document.addEventListener('click', async (ev) => {
    const el = ev.target.closest('[data-act], #tabs button');
    if (!el) return;
    if (el.matches('#tabs button')) { go(el.dataset.tab); return; }
    const act = el.dataset.act;
    if (el.tagName === 'A') ev.preventDefault();
    const d = S.draft;
    switch (act) {
      case 'tab': go(el.dataset.tab); break;
      case 'mic': toggleMic(el); break;
      case 'toQuestions':
        if (!d.note.trim()) { toast('Type or say what you did first.'); $('#note').focus(); return; }
        if (rec) rec.stop();
        d.step = 'questions'; delete d.justSaved; save(); render(); break;
      case 'toNote': if (rec) rec.stop(); d.step = 'note'; lastError = ''; save(); render(); break;
      case 'generate': if (rec) rec.stop(); generate('daily'); break;
      case 'tone': generate('rewrite', el.dataset.tone); break;
      case 'noteOnly': saveNoteOnly(); break;
      case 'saveEntry': saveEntry(); break;
      case 'discard':
        if (!d.editing && d.note && !confirm('Discard this note and entry?')) return;
        S.draft = newDraft(); lastError = ''; save(); render(); break;
      case 'open': openEntry(el.dataset.date); break;
      case 'openGen': openEntry(el.dataset.date, true); break;
      case 'deleteEntry':
        if (!confirm('Delete the entry for ' + longDate(el.dataset.date) + '?')) return;
        delete S.entries[el.dataset.date]; S.deleted[el.dataset.date] = Date.now(); S.draft = newDraft(); save(); render(); toast('Entry deleted.'); break;
      case 'weekly': genWeekly(Number(el.dataset.week)); break;
      case 'exportPdf': exportPdf(el.dataset.scope, { date: el.dataset.date, week: Number(el.dataset.week) }); break;
      case 'exportText': exportText(el.dataset.scope, { date: el.dataset.date, week: Number(el.dataset.week) }); break;
      case 'copy': {
        const t = $('#exportText');
        try { await navigator.clipboard.writeText(t.value); toast('Copied!'); }
        catch { t.select(); document.execCommand('copy'); toast('Copied!'); }
        break;
      }
      case 'setWeek': {
        const n = parseInt($('#curweek').value, 10);
        if (!n || n < 1) { toast('Enter a week number.'); return; }
        const off = n - 1 - weekIndex(today());
        if (off < 0) { toast(`By your start date you're already in Week ${weekIndex(today()) + 1}. Change your start date on Profile instead.`); return; }
        S.settings.weekOffset = off; S.meta.profileAt = Date.now(); save(); render(); toast(`This week is now Week ${n}.`); break;
      }
      case 'backup': {
        const blob = new Blob([JSON.stringify({ ...S, draft: S.draft, exportedAt: new Date().toISOString(), app: 'LogBuddy' }, null, 2)], { type: 'application/json' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `logbuddy-backup-${today()}.json`; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000); break;
      }
      case 'wipe':
        if (!confirm(loggedIn() ? 'Erase the logbook from THIS phone and log out? Your cloud copy is kept, so you can log in again to get it back.' : 'Erase ALL entries and your profile from this device? This cannot be undone.')) return;
        if (loggedIn()) { await logout(true, true); }
        S = clone(DEFAULT); save(true); render(); toast('All data erased from this phone.'); break;
      case 'authOpen': case 'authMode': authForm(el.dataset.mode); break;
      case 'pwToggle': {
        const f = document.getElementById(el.dataset.for);
        f.type = f.type === 'password' ? 'text' : 'password'; el.textContent = f.type === 'password' ? 'Show' : 'Hide'; break;
      }
      case 'syncNow': syncNow(); break;
      case 'logout': {
        const c = await choose('Log out', 'Your logbook is saved in your account. Do you also want to remove it from this phone?', [
          { label: 'Log out, keep it on this phone', value: 'keep', style: 'subtle' },
          { label: 'Log out and remove it from this phone', value: 'remove', style: 'danger' },
          { label: 'Cancel', value: 'cancel', style: 'ghost' }]);
        if (c !== 'cancel') logout(c === 'remove');
        break;
      }
      case 'deleteCloud': {
        if (!confirm('Delete the copy of your logbook stored in the cloud? Entries on this phone stay, but they will sync again next time unless you log out.')) return;
        try {
          const t = await accessToken();
          const r = await fetch(`${CFG.supabaseUrl}/rest/v1/logbooks?user_id=eq.${SESSION.user.id}`, { method: 'DELETE', headers: { apikey: CFG.supabaseKey, authorization: 'Bearer ' + t } });
          if (!r.ok) throw new Error(await restErr(r));
          const c = await choose('Cloud copy deleted', 'Do you want to log out now so it is not uploaded again?', [
            { label: 'Log out and remove from this phone too', value: 'remove', style: 'danger' },
            { label: 'Log out, keep on this phone', value: 'keep', style: 'subtle' },
            { label: 'Stay logged in', value: 'stay', style: 'ghost' }]);
          if (c !== 'stay') logout(c === 'remove'); else { syncInfo.at = 0; renderSync(); }
        } catch (e) { toast(e instanceof TypeError ? 'Could not reach the cloud.' : e.message); }
        break;
      }
    }
  });
  $('#modalClose').addEventListener('click', closeModal);
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });

  document.addEventListener('input', (ev) => {
    const el = ev.target;
    if (!el.dataset || !el.dataset.bind) return;
    let v = el.value;
    if ('num' in el.dataset) v = Number(v);
    if (el.dataset.bind === 'draft.date' && !v) return;
    setPath(el.dataset.bind, v);
    if (/^(profile|settings)\./.test(el.dataset.bind) && el.dataset.bind !== 'settings.passcode') S.meta.profileAt = Date.now();
    if (el.dataset.bind.startsWith('weekly.')) getPath(el.dataset.bind.replace(/\.summary$/, '')).savedAt = Date.now();
    if (el.dataset.wc) { const w = document.getElementById(el.dataset.wc); if (w) w.textContent = words(v) + ' words'; }
    saveSoon();
  });
  document.addEventListener('change', (ev) => {
    const el = ev.target;
    if (el.id === 'theme') { setTheme(el.value); return; }
    if (el.id === 'restore' && el.files[0]) {
      const r = new FileReader();
      r.onload = () => {
        try {
          const data = JSON.parse(r.result);
          if (!data.entries) throw new Error();
          if (!confirm('Replace everything on this device with this backup?')) return;
          S = normalise(data); save(); render(); toast('Backup restored.');
        } catch { toast("That file isn't a LogBuddy backup."); }
      };
      r.readAsText(el.files[0]);
      return;
    }
    if (el.dataset && ('rerender' in el.dataset || 'rerenderBlur' in el.dataset)) { save(); render(); }
  });

  document.addEventListener('submit', (ev) => {
    if (ev.target.id === 'authForm') { ev.preventDefault(); submitAuth(ev.target); }
  });

  // ---------------- Online / install / service worker ----------------
  const setOnline = () => { $('#offline').hidden = navigator.onLine; if (navigator.onLine) syncNow(true); else { syncInfo.state = loggedIn() ? 'offline' : syncInfo.state; renderSync(); } };
  window.addEventListener('online', setOnline); window.addEventListener('offline', setOnline); setOnline();

  let deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; $('#installBtn').hidden = false; });
  $('#installBtn').addEventListener('click', async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; $('#installBtn').hidden = true;
  });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  }

  // ---------------- Theme ----------------
  const THEME_KEY = 'logbuddy-theme'; // 'light' | 'dark' | absent = match phone
  const mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  function themeChoice() { try { return localStorage.getItem(THEME_KEY) || 'system'; } catch { return 'system'; } }
  function applyTheme() {
    const c = themeChoice();
    const t = c === 'system' ? (mq && mq.matches ? 'dark' : 'light') : c;
    document.documentElement.setAttribute('data-theme', t);
    const btn = $('#themeBtn');
    btn.textContent = t === 'dark' ? '☀' : '☾';
    btn.setAttribute('aria-label', t === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
    btn.title = btn.getAttribute('aria-label');
    document.querySelector('meta[name="theme-color"]').setAttribute('content', t === 'dark' ? '#0b0a1f' : '#eef1ff');
  }
  function setTheme(c) {
    try { if (c === 'system') localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, c); } catch {}
    applyTheme();
  }
  $('#themeBtn').addEventListener('click', () => {
    setTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
    if (tab === 'profile') render();
  });
  if (mq && mq.addEventListener) mq.addEventListener('change', () => { if (themeChoice() === 'system') applyTheme(); });
  applyTheme();

  // First visit: send people to Profile to set their start date (and offer an account).
  if (!S.profile.start && !Object.keys(S.entries).length && !(S.draft && S.draft.note)) tab = 'profile';
  render();
  $('#acctBtn').addEventListener('click', () => { if (rec) rec.stop(); go('profile'); if (!loggedIn() && accountsOn()) authForm('login'); });
  (async () => {
    await loadConfig();
    $('#acctBtn').hidden = !accountsOn();
    renderSync();
    await handleAuthRedirect();
    window.addEventListener('hashchange', handleAuthRedirect);
    if (loggedIn()) syncNow(true);
    if (tab === 'profile') render();
  })();
})();
