'use strict';
const sb = supabase.createClient(HYOKA_CONFIG.supabaseUrl, HYOKA_CONFIG.supabaseKey);

const STATUS_LABEL = { preparing: '準備中', self: '自己評価 受付中', primary: '一次評価 期間', final: '最終決定 期間', closed: '締め' };
const ROLE_LABEL = { staff: '一般', evaluator1: '評価者（1次）', evaluator2: '評価者（2次）', hr: '人事', director: '取締役' };
const HR_ROLES = ['hr', 'director'];
const RUBRIC = [
  [5, '異次元', '【他者への波及】自分ができるだけでなく、周囲の手本となり、他者や組織全体のレベルを引き上げている。'],
  [4, '優秀', '【自立＋アルファ】誰の指示も受けずに完璧にこなし、さらに効率化や改善の提案・実行まで行っている。'],
  [3, '標準', '【自立・合格】指示されたことやマニュアル通りの業務を、一人立ちしてミスなく安定してこなせている。'],
  [2, '不十分', '【要支援・あと一歩】部分的にはできているが、時々ミスや漏れがあり、まだサポートや定期的なチェックが必要。'],
  [1, '未習得', '【要指導】知識やスキルが不足しており、常に付きっきりの指導や指示がないと業務が進められない。'],
];
const SALARY_ITEMS = [
  ['base', '基本給'], ['family', '家族'], ['housing', '住宅'], ['qualification', '資格'],
  ['adjustment', '調整'], ['fixed_ot', '固定残業'], ['homecoming', '帰省'],
];

const S = { me: null, periods: [], period: null, criteria: [], facilities: [], view: null, viewArg: null };

