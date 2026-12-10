// アカウント管理: only the approver (employees.is_approver) may call it.
// Actions: list every login, set a password the approver chose, stop / resume a login, delete a login, change a login's e-mail.
// Deploy with "Verify JWT" on (default); the caller's token is checked again here.
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const FOREVER = '876000h'; // about 100 years

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const jwt = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  const { data: { user } } = await admin.auth.getUser(jwt);
  if (!user) return json({ error: 'ログインしてください。' }, 401);
  const { data: me } = await admin.from('employees').select('id, active, is_approver').eq('user_id', user.id).maybeSingle();
  if (!me?.active || !me.is_approver) return json({ error: 'アカウント管理は承認者だけが使えます。' }, 403);

  let body: { action?: string; user_id?: string; password?: string; email?: string; stop?: boolean };
  try { body = await req.json(); } catch { return json({ error: '内容が読み取れません。' }, 400); }

  if (body.action === 'list') {
    const users = [];
    for (let page = 1; ; page++) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) return json({ error: `一覧を読めませんでした：${error.message}` }, 500);
      users.push(...data.users);
      if (data.users.length < 1000) break;
    }
    return json({
      ok: true,
      users: users.map((u) => ({
        user_id: u.id, email: u.email, created_at: u.created_at, last_sign_in_at: u.last_sign_in_at,
        stopped: !!(u as { banned_until?: string }).banned_until && new Date((u as { banned_until?: string }).banned_until!) > new Date(),
      })),
    });
  }

  const uid = body.user_id ?? '';
  const { data: cur, error: getErr } = await admin.auth.admin.getUserById(uid);
  if (getErr || !cur.user) return json({ error: 'ログインが見つかりません。' }, 404);
  const self = uid === user.id;

  if (body.action === 'set_password') {
    const pw = body.password ?? '';
    if (pw.length < 10) return json({ error: 'パスワードは10文字以上にしてください。' }, 400);
    const { error } = await admin.auth.admin.updateUserById(uid, { password: pw });
    if (error) return json({ error: `変更できませんでした：${error.message}` }, 500);
    return json({ ok: true });
  }

  if (body.action === 'stop') {
    if (self) return json({ error: 'ご自分のログインは止められません。' }, 400);
    const { error } = await admin.auth.admin.updateUserById(uid, { ban_duration: body.stop ? FOREVER : 'none' });
    if (error) return json({ error: `変更できませんでした：${error.message}` }, 500);
    return json({ ok: true });
  }

  if (body.action === 'delete') {
    if (self) return json({ error: 'ご自分のログインは消せません。' }, 400);
    // Unlink the employee first so the roster keeps the person without a dangling login.
    const { error: linkErr } = await admin.from('employees').update({ user_id: null }).eq('user_id', uid);
    if (linkErr) return json({ error: `社員とのひも付けを外せませんでした：${linkErr.message}` }, 500);
    const { error } = await admin.auth.admin.deleteUser(uid);
    if (error) return json({ error: `消せませんでした：${error.message}` }, 500);
    return json({ ok: true });
  }

  if (body.action === 'set_email') {
    const email = (body.email ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'メールアドレスの形が正しくありません。' }, 400);
    const { error } = await admin.auth.admin.updateUserById(uid, { email, email_confirm: true });
    if (error) return json({ error: `変更できませんでした：${error.message}` }, 500);
    // Keep the roster's e-mail in step for real addresses (number-based logins keep the roster as is).
    if (!email.endsWith('@hyoka-desk.local')) await admin.from('employees').update({ email }).eq('user_id', uid);
    return json({ ok: true });
  }

  return json({ error: '操作が分かりません。' }, 400);
});
