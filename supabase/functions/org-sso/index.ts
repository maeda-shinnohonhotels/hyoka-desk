// 組織図サイト（別の Supabase プロジェクト）にログインしている管理者を、ログインなしで評価デスクに入れる。
// 組織図の「管理者の管理」で「評価デスク」の印（admins.hyoka）が付いている人だけ。
// 評価デスクでの権限は、評価デスクの名簿で同じメールアドレスの社員のもの（名簿にない人・退職の人は入れない）。
// 返すのは1回だけ使えるログイン用の token_hash。評価デスクの画面が verifyOtp でログインする。
// ダッシュボードで作るときは「Verify JWT」をオフにする（届くのは組織図側のトークンなので、ここで確かめる）。
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

// 組織図サイトの公開設定（anon キーは公開してよい値。権限は組織図側の RLS と関数で守られている）
const ORG_URL = 'https://drrdorzdqfxohpmolwza.supabase.co';
const ORG_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRycmRvcnpkcWZ4b2hwbW9sd3phIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYyODk0MDgsImV4cCI6MjExMTg2NTQwOH0.sQX-XTTTn5WSoPzwA4CzVW0HJ_OvPzxHT2G2kkYxVzM';
const ORIGINS = ['https://shinnihon-org-chart.onrender.com'];

const cors = (origin: string | null) => ({
  'Access-Control-Allow-Origin': origin && ORIGINS.includes(origin) ? origin : ORIGINS[0],
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  Vary: 'Origin',
});

Deno.serve(async (req) => {
  const H = cors(req.headers.get('Origin'));
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...H, 'Content-Type': 'application/json' } });
  if (req.method === 'OPTIONS') return new Response('ok', { headers: H });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  // 1) 組織図のログインを、組織図の Supabase に問い合わせて確かめる
  const jwt = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  if (!jwt) return json({ error: '組織図にログインしてください。' }, 401);
  const oh = { apikey: ORG_ANON, Authorization: `Bearer ${jwt}` };
  const ur = await fetch(`${ORG_URL}/auth/v1/user`, { headers: oh });
  if (!ur.ok) return json({ error: '組織図のログインが確かめられませんでした。組織図にログインし直してください。' }, 401);
  const ou = await ur.json();
  const email = String(ou?.email ?? '').toLowerCase();
  if (!email || !ou?.email_confirmed_at) return json({ error: '組織図のログインが確かめられませんでした。' }, 401);
  // 2) 「評価デスク」の印（組織図側の関数 can_hyoka が本人のトークンで判定）
  const hr = await fetch(`${ORG_URL}/rest/v1/rpc/can_hyoka`, { method: 'POST', headers: { ...oh, 'Content-Type': 'application/json' }, body: '{}' });
  if (!hr.ok || (await hr.json()) !== true) return json({ error: '評価デスクに入る許可がありません。組織図の「管理者の管理」で「評価デスク」の印を付けてもらってください。' }, 403);

  // 3) 評価デスクの名簿で同じメールアドレスの社員（在籍中）
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const { data: emps, error: ee } = await admin.from('employees').select('id, email, active, user_id').ilike('email', email);
  if (ee) return json({ error: `名簿を読めませんでした：${ee.message}` }, 500);
  const emp = (emps ?? []).find((e) => String(e.email ?? '').toLowerCase() === email);
  if (!emp) return json({ error: `評価デスクの社員名簿に ${email} が登録されていません。評価デスクの社員画面でメールアドレスを登録してください。` }, 404);
  if (!emp.active) return json({ error: '評価デスクの名簿で退職になっているため入れません。' }, 403);

  // 4) ログインするアカウント：ひも付いたものがあればそれ、なければこのメールで作る（画面の link_me が名簿にひも付ける）
  let loginEmail = email;
  if (emp.user_id) {
    const { data: cur, error } = await admin.auth.admin.getUserById(emp.user_id);
    if (error || !cur.user?.email) return json({ error: '評価デスクのアカウントが見つかりません。' }, 500);
    loginEmail = cur.user.email;
  }
  let link = await admin.auth.admin.generateLink({ type: 'magiclink', email: loginEmail });
  if (link.error && !emp.user_id) {
    const c = await admin.auth.admin.createUser({ email: loginEmail, email_confirm: true });
    if (c.error) return json({ error: `評価デスクのアカウントを作れませんでした：${c.error.message}` }, 500);
    link = await admin.auth.admin.generateLink({ type: 'magiclink', email: loginEmail });
  }
  const hash = link.data?.properties?.hashed_token;
  if (link.error || !hash) return json({ error: `ログインを用意できませんでした：${link.error?.message ?? ''}` }, 500);
  return json({ ok: true, token_hash: hash });
});