// ---------- utilities ----------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const yen = (n) => (n == null || n === '' ? '' : Number(n).toLocaleString('ja-JP'));
const fullName = (e) => e ? `${e.last_name} ${e.first_name}`.trim() : '';
const isHR = () => HR_ROLES.includes(S.me?.role);
const facName = (id) => S.facilities.find((f) => f.id === id)?.name ?? '';
// Sort facilities in their configured order, not alphabetically.
const facSort = (id) => S.facilities.find((f) => f.id === id)?.sort ?? 99;

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = err ? 'err' : ''; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), err ? 6000 : 2500);
}
async function q(p) {
  const { data, error } = await p;
  // A duplicate 社員番号 (unique index) gets a readable message.
  if (error) { toast(error.code === '23505' && /employee_no/.test(error.message) ? 'この社員番号はほかの社員に登録されています' : error.message, true); throw error; }
  return data;
}
function render(html) { $('#app').innerHTML = html; }
// Filter values live in sessionStorage so they survive the re-render after each save.
const filterVal = (key) => sessionStorage.getItem(key) ?? '';
function bindFilters(view, map) {
  for (const [id, key] of Object.entries(map)) {
    const el = $(`#${id}`);
    if (el) el.onchange = () => { sessionStorage.setItem(key, el.value.trim()); go(view); };
  }
}
const optionsHTML = (opts, sel) => opts.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === sel ? 'selected' : ''}>${esc(l)}</option>`).join('');

// Click a column header to sort by it; click again to reverse. Cells may hold inputs, so read their values;
// a td can override its sort value with data-sort. Blank cells always sort last.
function sortable(table, key) {
  if (!table) return;
  const head = table.rows[0];
  const ths = [...head.cells];
  const cellVal = (td) => {
    if (td.dataset.sort != null) return td.dataset.sort;
    const el = td.querySelector('select, input');
    if (!el) return td.innerText.trim();
    if (el.type === 'checkbox') return el.checked ? '1' : '0';
    return el.tagName === 'SELECT' ? el.selectedOptions[0]?.text ?? '' : el.value.trim();
  };
  const num = (s) => { const t = s.replace(/[,+円\s]/g, ''); return t !== '' && !isNaN(t) ? Number(t) : null; };
  const apply = (st) => {
    ths.forEach((th, i) => { if (i === st?.col) th.dataset.dir = st.dir; else delete th.dataset.dir; th.textContent = th.dataset.label + (i === st?.col ? (st.dir === 'asc' ? ' ▲' : ' ▼') : ''); });
    if (!st) return;
    // A row being edited may have a second line (data-sub) that must stay right under it.
    const rows = [...table.rows].slice(1).filter((r) => r.dataset.sub == null);
    const subs = [...table.rows].filter((r) => r.dataset.sub != null);
    rows.sort((a, b) => {
      const va = cellVal(a.cells[st.col]), vb = cellVal(b.cells[st.col]);
      if (!va || !vb) return !va - !vb;
      const na = num(va), nb = num(vb);
      const c = na != null && nb != null ? na - nb : va.localeCompare(vb, 'ja');
      return st.dir === 'asc' ? c : -c;
    });
    head.parentNode.append(...rows);
    subs.forEach((s) => rows.find((r) => r.dataset.id === s.dataset.sub)?.after(s));
  };
  ths.forEach((th, i) => {
    th.dataset.label = th.textContent;
    if (!th.dataset.label) return;
    th.classList.add('sort');
    th.title = 'クリックで並べ替え';
    th.onclick = () => {
      const cur = JSON.parse(sessionStorage.getItem(`sort:${key}`) || 'null');
      const st = { col: i, dir: cur?.col === i && cur.dir === 'asc' ? 'desc' : 'asc' };
      sessionStorage.setItem(`sort:${key}`, JSON.stringify(st));
      apply(st);
    };
  });
  apply(JSON.parse(sessionStorage.getItem(`sort:${key}`) || 'null'));
}
// A CSV saved by Excel may be Shift_JIS rather than UTF-8: fall back when UTF-8 decoding fails.
async function readTextFile(file) {
  const buf = await file.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, ''); }
  catch { return new TextDecoder('shift_jis').decode(buf); }
}
function parseCSV(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}
function downloadCSV(name, rows) {
  const csv = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
  a.download = name; a.click();
}

// ---------- scoring ----------
// Two evaluation tracks: general staff (level x weight + KPI, ranked) and managers (points per level, 100 points, no KPI or rank).
const TRACK_LABEL = { general: '一般', manager: '管理者' };
const trackOf = (e) => e?.eval_track ?? 'general';
const isMgr = (e) => trackOf(e) === 'manager';
const critOf = (track = 'general') => S.criteria.filter((c) => (c.track ?? 'general') === track);
// A review keeps the track of the items it was scored on (as compute_final does), even if the employee's 評価区分 changed later.
const scoredTrack = (...scoresList) => {
  for (const s of scoresList) {
    const c = s && S.criteria.find((x) => String(x.id) in s);
    if (c) return c.track ?? 'general';
  }
  return null;
};
const pointsOf = (c, level) => (c.points ? c.points[level - 1] : level * c.weight);
const maxScore = (criteria) => criteria.reduce((t, c) => t + pointsOf(c, 5), 0);
function sumScores(scores, criteria = critOf()) {
  return criteria.reduce((t, c) => t + (Number(scores?.[c.id]) ? pointsOf(c, Number(scores[c.id])) : 0), 0);
}
function rankOf(total, period = S.period) {
  const rules = [...(period?.rank_rules ?? [])].sort((a, b) => b.min - a.min);
  return rules.find((r) => total >= r.min) ?? null;
}
function kpiFor(facilityId) {
  return S.kpis?.find((k) => k.facility_id === facilityId)?.kpi_score ?? null;
}
function complete(scores, criteria = critOf()) { return criteria.every((c) => scores?.[c.id]); }

// Scores are stored as levels 1..5; the buttons and references show each level's points.
function scaleHTML(name, value, c, { readonly = false, refs = [] } = {}) {
  const opts = [1, 2, 3, 4, 5].map((n) =>
    `<label><input type="radio" name="${name}" value="${n}" ${Number(value) === n ? 'checked' : ''} ${readonly ? 'disabled' : ''}><span>${pointsOf(c, n) / (c.points ? 1 : c.weight)}</span></label>`).join('');
  const refHTML = refs.map(([label, v]) => `<div class="ref">${esc(label)}<br><b>${v ? (c.points ? pointsOf(c, v) : v) : '–'}</b></div>`).join('');
  return `<div class="row">${refHTML}<div class="scale ${readonly ? 'ro' : ''}">${opts}</div></div>`;
}
// opts.actions shows the employee's 主要アクション per item (管理シート); opts.actionsEdit makes them editable.
function criteriaForm(prefix, scores, opts = {}) {
  return (opts.crit ?? critOf()).map((c) => {
    const act = opts.actions?.[c.id];
    const actionHTML = !c.action_label || !(opts.actionsEdit || opts.actions) ? ''
      : `<div class="action"><div class="desc">${esc(c.action_label)}</div>${opts.actionsEdit
        ? `<textarea name="a${c.id}" rows="3">${esc(act)}</textarea>`
        : `<div class="action-text">${act ? esc(act).replace(/\n/g, '<br>') : '<span class="muted">（記入なし）</span>'}</div>`}</div>`;
    return `
    <div class="crit">
      <div><div class="name">${esc(c.name)}${c.points ? ` <span class="chip">${pointsOf(c, 5)}点</span>` : c.weight > 1 ? ` <span class="chip">×${c.weight}</span>` : ''}</div><div class="desc">${esc(c.description)}</div>${c.note ? `<div class="desc note">${esc(c.note)}</div>` : ''}</div>
      ${scaleHTML(`${prefix}${c.id}`, scores?.[c.id], c, { readonly: opts.readonly, refs: (opts.refs ?? []).map(([l, s]) => [l, s?.[c.id]]) })}
      ${actionHTML}
    </div>`;
  }).join('');
}
function readActions(criteria, root = document) {
  const out = {};
  for (const c of criteria) {
    const v = $(`textarea[name="a${c.id}"]`, root)?.value.trim();
    if (v) out[c.id] = v;
  }
  return out;
}
function readScores(prefix, criteria = critOf(), root = document) {
  const out = {};
  for (const c of criteria) {
    const v = $(`input[name="${prefix}${c.id}"]:checked`, root)?.value;
    if (v) out[c.id] = Number(v);
  }
  return out;
}
function rubricHTML(track = 'general') {
  if (track === 'manager') {
    return `<p class="rubric">管理者評価：${critOf('manager').length}項目・${maxScore(critOf('manager'))}点満点。項目ごとに配点が違います（ボタンの数字が点数）。事業所の実績・ランクはなく、昇給額は人事が決めます。</p>`;
  }
  return `<details class="rubric"><summary>評価基準（1〜5の定義）</summary>
    ${RUBRIC.map(([n, t, d]) => `<div><b>${n}（${t}）</b> ${esc(d)}</div>`).join('')}
    <div style="margin-top:6px">ランク：${(S.period?.rank_rules ?? []).map((r) => `<b>${esc(r.rank)}</b> ${r.min}点〜（+${yen(r.up)}円）`).join(' ／ ')}</div>
  </details>`;
}

// ---------- boot / auth ----------
async function boot() {
  // A fresh login (email link or password) starts on the default period and first screen, not on what was open before.
  // Arriving from the 組織図 site (#sso=<one-time token>): sign in as the matching employee, then drop the token from the address bar.
  const sso = location.hash.match(/^#sso=([A-Za-z0-9_-]+)$/);
  if (sso) {
    history.replaceState(null, '', location.pathname + location.search);
    await sb.auth.signOut({ scope: 'local' });
    const { error } = await sb.auth.verifyOtp({ token_hash: sso[1], type: 'email' });
    if (error) { showLogin(); return toast('組織図からのログインができませんでした。もう一度、組織図の「評価デスク」ボタンを押してください。', true); }
    sessionStorage.setItem('freshLogin', '1');
  }
  const freshLogin = /access_token=/.test(location.hash) || sessionStorage.getItem('freshLogin');
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return showLogin();
  if (freshLogin) ['freshLogin', 'period', 'view'].forEach((k) => sessionStorage.removeItem(k));
  const myId = await q(sb.rpc('link_me'));
  if (!myId) {
    $('#who').innerHTML = `${esc(session.user.email)} <button id="logout">ログアウト</button>`;
    $('#logout').onclick = logout;
    return render(`<div class="panel login"><h1>未登録のアカウントです</h1>
      <p>${esc(session.user.email)} は社員名簿に登録されていません。人事部にメールアドレスの登録を依頼してください。</p></div>`);
  }
  S.me = (await q(sb.from('employees').select('*').eq('id', myId).single()));
  [S.facilities, S.periods] = await Promise.all([
    q(sb.from('facilities').select('*').order('sort')),
    q(sb.from('periods').select('*').order('starts_on', { ascending: false })),
  ]);
  const saved = Number(sessionStorage.getItem('period'));
  // Open on the period in progress; if none, the latest one that has started (skip periods still 準備中).
  await setPeriod(S.periods.find((p) => p.id === saved) ?? S.periods.find((p) => p.status !== 'closed' && p.status !== 'preparing')
    ?? S.periods.find((p) => p.status !== 'preparing') ?? S.periods[0]);
  $('#who').innerHTML = `${esc(fullName(S.me))}（${ROLE_LABEL[S.me.role]}） <button id="pwset">パスワード設定</button><button id="logout">ログアウト</button>`;
  $('#pwset').onclick = () => go('password');
  $('#logout').onclick = logout;
  buildNav();
}
async function setPeriod(p) {
  S.period = p;
  if (!p) { S.criteria = []; S.kpis = []; return; }
  sessionStorage.setItem('period', p.id);
  [S.criteria, S.kpis] = await Promise.all([
    q(sb.from('criteria').select('*').eq('period_id', p.id).order('sort')),
    q(sb.from('facility_kpis').select('*').eq('period_id', p.id)),
  ]);
}
async function logout() { await sb.auth.signOut(); ['period', 'view'].forEach((k) => sessionStorage.removeItem(k)); location.reload(); }

// Sign out after 30 minutes without any input, so a shared PC (e.g. at the front desk) is not left logged in.
const IDLE_MS = 30 * 60 * 1000;
let lastInput = Date.now();
['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach((ev) => addEventListener(ev, () => { lastInput = Date.now(); }, { passive: true }));
const checkIdle = () => {
  if (!S.me || Date.now() - lastInput < IDLE_MS) return;
  sessionStorage.setItem('idleOut', '1');
  logout();
};
setInterval(checkIdle, 60 * 1000);
// Timers are slowed in background tabs; check again as soon as the tab is shown.
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkIdle(); });

function showLogin() {
  $('#nav').innerHTML = ''; $('#who').innerHTML = '';
  document.body.classList.add('is-login');
  if (sessionStorage.getItem('idleOut')) {
    sessionStorage.removeItem('idleOut');
    setTimeout(() => toast('30分間操作がなかったため、ログアウトしました'), 0);
  }
  render(`<div class="login">
    <div class="login-hero">
      <img src="logo.png" alt="" width="72" height="72">
      <div class="login-en">SHINNIHON HOTELS</div>
      <div class="login-ja">新日本ホテルズ　評価デスク</div>
    </div>
    <div class="panel">
    <h1>ログイン</h1>
    <p class="muted">社員番号と、人事から受け取ったパスワードを入力してください。</p>
    <form id="nf" style="display:flex;flex-direction:column;gap:8px">
      <input id="nno" required placeholder="社員番号" autocomplete="username" inputmode="text" autocapitalize="off">
      <input id="npw" type="password" required placeholder="パスワード" autocomplete="current-password">
      <button class="primary">ログイン</button></form>
    <p id="nmsg" class="muted"></p>
    <details id="embox" style="margin-top:16px"><summary class="muted">メールアドレスでログイン（人事・取締役）</summary>
    <p class="muted">登録済みのメールアドレスを入力してください。ログイン用のリンクをお送りします。</p>
    <form id="lf" class="row"><input id="em" type="email" required placeholder="name@example.com" class="grow" autocomplete="email">
    <button class="primary">リンクを送信</button></form>
    <p id="lmsg" class="muted"></p>
      <p class="muted" style="margin-top:12px">パスワードを設定済みの方</p>
      <form id="pf" style="display:flex;flex-direction:column;gap:8px">
        <input id="pem" type="email" required placeholder="メールアドレス" autocomplete="username">
        <input id="ppw" type="password" required placeholder="パスワード" autocomplete="current-password">
        <button class="primary">ログイン</button></form>
      <p id="pmsg" class="muted"></p></details></div></div>`);
  // A failed login link comes back as #error=...&error_code=...; show it instead of a silent login form.
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('error')) {
    $('#embox').open = true;
    $('#lmsg').textContent = h.get('error_code') === 'otp_expired'
      ? 'ログインリンクの期限が切れているか、すでに使えなくなっています。もう一度「リンクを送信」を押し、届いた最新のメールのリンクを開いてください。'
      : `ログインできませんでした：${h.get('error_description') ?? h.get('error')}`;
    $('#lmsg').style.color = 'var(--ng)';
    history.replaceState(null, '', location.pathname + location.search);
  }
  $('#lf').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#lf button'); btn.disabled = true;
    // Send the site root without a trailing slash so it matches the Redirect URL saved in Supabase exactly.
    const back = location.origin + (location.pathname === '/' ? '' : location.pathname);
    const { error } = await sb.auth.signInWithOtp({ email: $('#em').value.trim(), options: { emailRedirectTo: back } });
    btn.disabled = false;
    $('#lmsg').textContent = error ? `送信できませんでした：${error.message}` : 'メールを送信しました。届いたリンクを開いてください（迷惑メールフォルダもご確認ください）。';
  };
  // Staff sign in with 社員番号; the login HR issued for it uses <number>@hyoka-desk.local, which never receives mail.
  $('#nf').onsubmit = async (e) => {
    e.preventDefault();
    const no = $('#nno').value.trim().toLowerCase();
    if (!/^[a-z0-9_-]{1,30}$/.test(no)) { $('#nmsg').textContent = '社員番号は英数字で入力してください。'; $('#nmsg').style.color = 'var(--ng)'; return; }
    const btn = $('#nf button'); btn.disabled = true;
    const { error } = await sb.auth.signInWithPassword({ email: `${no}@hyoka-desk.local`, password: $('#npw').value });
    btn.disabled = false;
    if (error) {
      $('#nmsg').textContent = /invalid/i.test(error.message) ? '社員番号かパスワードが違います。' : `ログインできませんでした：${error.message}`;
      $('#nmsg').style.color = 'var(--ng)';
      return;
    }
    sessionStorage.setItem('freshLogin', '1');
    location.reload();
  };
  // Password login for accounts HR created in Supabase (e.g. directors), so no email has to be sent.
  $('#pf').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#pf button'); btn.disabled = true;
    const { error } = await sb.auth.signInWithPassword({ email: $('#pem').value.trim(), password: $('#ppw').value });
    btn.disabled = false;
    if (error) {
      $('#pmsg').textContent = /invalid/i.test(error.message) ? 'メールアドレスかパスワードが違います。' : `ログインできませんでした：${error.message}`;
      $('#pmsg').style.color = 'var(--ng)';
      return;
    }
    sessionStorage.setItem('freshLogin', '1');
    location.reload();
  };
}

// ---------- navigation ----------
function buildNav() {
  const items = [];
  if (S.me.eval_target) items.push(['self', '自己評価']);
  items.push(['results', '評価結果']);
  if (S.me.role !== 'staff') items.push(['evaluate', '部下の評価']);
  if (isHR()) items.push(['hr-progress', '進捗'], ['hr-list', '評価一覧'], ['hr-salary', '給与改定'], ['hr-raise', '昇給集計'], ['hr-bonus', '賞与'], ['hr-bonus-sum', '賞与集計'],['hr-staff', '社員・評価者'], ['hr-roles', '権限の申請'], ['hr-period', '期間・設定']);
  if (isHR() && S.me.is_approver) items.push(['hr-accounts', 'アカウント管理']);
  $('#nav').innerHTML = items.map(([k, l]) => `<button data-v="${k}">${l}</button>`).join('');
  $$('#nav button').forEach((b) => (b.onclick = () => go(b.dataset.v)));
  if (isHR()) updateRoleBadge();
  go(sessionStorage.getItem('view') && items.some(([k]) => k === sessionStorage.getItem('view')) ? sessionStorage.getItem('view') : items[0][0]);
}
function go(view, arg = null) {
  if (view === 'password' && S.view && S.view !== 'password') sessionStorage.setItem('prevView', S.view);
  S.view = view; S.viewArg = arg;
  sessionStorage.setItem('view', view);
  $$('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.v === view));
  render('<p class="muted">読み込み中…</p>');
  (VIEWS[view] ?? VIEWS.results)(arg).catch((e) => { console.error(e); render(`<div class="panel">エラー：${esc(e.message)}</div>`); });
}
function periodPicker() {
  return `<select id="pp">${S.periods.map((p) => `<option value="${p.id}" ${p.id === S.period?.id ? 'selected' : ''}>${esc(p.name)}（${STATUS_LABEL[p.status]}）</option>`).join('')}</select>`;
}
function bindPeriodPicker() {
  const el = $('#pp'); if (!el) return;
  el.onchange = async () => { await setPeriod(S.periods.find((p) => p.id === Number(el.value))); go(S.view, S.viewArg); };
}

// ---------- views ----------
const VIEWS = {};

// Any signed-in user can set their own password, so they can use パスワードでログイン next time.
VIEWS.password = async () => {
  render(`
    <h1>パスワード設定</h1>
    <div class="panel" style="max-width:460px">
      <p class="muted">${S.me.email ? '次からは、ログイン画面の「メールアドレスでログイン」で、メールアドレスとこのパスワードでログインできます。'
        : `次からは、ログイン画面で社員番号（${esc(S.me.employee_no)}）とこのパスワードでログインできます。`}</p>
      <form id="pwf" style="display:flex;flex-direction:column;gap:8px">
        <input value="${esc(S.me.email ?? S.me.employee_no)}" autocomplete="username" readonly hidden>
        <label class="field">新しいパスワード（10文字以上）<input id="np1" type="password" required minlength="10" autocomplete="new-password"></label>
        <label class="field">確認のため、もう一度<input id="np2" type="password" required minlength="10" autocomplete="new-password"></label>
        <div class="row"><button class="primary">保存</button><button type="button" id="pwback">戻る</button></div>
      </form>
    </div>`);
  $('#pwback').onclick = () => go(sessionStorage.getItem('prevView') || 'results');
  $('#pwf').onsubmit = async (e) => {
    e.preventDefault();
    const p1 = $('#np1').value, p2 = $('#np2').value;
    if (p1 !== p2) return toast('2回入れたパスワードが違います', true);
    if (p1.length < 10) return toast('パスワードは10文字以上にしてください', true);
    const { error } = await sb.auth.updateUser({ password: p1 });
    if (error) return toast(`保存できませんでした：${error.message}`, true);
    $('#np1').value = $('#np2').value = '';
    toast('パスワードを保存しました');
  };
};

VIEWS.self = async () => {
  const p = S.period;
  const row = (await q(sb.from('self_reviews').select('*').eq('period_id', p.id).eq('employee_id', S.me.id).maybeSingle())) ?? {};
  const editable = p.status === 'self' && !row.submitted_at;
  const crit = critOf(trackOf(S.me));
  const total = sumScores(row.scores, crit);
  render(`
    <div class="row"><h1 class="grow">自己評価</h1>${periodPicker()}</div>
    <div class="panel">
      <div class="row"><div class="grow">${esc(fullName(S.me))}　${esc(facName(S.me.facility_id))}</div>
        ${row.submitted_at ? `<span class="chip ok">提出済み ${new Date(row.submitted_at).toLocaleDateString('ja-JP')}</span>` : p.status === 'self' ? '<span class="chip warn">未提出</span>' : `<span class="chip">${STATUS_LABEL[p.status]}</span>`}</div>
      ${!editable && !row.submitted_at ? '<p class="muted">現在は自己評価の受付期間ではありません。</p>' : ''}
      ${rubricHTML(trackOf(S.me))}
      <form id="sf">${criteriaForm('s', row.scores, { readonly: !editable, crit, actions: row.actions ?? {}, actionsEdit: editable })}
        <p class="muted">項目合計：<b id="stot">${total}</b> / ${maxScore(crit)}点${isMgr(S.me) ? '' : '（事業所の実績・成果は人事が記入します）'}</p>
        <label class="field">今期がんばったこと・来期の目標など<textarea id="sc" ${editable ? '' : 'disabled'}>${esc(row.comment)}</textarea></label>
        ${editable ? '<div class="row" style="margin-top:12px"><button type="button" id="ssave">下書き保存</button><button type="button" id="ssub" class="primary">提出する</button></div>' : ''}
      </form>
    </div>`);
  bindPeriodPicker();
  if (!editable) return;
  $('#sf').onchange = () => ($('#stot').textContent = sumScores(readScores('s', crit), crit));
  const save = async (submit) => {
    const scores = readScores('s', crit);
    if (submit && !complete(scores, crit)) return toast('すべての項目を選択してください', true);
    if (submit && !confirm('提出すると修正できません。提出しますか？')) return;
    await q(sb.from('self_reviews').upsert({ period_id: p.id, employee_id: S.me.id, scores, actions: readActions(crit), comment: $('#sc').value, submitted_at: submit ? new Date().toISOString() : null }));
    toast(submit ? '提出しました' : '保存しました'); go('self');
  };
  $('#ssave').onclick = () => save(false);
  $('#ssub').onclick = () => save(true);
};

VIEWS.results = async () => {
  const rows = await q(sb.from('final_reviews').select('*, periods(name, rank_rules)').eq('employee_id', S.me.id).eq('published', true));
  const allCrit = rows.length ? await q(sb.from('criteria').select('*').in('period_id', rows.map((r) => r.period_id)).order('sort')) : [];
  const trackOfRow = (r) => allCrit.find((c) => c.period_id === r.period_id && String(c.id) in (r.scores ?? {}))?.track ?? trackOf(S.me);
  render(`<h1>評価結果</h1>${rows.length ? rows.map((r) => { const mgr = trackOfRow(r) === 'manager'; return `
    <div class="panel">
      <h2 style="margin-top:0">${esc(r.periods?.name)}</h2>
      <div class="summary"><div>合計 <span class="big">${r.total}</span> 点</div>${mgr ? '' : `<div>ランク <span class="big">${esc(r.rank)}</span></div><div>昇給 <b>+${yen(r.up_amount)}円</b>（基本給）</div>`}</div>
      <table style="margin-top:12px"><tr><th>項目</th><th class="num">${mgr ? '点数' : '評価'}</th></tr>
      ${mgr ? '' : `<tr><td>事業所の実績・成果</td><td class="num">${r.kpi_score ?? '–'}</td></tr>`}
      ${allCrit.filter((c) => c.period_id === r.period_id && (c.track ?? 'general') === trackOfRow(r)).map((c) => `<tr><td>${esc(c.name)}</td><td class="num">${r.scores?.[c.id] ? (c.points ? pointsOf(c, r.scores[c.id]) : r.scores[c.id]) : '–'}</td></tr>`).join('')}</table>
      ${r.comment ? `<h2>評価者コメント</h2><p>${esc(r.comment).replace(/\n/g, '<br>')}</p>` : ''}
    </div>`; }).join('') : '<div class="panel muted">公開された評価結果はまだありません。</div>'}`);
};

async function loadReviews(ids) {
  const p = S.period.id;
  const chunk = (tbl, cols) => ids.length ? q(sb.from(tbl).select(cols).eq('period_id', p).in('employee_id', ids)) : [];
  const [self, prim, fin] = await Promise.all([
    chunk('self_reviews', 'employee_id, scores, actions, comment, total_manual, submitted_at'),
    chunk('primary_reviews', 'employee_id, scores, comment, interview_note, total_manual, submitted_at'),
    chunk('final_reviews', '*'),
  ]);
  const by = (arr) => Object.fromEntries(arr.map((r) => [r.employee_id, r]));
  return { self: by(self), prim: by(prim), fin: by(fin) };
}
const STAGES = [['未着手', ''], ['自己評価提出済み', 'warn'], ['一次評価済み', 'warn'], ['最終提出済み', 'ok'], ['人事承認済み', 'ok'], ['公開済み', 'ok']];
function stageLabel(id, R) {
  const f = R.fin[id];
  if (f?.published) return '公開済み';
  if (f?.approved_at) return '人事承認済み';
  if (f?.submitted_at) return '最終提出済み';
  if (R.prim[id]?.submitted_at) return '一次評価済み';
  if (R.self[id]?.submitted_at) return '自己評価提出済み';
  return '未着手';
}
function stageChip(id, R) {
  const l = stageLabel(id, R);
  return `<span class="chip ${STAGES.find(([s]) => s === l)[1]}">${l}</span>`;
}
const rankOptions = (all) => [['', all], ...(S.period?.rank_rules ?? []).map((r) => [r.rank, r.rank]).sort(), ['-', '評価なし']];

VIEWS.evaluate = async (empId) => {
  if (empId) return evalDetail(empId);
  const links = await q(sb.from('employee_evaluators').select('employee_id, employees!employee_evaluators_employee_id_fkey(*)').eq('evaluator_id', S.me.id));
  const emps = links.map((l) => l.employees).filter((e) => e?.active && e.eval_target)
    .sort((a, b) => a.facility_id - b.facility_id || a.last_name.localeCompare(b.last_name, 'ja'));
  const R = await loadReviews(emps.map((e) => e.id));
  render(`
    <div class="row"><h1 class="grow">部下の評価</h1>${periodPicker()}</div>
    <p class="muted">${esc(S.period.name)}：${STATUS_LABEL[S.period.status]}　／　担当 ${emps.length}名</p>
    ${emps.length ? `<div class="grid-cards">${emps.map((e) => `
      <div class="card" data-id="${e.id}">
        <div class="row"><b class="grow">${esc(fullName(e))}</b>${R.fin[e.id]?.rank ? `<span class="rank">${esc(R.fin[e.id].rank)}</span>` : ''}</div>
        <div class="muted">${esc(facName(e.facility_id))}　${esc(e.grade)}</div>
        <div style="margin-top:6px">${stageChip(e.id, R)}</div>
      </div>`).join('')}</div>` : '<div class="panel muted">担当する社員が登録されていません。人事部に評価者の設定を依頼してください。</div>'}`);
  bindPeriodPicker();
  $$('.card').forEach((c) => (c.onclick = () => go('evaluate', c.dataset.id)));
};

// Values HR typed in on 評価一覧 replace the calculated ones; say so on the detail screen.
function manualNote(vals) {
  const set = Object.entries(vals).filter(([, v]) => v != null);
  if (!set.length) return '';
  return `<p class="muted"><span class="chip warn">手入力</span>　人事が評価一覧で入力：${set.map(([k, v]) => `${k} <b>${esc(v)}</b>`).join('　')}（下の計算より優先）</p>`;
}
async function evalDetail(empId) {
  const p = S.period;
  const emp = await q(sb.from('employees').select('*').eq('id', empId).single());
  const R = await loadReviews([empId]);
  const self = R.self[empId] ?? {}, prim = R.prim[empId] ?? {}, fin = R.fin[empId] ?? {};
  const track = scoredTrack(fin.scores, prim.scores, self.scores) ?? trackOf(emp);
  const mgr = track === 'manager', crit = critOf(track);
  const kpi = mgr ? null : fin.kpi_score ?? kpiFor(emp.facility_id);
  // 1次 enters the primary review, 2次 the final decision; HR and directors can do both.
  const primEditable = (isHR() || (S.me.role === 'evaluator1' && ['self', 'primary'].includes(p.status) && !prim.submitted_at)) && p.status !== 'closed';
  // HR and directors can always correct the final decision, even after approval or closing (they are asked to confirm).
  const finEditable = isHR() || (S.me.role === 'evaluator2' && ['primary', 'final'].includes(p.status) && !fin.submitted_at);
  const hrFix = isHR() && (fin.approved_at || p.status === 'closed');
  const finScores = Object.keys(fin.scores ?? {}).length ? fin.scores : prim.scores;
  const totalWith = (scores) => sumScores(scores, crit) + (kpi ?? 0) * p.kpi_weight;
  const rankTxt = (t) => (mgr ? '' : rankOf(t)?.rank ?? '');
  render(`
    <div class="row"><button id="back">← 一覧へ</button><h1 class="grow" style="margin:0">${esc(fullName(emp))}</h1>${mgr ? '<span class="chip">管理者</span>' : ''}${stageChip(empId, R)}</div>
    <p class="muted">${esc(facName(emp.facility_id))}　${esc(emp.grade)}　入社 ${esc(emp.hire_date)}　／　${esc(p.name)}</p>
    ${track !== trackOf(emp) ? `<p class="muted"><span class="chip warn">区分の変更</span>　この期の評価は「${TRACK_LABEL[track]}」の項目で入力されています（今の評価区分は「${TRACK_LABEL[trackOf(emp)]}」）。</p>` : ''}
    ${rubricHTML(track)}
    <div class="panel">
      <h2 style="margin-top:0">本人の自己評価 ${self.submitted_at ? '<span class="chip ok">提出済み</span>' : '<span class="chip">未提出</span>'}</h2>
      ${manualNote({ 合計: self.total_manual })}
      ${self.comment ? `<p>${esc(self.comment).replace(/\n/g, '<br>')}</p>` : '<p class="muted">コメントなし</p>'}
    </div>
    <div class="panel">
      <h2 style="margin-top:0">一次評価 ${prim.submitted_at ? '<span class="chip ok">提出済み</span>' : ''}</h2>
      ${manualNote({ 合計: prim.total_manual })}
      <form id="pf">${criteriaForm('p', prim.scores, { readonly: !primEditable, refs: [['自己', self.scores]], crit, actions: crit.some((c) => c.action_label) ? self.actions ?? {} : null })}
        <p>${mgr ? `見込み合計 <b id="ptot">${totalWith(prim.scores)}</b> / ${maxScore(crit)}点<b id="prank"></b>`
          : `事業所の実績・成果：<b>${kpi ?? '未設定'}</b> ×${p.kpi_weight}　／　見込み合計 <b id="ptot">${totalWith(prim.scores)}</b>点 → <b id="prank">${esc(rankTxt(totalWith(prim.scores)))}</b>`}</p>
        <label class="field">評価コメント（本人には公開されません）<textarea id="pc" ${primEditable ? '' : 'disabled'}>${esc(prim.comment)}</textarea></label>
        <label class="field">面談メモ（自己評価とのギャップ・確認ポイント）<textarea id="pi" ${primEditable ? '' : 'disabled'}>${esc(prim.interview_note)}</textarea></label>
        ${primEditable ? '<div class="row" style="margin-top:12px"><button type="button" id="psave">下書き保存</button><button type="button" id="psub" class="primary">一次評価を提出</button></div>' : ''}
      </form>
    </div>
    <div class="panel">
      <h2 style="margin-top:0">最終決定（面談後） ${fin.submitted_at ? '<span class="chip ok">提出済み</span>' : ''}</h2>
      ${manualNote({ 合計: fin.total_manual, ランク: fin.rank_manual, 昇給額: fin.up_manual == null ? null : `${yen(fin.up_manual)}円` })}
      ${!['primary', 'final', 'closed'].includes(p.status) && !isHR() ? `<p class="muted">${S.me.role === 'evaluator2' ? '一次評価期間になると入力できます。' : '最終決定は評価者（2次）が入力します。'}</p>` : `
      <form id="ff">${criteriaForm('f', finScores, { readonly: !finEditable, refs: [['自己', self.scores], ['一次', prim.scores]], crit })}
        <p>${mgr ? `合計 <b id="ftot">${totalWith(finScores)}</b> / ${maxScore(crit)}点<b id="frank"></b>（昇給額は下の直接入力か給与改定で決めます）`
          : `合計 <b id="ftot">${totalWith(finScores)}</b>点 → ランク <b id="frank">${esc(rankTxt(totalWith(finScores)))}</b>（+<span id="fup">${yen(rankOf(totalWith(finScores))?.up)}</span>円）`}</p>
        ${isHR() ? `<div class="row" style="flex-wrap:wrap;gap:8px 16px"><span class="muted">直接入力（空欄は上の計算どおり）：</span>
          <label>合計 <input id="fmt" class="xs" value="${fin.total_manual ?? ''}" inputmode="numeric"></label>
          ${mgr ? '' : `<label>ランク <select id="fmr"><option value="">自動</option>${(p.rank_rules ?? []).map((r) => r.rank).sort().map((r) => `<option ${fin.rank_manual === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label>`}
          <label>昇給額 <input id="fmu" class="sm" value="${fin.up_manual ?? ''}" inputmode="numeric"></label></div>` : ''}
        <label class="field">本人へのフィードバック（公開時に本人に表示されます）<textarea id="fc" ${finEditable ? '' : 'disabled'}>${esc(fin.comment)}</textarea></label>
        ${!finEditable ? '' : hrFix ? `<div class="row" style="margin-top:12px"><span class="grow muted">${p.status === 'closed' ? '締めた期' : '人事承認済み'}の評価です。直すと合計・ランクが変わることがあります。</span><button type="button" id="fsave" class="primary">修正を保存</button></div>`
          : '<div class="row" style="margin-top:12px"><button type="button" id="fsave">下書き保存</button><button type="button" id="fsub" class="primary">最終評価を提出</button></div>'}
      </form>`}
      ${isHR() ? `<div class="row" style="margin-top:12px;border-top:1px solid var(--line);padding-top:12px">
        <span class="grow muted">人事操作</span>
        ${fin.submitted_at && !fin.approved_at ? '<button id="hrback" class="danger">評価者へ差し戻し</button><button id="hrok" class="primary">承認</button>' : ''}
        ${fin.approved_at && !fin.published ? '<button id="hrunok">承認取消</button><button id="hrpub" class="primary">本人に公開</button>' : ''}
        ${fin.published ? '<button id="hrunpub">公開を取り消す</button>' : ''}
      </div>` : ''}
    </div>`);
  $('#back').onclick = () => go(isHR() && S.view !== 'evaluate' ? S.view : 'evaluate');
  const recalc = (prefix, tot, rank) => {
    const t = totalWith(readScores(prefix, crit));
    $(tot).textContent = t; $(rank).textContent = rankTxt(t);
  };
  if ($('#pf')) $('#pf').onchange = () => recalc('p', '#ptot', '#prank');
  // The final total and rank follow the typed-in values when HR entered any, as the database does.
  const recalcFin = () => {
    const typed = $('#fmt')?.value.replace(/,/g, '').trim() ?? '';
    const t = typed !== '' && !isNaN(typed) ? Number(typed) : totalWith(readScores('f', crit));
    $('#ftot').textContent = t;
    $('#frank').textContent = mgr ? '' : $('#fmr')?.value || rankTxt(t);
    if ($('#fup')) {
      const upIn = $('#fmu')?.value.replace(/,/g, '').trim() ?? '';
      $('#fup').textContent = yen(upIn !== '' && !isNaN(upIn) ? Number(upIn) : (p.rank_rules ?? []).find((r) => r.rank === $('#frank').textContent)?.up);
    }
  };
  if ($('#ff')) { $('#ff').onchange = recalcFin; recalcFin(); }
  const back = () => evalDetail(empId).catch((e) => toast(e.message, true));
  if (primEditable) {
    const save = async (submit) => {
      const scores = readScores('p', crit);
      if (submit && !complete(scores, crit)) return toast('すべての項目を選択してください', true);
      await q(sb.from('primary_reviews').upsert({ period_id: p.id, employee_id: empId, scores, comment: $('#pc').value, interview_note: $('#pi').value,
        submitted_at: submit ? new Date().toISOString() : prim.submitted_at ?? null, submitted_by: S.me.id }));
      toast(submit ? '一次評価を提出しました' : '保存しました'); back();
    };
    $('#psave').onclick = () => save(false);
    $('#psub').onclick = () => save(true);
  }
  if (finEditable && $('#ff')) {
    const save = async (submit) => {
      const scores = readScores('f', crit);
      if (submit && !complete(scores, crit)) return toast('すべての項目を選択してください', true);
      if (submit && !confirm('最終評価を提出します。提出後は人事の承認待ちになります。')) return;
      const row = { period_id: p.id, employee_id: empId, scores, comment: $('#fc').value,
        kpi_score: kpi, submitted_at: submit ? new Date().toISOString() : fin.submitted_at ?? null };
      if (isHR()) {
        const num = (sel, label) => {
          const v = $(sel)?.value.replace(/,/g, '').trim() ?? '';
          if (v !== '' && !/^-?\d+$/.test(v)) throw new Error(`${label}は整数で入力してください`);
          return v === '' ? null : Number(v);
        };
        try { Object.assign(row, { total_manual: num('#fmt', '合計'), rank_manual: $('#fmr')?.value || null, up_manual: num('#fmu', '昇給額') }); }
        catch (e) { return toast(e.message, true); }
      }
      if (hrFix && !confirm(`${p.status === 'closed' ? '締めた期' : '人事承認済み'}の評価を変更します（給与改定の基本給(後)は自動では変わりません）。保存しますか？`)) return;
      // A correction keeps who submitted it; a normal save records the person entering it.
      if (!hrFix) row.submitted_by = S.me.id;
      await q(sb.from('final_reviews').upsert(row));
      toast(submit ? '最終評価を提出しました' : '保存しました'); back();
    };
    $('#fsave').onclick = () => save(false);
    if ($('#fsub')) $('#fsub').onclick = () => save(true);
  }
  const hr = (patch, msg) => async () => {
    await q(sb.from('final_reviews').update(patch).eq('period_id', p.id).eq('employee_id', empId));
    toast(msg); back();
  };
  if ($('#hrok')) $('#hrok').onclick = hr({ approved_at: new Date().toISOString() }, '承認しました');
  if ($('#hrback')) $('#hrback').onclick = hr({ submitted_at: null }, '差し戻しました');
  if ($('#hrunok')) $('#hrunok').onclick = hr({ approved_at: null }, '承認を取り消しました');
  if ($('#hrpub')) $('#hrpub').onclick = hr({ published: true }, '公開しました');
  if ($('#hrunpub')) $('#hrunpub').onclick = hr({ published: false }, '公開を取り消しました');
}

// ---------- HR: progress ----------
async function targets() {
  return (await q(sb.from('employees').select('*').eq('active', true).eq('eval_target', true).order('last_name')))
    .sort((a, b) => (S.facilities.find((f) => f.id === a.facility_id)?.sort ?? 99) - (S.facilities.find((f) => f.id === b.facility_id)?.sort ?? 99));
}
VIEWS['hr-progress'] = async () => {
  const emps = await targets();
  const R = await loadReviews(emps.map((e) => e.id));
  const ee = await q(sb.from('employee_evaluators').select('employee_id'));
  const hasEval = new Set(ee.map((r) => r.employee_id));
  const byFac = S.facilities.map((f) => {
    const list = emps.filter((e) => e.facility_id === f.id);
    const n = (pred) => list.filter(pred).length;
    return { f, total: list.length, self: n((e) => R.self[e.id]?.submitted_at), prim: n((e) => R.prim[e.id]?.submitted_at),
      fin: n((e) => R.fin[e.id]?.submitted_at), ok: n((e) => R.fin[e.id]?.approved_at), noEval: n((e) => !hasEval.has(e.id)), kpi: kpiFor(f.id) };
  }).filter((r) => r.total);
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const cell = (a, b) => `<td class="num">${a}/${b}<div class="bar"><i style="width:${pct(a, b)}%"></i></div></td>`;
  render(`
    <div class="row"><h1 class="grow">進捗</h1>${periodPicker()}</div>
    <p class="muted">${STATUS_LABEL[S.period.status]}　／　評価対象 ${emps.length}名</p>
    <div class="panel scroll"><table>
      <tr><th>施設</th><th class="num">対象</th><th class="num">自己評価</th><th class="num">一次評価</th><th class="num">最終提出</th><th class="num">人事承認</th><th class="num">KPI点</th><th>注意</th></tr>
      ${byFac.map((r) => `<tr><td>${esc(r.f.name)}</td><td class="num">${r.total}</td>${cell(r.self, r.total)}${cell(r.prim, r.total)}${cell(r.fin, r.total)}${cell(r.ok, r.total)}
        <td class="num"><select data-kf="${r.f.id}" aria-label="${esc(r.f.name)} のKPI点"><option value="">未設定</option>${[1, 2, 3, 4, 5].map((n) => `<option ${r.kpi === n ? 'selected' : ''}>${n}</option>`).join('')}</select></td><td>${r.noEval ? `<span class="chip ng">評価者未設定 ${r.noEval}名</span>` : ''}</td></tr>`).join('')}
    </table></div>
    <p class="muted">KPI点は施設ごとにここで選ぶと保存されます（「期間・設定」と同じ値）。提出済みの最終評価のKPI点は変わらないので、直すときは「評価一覧」の ✎ で直してください。</p>`);
  bindPeriodPicker();
  $$('select[data-kf]').forEach((s) => (s.onchange = async () => {
    const before = kpiFor(Number(s.dataset.kf));
    if (S.period.status === 'closed' && !confirm('締めた期のKPI点を変更します。保存しますか？')) { s.value = before ?? ''; return; }
    // Only kpi_score is sent, so the achievement rate set in 期間・設定 stays as it is.
    await q(sb.from('facility_kpis').upsert({ period_id: S.period.id, facility_id: Number(s.dataset.kf), kpi_score: s.value === '' ? null : Number(s.value) }));
    S.kpis = await q(sb.from('facility_kpis').select('*').eq('period_id', S.period.id));
    toast('KPI点を保存しました');
  }));
};

// ---------- HR: list ----------
VIEWS['hr-list'] = async () => {
  const emps = await targets();
  const R = await loadReviews(emps.map((e) => e.id));
  const fac = Number(sessionStorage.getItem('fac')) || 0;
  const track = filterVal('ltrack') || 'general', mgr = track === 'manager', crit = critOf(track);
  const kw = filterVal('lkw'), rk = mgr ? '' : filterVal('lrank'), stg = filterVal('lstage');
  // Group by the items each review was scored on, falling back to the employee's current 評価区分.
  const trackFor = (e) => scoredTrack(R.fin[e.id]?.scores, R.prim[e.id]?.scores, R.self[e.id]?.scores) ?? trackOf(e);
  const inTrack = emps.filter((e) => trackFor(e) === track);
  // The bulk buttons and CSV act on exactly the rows shown, so the tab and filters also narrow their targets.
  const list = inTrack.filter((e) => (!fac || e.facility_id === fac) && (!kw || fullName(e).includes(kw))
    && (!rk || (R.fin[e.id]?.rank ?? '-') === rk) && (!stg || stageLabel(e.id, R) === stg));
  const tot = (s) => (s && Object.keys(s).length ? sumScores(s, crit) : '');
  // A total HR typed in (total_manual) wins over the sum of the items.
  const totOf = (r) => r?.total_manual ?? tot(r?.scores);
  const count = (t) => emps.filter((e) => trackFor(e) === t).length;
  // Rows are read-only; HR and directors press ✎ to edit one row, even after the period is closed:
  // 等級, KPI, the final item scores, and typed-in 自己/一次/最終合計, ランク and 昇給額 (blank = calculated).
  // The database recalculates the final total, rank and raise, using the typed-in values where given.
  const open = S.period.status !== 'closed';
  const empBy = Object.fromEntries(list.map((e) => [e.id, e]));
  const finScoresOf = (id) => (Object.keys(R.fin[id]?.scores ?? {}).length ? R.fin[id].scores : R.prim[id]?.scores ?? {});
  const kpiOf = (e) => R.fin[e.id]?.kpi_score ?? kpiFor(e.facility_id);
  const cols = mgr ? 9 : 11;
  const manualChip = (on) => (on ? ' <span class="chip warn" title="人事が直接入力">手入力</span>' : '');
  const numIn = (k, v, ph) => `<input class="xs" data-k="${k}" value="${v ?? ''}" placeholder="${esc(ph ?? '')}" inputmode="numeric">`;
  const rowHTML = (e, editing = false) => {
    const f = R.fin[e.id], s = R.self[e.id], pr = R.prim[e.id];
    const calcTotal = sumScores(finScoresOf(e.id), crit) + (mgr ? 0 : kpiOf(e) ?? 0) * S.period.kpi_weight;
    const autoRank = mgr ? null : rankOf(f?.total_manual ?? calcTotal);
    const main = `<tr data-id="${e.id}" style="cursor:pointer"${editing ? ' class="editing"' : ''}>
      <td data-sort="${facSort(e.facility_id)}">${esc(facName(e.facility_id))}</td><td>${esc(fullName(e))}</td>
      <td>${editing ? `<input class="xs" data-k="grade" value="${esc(e.grade)}">` : esc(e.grade)}</td>
      <td class="num" data-sort="${totOf(s)}">${editing ? numIn('self_total', s?.total_manual, tot(s?.scores)) : `${totOf(s)}${manualChip(s?.total_manual != null)}`}</td>
      <td class="num" data-sort="${totOf(pr)}">${editing ? numIn('prim_total', pr?.total_manual, tot(pr?.scores)) : `${totOf(pr)}${manualChip(pr?.total_manual != null)}`}</td>
      ${mgr ? '' : `<td class="num">${editing ? `<input class="xs" data-k="kpi_score" value="${kpiOf(e) ?? ''}" inputmode="numeric">` : kpiOf(e) ?? ''}</td>`}
      <td class="num" data-sort="${f?.total ?? ''}">${editing ? numIn('total_manual', f?.total_manual, calcTotal) : `<b>${f?.total ?? ''}</b>${manualChip(f?.total_manual != null)}`}</td>
      ${mgr ? '' : `<td data-sort="${esc(f?.rank ?? '')}">${editing ? `<select data-k="rank_manual"><option value="">自動（${esc(autoRank?.rank ?? '–')}）</option>${(S.period.rank_rules ?? []).map((r) => r.rank).sort()
        .map((r) => `<option ${f?.rank_manual === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select>` : `<b>${esc(f?.rank)}</b>${manualChip(f?.rank_manual != null)}`}</td>`}
      <td class="num" data-sort="${f?.up_amount ?? ''}">${editing ? numIn('up_manual', f?.up_manual, (S.period.rank_rules ?? []).find((r) => r.rank === f?.rank_manual)?.up ?? autoRank?.up) : `${f ? yen(f.up_amount) : ''}${manualChip(f?.up_manual != null)}`}</td>
      <td data-sort="${STAGES.findIndex(([s]) => s === stageLabel(e.id, R))}">${stageChip(e.id, R)}</td>
      <td style="white-space:nowrap">${editing ? '<button class="rs primary">保存</button><button class="rc">取消</button>' : '<button class="re" title="この行を修正">✎</button>'}</td></tr>`;
    if (!editing) return main;
    const sc = finScoresOf(e.id);
    // The final item scores sit on a second line under the row; blank means not scored yet.
    return main + `<tr class="editing sub" data-sub="${e.id}"><td colspan="${cols}"><div class="row" style="flex-wrap:wrap;gap:8px 16px">
      <span class="muted">最終評価：</span>${crit.map((c) => `<label style="white-space:nowrap">${esc(c.name)}
        <select data-c="${c.id}"><option value=""></option>${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${Number(sc[c.id]) === n ? 'selected' : ''}>${c.points ? `${pointsOf(c, n)}点` : n}</option>`).join('')}</select></label>`).join('')}
      </div></td></tr>`;
  };
  render(`
    <div class="row"><h1 class="grow">評価一覧</h1>${periodPicker()}
      <button id="approveAll">提出済みを一括承認</button><button id="publishAll" class="primary">承認済みを一括公開</button><button id="csv">CSV出力</button></div>
    <div class="row filters tabs">${Object.entries(TRACK_LABEL).map(([k, l]) => `<button data-track="${k}" class="${k === track ? 'on' : ''}">${l}（${count(k)}名）</button>`).join('')}</div>
    <div class="row filters">
      <select id="fac"><option value="0">全施設</option>${S.facilities.map((f) => `<option value="${f.id}" ${f.id === fac ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select>
      <input id="lkw" placeholder="氏名で検索" value="${esc(kw)}">
      ${mgr ? '' : `<select id="lrank">${optionsHTML(rankOptions('全ランク'), rk)}</select>`}
      <select id="lstage">${optionsHTML([['', '全状況'], ...STAGES.map(([s]) => [s, s])], stg)}</select>
      <span class="muted">${list.length} / ${inTrack.length}名</span></div>
    ${mgr ? `<p class="muted">管理者：${crit.length}項目・${maxScore(crit)}点満点。事業所の実績・ランクはありません。昇給額は右端の ✎ で入力すると、給与改定の「昇給額を反映」で基本給(後)に入ります。</p>` : ''}
    ${open ? '' : '<p class="muted"><span class="chip warn">締め</span>　締めた期です。右端の ✎ で直せますが、保存すると確定済みの評価が変わります。</p>'}
    <div class="panel scroll"><table id="lt">
      <tr><th>施設</th><th>氏名</th><th>等級</th><th class="num">自己</th><th class="num">一次</th>${mgr ? '' : '<th class="num">KPI</th>'}<th class="num">最終合計</th>${mgr ? '' : '<th>ランク</th>'}<th class="num">昇給額</th><th>状況</th><th></th></tr>
      ${list.map((e) => rowHTML(e)).join('')}
    </table></div>`);
  bindPeriodPicker();
  bindFilters('hr-list', { fac: 'fac', lkw: 'lkw', lrank: 'lrank', lstage: 'lstage' });
  $$('[data-track]').forEach((b) => (b.onclick = () => { sessionStorage.setItem('ltrack', b.dataset.track); go('hr-list'); }));
  sortable($('#lt'), `hr-list:${track}`);
  // One table-level handler, so rows swapped between view and edit keep working. A plain row click opens the detail.
  $('#lt').onclick = async (ev) => {
    const tr = ev.target.closest('tr[data-id], tr[data-sub]'); if (!tr) return;
    const id = tr.dataset.id ?? tr.dataset.sub, e = empBy[id];
    const main = $(`#lt tr[data-id="${id}"]`), sub = $(`#lt tr[data-sub="${id}"]`);
    const b = ev.target.closest('button');
    if (!b) { if (!main.classList.contains('editing')) evalDetail(id).catch((er) => toast(er.message, true)); return; }
    const swap = (editing) => { sub?.remove(); main.outerHTML = rowHTML(e, editing); };
    if (b.classList.contains('re')) {
      if ($('#lt tr.editing')) return toast('修正中の行を保存するか取消してください', true);
      swap(true); $(`#lt tr[data-id="${id}"] input`)?.focus();
    } else if (b.classList.contains('rc')) {
      swap(false);
    } else if (b.classList.contains('rs')) {
      const grade = $('input[data-k="grade"]', main).value.trim();
      // Blank number fields mean "use the calculated value".
      const nums = {};
      for (const [k, label] of [['kpi_score', 'KPI点'], ['self_total', '自己'], ['prim_total', '一次'], ['total_manual', '最終合計'], ['up_manual', '昇給額']]) {
        const v = $(`input[data-k="${k}"]`, main)?.value.replace(/,/g, '').trim() ?? '';
        if (v !== '' && !/^-?\d+$/.test(v)) return toast(`${label}は整数で入力してください`, true);
        nums[k] = v === '' ? null : Number(v);
      }
      const rankIn = $('select[data-k="rank_manual"]', main)?.value || null;
      const scores = {};
      $$('select[data-c]', sub).forEach((s) => { if (s.value) scores[s.dataset.c] = Number(s.value); });
      const f = R.fin[id];
      if (!open && !confirm('締めた期の評価を変更します。保存しますか？')) return;
      if (open && f?.approved_at && !confirm('人事承認済みの評価です。保存すると合計・ランクが変わることがあります（給与改定の基本給(後)は自動では変わりません）。保存しますか？')) return;
      if (grade !== (e.grade ?? '')) await q(sb.from('employees').update({ grade: grade || null }).eq('id', id));
      // Typed-in 自己/一次 totals are only written when they changed, so no empty review rows are created otherwise.
      for (const [tbl, k, r] of [['self_reviews', 'self_total', R.self[id]], ['primary_reviews', 'prim_total', R.prim[id]]]) {
        if (nums[k] !== (r?.total_manual ?? null)) await q(sb.from(tbl).upsert({ period_id: S.period.id, employee_id: id, total_manual: nums[k] }));
      }
      // A blank KPI falls back to the facility KPI (compute_final fills it in).
      const patch = { scores, kpi_score: mgr ? null : nums.kpi_score, total_manual: nums.total_manual, rank_manual: mgr ? null : rankIn, up_manual: nums.up_manual };
      if (f) await q(sb.from('final_reviews').update(patch).eq('period_id', S.period.id).eq('employee_id', id));
      else if (Object.keys(scores).length || patch.total_manual != null || patch.rank_manual || patch.up_manual != null) {
        await q(sb.from('final_reviews').insert({ period_id: S.period.id, employee_id: id, ...patch }));
      }
      toast('保存しました'); go('hr-list');
    }
  };
  // Preview the total and rank while editing; the saved values come from the database.
  $('#lt').onchange = (ev) => {
    const tr = ev.target.closest('tr.editing'); if (!tr) return;
    const id = tr.dataset.id ?? tr.dataset.sub;
    const main = $(`#lt tr[data-id="${id}"]`), sub = $(`#lt tr[data-sub="${id}"]`);
    const scores = {};
    $$('select[data-c]', sub).forEach((s) => { if (s.value) scores[s.dataset.c] = Number(s.value); });
    const kpi = mgr ? 0 : Number($('input[data-k="kpi_score"]', main)?.value) || 0;
    const calc = sumScores(scores, crit) + kpi * S.period.kpi_weight;
    const totIn = $('input[data-k="total_manual"]', main);
    totIn.placeholder = calc;
    if (mgr) return;
    // The placeholders show what a blank field will become.
    const typed = totIn.value.replace(/,/g, '').trim();
    const auto = rankOf(typed !== '' && !isNaN(typed) ? Number(typed) : calc);
    const sel = $('select[data-k="rank_manual"]', main);
    sel.options[0].textContent = `自動（${auto?.rank ?? '–'}）`;
    $('input[data-k="up_manual"]', main).placeholder = (S.period.rank_rules ?? []).find((r) => r.rank === sel.value)?.up ?? auto?.up ?? '';
  };
  $('#lt').oninput = $('#lt').onchange;
  const ids = list.map((e) => e.id);
  $('#approveAll').onclick = async () => {
    const t = ids.filter((id) => R.fin[id]?.submitted_at && !R.fin[id]?.approved_at);
    if (!t.length) return toast('承認待ちはありません');
    if (!confirm(`${t.length}名の最終評価を承認します。`)) return;
    await q(sb.from('final_reviews').update({ approved_at: new Date().toISOString() }).eq('period_id', S.period.id).in('employee_id', t));
    toast('承認しました'); go('hr-list');
  };
  $('#publishAll').onclick = async () => {
    const t = ids.filter((id) => R.fin[id]?.approved_at && !R.fin[id]?.published);
    if (!t.length) return toast('公開待ちはありません');
    if (!confirm(`${t.length}名の評価結果を本人に公開します。`)) return;
    await q(sb.from('final_reviews').update({ published: true }).eq('period_id', S.period.id).in('employee_id', t));
    toast('公開しました'); go('hr-list');
  };
  $('#csv').onclick = () => downloadCSV(`評価一覧_${TRACK_LABEL[track]}_${S.period.name}.csv`, [
    ['施設', '氏名', '等級', '自己合計', '一次合計', 'KPI点', ...crit.map((c) => `最終:${c.name}`), '最終合計', 'ランク', '昇給額', '承認', '公開'],
    ...list.map((e) => { const f = R.fin[e.id] ?? {}; return [facName(e.facility_id), fullName(e), e.grade, totOf(R.self[e.id]), totOf(R.prim[e.id]),
      f.kpi_score ?? '', ...crit.map((c) => (f.scores?.[c.id] ? pointsOf(c, f.scores[c.id]) : '')), f.total ?? '', f.rank ?? '', f.up_amount ?? '', f.approved_at ? '済' : '', f.published ? '済' : '']; }),
  ]);
};

// ---------- HR: salary ----------
const monthly = (r, side) => SALARY_ITEMS.reduce((t, [k]) => t + (Number(r[`${k}_${side}`]) || 0), 0);
// Rank and raise used for the salary revision: a hand-entered value (e.g. a recommendation) wins over the final review.
const salaryEval = (r, f) => ({
  rank: r.eval_rank ?? f?.rank ?? null,
  up: r.eval_up ?? (r.eval_rank != null ? (S.period?.rank_rules ?? []).find((x) => x.rank === r.eval_rank)?.up ?? null : f?.up_amount ?? null),
  manual: r.eval_rank != null || r.eval_up != null,
});
function evalCell(r, f, editable) {
  const ev = salaryEval(r, f);
  const ref = f?.rank ? `評価 ${esc(f.rank)} +${yen(f.up_amount)}` : f?.total != null ? `${f.total}点` : esc(r.legacy_eval);
  if (editable) {
    return `<input class="xs" data-k="eval_rank" value="${esc(r.eval_rank)}" placeholder="${esc(f?.rank ?? '')}">
      +<input class="sm" data-k="eval_up" value="${r.eval_up ?? ''}" placeholder="${f?.up_amount ?? ''}" inputmode="numeric">
      <div class="muted" style="font-size:12px">${ref}</div>`;
  }
  if (!ev.rank && ev.up == null) return f?.total != null && !f.rank ? ref : esc(r.legacy_eval);
  return `<b>${esc(ev.rank)}</b> +${yen(ev.up)}${ev.manual ? ` <span class="chip warn" title="評価欄で上書き">上書き</span><div class="muted" style="font-size:12px">${ref}</div>` : ''}`;
}
VIEWS['hr-salary'] = async () => {
  const p = S.period;
  const [rows, emps, fins] = await Promise.all([
    q(sb.from('salary_revisions').select('*').eq('period_id', p.id)),
    q(sb.from('employees').select('*').eq('active', true)),
    q(sb.from('final_reviews').select('employee_id, scores, total, rank, up_amount, up_manual, approved_at').eq('period_id', p.id)),
  ]);
  const empBy = Object.fromEntries(emps.map((e) => [e.id, e]));
  const finBy = Object.fromEntries(fins.map((f) => [f.employee_id, f]));
  // Same split as 評価一覧: by the items the review was scored on, else the employee's current 評価区分.
  const trackFor = (r) => scoredTrack(finBy[r.employee_id]?.scores) ?? trackOf(empBy[r.employee_id]);
  const track = filterVal('ltrack') || 'general', mgr = track === 'manager';
  const fac = Number(sessionStorage.getItem('fac')) || 0;
  const kw = filterVal('salkw'), rk = mgr ? '' : filterVal('salrank'), man = filterVal('salman');
  const valid = rows.filter((r) => empBy[r.employee_id]);
  const count = (t) => valid.filter((r) => trackFor(r) === t).length;
  const inScope = valid.filter((r) => trackFor(r) === track && (!fac || empBy[r.employee_id].facility_id === fac));
  const list = inScope.filter((r) => {
    const ev = salaryEval(r, finBy[r.employee_id]);
    return (!kw || fullName(empBy[r.employee_id]).includes(kw)) && (!rk || (ev.rank ?? '-') === rk) && (!man || ev.manual === (man === '1'));
  })
    .sort((a, b) => (S.facilities.find((f) => f.id === empBy[a.employee_id].facility_id)?.sort ?? 99) - (S.facilities.find((f) => f.id === empBy[b.employee_id].facility_id)?.sort ?? 99));
  const sumB = list.reduce((t, r) => t + monthly(r, 'before'), 0), sumA = list.reduce((t, r) => t + (r.base_after != null ? monthly(r, 'after') : monthly(r, 'before')), 0);
  // Rows are read-only; HR and directors press ✎ to edit one row, even after the period is closed.
  // The bulk buttons only run while the period is open.
  const editable = isHR(), open = p.status !== 'closed';
  const byId = Object.fromEntries(list.map((r) => [r.employee_id, r]));
  const rowHTML = (r, editing = false) => {
    const e = empBy[r.employee_id], f = finBy[r.employee_id];
    const a = r.base_after != null ? monthly(r, 'after') : null;
    const inp = (k, cls = 'sm') => editing ? `<input class="${cls}" data-k="${k}" value="${esc(r[k] ?? '')}" ${cls === 'sm' ? 'inputmode="numeric"' : ''}>` : esc(cls === 'sm' ? yen(r[k]) : r[k]);
    return `<tr data-id="${r.employee_id}"${editing ? ' class="editing"' : ''}>
      <td data-sort="${facSort(e.facility_id)}">${esc(facName(e.facility_id))}</td><td>${esc(fullName(e))}</td>
      <td style="white-space:nowrap">${editing ? `${esc(r.grade_before)}→${inp('grade_after', 'xs')}` : `${esc(r.grade_before)}${r.grade_after && r.grade_after !== r.grade_before ? '→' + esc(r.grade_after) : ''}`}</td>
      <td style="white-space:nowrap" data-sort="${esc(salaryEval(r, f).rank ?? '')}">${evalCell(r, f, editing)}</td>
      <td class="num">${yen(r.base_before)}</td><td class="num">${inp('base_after')}</td>
      ${SALARY_ITEMS.slice(1).map(([k]) => `<td class="num">${inp(`${k}_after`)}</td>`).join('')}
      <td class="num">${yen(monthly(r, 'before'))}</td><td class="num">${a == null ? '' : yen(a)}</td><td class="num">${a == null ? '' : yen(a - monthly(r, 'before'))}</td>
      <td>${inp('note', '')}</td>
      ${editable ? `<td style="white-space:nowrap">${editing ? '<button class="rs primary">保存</button><button class="rc">取消</button>' : '<button class="re" title="この行を修正">✎</button>'}</td>` : ''}</tr>`;
  };
  render(`
    <div class="row"><h1 class="grow">給与改定</h1>${periodPicker()}
      ${open ? `<button id="seed">前期の改定後を取り込む</button><button id="apply">${mgr ? '昇給額を反映' : '評価ランクの昇給額を反映'}</button>` : ''}<button id="csv">CSV出力</button></div>
    ${open || !editable ? '' : '<p class="muted"><span class="chip warn">締め</span>　締めた期です。右端の ✎ で直せますが、保存すると確定済みの給与が変わります。</p>'}
    <div class="row filters tabs">${Object.entries(TRACK_LABEL).map(([k, l]) => `<button data-track="${k}" class="${k === track ? 'on' : ''}">${l}（${count(k)}名）</button>`).join('')}</div>
    <div class="row filters">
      <select id="fac"><option value="0">全施設</option>${S.facilities.map((f) => `<option value="${f.id}" ${f.id === fac ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select>
      <input id="salkw" placeholder="氏名で検索" value="${esc(kw)}">
      ${mgr ? '' : `<select id="salrank">${optionsHTML(rankOptions('全ランク'), rk)}</select>`}
      <select id="salman">${optionsHTML([['', '上書きを含む'], ['1', '上書きだけ'], ['0', '上書きを除く']], man)}</select></div>
    <p class="muted">月額計（通勤手当を除く）：改定前 ${yen(sumB)}円 → 改定後 ${yen(sumA)}円（差額 ${yen(sumA - sumB)}円／${sumB ? ((sumA / sumB - 1) * 100).toFixed(2) : 0}%）　${list.length} / ${inScope.length}名</p>
    <div class="panel scroll"><table id="st">
      <tr><th>施設</th><th>氏名</th><th>等級</th><th>評価</th><th class="num">基本給(前)</th><th class="num">基本給(後)</th>${SALARY_ITEMS.slice(1).map(([, l]) => `<th class="num">${l}(後)</th>`).join('')}<th class="num">月額計(前)</th><th class="num">月額計(後)</th><th class="num">差額</th><th>備考</th>${editable ? '<th></th>' : ''}</tr>
      ${list.map((r) => rowHTML(r)).join('')}
    </table></div>
    <p class="muted">固定残業手当は基本給に連動するため、改定後の金額を確認して入力してください。</p>`);
  bindPeriodPicker();
  bindFilters('hr-salary', { fac: 'fac', salkw: 'salkw', salrank: 'salrank', salman: 'salman' });
  $$('[data-track]').forEach((b) => (b.onclick = () => { sessionStorage.setItem('ltrack', b.dataset.track); go('hr-salary'); }));
  sortable($('#st'), `hr-salary:${track}`);
  $('#csv').onclick = () => downloadCSV(`給与改定_${TRACK_LABEL[track]}_${p.name}.csv`, [
    ['施設', '姓', '名', '等級(前)', '等級(後)', '評価', '昇給額', ...SALARY_ITEMS.flatMap(([, l]) => [`${l}(前)`, `${l}(後)`]), '通勤(前)', '通勤(後)', '月額計(前)', '月額計(後)', '差額', '備考'],
    ...list.map((r) => { const e = empBy[r.employee_id], f = finBy[r.employee_id]; const a = r.base_after != null ? monthly(r, 'after') : ''; return [
      facName(e.facility_id), e.last_name, e.first_name, r.grade_before, r.grade_after, salaryEval(r, f).rank ?? r.legacy_eval ?? '', salaryEval(r, f).up ?? '',
      ...SALARY_ITEMS.flatMap(([k]) => [r[`${k}_before`], r[`${k}_after`]]), r.commute_before, r.commute_after,
      monthly(r, 'before'), a, a === '' ? '' : a - monthly(r, 'before'), r.note]; }),
  ]);
  if (!editable) return;
  // One table-level handler, so rows swapped between view and edit keep working.
  $('#st').onclick = async (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    const tr = b.closest('tr'), r = byId[tr?.dataset.id]; if (!r) return;
    const swap = (editing) => { tr.outerHTML = rowHTML(r, editing); };
    if (b.classList.contains('re')) {
      if ($('#st tr.editing')) return toast('修正中の行を保存するか取消してください', true);
      swap(true); $(`#st tr[data-id="${r.employee_id}"] input`)?.focus();
    } else if (b.classList.contains('rc')) {
      swap(false);
    } else if (b.classList.contains('rs')) {
      const patch = {};
      $$('input', tr).forEach((i) => (patch[i.dataset.k] = ['note', 'eval_rank', 'grade_after'].includes(i.dataset.k) ? i.value.trim() || null : i.value === '' ? null : Number(i.value.replace(/,/g, ''))));
      if (!open && !confirm('締めた期の給与を変更します。保存しますか？')) return;
      await q(sb.from('salary_revisions').update(patch).eq('period_id', p.id).eq('employee_id', r.employee_id));
      toast('保存しました'); go('hr-salary');
    }
  };
  if (!open) return;
  $('#seed').onclick = async () => {
    const prev = S.periods.filter((x) => x.starts_on < p.starts_on).sort((a, b) => (a.starts_on < b.starts_on ? 1 : -1))[0];
    if (!prev) return toast('前期がありません', true);
    const prevRows = await q(sb.from('salary_revisions').select('*').eq('period_id', prev.id));
    const have = new Set(rows.map((r) => r.employee_id));
    const ins = prevRows.filter((r) => empBy[r.employee_id] && !have.has(r.employee_id)).map((r) => {
      const o = { period_id: p.id, employee_id: r.employee_id, grade_before: r.grade_after ?? r.grade_before };
      for (const [k] of [...SALARY_ITEMS, ['commute']]) {
        o[`${k}_before`] = r.base_after != null ? r[`${k}_after`] ?? r[`${k}_before`] : r[`${k}_before`];
        if (k !== 'base') o[`${k}_after`] = o[`${k}_before`];
      }
      o.grade_after = o.grade_before;
      return o;
    });
    if (!ins.length) return toast('取り込む対象はありません');
    if (!confirm(`${prev.name} の改定後給与を、${ins.length}名分「改定前」として取り込みます。`)) return;
    await q(sb.from('salary_revisions').insert(ins));
    toast(`${ins.length}名を取り込みました`); go('hr-salary');
  };
  $('#apply').onclick = async () => {
    // Managers have no rank, so an approved review alone has no raise to apply; skip them until a raise is typed in.
    // A raise HR typed in on 評価一覧 (up_manual) counts even before approval.
    const t = list.filter((r) => (finBy[r.employee_id]?.approved_at || r.eval_up != null || finBy[r.employee_id]?.up_manual != null) && r.base_before != null && salaryEval(r, finBy[r.employee_id]).up != null);
    if (!t.length) return toast('人事承認済みの評価・入力した昇給額がありません', true);
    if (!confirm(`人事承認済み・昇給額を入力した ${t.length}名の基本給(後)を「基本給(前)＋昇給額」で上書きします。`)) return;
    for (const r of t) {
      await q(sb.from('salary_revisions').update({ base_after: r.base_before + (salaryEval(r, finBy[r.employee_id]).up ?? 0) }).eq('period_id', p.id).eq('employee_id', r.employee_id));
    }
    toast('反映しました'); go('hr-salary');
  };
};

// ---------- HR: raise summary ----------
// UP額 = 月額計(後) − 月額計(前)（通勤手当を除く、給与改定と同じ計算）。基本給(後)が未入力の人は「未入力」として合計に入れない。
VIEWS['hr-raise'] = async () => {
  const p = S.period;
  const [rows, emps, fins] = await Promise.all([
    q(sb.from('salary_revisions').select('*').eq('period_id', p.id)),
    q(sb.from('employees').select('*').eq('active', true)),
    q(sb.from('final_reviews').select('employee_id, scores').eq('period_id', p.id)),
  ]);
  const empBy = Object.fromEntries(emps.map((e) => [e.id, e]));
  const finBy = Object.fromEntries(fins.map((f) => [f.employee_id, f]));
  const trackFor = (r) => scoredTrack(finBy[r.employee_id]?.scores) ?? trackOf(empBy[r.employee_id]);
  // 区分 and 施設 can each be any combination (e.g. 一般＋管理者, 別邸樹＋東匠庵). null = everything ticked.
  const picked = (key) => { const v = sessionStorage.getItem(key); return v == null ? null : v.split(',').filter(Boolean); };
  const tracks = picked('rtracks'), facs = picked('rfacs')?.map(Number) ?? null;
  const has = (sel, v) => !sel || sel.includes(v);
  const kw = filterVal('rkw'), gr = filterVal('rgrade'), st = filterVal('rstate');
  const valid = rows.filter((r) => empBy[r.employee_id]);
  const count = (t) => valid.filter((r) => trackFor(r) === t).length;
  const inTrack = valid.filter((r) => has(tracks, trackFor(r)));
  const gradeOf = (r) => r.grade_after || r.grade_before || '';
  const people = inTrack.map((r) => {
    const e = empBy[r.employee_id], before = monthly(r, 'before'), done = r.base_after != null;
    const after = done ? monthly(r, 'after') : null;
    return { r, e, trk: trackFor(r), before, after, up: done ? after - before : null, baseUp: done ? r.base_after - (r.base_before ?? 0) : null };
  });
  const list = people.filter(({ r, e, up }) => has(facs, e.facility_id) && (!kw || fullName(e).includes(kw)) && (!gr || gradeOf(r) === gr)
    && (!st || (st === 'none' ? up == null : st === 'zero' ? up === 0 : st === 'up' ? up > 0 : up < 0)))
    .sort((a, b) => facSort(a.e.facility_id) - facSort(b.e.facility_id) || a.e.last_name.localeCompare(b.e.last_name, 'ja'));
  const sum = (arr, k) => arr.reduce((t, x) => t + (x[k] ?? 0), 0);
  const stats = (arr) => {
    const done = arr.filter((x) => x.up != null);
    const b = sum(done, 'before'), a = sum(done, 'after'), u = sum(done, 'up');
    return { n: arr.length, done: done.length, none: arr.length - done.length, before: b, after: a, up: u, baseUp: sum(done, 'baseUp'),
      avg: done.length ? Math.round(u / done.length) : 0, rate: b ? ((a / b - 1) * 100).toFixed(2) : '0.00' };
  };
  const all = stats(list);
  const byFac = S.facilities.map((f) => ({ f, s: stats(list.filter((x) => x.e.facility_id === f.id)) })).filter((x) => x.s.n);
  const grades = [...new Set(inTrack.map(gradeOf).filter(Boolean))].sort();
  const card = (label, v) => `<div><div class="muted" style="font-size:12px">${label}</div><span class="big" style="font-size:22px">${v}</span></div>`;
  const chk = (name, v, label, on) => `<label class="chk"><input type="checkbox" name="${name}" value="${v}" ${on ? 'checked' : ''}>${esc(label)}</label>`;
  const facLabel = !facs || facs.length === S.facilities.length ? '全施設' : facs.length ? facs.map(facName).join('＋') : '（施設を選んでください）';
  const trackLabel = !tracks || tracks.length === 2 ? '一般＋管理者' : tracks.length ? TRACK_LABEL[tracks[0]] : '（区分を選んでください）';
  const bothTracks = !tracks || tracks.length > 1;
  render(`
    <div class="row"><h1 class="grow">昇給集計</h1>${periodPicker()}<button id="csv">CSV出力</button></div>
    <div class="panel picks">
      <div class="row"><b class="pick-h">区分</b>${Object.entries(TRACK_LABEL).map(([k, l]) => chk('rt', k, `${l}（${count(k)}名）`, has(tracks, k))).join('')}</div>
      <div class="row"><b class="pick-h">施設</b>${S.facilities.map((f) => chk('rf', f.id, f.name, has(facs, f.id))).join('')}
        <button type="button" id="rfall">すべて選ぶ</button><button type="button" id="rfnone">すべて外す</button></div>
    </div>
    <p class="muted">集計の対象：<b>${esc(trackLabel)}</b>　／　<b>${esc(facLabel)}</b></p>
    <div class="row filters">
      <input id="rkw" placeholder="氏名で検索" value="${esc(kw)}">
      <select id="rgrade">${optionsHTML([['', '全等級'], ...grades.map((g) => [g, g])], gr)}</select>
      <select id="rstate">${optionsHTML([['', 'UP額：すべて'], ['up', 'UPあり'], ['zero', 'UPなし（0円）'], ['down', '減額'], ['none', '未入力']], st)}</select>
      <span class="muted">${list.length} / ${inTrack.length}名</span></div>
    <div class="panel summary">
      ${card('UP額 合計（月額）', `${yen(all.up)}円`)}${card('平均 UP額', `${yen(all.avg)}円`)}${card('上昇率', `${all.rate}%`)}
      ${card('月額計 改定前 → 改定後', `${yen(all.before)} → ${yen(all.after)}円`)}${card('うち基本給の UP', `${yen(all.baseUp)}円`)}
      ${all.none ? card('未入力', `${all.none}名`) : ''}
    </div>
    <p class="muted">UP額＝月額計(後)−月額計(前)（通勤手当を除く）。基本給(後)が未入力の人は合計・平均に入れていません。</p>
    <h2>施設別</h2>
    <div class="panel scroll"><table id="rt">
      <tr><th>施設</th><th class="num">人数</th><th class="num">月額計(前)</th><th class="num">月額計(後)</th><th class="num">UP額 合計</th><th class="num">平均 UP額</th><th class="num">うち基本給</th><th class="num">上昇率(%)</th><th class="num">未入力</th></tr>
      ${byFac.map(({ f, s }) => `<tr><td data-sort="${f.sort}">${esc(f.name)}</td><td class="num">${s.n}</td><td class="num">${yen(s.before)}</td><td class="num">${yen(s.after)}</td>
        <td class="num"><b>${yen(s.up)}</b></td><td class="num">${yen(s.avg)}</td><td class="num">${yen(s.baseUp)}</td><td class="num">${s.rate}</td><td class="num">${s.none || ''}</td></tr>`).join('')}
      <tr data-total style="font-weight:600"><td>合計</td><td class="num">${all.n}</td><td class="num">${yen(all.before)}</td><td class="num">${yen(all.after)}</td><td class="num">${yen(all.up)}</td><td class="num">${yen(all.avg)}</td><td class="num">${yen(all.baseUp)}</td><td class="num">${all.rate}</td><td class="num">${all.none || ''}</td></tr>
    </table></div>
    <h2>個人別</h2>
    <div class="panel scroll"><table id="rp">
      <tr><th>施設</th><th>氏名</th>${bothTracks ? '<th>区分</th>' : ''}<th>等級</th><th class="num">基本給(前)</th><th class="num">基本給(後)</th><th class="num">月額計(前)</th><th class="num">月額計(後)</th><th class="num">UP額</th></tr>
      ${list.map(({ r, e, trk, before, after, up }) => `<tr><td data-sort="${facSort(e.facility_id)}">${esc(facName(e.facility_id))}</td><td>${esc(fullName(e))}</td>
        ${bothTracks ? `<td>${TRACK_LABEL[trk]}</td>` : ''}<td>${esc(r.grade_before)}${r.grade_after && r.grade_after !== r.grade_before ? '→' + esc(r.grade_after) : ''}</td>
        <td class="num">${yen(r.base_before)}</td><td class="num">${yen(r.base_after)}</td><td class="num">${yen(before)}</td><td class="num">${after == null ? '' : yen(after)}</td>
        <td class="num" data-sort="${up ?? ''}">${up == null ? '<span class="muted">未入力</span>' : `<b>${yen(up)}</b>`}</td></tr>`).join('')}
    </table></div>`);
  bindPeriodPicker();
  bindFilters('hr-raise', { rkw: 'rkw', rgrade: 'rgrade', rstate: 'rstate' });
  // Save the ticked boxes; when every box is ticked, store nothing so a new facility is included too.
  const savePicks = (name, key) => {
    const boxes = $$(`input[name="${name}"]`), on = boxes.filter((b) => b.checked).map((b) => b.value);
    if (on.length === boxes.length) sessionStorage.removeItem(key); else sessionStorage.setItem(key, on.join(','));
    go('hr-raise');
  };
  $$('input[name="rt"]').forEach((b) => (b.onchange = () => savePicks('rt', 'rtracks')));
  $$('input[name="rf"]').forEach((b) => (b.onchange = () => savePicks('rf', 'rfacs')));
  $('#rfall').onclick = () => { sessionStorage.removeItem('rfacs'); go('hr-raise'); };
  $('#rfnone').onclick = () => { sessionStorage.setItem('rfacs', ''); go('hr-raise'); };
  // Keep the 合計 row at the bottom when the facility table is re-sorted.
  const totalRow = $('#rt tr[data-total]'); totalRow.remove();
  sortable($('#rt'), 'hr-raise-fac');
  $('#rt').append(totalRow);
  $$('#rt th').forEach((th) => th.addEventListener('click', () => $('#rt').append(totalRow)));
  sortable($('#rp'), `hr-raise:${bothTracks}`);
  $('#csv').onclick = () => downloadCSV(`昇給集計_${trackLabel}_${facLabel}_${p.name}.csv`, [
    ['施設', '人数', '月額計(前)', '月額計(後)', 'UP額合計', '平均UP額', 'うち基本給', '上昇率(%)', '未入力'],
    ...byFac.map(({ f, s }) => [f.name, s.n, s.before, s.after, s.up, s.avg, s.baseUp, s.rate, s.none]),
    ['合計', all.n, all.before, all.after, all.up, all.avg, all.baseUp, all.rate, all.none],
    [],
    ['施設', '姓', '名', '区分', '等級(前)', '等級(後)', '基本給(前)', '基本給(後)', '月額計(前)', '月額計(後)', 'UP額'],
    ...list.map(({ r, e, trk, before, after, up }) => [facName(e.facility_id), e.last_name, e.first_name, TRACK_LABEL[trk], r.grade_before, r.grade_after, r.base_before, r.base_after, before, after ?? '', up ?? '']),
  ]);
};

// ---------- HR: bonus ----------
// 賞与 = 基本給 × 在籍係数 × 出勤係数 × 評価係数（円未満切り捨て）、支給額 = 賞与 + 在籍加算. The database computes both.
// 在籍加算 is paid with some rounds only (夏季); for the others (冬季) its column is hidden and left blank.
// 基本給 is copied from 給与改定の「基本給(前)」 of the round's period when the round is made, and can be fixed per row.
const BONUS_COEFS = [['enroll_coef', '在籍係数'], ['attend_coef', '出勤係数'], ['eval_coef', '評価係数']];
const coefTxt = (v) => (v == null ? '' : String(Number(v)));
// パート and アルバイト are not in 給与改定; their bonus base (原資) is a flat amount. They get their own tab.
const PART = 'パート', ARBEIT = 'アルバイト', PART_BASE = 50000;
const isPart = (e) => e?.employment_type === PART || e?.employment_type === ARBEIT;
const EMP_TYPES = ['正社員', '契約社員', PART, ARBEIT];
// 賞与 and 賞与集計 split people into 一般 / 管理者（評価区分）/ パート.
const BONUS_TYPES = { general: '一般', manager: '管理者', part: `${PART}・${ARBEIT}` };
const bonusTypeOf = (e) => (isPart(e) ? 'part' : isMgr(e) ? 'manager' : 'general');
// The group has three companies (法人). Facilities not listed here belong to (株)新日本ホテルズ.
const COMPANIES = [['snh', '(株)新日本ホテルズ'], ['kma', '(株)K.M.A SPA&RESORTS'], ['spg', 'スパーグリネス(有)'], ['tkn', '(株)大観荘'], ['gjk', '雅叙苑観光(有)']];
const companyOfFac = (id) => {
  const n = facName(id);
  if (n.includes('アコンカグア')) return 'kma';
  if (/グリネス/.test(n)) return 'spg';
  if (n.includes('大観荘')) return 'tkn';
  if (n.includes('雅叙苑') || n.includes('天空の森')) return 'gjk';
  return 'snh';
};
const companyName = (k) => COMPANIES.find(([c]) => c === k)?.[1] ?? '';
// 賞与にかかる社会保険料の会社負担の予測（令和8年度の率）。生年月日と加入の情報がないので、
// パート・アルバイト以外は加入、介護保険は含めない、とみなす。健康保険は協会けんぽの都道府県別（熊本・大分 10.08%、鹿児島 10.13%）の半分。
const SHAHO_HEALTH = { snh: 5.04, kma: 5.04, spg: 5.04, tkn: 5.04, gjk: 5.065 };
const SHAHO_ITEMS = [['health', '健康保険'], ['kosodate', '子ども・子育て支援金'], ['pension', '厚生年金'], ['kyoshutsu', '子ども・子育て拠出金'], ['koyo', '雇用保険']];
const shahoOf = (total, e, co) => {
  const z = Object.fromEntries(SHAHO_ITEMS.map(([k]) => [k, 0]));
  if (!total || isPart(e)) return { ...z, sum: 0, insured: false };
  const std = Math.floor(total / 1000) * 1000; // 標準賞与額（1,000円未満切り捨て）
  const hStd = Math.min(std, 5730000), pStd = Math.min(std, 1500000); // 健保は年度573万円、厚生年金は1回150万円が上限
  const v = { health: hStd * SHAHO_HEALTH[co] / 100, kosodate: hStd * 0.115 / 100, pension: pStd * 9.15 / 100, kyoshutsu: pStd * 0.36 / 100, koyo: total * 0.85 / 100 };
  for (const k in v) v[k] = Math.round(v[k]);
  return { ...v, sum: Object.values(v).reduce((a, b) => a + b, 0), insured: true };
};
VIEWS['hr-bonus'] = async () => {
  const rounds = await q(sb.from('bonus_rounds').select('*').order('eval_to', { ascending: false }));
  const rid = Number(sessionStorage.getItem('bround')) || rounds[0]?.id;
  const round = rounds.find((r) => r.id === rid) ?? rounds[0];
  const [rows, emps] = round ? await Promise.all([
    q(sb.from('bonuses').select('*').eq('round_id', round.id)),
    q(sb.from('employees').select('id, last_name, first_name, facility_id, active, employment_type, eval_track')),
  ]) : [[], await q(sb.from('employees').select('id, last_name, first_name, facility_id, active, employment_type, eval_track'))];
  const empBy = Object.fromEntries(emps.map((e) => [e.id, e]));
  const inRound = new Set(rows.map((r) => r.employee_id));
  const notIn = emps.filter((e) => e.active && !inRound.has(e.id))
    .sort((a, b) => facSort(a.facility_id) - facSort(b.facility_id) || a.last_name.localeCompare(b.last_name, 'ja'));
  const fac = Number(sessionStorage.getItem('fac')) || 0;
  const kw = filterVal('bkw'), st = filterVal('bst'), tab = BONUS_TYPES[filterVal('btype')] ? filterVal('btype') : 'general', part = tab === 'part';
  const all = rows.filter((r) => empBy[r.employee_id]);
  const valid = all.filter((r) => bonusTypeOf(empBy[r.employee_id]) === tab);
  const list = valid.filter((r) => (!fac || empBy[r.employee_id].facility_id === fac) && (!kw || fullName(empBy[r.employee_id]).includes(kw))
    && (!st || (st === 'todo' ? r.total == null : r.total != null)))
    .sort((a, b) => facSort(empBy[a.employee_id].facility_id) - facSort(empBy[b.employee_id].facility_id));
  const byId = Object.fromEntries(list.map((r) => [r.employee_id, r]));
  const addOn = round?.has_enroll_add ?? true;
  const sum = (k) => list.reduce((t, r) => t + (r[k] ?? 0), 0);
  const todo = list.filter((r) => r.total == null).length;
  const rowHTML = (r, editing = false) => {
    const e = empBy[r.employee_id];
    const inp = (k, cls, val) => editing ? `<input class="${cls}" data-k="${k}" value="${esc(val ?? '')}" inputmode="${k === 'note' ? 'text' : 'decimal'}">` : '';
    return `<tr data-id="${r.employee_id}"${editing ? ' class="editing"' : ''}>
      <td data-sort="${facSort(e.facility_id)}">${esc(facName(e.facility_id))}</td><td>${esc(fullName(e))}${e.active ? '' : ' <span class="chip warn">退職</span>'}</td>
      <td class="num">${editing ? inp('base_salary', 'sm', r.base_salary) : yen(r.base_salary)}</td>
      ${BONUS_COEFS.map(([k]) => `<td class="num">${editing ? inp(k, 'xs', coefTxt(r[k])) : coefTxt(r[k])}</td>`).join('')}
      <td class="num">${yen(r.bonus)}</td>
      ${addOn ? `<td class="num">${editing ? inp('enroll_add', 'sm', r.enroll_add) : yen(r.enroll_add)}</td>` : ''}
      <td class="num"><b>${yen(r.total)}</b></td>
      <td>${editing ? inp('note', '', r.note) : esc(r.note)}</td>
      <td style="white-space:nowrap">${editing ? '<button class="rs primary">保存</button><button class="rc">取消</button><button class="rd danger" title="この人を今回の賞与から外します">外す</button>' : '<button class="re" title="この行を修正">✎</button>'}</td></tr>`;
  };
  render(`
    <div class="row"><h1 class="grow">賞与</h1>
      ${rounds.length ? `<select id="bround">${rounds.map((r) => `<option value="${r.id}" ${r.id === round.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>` : ''}
      ${round ? '<button id="badd" title="給与改定にいる社員と、在籍中のパートのうち、まだ入っていない人を足します">足りない人を取り込む</button><button id="csv">CSV出力</button><button id="bimp">CSV取り込み</button><input id="bfile" type="file" accept=".csv,text/csv" hidden>' : ''}</div>
    ${round ? `<div class="row filters tabs">${Object.entries(BONUS_TYPES).map(([k, l]) => `<button data-btype="${k}" class="${k === tab ? 'on' : ''}">${l}（${all.filter((r) => bonusTypeOf(empBy[r.employee_id]) === k).length}名）</button>`).join('')}</div>
    ${tab === 'part' ? '' : '<p class="muted">一般・管理者は、社員画面の「評価区分」で分かれます。</p>'}
    <p class="muted">評価期間：${esc(round.eval_from ?? '')}～${esc(round.eval_to ?? '')}　／　基本給：${esc(S.periods.find((p) => p.id === round.salary_period_id)?.name ?? '')}の給与改定「基本給(前)」</p>
    <div class="row filters">
      <select id="fac"><option value="0">全施設</option>${S.facilities.map((f) => `<option value="${f.id}" ${f.id === fac ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select>
      <input id="bkw" placeholder="氏名で検索" value="${esc(kw)}">
      <select id="bst">${optionsHTML([['', 'すべて'], ['todo', '支給額が未確定'], ['done', '支給額が確定']], st)}</select></div>
    ${part ? `<p class="muted">パート・アルバイトの基本給（原資）は一律 ${yen(PART_BASE)}円です。</p>` : ''}
    <p class="muted">支給額の合計 <b>${yen(sum('total'))}</b>円${addOn ? `（賞与 ${yen(sum('bonus'))}円＋在籍加算 ${yen(sum('enroll_add'))}円）` : '（在籍加算なし）'}　${list.length} / ${valid.length}名${todo ? `　<span class="chip warn">未確定 ${todo}名</span>` : ''}</p>
    <div class="panel scroll"><table id="bt">
      <tr><th>施設</th><th>氏名</th><th class="num">基本給</th>${BONUS_COEFS.map(([, l]) => `<th class="num">${l}</th>`).join('')}<th class="num">賞与</th>${addOn ? '<th class="num">在籍加算</th>' : ''}<th class="num">支給額</th><th>備考</th><th></th></tr>
      ${list.map((r) => rowHTML(r)).join('')}
    </table></div>
    <p class="muted">賞与＝基本給×在籍係数×出勤係数×評価係数（円未満切り捨て）、支給額＝${addOn ? '賞与＋在籍加算' : '賞与（この賞与は在籍加算なし）'}。係数が1つでも空欄だと賞与・支給額は出ません。右端の ✎ でその行を直せます。</p>
    <p class="muted">まとめて入れるときは「CSV出力」したファイルに基本給・係数${addOn ? '・在籍加算' : ''}・備考を入れて保存し、「CSV取り込み」で読み込みます。ID の列はそのまま残してください（賞与・支給額の列は読み込みません）。</p>` :'<p class="muted">まだ賞与がありません。下で作成してください。</p>'}
    ${round ? `<div class="panel">
      <h2 style="margin-top:0">1名ずつ追加</h2>
      <div class="row"><select id="bpick"><option value="">追加する人を選ぶ（${notIn.length}名）</option>${notIn.map((e) => `<option value="${e.id}">${esc(facName(e.facility_id))}　${esc(fullName(e))}（${esc(e.employment_type ?? '')}）</option>`).join('')}</select>
        <label class="field">基本給<input id="bbase" class="sm" inputmode="numeric"></label><button id="bone" class="primary">追加</button></div>
      <p class="muted">給与改定にいない人（新しく入った契約社員など）はここで追加します。基本給は、パート・アルバイトなら ${yen(PART_BASE)}円、給与改定にいる人はその基本給(前)が入ります（直せます）。係数は 1 で入ります。</p>
    </div>` : ''}
    <div class="panel">
      <h2 style="margin-top:0">新しい賞与を作成</h2>
      <form id="bnf" class="row"><input name="name" placeholder="例：2027年夏季賞与" required>
        <label class="field">評価期間<span class="row"><input name="eval_from" type="date" required>～<input name="eval_to" type="date" required></span></label>
        <label class="field">基本給を取る期間（給与改定の基本給(前)）<select name="salary_period_id">${S.periods.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>
        <label class="row" style="gap:4px"><input name="has_enroll_add" type="checkbox" checked>在籍加算あり（夏季）</label>
        <button class="primary">作成</button></form>
      <p class="muted">作成すると、対象者の3つの係数は 1 で始まります（違う人だけ CSV か ✎ で直します）。</p>
    </div>`);
  // Fill a round with every active employee who has a 給与改定 row in its period, and every active パート at the flat base,
  // who is not in it yet.
  const seed = async (r, have) => {
    const sal = await q(sb.from('salary_revisions').select('employee_id, base_before').eq('period_id', r.salary_period_id));
    const coefs = { enroll_coef: 1, attend_coef: 1, eval_coef: 1 };
    const ins = [
      ...sal.filter((s) => empBy[s.employee_id]?.active && !isPart(empBy[s.employee_id]) && !have.has(s.employee_id)).map((s) => ({ round_id: r.id, employee_id: s.employee_id, base_salary: s.base_before, ...coefs })),
      ...emps.filter((e) => e.active && isPart(e) && !have.has(e.id)).map((e) => ({ round_id: r.id, employee_id: e.id, base_salary: PART_BASE, ...coefs })),
    ];
    if (ins.length) await q(sb.from('bonuses').insert(ins));
    return ins.length;
  };
  $('#bnf').onsubmit = async (ev) => {
    ev.preventDefault();
    const o = Object.fromEntries(new FormData(ev.target));
    o.name = o.name.trim(); o.salary_period_id = Number(o.salary_period_id); o.has_enroll_add = !!o.has_enroll_add;
    if (!confirm(`「${o.name}」を作成し、給与改定の基本給(前)で対象者を取り込みます。`)) return;
    const r = await q(sb.from('bonus_rounds').insert(o).select().single());
    const n = await seed(r, new Set());
    sessionStorage.setItem('bround', r.id); toast(`作成しました（${n}名）`); go('hr-bonus');
  };
  if (!round) return;
  $('#bround').onchange = () => { sessionStorage.setItem('bround', $('#bround').value); go('hr-bonus'); };
  bindFilters('hr-bonus', { fac: 'fac', bkw: 'bkw', bst: 'bst' });
  $$('[data-btype]').forEach((b) => (b.onclick = () => { sessionStorage.setItem('btype', b.dataset.btype); go('hr-bonus'); }));
  sortable($('#bt'), `hr-bonus:${tab}`);
  $('#badd').onclick = async () => {
    const n = await seed(round, inRound);
    toast(n ? `${n}名を取り込みました` : '取り込む人はいません（給与改定にいない人は「1名ずつ追加」で入れてください）'); go('hr-bonus');
  };
  // One person at a time, e.g. a new 契約社員 who is not in 給与改定: 基本給 starts from PART_BASE or their 基本給(前).
  $('#bpick').onchange = async () => {
    const e = empBy[$('#bpick').value];
    if (!e) return ($('#bbase').value = '');
    if (isPart(e)) return ($('#bbase').value = PART_BASE);
    const s = await q(sb.from('salary_revisions').select('base_before').eq('period_id', round.salary_period_id).eq('employee_id', e.id));
    $('#bbase').value = s[0]?.base_before ?? '';
  };
  $('#bone').onclick = async () => {
    const e = empBy[$('#bpick').value];
    if (!e) return toast('追加する人を選んでください', true);
    const raw = $('#bbase').value.replace(/[,円\s]/g, '');
    if (raw !== '' && !(Number(raw) >= 0)) return toast('基本給を数字で入れてください', true);
    await q(sb.from('bonuses').insert({ round_id: round.id, employee_id: e.id, base_salary: raw === '' ? null : Number(raw), enroll_coef: 1, attend_coef: 1, eval_coef: 1 }));
    sessionStorage.setItem('btype', bonusTypeOf(e));
    toast(`${fullName(e)} さんを追加しました${raw === '' ? '（基本給が空欄なので、✎ で入れてください）' : ''}`); go('hr-bonus');
  };
  // The CSV goes out with an ID column so a file filled in elsewhere (e.g. Excel) comes back to the same rows.
  const CSV_HEAD = ['ID', '施設', '姓', '名', '基本給', ...BONUS_COEFS.map(([, l]) => l), '賞与', ...(addOn ? ['在籍加算'] : []), '支給額', '備考'];
  $('#csv').onclick = () => downloadCSV(`賞与_${round.name}.csv`, [
    CSV_HEAD,
    ...list.map((r) => { const e = empBy[r.employee_id]; return [r.employee_id, facName(e.facility_id), e.last_name, e.first_name, r.base_salary, ...BONUS_COEFS.map(([k]) => coefTxt(r[k])), r.bonus, ...(addOn ? [r.enroll_add] : []), r.total, r.note]; }),
  ]);
  $('#bimp').onclick = () => $('#bfile').click();
  $('#bfile').onchange = async () => {
    const file = $('#bfile').files[0]; $('#bfile').value = '';
    if (!file) return;
    let cells;
    try { cells = parseCSV(await readTextFile(file)); } catch { return toast('CSV が読み取れません', true); }
    const head = (cells.shift() ?? []).map((h) => h.trim());
    const col = (name) => head.indexOf(name);
    if (col('ID') < 0) return toast('「CSV出力」で出したファイル（先頭の列が ID）を使ってください', true);
    // 賞与・支給額 are computed by the database, so those columns are ignored.
    const fields = [['base_salary', '基本給'], ...BONUS_COEFS, ...(addOn ? [['enroll_add', '在籍加算']] : [])].filter(([, l]) => col(l) >= 0);
    const have = Object.fromEntries(rows.map((r) => [r.employee_id, r]));
    const errs = [], ups = [];
    let unknown = 0;
    cells.forEach((c, i) => {
      const id = (c[col('ID')] ?? '').trim();
      if (!id) return;
      const r = have[id];
      if (!r) { unknown++; return; }
      const o = { round_id: round.id, employee_id: id };
      for (const [k, l] of fields) {
        const raw = (c[col(l)] ?? '').replace(/[,円\s]/g, '');
        if (raw !== '' && !(Number(raw) >= 0)) { errs.push(`${i + 2}行目 ${l}「${c[col(l)]}」`); return; }
        o[k] = raw === '' ? null : Number(raw);
      }
      if (col('備考') >= 0) o.note = (c[col('備考')] ?? '').trim() || null;
      const changed = Object.keys(o).some((k) => !['round_id', 'employee_id'].includes(k)
        && (k === 'note' ? (o[k] ?? null) !== (r[k] ?? null) : (o[k] == null ? null : Number(o[k])) !== (r[k] == null ? null : Number(r[k]))));
      if (changed) ups.push({ ...o, updated_at: new Date().toISOString() });
    });
    if (errs.length) return toast(`数字でない値があります：${errs.slice(0, 3).join('、')}${errs.length > 3 ? ` ほか${errs.length - 3}件` : ''}`, true);
    if (!ups.length) return toast(`変更はありません${unknown ? `（この賞与にいない ID ${unknown}件は無視）` : ''}`);
    if (!confirm(`${ups.length}名の内容を CSV のとおりに更新します。${unknown ? `\n（この賞与にいない ID ${unknown}件は無視します）` : ''}`)) return;
    await q(sb.from('bonuses').upsert(ups));
    toast(`${ups.length}名を更新しました`); go('hr-bonus');
  };
  // One table-level handler, so rows swapped between view and edit keep working.
  $('#bt').onclick = async (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    const tr = b.closest('tr'), r = byId[tr?.dataset.id]; if (!r) return;
    if (b.classList.contains('re')) {
      if ($('#bt tr.editing')) return toast('修正中の行を保存するか取消してください', true);
      tr.outerHTML = rowHTML(r, true); $(`#bt tr[data-id="${r.employee_id}"] input`)?.focus();
    } else if (b.classList.contains('rc')) {
      tr.outerHTML = rowHTML(r);
    } else if (b.classList.contains('rd')) {
      if (!confirm(`${fullName(empBy[r.employee_id])} さんを「${round.name}」から外します。`)) return;
      await q(sb.from('bonuses').delete().eq('round_id', round.id).eq('employee_id', r.employee_id));
      toast('外しました'); go('hr-bonus');
    } else if (b.classList.contains('rs')) {
      const patch = { updated_at: new Date().toISOString() };
      for (const i of $$('input', tr)) {
        const raw = i.value.replace(/,/g, '').trim();
        if (i.dataset.k === 'note') { patch.note = raw || null; continue; }
        if (raw !== '' && !(Number(raw) >= 0)) return toast('数字で入れてください', true);
        patch[i.dataset.k] = raw === '' ? null : Number(raw);
      }
      await q(sb.from('bonuses').update(patch).eq('round_id', round.id).eq('employee_id', r.employee_id));
      toast('保存しました'); go('hr-bonus');
    }
  };
};

// ---------- HR: bonus summary ----------
// Same layout as 昇給集計. 支給月数 = 賞与 ÷ 基本給. People whose 支給額 is not out yet (a coefficient blank) count as 未確定
// and are left out of the sums and averages.
VIEWS['hr-bonus-sum'] = async () => {
  const rounds = await q(sb.from('bonus_rounds').select('*').order('eval_to', { ascending: false }));
  const rid = Number(sessionStorage.getItem('bround')) || rounds[0]?.id;
  const round = rounds.find((r) => r.id === rid) ?? rounds[0];
  if (!round) return render('<h1>賞与集計</h1><p class="muted">まだ賞与がありません。「賞与」のページで作成してください。</p>');
  const [rows, emps] = await Promise.all([
    q(sb.from('bonuses').select('*').eq('round_id', round.id)),
    q(sb.from('employees').select('id, last_name, first_name, facility_id, employment_type, eval_track')),
  ]);
  const empBy = Object.fromEntries(emps.map((e) => [e.id, e]));
  const addOn = round.has_enroll_add;
  const TYPES = BONUS_TYPES, typeOf = bonusTypeOf;
  // 区分 and 施設 can each be any combination. null = everything ticked.
  const picked = (key) => { const v = sessionStorage.getItem(key); return v == null ? null : v.split(',').filter(Boolean); };
  const typePick = picked('bstypes'), facs = picked('bsfacs')?.map(Number) ?? null, cos = picked('bscos');
  // A choice saved before 管理者 was split off (e.g. "staff") is dropped.
  const types = typePick?.every((t) => TYPES[t]) ? typePick : null;
  const has = (sel, v) => !sel || sel.includes(v);
  const kw = filterVal('bskw'), st = filterVal('bsstate');
  const valid = rows.filter((r) => empBy[r.employee_id]);
  const count = (t) => valid.filter((r) => typeOf(empBy[r.employee_id]) === t).length;
  const inType = valid.filter((r) => has(types, typeOf(empBy[r.employee_id])));
  const list = inType.map((r) => ({ r, e: empBy[r.employee_id] }))
    .filter(({ r, e }) => has(cos, companyOfFac(e.facility_id)) && has(facs, e.facility_id) && (!kw || fullName(e).includes(kw)) && (!st || (st === 'todo' ? r.total == null : r.total != null)))
    .sort((a, b) => facSort(a.e.facility_id) - facSort(b.e.facility_id) || a.e.last_name.localeCompare(b.e.last_name, 'ja'));
  const sum = (arr, k) => arr.reduce((t, x) => t + (x.r[k] ?? 0), 0);
  const stats = (arr) => {
    const done = arr.filter((x) => x.r.total != null);
    const base = sum(done, 'base_salary'), bonus = sum(done, 'bonus'), total = sum(done, 'total');
    const sh = done.map((x) => shahoOf(x.r.total, x.e, companyOfFac(x.e.facility_id)));
    const shaho = Object.fromEntries([...SHAHO_ITEMS.map(([k]) => k), 'sum'].map((k) => [k, sh.reduce((t, v) => t + v[k], 0)]));
    shaho.n = sh.filter((v) => v.insured).length;
    return { n: arr.length, todo: arr.length - done.length, base, bonus, add: sum(done, 'enroll_add'), total,
      avg: done.length ? Math.round(total / done.length) : 0, months: base ? (bonus / base).toFixed(2) : '0.00', shaho };
  };
  const shHead = `<th class="num">対象人数</th>${SHAHO_ITEMS.map(([, l]) => `<th class="num">${l}</th>`).join('')}<th class="num">会社負担 合計</th><th class="num">支給額＋会社負担</th>`;
  const shCells = (s) => `<td class="num">${s.shaho.n}</td>${SHAHO_ITEMS.map(([k]) => `<td class="num">${yen(s.shaho[k])}</td>`).join('')}<td class="num"><b>${yen(s.shaho.sum)}</b></td><td class="num">${yen(s.total + s.shaho.sum)}</td>`;
  const shRow = (s) => [s.shaho.n, ...SHAHO_ITEMS.map(([k]) => s.shaho[k]), s.shaho.sum, s.total + s.shaho.sum];
  const all = stats(list);
  const byFac = S.facilities.map((f) => ({ f, s: stats(list.filter((x) => x.e.facility_id === f.id)) })).filter((x) => x.s.n);
  const byCo = COMPANIES.map(([k, l]) => ({ l, s: stats(list.filter((x) => companyOfFac(x.e.facility_id) === k)) })).filter((x) => x.s.n);
  const byType = Object.entries(TYPES).map(([k, l]) => ({ l, s: stats(list.filter((x) => typeOf(x.e) === k)) })).filter((x) => x.s.n);
  const statCells = (s) => `<td class="num">${s.n}</td><td class="num">${yen(s.base)}</td><td class="num">${yen(s.bonus)}</td>
    ${addOn ? `<td class="num">${yen(s.add)}</td>` : ''}<td class="num"><b>${yen(s.total)}</b></td><td class="num">${yen(s.avg)}</td><td class="num">${s.months}</td><td class="num">${s.todo || ''}</td>`;
  const statHead = `<th class="num">人数</th><th class="num">基本給 合計</th><th class="num">賞与 合計</th>${addOn ? '<th class="num">在籍加算</th>' : ''}<th class="num">支給額 合計</th><th class="num">平均 支給額</th><th class="num">支給月数</th><th class="num">未確定</th>`;
  const card = (label, v) => `<div><div class="muted" style="font-size:12px">${label}</div><span class="big" style="font-size:22px">${v}</span></div>`;
  const chk = (name, v, label, on) => `<label class="chk"><input type="checkbox" name="${name}" value="${v}" ${on ? 'checked' : ''}>${esc(label)}</label>`;
  const facLabel = !facs || facs.length === S.facilities.length ? '全施設' : facs.length ? facs.map(facName).join('＋') : '（施設を選んでください）';
  const typeLabel = !types || types.length === Object.keys(TYPES).length ? '全区分' : types.length ? types.map((t) => TYPES[t]).join('＋') : '（区分を選んでください）';
  const coLabel = !cos || cos.length === COMPANIES.length ? '' : cos.length ? cos.map(companyName).join('＋') : '（法人を選んでください）';
  const bothTypes = !types || types.length > 1;
  const coCount = (k) => valid.filter((r) => has(types, typeOf(empBy[r.employee_id])) && companyOfFac(empBy[r.employee_id].facility_id) === k).length;
  render(`
    <div class="row"><h1 class="grow">賞与集計</h1>
      <select id="bround">${rounds.map((r) => `<option value="${r.id}" ${r.id === round.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>
      <button id="csv">CSV出力</button></div>
    <div class="panel picks">
      <div class="row"><b class="pick-h">区分</b>${Object.entries(TYPES).map(([k, l]) => chk('bt', k, `${l}（${count(k)}名）`, has(types, k))).join('')}</div>
      <div class="row"><b class="pick-h">法人</b>${COMPANIES.map(([k, l]) => chk('bc', k, `${l}（${coCount(k)}名）`, has(cos, k))).join('')}</div>
      <div class="row"><b class="pick-h">施設</b>${S.facilities.map((f) => chk('bf', f.id, f.name, has(facs, f.id))).join('')}
        <button type="button" id="bfall">すべて選ぶ</button><button type="button" id="bfnone">すべて外す</button></div>
    </div>
    <p class="muted">集計の対象：<b>${esc(typeLabel)}</b>　／　${coLabel ? `<b>${esc(coLabel)}</b>　／　` : ''}<b>${esc(facLabel)}</b>　／　評価期間 ${esc(round.eval_from ?? '')}～${esc(round.eval_to ?? '')}</p>
    <div class="row filters">
      <input id="bskw" placeholder="氏名で検索" value="${esc(kw)}">
      <select id="bsstate">${optionsHTML([['', '支給額：すべて'], ['done', '確定'], ['todo', '未確定']], st)}</select>
      <span class="muted">${list.length} / ${inType.length}名</span></div>
    <div class="panel summary">
      ${card('支給額 合計', `${yen(all.total)}円`)}${card('平均 支給額', `${yen(all.avg)}円`)}${card('支給月数（賞与÷基本給）', `${all.months}ヶ月`)}
      ${card('基本給 合計', `${yen(all.base)}円`)}${addOn ? card('うち在籍加算', `${yen(all.add)}円`) : ''}
      ${card('社会保険料 会社負担（予測）', `${yen(all.shaho.sum)}円`)}
      ${all.todo ? card('未確定', `${all.todo}名`) : ''}
    </div>
    <p class="muted">支給額＝賞与${addOn ? '＋在籍加算' : '（この賞与は在籍加算なし）'}。係数が空欄で支給額が出ていない人は「未確定」として合計・平均に入れていません。</p>
    <h2>法人別</h2>
    <div class="panel scroll"><table>
      <tr><th>法人</th>${statHead}</tr>
      ${byCo.map(({ l, s }) => `<tr><td>${esc(l)}</td>${statCells(s)}</tr>`).join('')}
      <tr style="font-weight:600"><td>${coLabel ? '合計' : 'グループ合計'}</td>${statCells(all)}</tr>
    </table></div>
    <h2>社会保険料 会社負担の予測</h2>
    <p class="muted">令和8年度の率で計算した目安です。生年月日と加入の情報がないため、パート・アルバイト以外は全員加入とみなし、介護保険は含めていません。
      標準賞与額（支給額の1,000円未満切り捨て）に、健康保険の半分（協会けんぽ：熊本・大分 5.04%、雅叙苑観光は鹿児島 5.065%）、子ども・子育て支援金 0.115%、厚生年金 9.15%（1回150万円まで）、子ども・子育て拠出金 0.36% をかけ、雇用保険は支給額の 0.85% です。</p>
    <div class="panel scroll"><table>
      <tr><th>法人</th>${shHead}</tr>
      ${byCo.map(({ l, s }) => `<tr><td>${esc(l)}</td>${shCells(s)}</tr>`).join('')}
      <tr style="font-weight:600"><td>${coLabel ? '合計' : 'グループ合計'}</td>${shCells(all)}</tr>
    </table></div>
    <div class="panel scroll"><table>
      <tr><th>施設</th>${shHead}</tr>
      ${byFac.map(({ f, s }) => `<tr><td>${esc(f.name)}</td>${shCells(s)}</tr>`).join('')}
      <tr style="font-weight:600"><td>合計</td>${shCells(all)}</tr>
    </table></div>
    <h2>区分別</h2>
    <div class="panel scroll"><table>
      <tr><th>区分</th>${statHead}</tr>
      ${byType.map(({ l, s }) => `<tr><td>${esc(l)}</td>${statCells(s)}</tr>`).join('')}
      <tr style="font-weight:600"><td>合計</td>${statCells(all)}</tr>
    </table></div>
    <h2>施設別</h2>
    <div class="panel scroll"><table id="bsf">
      <tr><th>施設</th><th>法人</th><th class="num">人数</th><th class="num">基本給 合計</th><th class="num">賞与 合計</th>${addOn ? '<th class="num">在籍加算</th>' : ''}<th class="num">支給額 合計</th><th class="num">平均 支給額</th><th class="num">支給月数</th><th class="num">未確定</th></tr>
      ${byFac.map(({ f, s }) => `<tr><td data-sort="${f.sort}">${esc(f.name)}</td><td>${esc(companyName(companyOfFac(f.id)))}</td><td class="num">${s.n}</td><td class="num">${yen(s.base)}</td><td class="num">${yen(s.bonus)}</td>
        ${addOn ? `<td class="num">${yen(s.add)}</td>` : ''}<td class="num"><b>${yen(s.total)}</b></td><td class="num">${yen(s.avg)}</td><td class="num">${s.months}</td><td class="num">${s.todo || ''}</td></tr>`).join('')}
      <tr data-total style="font-weight:600"><td>合計</td><td></td><td class="num">${all.n}</td><td class="num">${yen(all.base)}</td><td class="num">${yen(all.bonus)}</td>
        ${addOn ? `<td class="num">${yen(all.add)}</td>` : ''}<td class="num">${yen(all.total)}</td><td class="num">${yen(all.avg)}</td><td class="num">${all.months}</td><td class="num">${all.todo || ''}</td></tr>
    </table></div>
    <h2>個人別</h2>
    <div class="panel scroll"><table id="bsp">
      <tr><th>施設</th><th>氏名</th>${bothTypes ? '<th>区分</th>' : ''}<th class="num">基本給</th>${BONUS_COEFS.map(([, l]) => `<th class="num">${l}</th>`).join('')}<th class="num">賞与</th>${addOn ? '<th class="num">在籍加算</th>' : ''}<th class="num">支給額</th></tr>
      ${list.map(({ r, e }) => `<tr><td data-sort="${facSort(e.facility_id)}">${esc(facName(e.facility_id))}</td><td>${esc(fullName(e))}</td>
        ${bothTypes ? `<td>${esc(TYPES[typeOf(e)])}</td>` : ''}<td class="num">${yen(r.base_salary)}</td>${BONUS_COEFS.map(([k]) => `<td class="num">${coefTxt(r[k])}</td>`).join('')}
        <td class="num">${yen(r.bonus)}</td>${addOn ? `<td class="num">${yen(r.enroll_add)}</td>` : ''}
        <td class="num" data-sort="${r.total ?? ''}">${r.total == null ? '<span class="muted">未確定</span>' : `<b>${yen(r.total)}</b>`}</td></tr>`).join('')}
    </table></div>`);
  $('#bround').onchange = () => { sessionStorage.setItem('bround', $('#bround').value); go('hr-bonus-sum'); };
  bindFilters('hr-bonus-sum', { bskw: 'bskw', bsstate: 'bsstate' });
  // Save the ticked boxes; when every box is ticked, store nothing so a new facility is included too.
  const savePicks = (name, key) => {
    const boxes = $$(`input[name="${name}"]`), on = boxes.filter((b) => b.checked).map((b) => b.value);
    if (on.length === boxes.length) sessionStorage.removeItem(key); else sessionStorage.setItem(key, on.join(','));
    go('hr-bonus-sum');
  };
  $$('input[name="bt"]').forEach((b) => (b.onchange = () => savePicks('bt', 'bstypes')));
  $$('input[name="bf"]').forEach((b) => (b.onchange = () => savePicks('bf', 'bsfacs')));
  $$('input[name="bc"]').forEach((b) => (b.onchange = () => savePicks('bc', 'bscos')));
  $('#bfall').onclick = () => { sessionStorage.removeItem('bsfacs'); go('hr-bonus-sum'); };
  $('#bfnone').onclick = () => { sessionStorage.setItem('bsfacs', ''); go('hr-bonus-sum'); };
  // Keep the 合計 row at the bottom when the facility table is re-sorted.
  const totalRow = $('#bsf tr[data-total]'); totalRow.remove();
  sortable($('#bsf'), 'hr-bonus-sum-fac');
  $('#bsf').append(totalRow);
  $$('#bsf th').forEach((th) => th.addEventListener('click', () => $('#bsf').append(totalRow)));
  sortable($('#bsp'), `hr-bonus-sum:${bothTypes}:${addOn}`);
  $('#csv').onclick = () => downloadCSV(`賞与集計_${round.name}_${typeLabel}_${coLabel ? `${coLabel}_` : ''}${facLabel}.csv`, [
    ['法人', '人数', '基本給合計', '賞与合計', ...(addOn ? ['在籍加算'] : []), '支給額合計', '平均支給額', '支給月数', '未確定'],
    ...byCo.map(({ l, s }) => [l, s.n, s.base, s.bonus, ...(addOn ? [s.add] : []), s.total, s.avg, s.months, s.todo]),
    [coLabel ? '合計' : 'グループ合計', all.n, all.base, all.bonus, ...(addOn ? [all.add] : []), all.total, all.avg, all.months, all.todo],
    [],
    ['区分', '人数', '基本給合計', '賞与合計', ...(addOn ? ['在籍加算'] : []), '支給額合計', '平均支給額', '支給月数', '未確定'],
    ...byType.map(({ l, s }) => [l, s.n, s.base, s.bonus, ...(addOn ? [s.add] : []), s.total, s.avg, s.months, s.todo]),
    [],
    ['施設', '法人', '人数', '基本給合計', '賞与合計', ...(addOn ? ['在籍加算'] : []), '支給額合計', '平均支給額', '支給月数', '未確定'],
    ...byFac.map(({ f, s }) => [f.name, companyName(companyOfFac(f.id)), s.n, s.base, s.bonus, ...(addOn ? [s.add] : []), s.total, s.avg, s.months, s.todo]),
    ['合計', '', all.n, all.base, all.bonus, ...(addOn ? [all.add] : []), all.total, all.avg, all.months, all.todo],
    [],
    ['施設', '姓', '名', '区分', '基本給', ...BONUS_COEFS.map(([, l]) => l), '賞与', ...(addOn ? ['在籍加算'] : []), '支給額'],
    ...list.map(({ r, e }) => [facName(e.facility_id), e.last_name, e.first_name, TYPES[typeOf(e)], r.base_salary, ...BONUS_COEFS.map(([k]) => coefTxt(r[k])), r.bonus, ...(addOn ? [r.enroll_add] : []), r.total ?? '']),
    [],
    ['社会保険料 会社負担の予測（令和8年度の率・パート以外を加入とみなす・介護保険なし）'],
    ['法人', '対象人数', ...SHAHO_ITEMS.map(([, l]) => l), '会社負担合計', '支給額＋会社負担'],
    ...byCo.map(({ l, s }) => [l, ...shRow(s)]),
    [coLabel ? '合計' : 'グループ合計', ...shRow(all)],
  ]);
};

// ---------- HR: staff & evaluators ----------
VIEWS['hr-staff'] = async (issued) => {
  const [emps, links] = await Promise.all([
    q(sb.from('employees').select('*').order('last_name')),
    q(sb.from('employee_evaluators').select('*')),
  ]);
  const by = Object.fromEntries(emps.map((e) => [e.id, e]));
  const fac = Number(sessionStorage.getItem('sfac')) || 0;
  const kw = sessionStorage.getItem('skw') ?? '';
  const role = filterVal('srole'), trk = filterVal('strack'), tgt = filterVal('stgt'), act = filterVal('sact'), evf = filterVal('sev'), emt = filterVal('semp');
  const empTypes = [...new Set([...EMP_TYPES, ...emps.map((e) => e.employment_type).filter(Boolean)])];
  const empTypeOpts = (sel) => optionsHTML(empTypes.map((t) => [t, t]), sel ?? '');
  const list = emps.filter((e) => (!fac || e.facility_id === fac) && (!kw || fullName(e).includes(kw) || (e.email ?? '').includes(kw) || (e.employee_no ?? '').includes(kw))
    && (!emt || e.employment_type === emt) && (!role || e.role === role) && (!trk || trackOf(e) === trk) && (!tgt || e.eval_target === (tgt === '1')) && (!act || e.active === (act === '1'))
    && (!evf || (evf === 'none' ? e.eval_target && !links.some((l) => l.employee_id === e.id) : links.some((l) => l.employee_id === e.id && l.evaluator_id === evf))))
    .sort((a, b) => (S.facilities.find((f) => f.id === a.facility_id)?.sort ?? 99) - (S.facilities.find((f) => f.id === b.facility_id)?.sort ?? 99) || Number(b.role !== 'staff') - Number(a.role !== 'staff'));
  const evaluators = emps.filter((e) => e.active && e.role !== 'staff');
  const evOf = (id) => links.filter((l) => l.employee_id === id).map((l) => by[l.evaluator_id]).filter(Boolean);
  const facOpts = (sel) => S.facilities.map((f) => `<option value="${f.id}" ${f.id === sel ? 'selected' : ''}>${esc(f.name)}</option>`).join('');
  const noEmail = emps.filter((e) => e.active && !e.email && !isPart(e)).length;
  // 人事・取締役 rows are locked here: their role, email and 在籍 change only through 権限の申請.
  const lock = (e) => PRIV_ROLES.includes(e.role);
  // Only the approver re-issues another 人事・取締役's password (the Edge Function checks this too).
  const privReissue = (e) => lock(e) && S.me.is_approver && e.user_id && e.active && e.id !== S.me.id;
  const plainRoles = Object.entries(ROLE_LABEL).filter(([k]) => !PRIV_ROLES.includes(k));
  render(`
    <div class="row"><h1 class="grow">社員・評価者</h1><button id="csv">CSV出力</button></div>
    ${issued ? `<div class="panel" style="border-color:var(--accent)">
      <h2 style="margin-top:0">${esc(issued.name)} さんの${issued.login_email ? 'パスワード' : 'ログインID'}を${issued.reissued ? '再発行' : '発行'}しました</h2>
      <p>ログイン画面${issued.login_email ? 'の「メールアドレスでログイン」' : ''}で、次の${issued.login_email ? 'メールアドレス' : '社員番号'}と仮パスワードを入れます。<b>手渡しや口頭など安全な方法で</b>本人に伝えてください。ログイン後、右上の「パスワード設定」で自分のパスワードに変えてもらいます。</p>
      <p>${issued.login_email ? `メール：<b>${esc(issued.login_email)}</b>` : `ID（社員番号）：<b>${esc(issued.login_id)}</b>`}<br>仮パスワード：<b style="font-family:monospace;font-size:18px;letter-spacing:1px">${esc(issued.temp_password)}</b> <button id="cppw">コピー</button></p>
      <p class="muted">この仮パスワードは、この画面を離れると二度と表示されません。</p>
      <button id="pwdone" class="primary">伝え終わったので閉じる</button></div>` : ''}
    <div class="row filters">
      <select id="sfac"><option value="0">全施設</option>${facOpts(fac)}</select>
      <input id="skw" placeholder="氏名・社員番号・メールで検索" value="${esc(kw)}">
      <select id="semp">${optionsHTML([['', '雇用形態：すべて'], ...empTypes.map((t) => [t, t])], emt)}</select>
      <select id="srole">${optionsHTML([['', '全権限'], ...Object.entries(ROLE_LABEL)], role)}</select>
      <select id="strack">${optionsHTML([['', '全区分'], ...Object.entries(TRACK_LABEL)], trk)}</select>
      <select id="stgt">${optionsHTML([['', '評価対象：すべて'], ['1', '評価対象のみ'], ['0', '評価対象外のみ']], tgt)}</select>
      <select id="sact">${optionsHTML([['', '在籍：すべて'], ['1', '在籍のみ'], ['0', '退職のみ']], act)}</select>
      <select id="sev">${optionsHTML([['', '評価者：すべて'], ['none', '評価者未設定'], ...evaluators.map((e) => [e.id, fullName(e)])], evf)}</select>
      <span class="muted">${list.length} / ${emps.length}名</span></div>
    ${noEmail ? `<p class="muted"><span class="chip warn">メール未登録 ${noEmail}名</span>　メールアドレスを登録するとログインできるようになります。</p>` : ''}
    <div class="panel">
      <h2 style="margin-top:0">評価者の一括設定</h2>
      <div class="row">
        <select id="bfac">${facOpts(fac)}</select> の評価対象者全員に
        <select id="bev">${evaluators.map((e) => `<option value="${e.id}">${esc(fullName(e))}（${esc(facName(e.facility_id))}）</option>`).join('')}</select>
        を評価者として <button id="badd">追加</button><button id="bdel" class="danger">外す</button>
      </div>
      <p class="muted">評価者の候補は、権限が「一般」以外の社員です。評価者（1次）は一次評価、評価者（2次）は最終決定を入力します。先に下の一覧で権限を変更してください。</p>
    </div>
    <div class="panel scroll"><table id="et">
      <tr><th>施設</th><th>氏名</th><th>雇用形態</th><th>社員番号</th><th>等級</th><th>メール</th><th>権限</th><th>評価区分</th><th>評価対象</th><th>在籍</th><th>評価者</th><th>ログイン</th><th></th></tr>
      ${list.map((e) => `<tr data-id="${e.id}">
        <td data-sort="${facSort(e.facility_id)}"><select data-k="facility_id">${facOpts(e.facility_id)}</select></td>
        <td>${esc(fullName(e))}${e.user_id ? ' <span class="chip ok" title="ログイン済み">✓</span>' : ''}</td>
        <td><select data-k="employment_type">${empTypeOpts(e.employment_type)}</select></td>
        <td><input class="sm" data-k="employee_no" value="${esc(e.employee_no)}" placeholder="未登録"></td>
        <td><input class="xs" data-k="grade" value="${esc(e.grade)}"></td>
        <td><input data-k="email" type="email" value="${esc(e.email)}" placeholder="未登録"${lock(e) ? ' disabled title="人事・取締役のメールは「権限の申請」で変えます"' : ''}></td>
        <td data-sort="${Object.keys(ROLE_LABEL).indexOf(e.role)}">${lock(e) ? `<b>${ROLE_LABEL[e.role]}</b>` : `<select data-k="role">${optionsHTML(plainRoles, e.role)}</select>`}</td>
        <td data-sort="${Object.keys(TRACK_LABEL).indexOf(trackOf(e))}"><select data-k="eval_track">${optionsHTML(Object.entries(TRACK_LABEL), trackOf(e))}</select></td>
        <td><input type="checkbox" data-k="eval_target" ${e.eval_target ? 'checked' : ''}></td>
        <td><input type="checkbox" data-k="active" ${e.active ? 'checked' : ''}${lock(e) ? ' disabled' : ''}></td>
        <td>${e.eval_target ? (evOf(e.id).map((v) => esc(fullName(v))).join('、') || '<span class="chip ng">未設定</span>') : ''}</td>
        <td style="white-space:nowrap">${lock(e) ? (e.user_id ? '<span class="chip ok">メール</span>' : '') + (privReissue(e) ? ' <button class="li" title="承認者だけが使えます。仮パスワードを作ります">PW再発行</button>' : '') : `<button class="li" title="社員番号と仮パスワードでログインできるようにします">${e.user_id ? 'PW再発行' : 'ID発行'}</button>`}</td>
        <td style="white-space:nowrap"><button class="es">保存</button>${lock(e) || e.user_id ? '' : ' <button class="ed danger" title="間違えて入れた社員を消します（評価・給与改定のデータがある人は消せません）">削除</button>'}</td></tr>`).join('')}
    </table></div>
    <p class="muted">人事・取締役の権限をつける・外すとき、人事・取締役の人のメール・在籍を変えるときは、「<a href="#" id="toroles">権限の申請</a>」から申請し、承認を受けてください。</p>
    <div class="panel">
      <h2 style="margin-top:0">社員を追加</h2>
      <form id="af" class="row">
        <input name="last_name" placeholder="姓" required class="sm"><input name="first_name" placeholder="名" class="sm">
        <select name="employment_type">${empTypeOpts('正社員')}</select><input name="employee_no" placeholder="社員番号" class="sm">
        <select name="facility_id">${facOpts(fac)}</select><input name="grade" placeholder="等級" class="xs">
        <input name="hire_date" type="date"><input name="email" type="email" placeholder="メールアドレス">
        <select name="role">${optionsHTML(plainRoles, 'staff')}</select>
        <select name="eval_track">${optionsHTML(Object.entries(TRACK_LABEL), 'general')}</select>
        <button class="primary">追加</button></form>
      <p class="muted">パート・アルバイトは評価対象外で追加します。賞与に入れるときは「賞与」のページの「足りない人を取り込む」を押すと、基本給（原資）${yen(PART_BASE)}円で入ります。</p>
    </div>`);
  bindFilters('hr-staff', { sfac: 'sfac', skw: 'skw', semp: 'semp', srole: 'srole', strack: 'strack', stgt: 'stgt', sact: 'sact', sev: 'sev' });
  $('#toroles').onclick = (ev) => { ev.preventDefault(); go('hr-roles'); };
  if (issued) {
    $('#cppw').onclick = () => navigator.clipboard.writeText(issued.temp_password).then(() => toast('コピーしました'));
    $('#pwdone').onclick = () => go('hr-staff');
  }
  // ID発行 / PW再発行: the issue-staff-login Edge Function makes the login (ID = 社員番号) and returns a temporary password once.
  $$('#et .li').forEach((b) => (b.onclick = async () => {
    const e = by[b.closest('tr').dataset.id];
    const typed = $('[data-k=employee_no]', b.closest('tr')).value.trim();
    if (!lock(e) && (!e.employee_no || typed !== e.employee_no)) return toast('先に社員番号を入れて「保存」してください', true);
    if (!confirm(e.user_id ? `${fullName(e)} さんのパスワードを再発行します。いまのパスワードは使えなくなります。` : `${fullName(e)} さんに、社員番号 ${e.employee_no} でログインできるIDを発行します。`)) return;
    b.disabled = true;
    const { data, error } = await sb.functions.invoke('issue-staff-login', { body: { employee_id: e.id } });
    if (error) { const msg = await error.context?.json?.().then((j) => j.error).catch(() => null); b.disabled = false; return toast(msg || error.message, true); }
    go('hr-staff', { name: fullName(e), ...data });
  }));
  sortable($('#et'), 'hr-staff');
  $$('#et .es').forEach((b) => (b.onclick = async () => {
    const tr = b.closest('tr'); const patch = {};
    $$('[data-k]:not(:disabled)', tr).forEach((i) => {
      const k = i.dataset.k;
      patch[k] = i.type === 'checkbox' ? i.checked : k === 'facility_id' ? Number(i.value) : i.value.trim() || null;
    });
    await q(sb.from('employees').update(patch).eq('id', tr.dataset.id));
    toast('保存しました'); go('hr-staff');
  }));
  // For rows entered by mistake. The database refuses anyone with a login, evaluations or 給与改定 (they become 退職 instead);
  // their 賞与 rows and evaluator links go with them.
  $$('#et .ed').forEach((b) => (b.onclick = async () => {
    const e = by[b.closest('tr').dataset.id];
    if (!confirm(`${fullName(e)} さん（${facName(e.facility_id)}）を削除します。賞与に入っていれば、その行も消えます。元に戻せません。`)) return;
    await q(sb.from('employees').delete().eq('id', e.id));
    toast(`${fullName(e)} さんを削除しました`); go('hr-staff');
  }));
  const bulk = async (add) => {
    const f = Number($('#bfac').value), ev = $('#bev').value;
    if (!ev) return toast('評価者を選んでください', true);
    const ids = emps.filter((e) => e.facility_id === f && e.active && e.eval_target && e.id !== ev).map((e) => e.id);
    if (add) await q(sb.from('employee_evaluators').upsert(ids.map((id) => ({ employee_id: id, evaluator_id: ev })), { ignoreDuplicates: true }));
    else await q(sb.from('employee_evaluators').delete().eq('evaluator_id', ev).in('employee_id', ids));
    toast(`${ids.length}名に${add ? '設定' : '解除'}しました`); go('hr-staff');
  };
  $('#badd').onclick = () => bulk(true);
  $('#bdel').onclick = () => bulk(false);
  $('#af').onsubmit = async (ev) => {
    ev.preventDefault();
    const o = Object.fromEntries(new FormData(ev.target));
    for (const k in o) if (o[k] === '') o[k] = null;
    o.facility_id = Number(o.facility_id);
    // パート・アルバイト are not evaluated.
    if (isPart(o)) o.eval_target = false;
    await q(sb.from('employees').insert(o));
    toast(`${o.last_name} ${o.first_name ?? ''} さんを追加しました`); go('hr-staff');
  };
  $('#csv').onclick = () => downloadCSV('社員一覧.csv', [['施設', '姓', '名', '社員番号', '等級', '入社日', 'メール', '権限', '評価区分', '評価対象', '在籍', '評価者'],
    ...list.map((e) => [facName(e.facility_id), e.last_name, e.first_name, e.employee_no, e.grade, e.hire_date, e.email, ROLE_LABEL[e.role], TRACK_LABEL[trackOf(e)], e.eval_target ? '○' : '', e.active ? '○' : '', evOf(e.id).map(fullName).join('、')])]);
};

// ---------- HR: role requests ----------
// Granting or removing 人事/取締役 is requested here and takes effect only when the approver approves it.
// The database refuses direct changes; approval runs in the approve-role-request Edge Function,
// which also creates the login with a temporary password when the person has none.
const PRIV_ROLES = ['hr', 'director'];
const REQ_STATUS = { pending: ['承認待ち', 'warn'], approved: ['承認', 'ok'], rejected: ['却下', 'ng'], cancelled: ['取り下げ', ''] };
async function updateRoleBadge() {
  const { count } = await sb.from('role_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending');
  const b = $('#nav button[data-v="hr-roles"]');
  if (b) b.textContent = count ? `権限の申請（${count}）` : '権限の申請';
}
// アカウント管理: only the approver sees it; the manage-accounts Edge Function checks this again.
VIEWS['hr-accounts'] = async () => {
  if (!S.me.is_approver) return render('<p class="muted">アカウント管理は承認者だけが使えます。</p>');
  const call = async (body) => {
    const { data, error } = await sb.functions.invoke('manage-accounts', { body });
    if (error) {
      let msg = error.message;
      try { msg = (await error.context.json()).error ?? msg; } catch {}
      throw new Error(msg);
    }
    return data;
  };
  let users, emps;
  try {
    [{ users }, emps] = await Promise.all([call({ action: 'list' }), q(sb.from('employees').select('id, last_name, first_name, facility_id, role, active, user_id, employee_no'))]);
  } catch (e) {
    return render(`<h1>アカウント管理</h1><div class="panel">一覧を読めませんでした：${esc(e.message)}<p class="muted">関数 manage-accounts がまだ設置されていない場合も、このように表示されます。</p></div>`);
  }
  const empOf = Object.fromEntries(emps.filter((e) => e.user_id).map((e) => [e.user_id, e]));
  const kw = sessionStorage.getItem('akw') ?? '';
  const dt = (v) => (v ? new Date(v).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }) : '');
  const priv = (e) => !!e && PRIV_ROLES.includes(e.role);
  const rows = users.map((u) => ({ u, e: empOf[u.user_id] }))
    .filter(({ u, e }) => !kw || (u.email ?? '').includes(kw) || (e && (fullName(e).includes(kw) || (e.employee_no ?? '').includes(kw))))
    .sort((a, b) => Number(priv(b.e)) - Number(priv(a.e)) || (a.e ? facSort(a.e.facility_id) : 99) - (b.e ? facSort(b.e.facility_id) : 99));
  render(`
    <h1>アカウント管理</h1>
    <p class="muted">評価デスクにログインできる人の一覧です。この画面は承認者（${esc(fullName(S.me))}）だけに表示されます。パスワードの変更・ログインの停止・削除・メールの変更は、人事・取締役も含めて全員に行えます。</p>
    <div class="row filters"><input id="akw" placeholder="氏名・社員番号・メールで検索" value="${esc(kw)}"><span class="muted">${rows.length} / ${users.length}件</span></div>
    <div class="panel scroll"><table>
      <tr><th>氏名</th><th>施設</th><th>権限</th><th>ログインID（メール）</th><th>最後のログイン</th><th>状態</th><th></th></tr>
      ${rows.map(({ u, e }) => `<tr data-u="${esc(u.user_id)}">
        <td>${e ? esc(fullName(e)) + (e.active ? '' : ' <span class="chip">退職</span>') : '<span class="muted">名簿にない</span>'}${u.user_id === S.me.user_id ? ' <span class="chip ok">自分</span>' : ''}</td>
        <td>${e ? esc(facName(e.facility_id)) : ''}</td><td>${e ? esc(ROLE_LABEL[e.role] ?? '') : ''}</td>
        <td>${esc(u.email ?? '')}</td><td>${dt(u.last_sign_in_at) || '<span class="muted">まだなし</span>'}</td>
        <td>${u.stopped ? '<span class="chip">停止中</span>' : '<span class="chip ok">使用可</span>'}</td>
        <td style="white-space:nowrap"><button class="apw">パスワード変更</button><button class="aem">メール変更</button>
          ${u.user_id === S.me.user_id ? '' : `<button class="ast">${u.stopped ? '停止を解除' : '停止'}</button><button class="adel">削除</button>`}</td></tr>`).join('')}
    </table></div>
    <p class="muted">「停止」はログインを残したまま使えなくします（解除できます）。「削除」はログインを消し、名簿の社員はそのまま残ります（もう一度使うときは ID発行 か 権限の申請 から）。停止・削除の前に開いていた画面は、長くて1時間ほど使えることがあります。</p>`);
  $('#akw').onchange = () => { sessionStorage.setItem('akw', $('#akw').value.trim()); go('hr-accounts'); };
  const who = (b) => { const id = b.closest('tr').dataset.u; const r = rows.find((x) => x.u.user_id === id); return { id, name: r.e ? fullName(r.e) : r.u.email, u: r.u }; };
  const run = async (b, body, done) => {
    b.disabled = true;
    try { await call(body); toast(done); go('hr-accounts'); } catch (e) { toast(e.message, true); b.disabled = false; }
  };
  $$('.apw').forEach((b) => (b.onclick = () => {
    const w = who(b);
    const pw = prompt(`${w.name} さんの新しいパスワード（10文字以上）`);
    if (pw == null) return;
    if (pw.length < 10) return toast('パスワードは10文字以上にしてください', true);
    if (prompt('確認のため、もう一度入れてください') !== pw) return toast('2回入れたパスワードが違います', true);
    run(b, { action: 'set_password', user_id: w.id, password: pw }, `${w.name} さんのパスワードを変更しました。安全な方法で本人に伝えてください`);
  }));
  $$('.aem').forEach((b) => (b.onclick = () => {
    const w = who(b);
    const em = prompt(`${w.name} さんのログイン用メールアドレス`, w.u.email ?? '');
    if (em == null || em.trim() === (w.u.email ?? '')) return;
    run(b, { action: 'set_email', user_id: w.id, email: em.trim() }, 'メールアドレスを変更しました');
  }));
  $$('.ast').forEach((b) => (b.onclick = () => {
    const w = who(b), stop = !w.u.stopped;
    if (!confirm(stop ? `${w.name} さんのログインを停止します。停止中はログインできません。` : `${w.name} さんのログインの停止を解除します。`)) return;
    run(b, { action: 'stop', user_id: w.id, stop }, stop ? 'ログインを停止しました' : '停止を解除しました');
  }));
  $$('.adel').forEach((b) => (b.onclick = () => {
    const w = who(b);
    if (!confirm(`${w.name} さんのログインを削除します。元には戻せません（名簿の社員は残ります）。`)) return;
    run(b, { action: 'delete', user_id: w.id }, 'ログインを削除しました');
  }));
};
VIEWS['hr-roles'] = async (shown) => {
  const [emps, reqs] = await Promise.all([
    q(sb.from('employees').select('*').order('last_name')),
    q(sb.from('role_requests').select('*').order('requested_at', { ascending: false }).limit(200)),
  ]);
  const by = Object.fromEntries(emps.map((e) => [e.id, e]));
  const approver = emps.find((e) => e.is_approver);
  const iApprove = !!S.me.is_approver;
  const pending = reqs.filter((r) => r.status === 'pending'), done = reqs.filter((r) => r.status !== 'pending');
  const active = emps.filter((e) => e.active || PRIV_ROLES.includes(e.role))
    .sort((a, b) => facSort(a.facility_id) - facSort(b.facility_id) || a.last_name.localeCompare(b.last_name, 'ja'));
  const roleTxt = (r) => ROLE_LABEL[r] ?? r;
  const reqRow = (r, actions) => `<tr data-id="${r.id}">
    <td>${new Date(r.requested_at).toLocaleString('ja-JP')}</td>
    <td>${esc(fullName(by[r.employee_id]))}<div class="muted" style="font-size:12px">${esc(facName(by[r.employee_id]?.facility_id))}</div></td>
    <td style="white-space:nowrap">${roleTxt(r.role_from)} → <b>${roleTxt(r.role_to)}</b></td>
    <td>${esc(r.email)}</td><td>${esc(r.reason)}</td><td>${esc(fullName(by[r.requested_by]))}</td>
    ${actions ? `<td style="white-space:nowrap">${actions(r)}</td>` : `<td><span class="chip ${REQ_STATUS[r.status][1]}">${REQ_STATUS[r.status][0]}</span>
      <div class="muted" style="font-size:12px">${r.decided_at ? `${esc(fullName(by[r.decided_by]))} ${new Date(r.decided_at).toLocaleDateString('ja-JP')}` : ''}${r.decision_note ? `<br>${esc(r.decision_note)}` : ''}</div></td>`}</tr>`;
  const head = (last) => `<tr><th>申請日時</th><th>社員</th><th>権限</th><th>メール</th><th>理由</th><th>申請者</th><th>${last}</th></tr>`;
  render(`
    <div class="row"><h1 class="grow">権限の申請</h1></div>
    <p class="muted">人事・取締役の権限をつける・外すときは、ここから申請します。承認者（${esc(fullName(approver)) || '未設定'}）が承認すると反映されます。
      それ以外の権限（一般・評価者）は「社員・評価者」の画面で直接変えられます。</p>
    ${shown ? `<div class="panel" style="border-color:var(--accent)">
      <h2 style="margin-top:0">ログイン用アカウントを作りました</h2>
      <p>${esc(shown.name)} さんに、次のメールアドレスと仮パスワードを<b>口頭や手渡しなど安全な方法で</b>伝えてください。ログイン後、右上の「パスワード設定」で自分のパスワードに変えてもらいます。</p>
      <p>メール：<b>${esc(shown.email)}</b><br>仮パスワード：<b style="font-family:monospace;font-size:18px;letter-spacing:1px">${esc(shown.password)}</b> <button id="cppw">コピー</button></p>
      <p class="muted">この仮パスワードは、この画面を離れると二度と表示されません。</p>
      <button id="pwdone" class="primary">伝え終わったので閉じる</button></div>` : ''}
    <div class="panel">
      <h2 style="margin-top:0">申請する</h2>
      <form id="rf" style="display:flex;flex-direction:column;gap:8px;max-width:560px">
        <label class="field">社員<select id="remp" required><option value="">選んでください</option>${active.map((e) =>
          `<option value="${e.id}">${esc(facName(e.facility_id))}　${esc(fullName(e))}（${roleTxt(e.role)}）</option>`).join('')}</select></label>
        <label class="field">変更後の権限<select id="rrole" required></select></label>
        <label class="field">メールアドレス（人事・取締役にするとき。ログインに使います）<input id="remail" type="email" autocomplete="off"></label>
        <label class="field">理由<textarea id="rreason" rows="2" placeholder="例：4月から人事部に異動のため"></textarea></label>
        <div><button class="primary">申請する</button></div>
      </form>
    </div>
    <div class="panel">
      <h2 style="margin-top:0">承認待ち（${pending.length}件）</h2>
      ${pending.length ? `<div class="scroll"><table id="pt">${head('')}${pending.map((r) => reqRow(r, (x) =>
        (iApprove ? '<button class="rok primary">承認</button><button class="rng danger">却下</button>' : '')
        + (iApprove || x.requested_by === S.me.id ? '<button class="rcx">取り下げ</button>' : ''))).join('')}</table></div>`
        : '<p class="muted">承認待ちの申請はありません。</p>'}
      ${iApprove ? '' : '<p class="muted">承認・却下は承認者だけができます。</p>'}
    </div>
    <div class="panel">
      <h2 style="margin-top:0">これまでの申請</h2>
      ${done.length ? `<div class="scroll"><table>${head('結果')}${done.map((r) => reqRow(r)).join('')}</table></div>` : '<p class="muted">まだありません。</p>'}
    </div>`);
  updateRoleBadge();
  if (shown) {
    $('#cppw').onclick = () => navigator.clipboard.writeText(shown.password).then(() => toast('コピーしました'));
    $('#pwdone').onclick = () => go('hr-roles');
  }
  // The role choices depend on the chosen employee: only changes that involve 人事/取締役 are requested here.
  const fillRoles = () => {
    const e = by[$('#remp').value];
    const opts = !e ? [] : Object.entries(ROLE_LABEL).filter(([k]) => k !== e.role && (PRIV_ROLES.includes(k) || PRIV_ROLES.includes(e.role)));
    $('#rrole').innerHTML = optionsHTML([['', e ? '選んでください' : '先に社員を選んでください'], ...opts], '');
    $('#remail').value = e?.email ?? '';
  };
  $('#remp').onchange = fillRoles; fillRoles();
  $('#rf').onsubmit = async (ev) => {
    ev.preventDefault();
    const e = by[$('#remp').value], role = $('#rrole').value, email = $('#remail').value.trim();
    if (!e || !role) return toast('社員と変更後の権限を選んでください', true);
    if (PRIV_ROLES.includes(role) && !email) return toast('人事・取締役にするときはメールアドレスを入れてください', true);
    if (!confirm(`${fullName(e)} さんを「${roleTxt(e.role)}」から「${roleTxt(role)}」に変える申請を出します。`)) return;
    await q(sb.rpc('request_role_change', { p_employee: e.id, p_role: role, p_email: email || null, p_reason: $('#rreason').value }));
    toast('申請しました。承認されると反映されます'); go('hr-roles');
  };
  if (!$('#pt')) return;
  $('#pt').onclick = async (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    const r = pending.find((x) => String(x.id) === b.closest('tr').dataset.id), e = by[r.employee_id];
    if (b.classList.contains('rcx')) {
      if (!confirm('この申請を取り下げます。')) return;
      await q(sb.rpc('cancel_role_request', { p_id: r.id }));
      return go('hr-roles');
    }
    const approve = b.classList.contains('rok');
    const note = approve ? '' : prompt('却下の理由（申請者に表示されます。空欄でも可）');
    if (note === null) return;
    if (approve && !confirm(`${fullName(e)} さんを「${roleTxt(r.role_to)}」にします。${PRIV_ROLES.includes(r.role_to) && !e.user_id ? 'ログイン用アカウントも作ります。' : ''}承認しますか？`)) return;
    b.disabled = true;
    const { data, error } = await sb.functions.invoke('approve-role-request', { body: { request_id: r.id, approve, note } });
    // A refusal comes back as an error whose body holds the message.
    if (error) { const msg = await error.context?.json?.().then((j) => j.error).catch(() => null); b.disabled = false; return toast(msg || error.message, true); }
    toast(approve ? '承認しました' : '却下しました');
    go('hr-roles', data?.temp_password ? { name: fullName(e), email: data.email, password: data.temp_password } : null);
  };
};

// ---------- HR: periods & settings ----------
VIEWS['hr-period'] = async () => {
  const p = S.period;
  const rules = [...p.rank_rules].sort((a, b) => b.min - a.min);
  render(`
    <div class="row"><h1 class="grow">期間・設定</h1>${periodPicker()}</div>
    <div class="panel">
      <h2 style="margin-top:0">${esc(p.name)}</h2>
      <div class="row"><label class="field">状態<select id="pst">${Object.entries(STATUS_LABEL).map(([k, l]) => `<option value="${k}" ${p.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="field">KPIの倍率<input id="pkw" class="xs" type="number" min="0" value="${p.kpi_weight}"></label>
        <button id="psave" class="primary" style="align-self:flex-end">保存</button></div>
      <p class="muted">準備中 → 自己評価 受付中（本人が入力）→ 一次評価 期間（評価者が入力）→ 最終決定 期間（面談後に確定）→ 締め（すべて編集不可）</p>
      <h2>ランク基準</h2>
      <table id="rr" style="max-width:420px"><tr><th>ランク</th><th class="num">最低点</th><th class="num">昇給額(円)</th></tr>
        ${rules.map((r) => `<tr><td><input class="xs" data-k="rank" value="${esc(r.rank)}"></td><td class="num"><input class="xs" data-k="min" type="number" value="${r.min}"></td><td class="num"><input class="sm" data-k="up" type="number" value="${r.up}"></td></tr>`).join('')}
      </table>
    </div>
    <div class="panel">
      <h2 style="margin-top:0">事業所の実績・成果（KPI）</h2>
      <p class="muted">達成率の目安：1＝80%未満／2＝80〜94%／3＝95〜104%／4＝105〜119%／5＝120%以上。達成率を入れると点数を自動で入れます。</p>
      <table id="kt" style="max-width:520px"><tr><th>施設</th><th class="num">達成率(%)</th><th class="num">点数</th></tr>
        ${S.facilities.map((f) => { const k = S.kpis.find((x) => x.facility_id === f.id) ?? {}; return `<tr data-f="${f.id}"><td>${esc(f.name)}</td>
          <td class="num"><input class="sm" data-k="rate" type="number" step="0.1" value="${k.kpi_rate != null ? Math.round(k.kpi_rate * 1000) / 10 : ''}"></td>
          <td class="num"><select data-k="score"><option value=""></option>${[1, 2, 3, 4, 5].map((n) => `<option ${k.kpi_score === n ? 'selected' : ''}>${n}</option>`).join('')}</select></td></tr>`; }).join('')}
      </table>
      <button id="ksave" class="primary" style="margin-top:8px">KPIを保存</button>
    </div>
    ${Object.entries(TRACK_LABEL).map(([trk, label]) => `
    <div class="panel">
      <h2 style="margin-top:0">評価項目（${label}）<span class="muted" style="font-size:13px;font-weight:400">　${maxScore(critOf(trk))}点満点${trk === 'manager' ? '・KPIなし' : `＋KPI ${5 * p.kpi_weight}点`}</span></h2>
      <table class="ct"><tr><th>#</th><th>項目名</th><th>説明</th><th class="num">${trk === 'manager' ? '配点（5〜1段階）' : '倍率'}</th></tr>
        ${critOf(trk).map((c) => `<tr data-id="${c.id}"><td>${c.sort}</td><td><input data-k="name" value="${esc(c.name)}"></td><td><input data-k="description" value="${esc(c.description)}" style="width:100%"></td>
          <td class="num">${trk === 'manager' ? `<input class="sm" data-k="points" value="${(c.points ?? [1, 2, 3, 4, 5].map((n) => n * c.weight)).slice().reverse().join('/')}" title="5段階の点数を高い順に「/」で区切って入力">` : `<input class="xs" type="number" min="1" data-k="weight" value="${c.weight}">`}</td></tr>
          ${trk === 'manager' ? `<tr data-sub="${c.id}"><td></td><td colspan="3"><div class="row"><input data-k="action_label" class="grow" placeholder="主要アクションの欄（空欄なら欄なし）" value="${esc(c.action_label)}"><input data-k="note" class="grow" placeholder="注意書き（例：※KPIは各事業所の予実管理表にて確認）" value="${esc(c.note)}"></div></td></tr>` : ''}`).join('')}
      </table>
      <div class="row" style="margin-top:8px"><button class="csave">項目を保存</button><button class="cadd" data-track="${trk}">項目を追加</button>
        <span class="muted">${trk === 'manager' ? '配点は高い順に「20/16/10/4/0」のように入力します。' : ''}評価が始まってから項目を変えると、入力済みの点数と合わなくなるので注意してください。</span></div>
    </div>`).join('')}
    <div class="panel">
      <h2 style="margin-top:0">新しい期間を作成</h2>
      <form id="nf" class="row"><input name="name" placeholder="例：2027.10～2028.9期" required><input name="starts_on" type="date" required><input name="ends_on" type="date" required>
        <button class="primary">作成（現在の期間の項目・基準を引き継ぐ）</button></form>
    </div>`);
  bindPeriodPicker();
  const reloadPeriods = async (id) => {
    S.periods = await q(sb.from('periods').select('*').order('starts_on', { ascending: false }));
    await setPeriod(S.periods.find((x) => x.id === id)); go('hr-period');
  };
  $('#psave').onclick = async () => {
    const rank_rules = $$('#rr tr').slice(1).map((tr) => ({ rank: $('[data-k=rank]', tr).value.trim(), min: Number($('[data-k=min]', tr).value), up: Number($('[data-k=up]', tr).value) }));
    await q(sb.from('periods').update({ status: $('#pst').value, kpi_weight: Number($('#pkw').value), rank_rules }).eq('id', p.id));
    toast('保存しました'); reloadPeriods(p.id);
  };
  $$('#kt [data-k=rate]').forEach((i) => (i.onchange = () => {
    const v = Number(i.value); if (i.value === '') return;
    $('[data-k=score]', i.closest('tr')).value = v < 80 ? 1 : v < 95 ? 2 : v < 105 ? 3 : v < 120 ? 4 : 5;
  }));
  $('#ksave').onclick = async () => {
    const rows = $$('#kt tr[data-f]').map((tr) => ({ period_id: p.id, facility_id: Number(tr.dataset.f),
      kpi_rate: $('[data-k=rate]', tr).value === '' ? null : Number($('[data-k=rate]', tr).value) / 100,
      kpi_score: $('[data-k=score]', tr).value === '' ? null : Number($('[data-k=score]', tr).value) }));
    await q(sb.from('facility_kpis').upsert(rows));
    toast('保存しました'); reloadPeriods(p.id);
  };
  // Manager points are typed high to low ("20/16/10/4/0") and stored for levels 1..5.
  const parsePoints = (s) => {
    const v = s.split(/[\/,、\s]+/).filter(Boolean).map(Number);
    return v.length === 5 && v.every((n) => Number.isInteger(n) && n >= 0) ? v.reverse() : null;
  };
  $$('.csave').forEach((b) => (b.onclick = async () => {
    const rows = $$('tr[data-id]', b.closest('.panel'));
    const bad = rows.find((tr) => $('[data-k=points]', tr) && !parsePoints($('[data-k=points]', tr).value));
    if (bad) return toast(`${$('[data-k=name]', bad).value}：配点は5つの整数を「/」で区切って入力してください`, true);
    for (const tr of rows) {
      const patch = { name: $('[data-k=name]', tr).value, description: $('[data-k=description]', tr).value };
      if ($('[data-k=points]', tr)) {
        patch.points = parsePoints($('[data-k=points]', tr).value);
        const sub = $(`tr[data-sub="${tr.dataset.id}"]`, b.closest('.panel'));
        patch.action_label = $('[data-k=action_label]', sub).value.trim() || null;
        patch.note = $('[data-k=note]', sub).value.trim() || null;
      } else patch.weight = Number($('[data-k=weight]', tr).value);
      await q(sb.from('criteria').update(patch).eq('id', tr.dataset.id));
    }
    toast('保存しました'); reloadPeriods(p.id);
  }));
  $$('.cadd').forEach((b) => (b.onclick = async () => {
    const name = prompt('追加する項目名'); if (!name) return;
    const track = b.dataset.track;
    await q(sb.from('criteria').insert({ period_id: p.id, track, name, sort: critOf(track).length + 1, points: track === 'manager' ? [0, 1, 3, 4, 5] : null }));
    reloadPeriods(p.id);
  }));
  $('#nf').onsubmit = async (ev) => {
    ev.preventDefault();
    const o = Object.fromEntries(new FormData(ev.target));
    const np = await q(sb.from('periods').insert({ ...o, status: 'preparing', kpi_weight: p.kpi_weight, rank_rules: p.rank_rules }).select().single());
    await q(sb.from('criteria').insert(S.criteria.map(({ sort, name, description, weight, track, points, action_label, note }) => ({ period_id: np.id, sort, name, description, weight, track, points, action_label, note }))));
    toast('作成しました'); reloadPeriods(np.id);
  };
};

// getSession() waits for the client to finish reading a login link in the URL, so no auth listener is needed.
boot().catch((e) => render(`<div class="panel">エラー：${esc(e.message)}</div>`));
