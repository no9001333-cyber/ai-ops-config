import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import {
  type Env, type Vars, type Role, type C, ROLE_RANK, HttpError, bad, str, isDay, nowIso, kstDay, kstTime, addDays,
  newId, randomToken, sha256, parseJson, audit,
} from './util';
import { findSensitive, autoTags } from './sensitive';
import { notify, scheduled } from './alerts';
import { createOrder, orderRecipients, orderStates, orderSummary, SRC_LABEL, ST_LABEL } from './orders';
import { DEFAULT_KINDS } from './templates';
import { tidyDaily, classifySafety } from './ai';
import { sendMail } from './mail';

const app = new Hono<{ Bindings: Env; Variables: Vars }>();
const COOKIE = 'fa_sid';
const SESSION_DAYS = 30;
const OTP_MIN = 10;

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message, ...err.extra }, err.status as any);
  console.error(err);
  return c.json({ error: '서버 오류가 났습니다. 잠시 뒤 다시 해 주세요.' }, 500);
});

// 보안 머리글: 다른 사이트에 끼워 넣기 금지, 형식 추측 금지
app.use('/api/*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
});

// 쓰기 요청은 같은 출처에서만(CSRF 방지)
app.use('/api/*', async (c, next) => {
  if (c.req.method !== 'GET') {
    const origin = c.req.header('Origin');
    if (origin && new URL(origin).host !== new URL(c.req.url).host) throw new HttpError(403, '허용되지 않은 요청입니다.');
  }
  await next();
});

const body = async (c: C): Promise<Record<string, any>> => {
  try { const b = await c.req.json(); return b && typeof b === 'object' ? b : {}; } catch { return {}; }
};
const pepper = (c: C) => c.env.OTP_PEPPER || 'dev-pepper';
const devMode = (c: C) => c.env.DEV_MODE === '1';

// ───────── 로그인(이메일 일회용 코드) ─────────
app.post('/api/auth/request', async (c) => {
  const b = await body(c);
  const email = str(b.email, 200, '이메일').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('이메일 형식을 확인해 주세요.');
  const now = new Date();
  const row = await c.env.DB.prepare('SELECT sent_count, window_start FROM otps WHERE email=?').bind(email).first<any>();
  let sent = 1, windowStart = now.toISOString();
  if (row && now.getTime() - Date.parse(row.window_start) < 3600e3) {
    if (row.sent_count >= 5) throw new HttpError(429, '코드를 너무 많이 요청했습니다. 1시간 뒤 다시 해 주세요.');
    sent = row.sent_count + 1; windowStart = row.window_start;
  }
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');
  const hash = await sha256(`${pepper(c)}:${email}:${code}`);
  await c.env.DB.prepare(`INSERT INTO otps (email,code_hash,expires_at,attempts,sent_count,window_start) VALUES (?,?,?,0,?,?)
    ON CONFLICT(email) DO UPDATE SET code_hash=excluded.code_hash, expires_at=excluded.expires_at, attempts=0, sent_count=excluded.sent_count, window_start=excluded.window_start`)
    .bind(email, hash, new Date(now.getTime() + OTP_MIN * 60e3).toISOString(), sent, windowStart).run();
  const app_ = c.env.APP_NAME || '현장일보';
  const mailed = await sendMail(c.env, email, `[${app_}] 로그인 코드 ${code}`,
    `로그인 코드: ${code}\n${OTP_MIN}분 안에 입력해 주세요. 요청하지 않았다면 이 메일은 무시하셔도 됩니다.`);
  return c.json({ ok: true, mailed, ...(devMode(c) && !mailed ? { devCode: code } : {}) });
});

app.post('/api/auth/verify', async (c) => {
  const b = await body(c);
  const email = str(b.email, 200, '이메일').toLowerCase();
  const code = str(b.code, 6, '코드');
  const row = await c.env.DB.prepare('SELECT * FROM otps WHERE email=?').bind(email).first<any>();
  if (!row || Date.parse(row.expires_at) < Date.now()) throw bad('코드가 만료되었습니다. 다시 받아 주세요.');
  if (row.attempts >= 5) throw new HttpError(429, '틀린 횟수가 많습니다. 코드를 다시 받아 주세요.');
  if ((await sha256(`${pepper(c)}:${email}:${code}`)) !== row.code_hash) {
    await c.env.DB.prepare('UPDATE otps SET attempts=attempts+1 WHERE email=?').bind(email).run();
    throw bad('코드가 맞지 않습니다.');
  }
  await c.env.DB.prepare('DELETE FROM otps WHERE email=?').bind(email).run();

  return loginAs(c, email, b.name, b.invite);
});

/** 이메일로 사용자 찾기(없으면 만듦) → 초대가 있으면 가입 처리 → 세션 쿠키 발급 */
async function loginAs(c: C, email: string, name: unknown, invite?: unknown, viaLink = false, join?: { join: boolean; scope: string | null }) {
  let user = await c.env.DB.prepare('SELECT * FROM users WHERE email=?').bind(email).first<any>();
  if (!user) {
    user = { id: newId('u_'), email, name: str(name, 40, '이름', false) || email.split('@')[0] };
    if (findSensitive(user.name).length) throw new HttpError(422, '이름에 넣을 수 없는 정보가 있습니다. 이름만 적어 주세요.');
    await c.env.DB.prepare('INSERT INTO users (id,email,name,created_at) VALUES (?,?,?,?)').bind(user.id, email, user.name, nowIso()).run();
  }
  let orgId: string | null = null;
  let scopeOrg: string | null = null;
  if (invite) {
    const inv = await validInvite(c, invite);
    if (inv.email !== email) throw bad('초대받은 이메일로 로그인해 주세요.');
    // 사용 횟수를 먼저 원자적으로 올린다(동시에 여러 번 눌러도 정해진 횟수만)
    const claim = await c.env.DB.prepare(`UPDATE invites SET used_at=COALESCE(used_at, ?), uses=uses+1 WHERE token_hash=? AND (used_at IS NULL OR (role IN ('member','viewer') AND site_ids<>'[]' AND uses<3 AND used_at>?))`)
      .bind(nowIso(), inv.token_hash, new Date(Date.now() - REUSE_MS).toISOString()).run();
    if (!claim.meta.changes) throw bad('링크가 만료되었거나 이미 쓰였습니다. 관리자에게 새 링크를 받아 주세요.');
    // 이미 이 회사 구성원이면 등급·현장은 지금 것 그대로(링크를 다시 눌러 낮춘 등급·뺀 현장이 되돌아오지 않게)
    const already = await c.env.DB.prepare(`SELECT status FROM members WHERE org_id=? AND user_id=?`).bind(inv.org_id, user.id).first<any>();
    if (inv.used_at && already?.status !== 'active') throw bad('회사에서 빠진 계정입니다. 관리자에게 새 초대를 받아 주세요.');
    // 다시 쓴 링크: 본인에게 알림(남이 같은 링크로 들어온 것을 본인이 알 수 있게)
    if (inv.used_at) { await audit(c.env, inv.org_id, user.id, 'auth.link.reuse', user.id); await later(c, notify(c.env, inv.org_id, [], { title: '[보안] 내 링크로 다시 로그인했습니다', body: '다른 브라우저·휴대폰에서 같은 링크로 들어왔습니다. 본인이 아니면 관리자에게 알려 주세요.', url: '/#me', tag: 'reuse-' + user.id, urgent: true }, 'test', `reuse:${user.id}:${Date.now()}`, user.id)); }
    if (!already || already.status !== 'active') await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO members (org_id,user_id,role,status,created_at) VALUES (?,?,?,'active',?)
        ON CONFLICT(org_id,user_id) DO UPDATE SET role=CASE WHEN members.role='owner' AND members.status='active' THEN 'owner' ELSE excluded.role END, status='active', removed_at=NULL`).bind(inv.org_id, user.id, inv.role, nowIso()),
      ...(inv.title ? [c.env.DB.prepare('UPDATE members SET title=? WHERE org_id=? AND user_id=?').bind(inv.title, inv.org_id, user.id)] : []),
      ...parseJson<string[]>(inv.site_ids, []).map((sid) =>
        c.env.DB.prepare('INSERT OR IGNORE INTO site_members (site_id,user_id,can_approve) VALUES (?,?,0)').bind(sid, user.id)),
    ]);
    orgId = inv.org_id;
    // 링크만으로 들어온 세션은 그 회사 하나로 묶는다. 본인이 스스로 만든 로그인 링크만 예외.
    if (viaLink && inv.created_by !== user.id) scopeOrg = join?.join ? join.scope : inv.org_id;
    // 알림 구독은 이 휴대폰이 다시 열릴 때 화면이 새 회사 목록으로 다시 등록한다(다른 휴대폰 구독엔 더하지 않음 — 분실폰 보호)
    await audit(c.env, orgId, user.id, viaLink ? 'auth.link' : 'member.join', user.id, inv.role);
  } else {
    const m = await c.env.DB.prepare(`SELECT org_id FROM members WHERE user_id=? AND status='active' ORDER BY created_at LIMIT 1`).bind(user.id).first<any>();
    orgId = m?.org_id ?? null;
  }
  const sid = randomToken();
  await c.env.DB.prepare('INSERT INTO sessions (id_hash,user_id,org_id,scope_org,expires_at,created_at) VALUES (?,?,?,?,?,?)')
    .bind(await sha256(sid), user.id, orgId, scopeOrg, new Date(Date.now() + SESSION_DAYS * 864e5).toISOString(), nowIso()).run();
  setCookie(c, COOKIE, sid, { httpOnly: true, secure: !devMode(c), sameSite: 'Lax', path: '/', maxAge: SESSION_DAYS * 86400 });
  await audit(c.env, orgId, user.id, 'auth.login');
  return c.json({ ok: true });
}

// 같은 링크 다시 쓰기(카톡 → 사파리 → 홈 화면)는 처음 연 뒤 2시간 안. 다음 날 홈 화면은 옮기기 코드로.
const REUSE_MS = 2 * 3600e3;
async function validInvite(c: C, token: unknown) {
  const inv = await c.env.DB.prepare('SELECT * FROM invites WHERE token_hash=?').bind(await sha256(String(token))).first<any>();
  // 다시 쓰기는 현장 배정이 있는 직원·열람자 초대만(관리자 초대·재로그인 링크는 한 번)
  const reusable = inv && inv.used_at && ['member', 'viewer'].includes(inv.role) && inv.site_ids && inv.site_ids !== '[]' && (inv.uses ?? 1) < 3 && Date.now() - Date.parse(inv.used_at) < REUSE_MS;
  if (!inv || (inv.used_at && !reusable) || Date.parse(inv.expires_at) < Date.now()) throw bad('링크가 만료되었거나 이미 쓰였습니다. 관리자에게 새 링크를 받아 주세요.');
  return inv;
}

// 링크를 쓰지 않고 누구 자리인지만 보여 준다(이름을 두 번 묻지 않게)
app.post('/api/auth/link/peek', async (c) => {
  const b = await body(c);
  const inv = await validInvite(c, str(b.invite, 100, '링크'));
  const o = await c.env.DB.prepare('SELECT name FROM orgs WHERE id=?').bind(inv.org_id).first<any>();
  const u = await c.env.DB.prepare('SELECT name FROM users WHERE email=?').bind(inv.email).first<any>();
  // 이 휴대폰에 이미 로그인한 사람(다른 회사 등): 화면이 '내 계정으로 합류' / '다른 사람(새로)'을 고르게
  const sid = getCookie(c, COOKIE);
  const ss = sid ? await c.env.DB.prepare('SELECT u.id, u.name, u.email, s.scope_org FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id_hash=? AND s.expires_at>?').bind(await sha256(sid), nowIso()).first<any>() : null;
  const member = ss ? !!(await c.env.DB.prepare(`SELECT 1 FROM members WHERE org_id=? AND user_id=? AND status='active'`).bind(inv.org_id, ss.id).first()) : false;
  // 이 휴대폰 로그인으로 이미 그 회사에 들어갈 수 있는지(아니면 링크가 필요함: 끊긴 회사 복구·새 회사 합류)
  const inHere = member && inScopeStr(ss.scope_org, inv.org_id);
  return c.json({ org: o?.name || '', orgId: inv.org_id, name: inv.name || u?.name || '', role: inv.role, me: ss ? { name: ss.name, member, self: ss.email === inv.email, inScope: inHere } : null, nameOnly: inv.email.endsWith('@link.local'), used: !!inv.used_at });
});

app.post('/api/auth/handoff/redeem', async (c) => {
  const b = await body(c);
  const code = String(b.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== 8) throw bad('코드 8자리를 확인해 주세요.');
  const h = await c.env.DB.prepare('SELECT * FROM handoffs WHERE code_hash=?').bind(await sha256(code)).first<any>();
  if (!h || Date.parse(h.expires_at) < Date.now()) throw bad('코드가 맞지 않거나 10분이 지났습니다. 사파리에서 다시 받아 주세요.');
  await c.env.DB.prepare('DELETE FROM handoffs WHERE code_hash=?').bind(h.code_hash).run();
  if (h.org_id && !(await c.env.DB.prepare(`SELECT 1 FROM members WHERE org_id=? AND user_id=? AND status='active'`).bind(h.org_id, h.user_id).first())) throw bad('회사에서 빠진 계정입니다. 관리자에게 새 초대를 받아 주세요.');
  const sid = randomToken();
  await c.env.DB.prepare('INSERT INTO sessions (id_hash,user_id,org_id,scope_org,expires_at,created_at) VALUES (?,?,?,?,?,?)')
    .bind(await sha256(sid), h.user_id, h.org_id, h.scope_org, new Date(Date.now() + SESSION_DAYS * 864e5).toISOString(), nowIso()).run();
  setCookie(c, COOKIE, sid, { httpOnly: true, secure: !devMode(c), sameSite: 'Lax', path: '/', maxAge: SESSION_DAYS * 86400 });
  if (h.org_id) await audit(c.env, h.org_id, h.user_id, 'auth.handoff');
  return c.json({ ok: true });
});

// 링크 세션의 범위: 쉼표로 이은 회사 목록(본인 휴대폰에서 여러 회사 링크를 열면 늘어남). 없으면 전체.
function inScopeStr(scope: string | null | undefined, orgId: string) { return !scope || scope.split(',').includes(orgId); }
function inScope(c: C, orgId: string) { return inScopeStr(c.get('scope'), orgId); }
const SCOPE_LIKE = `(',' || scope_org || ',') LIKE ('%,' || ? || ',%')`;

// 이미 있는 사람의 이메일로 만든 링크: 남이 그 사람으로 들어가는 길이 되지 않게(관리자가 대표 이메일로 초대 → 대표 행세 막기)
async function linkGuard(c: C, inv: any): Promise<{ join: boolean; scope: string | null } | undefined> {
  const u = await c.env.DB.prepare('SELECT id FROM users WHERE email=?').bind(inv.email).first<any>();
  if (!u || u.id === inv.created_by) return;
  // 본인이 이미 로그인한 휴대폰에서 연 링크면 통과(새 회사 합류) — 그 휴대폰의 범위에 이 회사를 더한다(앞 회사로도 돌아갈 수 있게)
  const sid = getCookie(c, COOKIE);
  if (sid) { const s = await c.env.DB.prepare('SELECT user_id, scope_org, expires_at FROM sessions WHERE id_hash=?').bind(await sha256(sid)).first<any>(); if (s && s.user_id === u.id && Date.parse(s.expires_at) > Date.now()) return { join: true, scope: s.scope_org ? [...new Set([...String(s.scope_org).split(','), inv.org_id])].join(',') : null }; }
  const here = await c.env.DB.prepare(`SELECT role, status FROM members WHERE org_id=? AND user_id=?`).bind(inv.org_id, u.id).first<any>();
  const by = await c.env.DB.prepare(`SELECT role FROM members WHERE org_id=? AND user_id=? AND status='active'`).bind(inv.org_id, inv.created_by).first<any>();
  if (here?.status === 'active' && (!by || (by.role !== 'owner' && ROLE_RANK[here.role as Role] >= ROLE_RANK[by.role as Role]))) throw new HttpError(403, '같은 등급 이상인 사람의 계정으로는 이 링크로 들어올 수 없습니다.');
  // 퇴사자 계정으로 다시 들이기는 소유자만(관리자가 퇴사자 이름으로 들어가 감사 기록을 그 사람 것으로 남기는 것 막기)
  if (here?.status === 'removed' && by?.role !== 'owner') throw new HttpError(403, '회사에서 빠진 사람을 다시 들이는 것은 소유자만 할 수 있습니다.');
  // 구성원 [링크](하루짜리 재로그인)는 여러 회사 사람이어도 통과 — 이 회사 하나로 묶인 로그인이 된다(휴대폰 분실·로그인 끊김 복구)
  if (here?.status === 'active' && inv.site_ids === '[]' && !inv.name && Date.parse(inv.expires_at) - Date.now() <= 1.01 * 864e5) return;
  const other = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM members WHERE user_id=? AND status='active' AND org_id<>?`).bind(u.id, inv.org_id).first<any>();
  if (other?.n) throw new HttpError(403, '다른 회사에도 있는 계정이라 이 링크로는 들어올 수 없습니다. 본인 휴대폰에서 로그인한 상태로 링크를 열어 주세요.');
  // 이미 이 회사 구성원인데 일반 초대(7일)로 들어오려는 것: 남의 휴대폰에서 그 사람 행세 막기. 재로그인은 구성원 [링크](하루·당사자 알림)로만.
  if (here?.status === 'active' && !inv.used_at && Date.parse(inv.expires_at) - Date.now() > 1.01 * 864e5) throw new HttpError(403, '이미 들어와 있는 사람입니다. 관리자에게 구성원 목록의 [링크]로 재로그인 링크를 받아 주세요.');
  return;
}

// 초대·로그인 링크 자체로 로그인(문자·카톡으로 받은 일회용 링크). 메일 서비스 없이도 쓸 수 있다.
app.post('/api/auth/link', async (c) => {
  const b = await body(c);
  const inv = await validInvite(c, str(b.invite, 100, '링크'));
  // 이름만으로 만든 초대(이메일 없음)를 이미 로그인한 휴대폰에서 열면: 새 계정을 만들지 않고 그 사람이 이 회사에 합류한다(협력 반장이 두 회사 오가기)
  const sid = getCookie(c, COOKIE);
  if (b.asMe === true && inv.email.endsWith('@link.local') && !inv.used_at && sid) {
    const s = await c.env.DB.prepare('SELECT s.user_id, s.scope_org, s.expires_at, u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id_hash=?').bind(await sha256(sid)).first<any>();
    const here = s && await c.env.DB.prepare(`SELECT status FROM members WHERE org_id=? AND user_id=?`).bind(inv.org_id, s.user_id).first<any>();
    if (s && Date.parse(s.expires_at) > Date.now() && !here && !(await c.env.DB.prepare('SELECT 1 FROM users WHERE email=?').bind(inv.email).first())) {
      const r = await c.env.DB.prepare('UPDATE invites SET email=? WHERE token_hash=? AND used_at IS NULL').bind(s.email, inv.token_hash).run();
      if (r.meta.changes) return loginAs(c, s.email, undefined, b.invite, true, { join: true, scope: s.scope_org ? [...new Set([...String(s.scope_org).split(','), inv.org_id])].join(',') : null });
    }
  }
  // '내 계정으로 합류'를 골랐는데 합류할 수 없으면 다른 계정으로 바꾸지 않는다(카톡에서 먼저 열어 새 계정이 생긴 링크 등)
  if (b.asMe === true) throw new HttpError(409, inv.used_at ? '이 링크는 이미 다른 곳(카톡 등)에서 열려 새 계정이 만들어졌습니다. 지금 로그인은 그대로 둡니다. 관리자에게 새 링크를 받아 주세요.' : '이 링크로는 지금 계정에 합류할 수 없습니다. 지금 로그인은 그대로 둡니다. 관리자에게 알려 주세요.');
  const g = await linkGuard(c, inv);
  return loginAs(c, inv.email, inv.name || b.name, b.invite, true, g);
});

// 최초 소유자 들어오기: 서버 비밀값 SETUP_TOKEN 을 아는 사람만. 소유자가 휴대폰을 바꿨을 때 복구용으로도 쓴다.
app.post('/api/auth/setup', async (c) => {
  const b = await body(c);
  const want = c.env.SETUP_TOKEN;
  if (!want || want.length < 24) throw new HttpError(404, '사용할 수 없습니다.');
  if ((await sha256(str(b.token, 200, '설치 키'))) !== (await sha256(want))) throw new HttpError(403, '설치 키가 맞지 않습니다.');
  // 소유자가 이미 있으면 설치 키로는 들어올 수 없다(복구는 다른 소유자·관리자의 로그인 링크, 또는 설치 키를 새로 바꾼 뒤).
  const owners = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM members WHERE role='owner' AND status='active'`).first<any>();
  if (owners.n > 0) throw new HttpError(403, '이미 설치가 끝났습니다. 관리자에게 로그인 링크를 받아 주세요.');
  const email = str(b.email, 200, '이메일').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('이메일 형식을 확인해 주세요.');
  return loginAs(c, email, b.name);
});

// 저장이 실패하면 잡아 둔 clientId 자리를 놓는다(보관함이 다시 보낼 수 있게)
app.use('/api/*', async (c, next) => {
  await next();
  const k = (c as any).get('clientClaim');
  if (k && (c.error || c.res.status >= 400)) await c.env.DB.prepare(`DELETE FROM client_ids WHERE org_id=? AND client_id=? AND target=''`).bind(k[0], k[1]).run();
});

// ───────── 세션·권한 확인(매 요청마다 구성원 상태를 다시 본다 → 회수 즉시 반영) ─────────
app.use('/api/*', async (c, next) => {
  const p = new URL(c.req.url).pathname;
  if (['/api/auth/request', '/api/auth/verify', '/api/auth/link', '/api/auth/link/peek', '/api/auth/handoff/redeem', '/api/auth/setup', '/api/health'].includes(p)) return next();
  const sid = getCookie(c, COOKIE);
  if (!sid) throw new HttpError(401, '로그인이 필요합니다.');
  const s = await c.env.DB.prepare(`SELECT s.id_hash, s.org_id, s.scope_org, s.expires_at, u.id, u.email, u.name FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id_hash=?`)
    .bind(await sha256(sid)).first<any>();
  if (!s || Date.parse(s.expires_at) < Date.now()) { deleteCookie(c, COOKIE, { path: '/' }); throw new HttpError(401, '로그인이 필요합니다.'); }
  c.set('me', { id: s.id, email: s.email, name: s.name });
  c.set('sid', s.id_hash);
  // 매일 쓰는 사람은 로그인이 끊기지 않게: 남은 기간이 15일 아래면 30일로 늘린다
  if (Date.parse(s.expires_at) - Date.now() < 15 * 864e5) {
    await c.env.DB.prepare('UPDATE sessions SET expires_at=? WHERE id_hash=?').bind(new Date(Date.now() + SESSION_DAYS * 864e5).toISOString(), s.id_hash).run();
    setCookie(c, COOKIE, sid, { httpOnly: true, secure: !devMode(c), sameSite: 'Lax', path: '/', maxAge: SESSION_DAYS * 86400 });
  }
  c.set('scope', s.scope_org ?? null);
  if (s.org_id && inScopeStr(s.scope_org, s.org_id)) {
    const m = await c.env.DB.prepare(`SELECT m.role, o.name FROM members m JOIN orgs o ON o.id=m.org_id WHERE m.org_id=? AND m.user_id=? AND m.status='active'`)
      .bind(s.org_id, s.id).first<any>();
    if (m) c.set('mem', { orgId: s.org_id, role: m.role, orgName: m.name });
  }
  return next();
});

function mem(c: C, min: Role = 'viewer') {
  const m = c.get('mem');
  if (!m) throw new HttpError(403, '회사에 소속되어 있지 않습니다.');
  if (ROLE_RANK[m.role] < ROLE_RANK[min]) throw new HttpError(403, '권한이 없습니다.');
  return m;
}

/** 응답을 늦추지 않고 뒤에서 처리(알림 등). 시험 환경에선 바로 기다린다. */
async function later(c: C, p: Promise<unknown>) {
  try { c.executionCtx.waitUntil(p.catch(() => {})); } catch { await p.catch(() => {}); }
}

app.get('/api/health', (c) => c.json({ ok: true }));

// 홈 화면 앱으로 옮기기: 로그인된 브라우저에서 코드 받기 → 설치한 앱에서 코드 넣기(아이폰은 둘의 로그인이 따로라서)
app.post('/api/auth/handoff', async (c) => {
  const sess = await c.env.DB.prepare('SELECT org_id, scope_org FROM sessions WHERE id_hash=?').bind(c.get('sid')).first<any>();
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const rnd = crypto.getRandomValues(new Uint8Array(8));
  const code = [...rnd].map((x) => A[x % A.length]).join('');
  await c.env.DB.prepare('DELETE FROM handoffs WHERE user_id=? OR expires_at<?').bind(c.get('me').id, nowIso()).run();
  await c.env.DB.prepare('INSERT INTO handoffs (code_hash,user_id,org_id,scope_org,expires_at,created_at) VALUES (?,?,?,?,?,?)')
    .bind(await sha256(code), c.get('me').id, sess?.org_id ?? null, sess?.scope_org ?? null, new Date(Date.now() + 10 * 60e3).toISOString(), nowIso()).run();
  return c.json({ ok: true, code: code.slice(0, 4) + '-' + code.slice(4) });
});

app.post('/api/auth/logout', async (c) => {
  const b = await body(c);
  if (b.endpoint) await c.env.DB.prepare('DELETE FROM push_subs WHERE endpoint_hash=? AND user_id=?').bind(await sha256(String(b.endpoint)), c.get('me').id).run();
  await c.env.DB.prepare('DELETE FROM sessions WHERE id_hash=?').bind(c.get('sid')).run();
  await c.env.DB.prepare('DELETE FROM handoffs WHERE user_id=?').bind(c.get('me').id).run();
  deleteCookie(c, COOKIE, { path: '/' });
  return c.json({ ok: true });
});

app.get('/api/me', async (c) => {
  const me = c.get('me');
  const orgs = (await c.env.DB.prepare(`SELECT o.id, o.name, m.role FROM members m JOIN orgs o ON o.id=m.org_id WHERE m.user_id=? AND m.status='active' ORDER BY o.name`).bind(me.id).all<any>()).results
    .filter((o: any) => inScope(c, o.id));
  return c.json({ me, org: c.get('mem') ?? null, orgs, aiEnabled: !!c.env.ANTHROPIC_API_KEY, appName: c.env.APP_NAME || '현장일보' });
});

app.patch('/api/me', async (c) => {
  const b = await body(c);
  const name = str(b.name, 40, '이름');
  if (findSensitive(name).length) throw new HttpError(422, '이름에 넣을 수 없는 정보가 있습니다.');
  if (/[\u200B-\u200D\u2060\uFEFF]/.test(name)) throw bad('이름에 안 보이는 글자가 있습니다. 다시 적어 주세요.');
  // 이름에 직함(대표·사장·회장·관리자)을 넣어 대표처럼 보이는 것 막기 — 직함은 관리자가 정하는 칸에. 소유자 본인은 예외.
  const isOwnerAny = await c.env.DB.prepare(`SELECT 1 FROM members WHERE user_id=? AND role='owner' AND status='active'`).bind(c.get('me').id).first();
  if (!isOwnerAny && /(대표|사장|회장|관리자|소유자|본부장)/.test(name)) throw bad('이름에는 이름만 적어 주세요. 직함은 관리자가 정합니다.');
  // 한 회사로 묶인 링크 로그인에서는 다른 회사에도 보이는 이름을 바꿀 수 없다(링크로 들어온 사람이 대표 이름 바꾸기 막기)
  const sc = c.get('scope');
  if (sc) { const os0 = (await c.env.DB.prepare(`SELECT org_id FROM members WHERE user_id=? AND status='active'`).bind(c.get('me').id).all<any>()).results; if (os0.some((o: any) => !inScopeStr(sc, o.org_id))) throw new HttpError(403, '링크로 들어온 상태에서는 이름을 바꿀 수 없습니다. 다른 회사에도 보이는 이름이라 본인 로그인에서 바꿔 주세요.'); }
  const old = c.get('me').name;
  await c.env.DB.prepare('UPDATE users SET name=? WHERE id=?').bind(name, c.get('me').id).run();
  if (old !== name) { // 이름 바꿈은 회사마다 기록(작성자 동일성 증빙)
    const os = (await c.env.DB.prepare(`SELECT org_id FROM members WHERE user_id=? AND status='active'`).bind(c.get('me').id).all<any>()).results;
    for (const o of os) await audit(c.env, o.org_id, c.get('me').id, 'user.rename', c.get('me').id, `${old}→${name}`);
  }
  return c.json({ ok: true });
});

app.post('/api/me/org', async (c) => {
  const b = await body(c);
  if (!inScope(c, String(b.orgId || ''))) throw new HttpError(403, '이 휴대폰에서 링크로 들어온 회사만 오갈 수 있습니다. 그 회사 링크를 이 휴대폰에서 한 번 열어 주세요.');
  const ok = await c.env.DB.prepare(`SELECT 1 FROM members WHERE org_id=? AND user_id=? AND status='active'`).bind(String(b.orgId || ''), c.get('me').id).first();
  if (!ok) throw new HttpError(403, '그 회사에 소속되어 있지 않습니다.');
  await c.env.DB.prepare('UPDATE sessions SET org_id=? WHERE id_hash=?').bind(b.orgId, c.get('sid')).run();
  return c.json({ ok: true });
});

// 회사 만들기: 만든 사람이 소유자. 기본 현장 유형 5개를 넣는다.
app.post('/api/orgs', async (c) => {
  const b = await body(c);
  if (c.get('scope')) throw new HttpError(403, '링크로 들어온 상태에서는 회사를 만들 수 없습니다.');
  const name = str(b.name, 60, '회사 이름');
  if (findSensitive(name).length) throw new HttpError(422, '회사 이름에 넣을 수 없는 정보가 있습니다.');
  if (b.title && findSensitive(String(b.title)).length) throw new HttpError(422, '직함에 넣을 수 없는 정보가 있습니다.');
  const me = c.get('me');
  const orgId = newId('o_');
  const t = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO orgs (id,name,created_at) VALUES (?,?,?)').bind(orgId, name, t),
    c.env.DB.prepare(`INSERT INTO members (org_id,user_id,role,status,title,created_at) VALUES (?,?,'owner','active',?,?)`).bind(orgId, me.id, str(b.title, 30, '직함', false), t),
    ...DEFAULT_KINDS.map((k) => c.env.DB.prepare('INSERT INTO kinds (id,org_id,name,items,checks,guide,mode,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .bind(newId('k_'), orgId, k.name, JSON.stringify(k.items), JSON.stringify(k.checks), k.guide, k.mode || 'daily', t)),
    c.env.DB.prepare('UPDATE sessions SET org_id=? WHERE id_hash=?').bind(orgId, c.get('sid')),
  ]);
  await audit(c.env, orgId, me.id, 'org.create', orgId, name);
  return c.json({ ok: true, orgId });
});

// ───────── 현장 접근 규칙 ─────────
// 관리자 이상: 모든 현장. 직원: 배정된 현장(배정이 하나도 없는 현장은 모두에게 열림). 열람자: 보기만.
async function siteAccess(c: C, siteId: string) {
  const m = mem(c);
  const site = await c.env.DB.prepare('SELECT * FROM sites WHERE id=? AND org_id=?').bind(siteId, m.orgId).first<any>();
  if (!site) throw new HttpError(404, '현장을 찾을 수 없습니다.');
  const admin = (await isOps(c, m));
  const sm = await c.env.DB.prepare('SELECT can_approve FROM site_members WHERE site_id=? AND user_id=?').bind(siteId, c.get('me').id).first<any>();
  const assigned = !!sm;
  // 직원은 배정된 현장만(배정이 없으면 아무도 못 봄 — 처음부터 닫힘)
  // 지휘 계통: 반장·개인은 자기 글만, 현장 책임자(소장)는 자기 현장 전부, 열람자는 배정 현장만
  const canSee = admin || (assigned && (!!sm?.can_approve || m.role === 'viewer'));
  const canWrite = site.state !== 'closed' && (admin || (m.role === 'member' && assigned));
  const canApprove = admin || !!sm?.can_approve;
  return { site, canSee, canWrite, canApprove };
}

// ───────── 상황판(내가 볼 수 있는 현장만) ─────────
app.get('/api/board', async (c) => {
  const m = mem(c);
  const me = c.get('me');
  const today = kstDay();
  const admin = (await isOps(c, m));
  const seeAll = admin;
  const siteFilter = seeAll ? '' : 'AND s.id IN (SELECT site_id FROM site_members WHERE user_id=?)';
  const sargs = seeAll ? [] : [me.id];
  const deadlines = m.role === 'viewer' ? [] : (await c.env.DB.prepare(`SELECT * FROM deadlines WHERE org_id=? AND status='open' AND due<=? ORDER BY due LIMIT 20`).bind(m.orgId, addDays(today, 7)).all<any>()).results;
  const decisions = admin ? (await c.env.DB.prepare(`SELECT id,title,biz,due,created_at FROM decisions WHERE org_id=? AND status='pending' ORDER BY CASE WHEN due='' THEN 1 ELSE 0 END, due, created_at LIMIT 20`).bind(m.orgId).all<any>()).results : [];
  const sites = (await c.env.DB.prepare(`SELECT s.id, s.name, s.state, k.mode,
      (SELECT COUNT(*) FROM dailies d WHERE d.site_id=s.id AND d.day=? AND d.hidden=0) AS today_count,
      (SELECT GROUP_CONCAT(d.tags, ',') FROM dailies d WHERE d.site_id=s.id AND d.day=? AND d.hidden=0) AS today_tags,
      (SELECT COUNT(*) FROM dailies d WHERE d.site_id=s.id AND d.state='pending' AND d.hidden=0) AS pending_count,
      (SELECT MAX(day) FROM dailies d WHERE d.site_id=s.id AND d.hidden=0 AND d.day<=?) AS last_day
    FROM sites s JOIN kinds k ON k.id=s.kind_id WHERE s.org_id=? AND s.state!='closed' ${siteFilter} ORDER BY s.state, s.name`).bind(today, today, today, m.orgId, ...sargs).all<any>()).results
    .map((x) => ({ ...x, tags: [...new Set(String(x.today_tags || '').split(',').filter(Boolean))] }));
  const pending = (await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM dailies d WHERE d.org_id=? AND d.state='pending' AND d.hidden=0 AND d.author_id!=?
      AND (? OR d.site_id IN (SELECT site_id FROM site_members WHERE user_id=? AND can_approve=1))`).bind(m.orgId, me.id, admin ? 1 : 0, me.id).first<any>()).n;
  const returned = (await c.env.DB.prepare(`SELECT d.id, d.day, s.name AS site, d.review_note FROM dailies d JOIN sites s ON s.id=d.site_id WHERE d.org_id=? AND d.author_id=? AND d.state='returned' AND d.hidden=0 ORDER BY d.day DESC LIMIT 10`)
    .bind(m.orgId, me.id).all<any>()).results;
  const mineToday = (await c.env.DB.prepare(`SELECT d.id, d.site_id AS siteId, d.state, d.raw, d.tags FROM dailies d WHERE d.org_id=? AND d.author_id=? AND d.day=? AND d.hidden=0`).bind(m.orgId, me.id, today).all<any>()).results;
  return c.json({ today, deadlines, decisions, sites, pending, returned, mineToday });
});

// ───────── 현장·양식 ─────────
app.get('/api/kinds', async (c) => {
  const m = mem(c);
  const rows = (await c.env.DB.prepare('SELECT * FROM kinds WHERE org_id=? ORDER BY name').bind(m.orgId).all<any>()).results;
  return c.json(rows.map((k) => ({ ...k, items: parseJson(k.items, []), checks: parseJson(k.checks, []) })));
});

function kindFields(b: Record<string, any>) {
  const items = (Array.isArray(b.items) ? b.items : []).map((x: unknown) => str(x, 30, '항목')).filter(Boolean);
  const checks = (Array.isArray(b.checks) ? b.checks : []).map((x: unknown) => str(x, 40, '확인 항목')).filter(Boolean);
  if (items.length < 1 || items.length > 15) throw bad('정리 항목은 1~15개로 정해 주세요.');
  if (new Set(items).size !== items.length) throw bad('정리 항목 이름이 겹칩니다.');
  if (checks.length > 10) throw bad('꼭 확인할 것은 10개까지입니다.');
  const name = str(b.name, 40, '양식 이름'); const guide = str(b.guide, 300, '정리 기준', false);
  if (findSensitive(name, guide, ...items, ...checks).length) throw new HttpError(422, '양식에 넣을 수 없는 정보가 있습니다.');
  return { name, items, checks, guide, mode: ['as', 'office'].includes(b.mode) ? b.mode : 'daily' };
}

app.post('/api/kinds', async (c) => {
  const m = mem(c, 'admin');
  const k = kindFields(await body(c));
  const id = newId('k_');
  await c.env.DB.prepare('INSERT INTO kinds (id,org_id,name,items,checks,guide,mode,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .bind(id, m.orgId, k.name, JSON.stringify(k.items), JSON.stringify(k.checks), k.guide, k.mode, nowIso()).run();
  await audit(c.env, m.orgId, c.get('me').id, 'kind.create', id, k.name);
  return c.json({ ok: true, id });
});

app.patch('/api/kinds/:id', async (c) => {
  const m = mem(c, 'admin');
  const k = kindFields(await body(c));
  const r = await c.env.DB.prepare('UPDATE kinds SET name=?, items=?, checks=?, guide=?, mode=? WHERE id=? AND org_id=?')
    .bind(k.name, JSON.stringify(k.items), JSON.stringify(k.checks), k.guide, k.mode, c.req.param('id'), m.orgId).run();
  if (!r.meta.changes) throw new HttpError(404, '양식을 찾을 수 없습니다.');
  await audit(c.env, m.orgId, c.get('me').id, 'kind.update', c.req.param('id'), k.name);
  return c.json({ ok: true });
});

app.get('/api/sites', async (c) => {
  const m = mem(c);
  const me = c.get('me');
  const admin = (await isOps(c, m));
  const rows = (await c.env.DB.prepare(`SELECT s.*, k.name AS kind_name, k.items, k.checks, k.mode AS kind_mode, k.guide,
      (SELECT COUNT(*) FROM site_members x WHERE x.site_id=s.id) AS assigned_count,
      (SELECT can_approve FROM site_members x WHERE x.site_id=s.id AND x.user_id=?) AS my_approve,
      (SELECT COUNT(*) FROM site_members x WHERE x.site_id=s.id AND x.user_id=?) AS mine
    FROM sites s JOIN kinds k ON k.id=s.kind_id WHERE s.org_id=? ORDER BY CASE s.state WHEN 'active' THEN 0 WHEN 'planned' THEN 1 ELSE 2 END, s.name`)
    .bind(me.id, me.id, m.orgId).all<any>()).results;
  const out = rows.map((s) => {
    const canSee = admin || s.mine > 0;
    return {
      id: s.id, name: s.name, biz: s.biz, state: s.state, kindId: s.kind_id, kindName: s.kind_name, quick: !!s.quick,
      items: parseJson(s.items, []), checks: parseJson(s.checks, []),
      canSee, canWrite: s.state !== 'closed' && (admin || (m.role === 'member' && s.mine > 0)), mode: s.kind_mode || 'daily', guide: s.guide || '',
      canApprove: admin || !!s.my_approve,
    };
  }).filter((s) => s.canSee);
  return c.json(out);
});

app.post('/api/sites', async (c) => {
  const m = mem(c, 'admin');
  const b = await body(c);
  const name = str(b.name, 60, '현장 이름');
  if (findSensitive(name, b.biz).length) throw new HttpError(422, '현장 이름·사업에 넣을 수 없는 정보가 있습니다.');
  const kind = await c.env.DB.prepare('SELECT id FROM kinds WHERE id=? AND org_id=?').bind(String(b.kindId || ''), m.orgId).first();
  if (!kind) throw bad('현장 유형을 골라 주세요.');
  const state = ['planned', 'active', 'closed'].includes(b.state) ? b.state : 'active';
  const id = newId('s_');
  await c.env.DB.prepare('INSERT INTO sites (id,org_id,name,kind_id,biz,state,created_at) VALUES (?,?,?,?,?,?,?)')
    .bind(id, m.orgId, name, b.kindId, str(b.biz, 40, '사업', false), state, nowIso()).run();
  await audit(c.env, m.orgId, c.get('me').id, 'site.create', id, name);
  return c.json({ ok: true, id });
});

app.patch('/api/sites/:id', async (c) => {
  const m = mem(c, 'admin');
  const b = await body(c);
  const site = await c.env.DB.prepare('SELECT * FROM sites WHERE id=? AND org_id=?').bind(c.req.param('id'), m.orgId).first<any>();
  if (!site) throw new HttpError(404, '현장을 찾을 수 없습니다.');
  const name = b.name !== undefined ? str(b.name, 60, '현장 이름') : site.name;
  const state = ['planned', 'active', 'closed'].includes(b.state) ? b.state : site.state;
  let kindId = site.kind_id;
  if (b.kindId && b.kindId !== site.kind_id) {
    if (!(await c.env.DB.prepare('SELECT 1 FROM kinds WHERE id=? AND org_id=?').bind(b.kindId, m.orgId).first())) throw bad('현장 유형을 찾을 수 없습니다.');
    kindId = b.kindId;
  }
  const biz = b.biz !== undefined ? str(b.biz, 40, '사업', false) : site.biz;
  if (findSensitive(name, biz).length) throw new HttpError(422, '현장 이름·사업에 넣을 수 없는 정보가 있습니다.');
  const quick = typeof b.quick === 'boolean' ? (b.quick ? 1 : 0) : site.quick || 0; // 행사 현장(1~3일): 소장 확정 = 최종
  await c.env.DB.prepare('UPDATE sites SET name=?, state=?, kind_id=?, biz=?, quick=? WHERE id=?').bind(name, state, kindId, biz, quick, site.id).run();
  await audit(c.env, m.orgId, c.get('me').id, 'site.update', site.id, `${name} ${state}`);
  return c.json({ ok: true });
});

app.get('/api/sites/:id/members', async (c) => {
  const m = mem(c, 'admin');
  const rows = (await c.env.DB.prepare(`SELECT x.user_id AS userId, x.can_approve AS canApprove, u.name, u.email FROM site_members x JOIN users u ON u.id=x.user_id JOIN sites s ON s.id=x.site_id WHERE x.site_id=? AND s.org_id=?`)
    .bind(c.req.param('id'), m.orgId).all<any>()).results;
  return c.json(rows.map((r) => ({ ...r, canApprove: !!r.canApprove })));
});

app.put('/api/sites/:id/members', async (c) => {
  const m = await opsOnly(c);
  const siteId = c.req.param('id');
  if (!(await c.env.DB.prepare('SELECT 1 FROM sites WHERE id=? AND org_id=?').bind(siteId, m.orgId).first())) throw new HttpError(404, '현장을 찾을 수 없습니다.');
  const b = await body(c);
  const list: { userId: string; canApprove: boolean }[] = Array.isArray(b.members) ? b.members : [];
  const valid = new Set((await c.env.DB.prepare(`SELECT user_id FROM members WHERE org_id=? AND status='active'`).bind(m.orgId).all<any>()).results.map((r) => r.user_id));
  for (const x of list) if (!valid.has(x.userId)) throw bad('회사 구성원이 아닌 사람이 있습니다.');
  // shown = 화면에 보였던 사람. 있으면 그 사람들만 바꾼다(상자를 연 뒤 링크로 들어온 직원·관리자 배정이 지워지지 않게)
  const shown: string[] | null = Array.isArray(b.shown) ? b.shown.filter((x: unknown) => typeof x === 'string').slice(0, 2000) : null;
  const keep = new Set(list.map((x) => x.userId));
  await c.env.DB.batch([
    ...(shown
      ? shown.filter((u) => !keep.has(u)).map((u) => c.env.DB.prepare('DELETE FROM site_members WHERE site_id=? AND user_id=?').bind(siteId, u))
      : [c.env.DB.prepare('DELETE FROM site_members WHERE site_id=?').bind(siteId)]),
    ...list.map((x) => c.env.DB.prepare('INSERT INTO site_members (site_id,user_id,can_approve) VALUES (?,?,?) ON CONFLICT(site_id,user_id) DO UPDATE SET can_approve=excluded.can_approve').bind(siteId, x.userId, x.canApprove ? 1 : 0)),
  ]);
  await audit(c.env, m.orgId, c.get('me').id, 'site.members', siteId, `${list.length}명`);
  return c.json({ ok: true });
});

// 한 사람만 배정·승인권 바꾸기(전체 목록을 다시 보내지 않아도 됨). remove=true 면 배정 해제.
app.patch('/api/sites/:id/members/:userId', async (c) => {
  const m = await opsOnly(c);
  const siteId = c.req.param('id'), uid = c.req.param('userId');
  if (!(await c.env.DB.prepare('SELECT 1 FROM sites WHERE id=? AND org_id=?').bind(siteId, m.orgId).first())) throw new HttpError(404, '현장을 찾을 수 없습니다.');
  if (!(await c.env.DB.prepare(`SELECT 1 FROM members WHERE org_id=? AND user_id=? AND status='active'`).bind(m.orgId, uid).first())) throw bad('회사 구성원이 아닙니다.');
  const b = await body(c);
  if (b.remove === true) await c.env.DB.prepare('DELETE FROM site_members WHERE site_id=? AND user_id=?').bind(siteId, uid).run();
  else await c.env.DB.prepare(`INSERT INTO site_members (site_id,user_id,can_approve) VALUES (?,?,?) ON CONFLICT(site_id,user_id) DO UPDATE SET can_approve=excluded.can_approve`).bind(siteId, uid, b.canApprove ? 1 : 0).run();
  await audit(c.env, m.orgId, c.get('me').id, 'site.members', siteId, `${uid} ${b.remove ? '해제' : b.canApprove ? '승인권' : '배정'}`);
  return c.json({ ok: true });
});

// ───────── 일보 ─────────
function dailyOut(d: any) {
  return { id: d.id, siteId: d.site_id, site: d.site_name, day: d.day, raw: d.raw, summary: parseJson(d.summary, {}), missing: d.missing ? d.missing.split('|') : [],
    author: d.author_name, authorId: d.author_id, state: d.state, reviewer: d.reviewer_name || '', reviewNote: d.review_note, reviewedAt: d.reviewed_at, createdAt: d.created_at, updatedAt: d.updated_at,
    tags: String(d.tags || '').split(',').filter(Boolean), hidden: !!d.hidden, people: d.people || 0 };
}
const DAILY_SELECT = `SELECT d.*, s.name AS site_name, a.name AS author_name, r.name AS reviewer_name FROM dailies d
  JOIN sites s ON s.id=d.site_id JOIN users a ON a.id=d.author_id LEFT JOIN users r ON r.id=d.reviewer_id`;

app.get('/api/dailies', async (c) => {
  const m = mem(c);
  const me = c.get('me');
  const admin = (await isOps(c, m));
  const q = c.req.query();
  const where = ['d.org_id=?'];
  const args: unknown[] = [m.orgId];
  if (q.site) { where.push('d.site_id=?'); args.push(q.site); }
  if (q.state && ['pending', 'approved', 'returned'].includes(q.state)) { where.push('d.state=?'); args.push(q.state); }
  if (q.from && isDay(q.from)) { where.push('d.day>=?'); args.push(q.from); }
  if (q.to && isDay(q.to)) { where.push('d.day<=?'); args.push(q.to); }
  if (q.mine === '1') { where.push('d.author_id=?'); args.push(me.id); }
  if (q.hidden !== '1' || !(await isOps(c, m))) where.push('d.hidden=0'); // 숨긴 일보는 관리자만(열람자 제외)
  if (!admin) { // 직원: 배정 현장 + 본인 일보
    where.push(`(d.author_id=? OR d.site_id IN (SELECT site_id FROM site_members WHERE user_id=? AND (can_approve=1 OR ?='viewer')))`);
    args.push(me.id, me.id, m.role);
  }
  const limit = Math.min(Math.max(parseInt(q.limit || '50', 10) || 50, 1), 200);
  const rows = (await c.env.DB.prepare(`${DAILY_SELECT} WHERE ${where.join(' AND ')} ORDER BY d.day DESC, d.created_at DESC LIMIT ${limit}`).bind(...args).all<any>()).results;
  return c.json(rows.map(dailyOut));
});

function dailyFields(b: Record<string, any>, items: string[]) {
  const raw = str(b.raw, 40000, '일보 내용');
  const summary: Record<string, string> = {};
  const src = b.summary && typeof b.summary === 'object' ? b.summary : {};
  for (const it of items) if (typeof src[it] === 'string' && src[it].trim()) summary[it] = src[it].trim().slice(0, 1000);
  const missing = (Array.isArray(b.missing) ? b.missing : []).filter((x: unknown) => typeof x === 'string').slice(0, 10) as string[];
  const hit = findSensitive(raw, ...Object.values(summary), ...missing);
  if (hit.length) throw new HttpError(422, `넣을 수 없는 정보가 있어 저장하지 않았습니다: ${hit.join(', ')}`, { sensitive: hit });
  return { raw, summary, missing };
}

app.post('/api/dailies/tidy', async (c) => {
  const m = mem(c, 'member');
  const b = await body(c);
  const acc = await siteAccess(c, String(b.siteId || ''));
  if (!acc.canWrite) throw new HttpError(403, '이 현장에 일보를 쓸 권한이 없습니다.');
  const raw = str(b.raw, 4000, '일보 내용');
  const hit = findSensitive(raw);
  if (hit.length) throw new HttpError(422, `넣을 수 없는 정보가 있습니다: ${hit.join(', ')}`, { sensitive: hit });
  if (!c.env.ANTHROPIC_API_KEY) throw new HttpError(503, '자동 정리가 켜져 있지 않습니다. 그대로 저장해 주세요.');
  const day = kstDay();
  const org = await c.env.DB.prepare('SELECT ai_daily_limit FROM orgs WHERE id=?').bind(m.orgId).first<any>();
  const used = await c.env.DB.prepare('SELECT count FROM ai_usage WHERE org_id=? AND day=?').bind(m.orgId, day).first<any>();
  if ((used?.count ?? 0) >= (org?.ai_daily_limit ?? 200)) throw new HttpError(429, '오늘 자동 정리 한도를 다 썼습니다. 그대로 저장해 주세요.');
  await c.env.DB.prepare('INSERT INTO ai_usage (org_id,day,count) VALUES (?,?,1) ON CONFLICT(org_id,day) DO UPDATE SET count=count+1').bind(m.orgId, day).run();
  const kind = await c.env.DB.prepare('SELECT * FROM kinds WHERE id=?').bind(acc.site.kind_id).first<any>();
  const items = parseJson<string[]>(kind?.items, []);
  const result = await tidyDaily(c.env, {
    siteName: acc.site.name, kindName: kind?.name || '', guide: kind?.guide || '', items,
    checks: parseJson<string[]>(kind?.checks, []), day: isDay(b.day) ? b.day : day, raw,
  });
  if (!result) throw new HttpError(502, '자동 정리에 실패했습니다. 그대로 저장해도 됩니다.');
  const leak = findSensitive(...Object.values(result.summary));
  if (leak.length) for (const k of Object.keys(result.summary)) if (findSensitive(result.summary[k]).length) result.summary[k] = '[가림]';
  return c.json(result);
});

/** 일보 날짜: 오늘부터 30일 전까지만(미래 금지) */
function checkDay(day: string) {
  if (!isDay(day)) throw bad('날짜를 확인해 주세요.');
  const today = kstDay();
  if (day > today) throw bad('앞날짜로는 쓸 수 없습니다.');
  if (day < addDays(today, -30)) throw bad('30일보다 지난 날짜는 관리자에게 요청해 주세요.');
}
function tagList(explicit: unknown, ...texts: string[]) {
  const t = new Set(autoTags(texts.join('\n')));
  if (Array.isArray(explicit)) for (const x of explicit) if (x === '안전' || x === '요청' || x === '날씨' || x === '지연') t.add(x);
  return [...t];
}
async function seenClient(c: C, orgId: string, clientId: unknown): Promise<string | null> {
  if (typeof clientId !== 'string' || !/^[\w-]{8,64}$/.test(clientId)) return null;
  // 같은 글을 동시에 여러 번 보내도 한 번만: 먼저 자리를 잡고(target=''), 잡지 못하면 앞 요청 결과를 돌려준다
  const ins = await c.env.DB.prepare(`INSERT OR IGNORE INTO client_ids (org_id,client_id,target) VALUES (?,?,'')`).bind(orgId, clientId).run();
  if (ins.meta.changes) { (c as any).set('clientClaim', [orgId, clientId]); return null; }
  for (let i = 0; i < 20; i++) {
    const r = await c.env.DB.prepare('SELECT target FROM client_ids WHERE org_id=? AND client_id=?').bind(orgId, clientId).first<any>();
    if (!r) return seenClient(c, orgId, clientId); // 앞 요청이 실패해 자리를 놓음 → 이번 요청이 저장
    if (r.target) return r.target;
    await new Promise((res) => setTimeout(res, 150));
  }
  throw new HttpError(503, '같은 글을 저장하는 중입니다. 잠시 뒤 다시 보내 주세요.');
}
async function rememberClient(c: C, orgId: string, clientId: unknown, target: string) {
  if (typeof clientId !== 'string' || !/^[\w-]{8,64}$/.test(clientId)) return;
  await c.env.DB.prepare(`INSERT INTO client_ids (org_id,client_id,target) VALUES (?,?,?) ON CONFLICT DO UPDATE SET target=excluded.target`).bind(orgId, clientId, target).run();
  (c as any).set('clientClaim', null);
}
/** 오늘(그날) 내 일보를 찾거나 만든다. 한 사람·한 현장·하루 = 일보 1건, 더 말하면 덧붙인다. */
async function dayDaily(c: C, orgId: string, siteId: string, day: string, authorId: string) {
  return c.env.DB.prepare(`SELECT * FROM dailies WHERE org_id=? AND site_id=? AND day=? AND author_id=? AND hidden=0 ORDER BY created_at DESC LIMIT 1`)
    .bind(orgId, siteId, day, authorId).first<any>();
}
async function saveDaily(c: C, siteId: string, day: string, text: string, tagsIn: unknown, summary: Record<string, string> = {}, missing: string[] = []) {
  const m = mem(c, 'member');
  const me = c.get('me');
  const acc = await siteAccess(c, siteId);
  if (!acc.canWrite) throw new HttpError(403, '이 현장에 일보를 쓸 권한이 없습니다.');
  checkDay(day);
  const hit = findSensitive(text, ...Object.values(summary), ...missing);
  if (hit.length) throw new HttpError(422, `넣을 수 없는 정보가 있어 저장하지 않았습니다: ${hit.join(', ')}`, { sensitive: hit });
  const t = nowIso();
  const cur = await dayDaily(c, m.orgId, siteId, day, me.id);
  if (cur) {
    // 승인된 날에 덧붙이면 같은 일보에 이어 쓰고 다시 확인 대기로(하루 한 장 유지). 지난 날짜에 덧붙인 줄은 날짜·시각을 남긴다.
    if (cur.state === 'approved') await c.env.DB.prepare('INSERT INTO daily_revisions (id,daily_id,raw,state,reviewed_at,saved_by,saved_at) VALUES (?,?,?,?,?,?,?)').bind(newId('r_'), cur.id, cur.raw, cur.state, cur.reviewed_at, me.id, t).run();
    const line = (day === kstDay() ? `[${kstTime()}] ` : `[${kstDay().slice(5)} ${kstTime()} 추가] `) + text;
    // 긴 날(말로 여러 번)도 4만 자까지. 사고·안전 줄은 넘어도 받는다(사고가 길이 때문에 버려지지 않게)
    if (String(cur.raw || '').length + line.length + 1 > 40000 && !autoTags(text).includes('안전') && !(Array.isArray(tagsIn) && tagsIn.includes('안전'))) throw bad('오늘 일보가 너무 깁니다. 내일 날짜로 이어 쓰거나 관리자에게 알려 주세요.');
    // 덧붙이기는 DB 안에서 한 번에(두 휴대폰·보관함 동시 전송에도 줄이 사라지지 않게)
    await c.env.DB.prepare(`UPDATE dailies SET raw=CASE WHEN raw IS NULL OR raw='' THEN ? ELSE raw || char(10) || ? END, state='pending', updated_at=? WHERE id=?`).bind(line, line, t, cur.id).run();
    // 표시는 저장된 전체 글로 다시 계산하고, 그 사이 글이 바뀌었으면 다시(낙관적 갱신)
    let tags: string[] = [];
    for (let i = 0; i < 8; i++) {
      const d = await c.env.DB.prepare('SELECT raw, tags FROM dailies WHERE id=?').bind(cur.id).first<any>();
      tags = tagList([...String(d?.tags || '').split(',').filter(Boolean), ...(Array.isArray(tagsIn) ? tagsIn : [])], String(d?.raw || ''));
      const u = await c.env.DB.prepare('UPDATE dailies SET tags=? WHERE id=? AND raw=?').bind(tags.join(','), cur.id, String(d?.raw || '')).run();
      if (u.meta.changes) break;
    }
    await audit(c.env, m.orgId, me.id, 'daily.append', cur.id, `${acc.site.name} ${day}`);
    return { id: cur.id, appended: true, tags, site: acc.site };
  }
  const id = newId('d_');
  const tags = tagList(tagsIn, text);
  const raw = (day === kstDay() ? `[${kstTime()}] ` : '') + text;
  // 같은 사람·현장·날짜 첫 글이 동시에 와도 한 장만(이미 생겼으면 그 일보에 덧붙임)
  const ins = await c.env.DB.prepare(`INSERT INTO dailies (id,org_id,site_id,day,raw,summary,missing,author_id,state,tags,created_at,updated_at) SELECT ?,?,?,?,?,?,?,?, 'pending', ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM dailies WHERE org_id=? AND site_id=? AND day=? AND author_id=? AND hidden=0)`)
    .bind(id, m.orgId, acc.site.id, day, raw, JSON.stringify(summary), missing.join('|'), me.id, tags.join(','), t, t, m.orgId, acc.site.id, day, me.id).run();
  if (!ins.meta.changes) return saveDaily(c, siteId, day, text, tagsIn, summary, missing);
  await audit(c.env, m.orgId, me.id, 'daily.create', id, `${acc.site.name} ${day}`);
  return { id, appended: false, tags, site: acc.site };
}

// 낱말 규칙이 안전을 못 잡은 글은 AI로 한 번 더(키가 있을 때만, 뒤에서). 안전이면 표시 붙이고 긴급 알림.
async function aiSafety(c: C, orgId: string, dailyId: string, siteName: string, text: string) {
  if (!c.env.ANTHROPIC_API_KEY || autoTags(text).includes('안전')) return;
  const r = await classifySafety(c.env, text);
  if (!r?.safety) return;
  const d = await c.env.DB.prepare('SELECT tags FROM dailies WHERE id=?').bind(dailyId).first<any>();
  const tags = new Set(String(d?.tags || '').split(',').filter(Boolean)); tags.add('안전');
  await c.env.DB.prepare('UPDATE dailies SET tags=? WHERE id=?').bind([...tags].join(','), dailyId).run();
  await audit(c.env, orgId, null, 'daily.ai_safety', dailyId, r.reason);
  await notify(c.env, orgId, ['owner', 'ops'], { title: `[안전] ${siteName}`, body: text.slice(0, 120), url: `/#d-${dailyId}`, tag: 'safety-' + dailyId, urgent: true }, 'safety', `safety-ai:${dailyId}:${text.length}`);
}

app.post('/api/dailies', async (c) => {
  const m = mem(c, 'member');
  const b = await body(c);
  const prev = await seenClient(c, m.orgId, b.clientId);
  if (prev) return c.json({ ok: true, id: prev, duplicate: true });
  const text = str(b.raw, 4000, '일보 내용');
  const day = typeof b.day === 'string' && b.day ? b.day : kstDay();
  const kind = await c.env.DB.prepare('SELECT k.items FROM sites s JOIN kinds k ON k.id=s.kind_id WHERE s.id=? AND s.org_id=?').bind(String(b.siteId || ''), m.orgId).first<any>();
  const items = parseJson<string[]>(kind?.items, []);
  const summary: Record<string, string> = {};
  if (b.summary && typeof b.summary === 'object') for (const it of items) if (typeof b.summary[it] === 'string' && b.summary[it].trim()) summary[it] = b.summary[it].trim().slice(0, 1000);
  const missing = (Array.isArray(b.missing) ? b.missing : []).filter((x: unknown) => typeof x === 'string').slice(0, 10) as string[];
  const r = await saveDaily(c, String(b.siteId || ''), day, text, b.tags, summary, missing);
  // 반 인원(반장이 오늘 나온 사람 수). 0~500, 마지막에 적은 숫자로
  const people = Number(b.people);
  if (Number.isInteger(people) && people > 0 && people <= 500) await c.env.DB.prepare('UPDATE dailies SET people=? WHERE id=?').bind(people, r.id).run();
  await rememberClient(c, m.orgId, b.clientId, r.id);
  await soloReport(c, m.orgId, r.site.id, day, c.get('me').id);
  if (autoTags(text).includes('안전') || (Array.isArray(b.tags) && b.tags.includes('안전'))) { await later(c, notify(c.env, m.orgId, ['owner', 'ops', `boss:${r.site.id}`], { title: `[안전] ${r.site.name}`, body: text.slice(0, 120), url: `/#d-${r.id}`, tag: 'safety-' + r.id, urgent: true }, 'safety', `safety:${r.id}:${text.length}`)); await safetyToReport(c, m.orgId, r.site.id, day, text); }
  else await later(c, aiSafety(c, m.orgId, r.id, r.site.name, text));
  return c.json({ ok: true, id: r.id, appended: r.appended, tags: r.tags });
});

app.get('/api/dailies/:id', async (c) => {
  const m = mem(c);
  let d = await c.env.DB.prepare(`${DAILY_SELECT} WHERE d.id=? AND d.org_id=?`).bind(c.req.param('id'), m.orgId).first<any>();
  if (!d) {
    // 대표 한 장·알림에서 다른 회사 사고를 누름 → 그 회사 관리자 이상이고 이 휴대폰 범위 안이면 그 회사로 옮겨 보여 준다
    const o = await c.env.DB.prepare(`SELECT d.org_id FROM dailies d JOIN members mm ON mm.org_id=d.org_id AND mm.user_id=? AND mm.status='active' AND mm.role IN ('owner','admin') WHERE d.id=?`).bind(c.get('me').id, c.req.param('id')).first<any>();
    // 세션의 회사는 바꾸지 않는다(다른 탭에서 쓰던 글이 엉뚱한 회사로 가지 않게) → 읽기 전용으로 보여 주고, 처리는 [그 회사로 바꾸기] 뒤에
    if (o && inScope(c, o.org_id)) {
      const fd = await c.env.DB.prepare(`${DAILY_SELECT} WHERE d.id=? AND d.org_id=?`).bind(c.req.param('id'), o.org_id).first<any>();
      const on = await c.env.DB.prepare('SELECT name FROM orgs WHERE id=?').bind(o.org_id).first<any>();
      if (fd) return c.json({ ...dailyOut(fd), foreign: { orgId: o.org_id, org: on?.name || '' }, canApprove: false, canEdit: false, revisions: [] });
    }
  }
  if (!d || (d.hidden && !(await isOps(c, m)))) throw new HttpError(404, '일보를 찾을 수 없습니다.');
  const acc = await siteAccess(c, d.site_id);
  if (!acc.canSee && d.author_id !== c.get('me').id) throw new HttpError(403, '볼 권한이 없습니다.');
  // 고치기 전 원문(이력)은 관리자 이상에게 보인다(사고 원문을 '특이사항 없음'으로 바꿔도 남음)
  const revisions = (await isOps(c, m)) ? (await c.env.DB.prepare('SELECT raw, state, saved_at AS savedAt FROM daily_revisions WHERE daily_id=? ORDER BY saved_at DESC LIMIT 20').bind(d.id).all<any>()).results : [];
  const feedback = (await c.env.DB.prepare('SELECT f.text, f.created_at AS at, u.name AS by FROM feedback f LEFT JOIN users u ON u.id=f.author_id WHERE f.daily_id=? AND f.org_id=? ORDER BY f.created_at').bind(d.id, d.org_id).all<any>()).results;
  return c.json({ ...dailyOut(d), canApprove: acc.canApprove, canEdit: d.author_id === c.get('me').id && d.state !== 'approved', canFeedback: (await isOps(c, m)), revisions, feedback });
});

// 책임자 피드백(보고 화면): 그 회사 소유자·관리자이고 이 휴대폰 범위 안이면 다른 회사 일보에도 남길 수 있다. 쓴 사람에게 알림.
app.post('/api/dailies/:id/feedback', async (c) => {
  const me = c.get('me');
  const b = await body(c);
  const text = str(b.text, 300, '피드백').trim();
  if (!text) throw bad('피드백을 적어 주세요.');
  if (findSensitive(text).length) throw new HttpError(422, '넣을 수 없는 정보가 있습니다.');
  const d = await c.env.DB.prepare(`SELECT d.id, d.org_id, d.author_id, s.name AS site FROM dailies d JOIN sites s ON s.id=d.site_id JOIN members mm ON mm.org_id=d.org_id AND mm.user_id=? AND mm.status='active' AND mm.role IN ('owner','admin') WHERE d.id=?`).bind(me.id, c.req.param('id')).first<any>();
  if (!d || !inScope(c, d.org_id)) throw new HttpError(404, '일보를 찾을 수 없습니다.');
  await c.env.DB.prepare('INSERT INTO feedback (id,org_id,daily_id,author_id,text,created_at) VALUES (?,?,?,?,?,?)').bind(newId('f_'), d.org_id, d.id, me.id, text, nowIso()).run();
  await audit(c.env, d.org_id, me.id, 'daily.feedback', d.id);
  // 피드백은 작성자에게 '내려가는 지시'로: 현장 화면 맨 위에 뜨고 [확인]을 눌러야 사라짐
  if (d.author_id !== me.id) await later(c, createOrder(c.env, { orgId: d.org_id, fromId: me.id, fromName: me.name, text: `${d.site}: ${text}`, toUser: d.author_id, src: 'feedback', refId: d.id, title: `[피드백] ${d.site}` }));
  return c.json({ ok: true });
});

// ───────── 내려가는 지시: 대표·책임자·운영 → 현장. 기한이 있고 받은 사람은 [했음·진행 중·못 함] 한 번 ─────────
app.post('/api/orders', async (c) => {
  const m = mem(c, 'member');
  const me = c.get('me');
  const b = await body(c);
  // 세정 19차: 위험을 처음 본 소장(대행·1인 포함)은 자기 현장에 긴급 작업중지를 바로 내릴 수 있다. 보통 지시는 관리자 이상.
  if (ROLE_RANK[m.role] < ROLE_RANK.admin) {
    const own = b.siteId && (await c.env.DB.prepare('SELECT can_approve FROM site_members WHERE site_id=? AND user_id=?').bind(String(b.siteId), me.id).first<any>())?.can_approve; // 승인권 값까지 확인(세정 19차 2회: 반장도 통과하던 버그)
    if (b.urgent !== true || !own) throw new HttpError(403, '현장 책임자는 자기 현장 긴급 지시만 올릴 수 있습니다.');
  }
  const text = str(b.text, 300, '지시').trim();
  if (!text) throw bad('지시를 적어 주세요.');
  const saidBy = str(b.saidBy, 40, '지시한 사람', false); // 말로 한 지시를 운영이 대신 올릴 때
  if (findSensitive(text + ' ' + saidBy).length) throw new HttpError(422, '넣을 수 없는 정보가 있습니다.');
  const due = b.due ? String(b.due) : kstDay();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || due < kstDay() || due > addDays(kstDay(), 60)) throw bad('기한은 오늘부터 60일 안으로 골라 주세요.');
  let siteId: string | null = null;
  if (b.siteId) {
    const s = await c.env.DB.prepare(`SELECT id FROM sites WHERE id=? AND org_id=? AND state='active'`).bind(String(b.siteId), m.orgId).first<any>();
    if (!s) throw bad('현장을 찾을 수 없습니다.');
    siteId = s.id;
  }
  // 안전·작업중지는 계통을 기다리지 않고 현장 전원(소장 포함)에게 바로, 소리 나는 알림으로
  const urgent = b.urgent === true;
  const r = await createOrder(c.env, { orgId: m.orgId, fromId: me.id, fromName: me.name, text: urgent ? `[긴급] ${text}` : text, due, saidBy, siteId, src: 'order', toRole: urgent ? 'all' : 'member', urgent, title: urgent ? `[긴급 지시] ${saidBy || me.name}` : undefined });
  await audit(c.env, m.orgId, me.id, 'order.create', r.id, text.slice(0, 80));
  // 현장(소장·1인)이 직접 낸 긴급 중지는 대표·운영도 바로 안다
  if (urgent && ROLE_RANK[m.role] < ROLE_RANK.admin) await later(c, notify(c.env, m.orgId, ['owner', 'ops'], { title: `[현장 긴급 중지] ${me.name}`, body: text.slice(0, 120), url: '/#home', tag: 'ordu-' + r.id, urgent: true }, 'safety', `ordu:${r.id}`));
  return c.json({ ok: true, ...r });
});

// 내가 받은 지시(이 회사, 14일): 아직 안 끝낸 것(안 봄·확인·진행 중) 먼저
app.get('/api/orders/inbox', async (c) => {
  const m = mem(c, 'viewer');
  const me = c.get('me');
  const since = new Date(Date.now() - 14 * 864e5).toISOString();
  const rows = (await c.env.DB.prepare(`SELECT o.*, u.name AS from_name, s.name AS site FROM orders o LEFT JOIN users u ON u.id=o.from_id LEFT JOIN sites s ON s.id=o.site_id
      WHERE o.org_id=? AND o.created_at>=? AND o.from_id<>? ORDER BY o.created_at DESC LIMIT 100`).bind(m.orgId, since, me.id).all<any>()).results;
  const out: any[] = [];
  for (const o of rows) {
    if (!(await orderRecipients(c.env, o)).includes(me.id)) continue;
    const st = (await orderStates(c.env, o.id)).get(me.id);
    out.push({ id: o.id, text: o.text, src: o.src, label: SRC_LABEL[o.src] || '지시', from: o.said_by || o.from_name || '', site: o.site || '', due: o.due, at: o.created_at, status: st?.status || 'none', ref: o.ref_id });
  }
  const open = out.filter((x) => ['none', 'seen', 'doing'].includes(x.status));
  return c.json({ open, recent: out.filter((x) => !open.includes(x)).slice(0, 5) });
});

// 답하기: 확인·진행 중·했음·못 함(이유 꼭). 기록은 쌓기만(지우지 않음). '못 함'은 운영과 보낸 사람에게 바로.
app.post('/api/orders/:id/ack', async (c) => {
  const m = mem(c, 'viewer');
  const me = c.get('me');
  const b = await body(c);
  const status = String(b.status || 'seen');
  if (!['seen', 'doing', 'done', 'cannot'].includes(status)) throw bad('답을 골라 주세요.');
  const reason = str(b.reason, 200, '이유', false);
  if (status === 'cannot' && !reason) throw bad('못 하는 이유를 적어 주세요.');
  if (findSensitive(reason).length) throw new HttpError(422, '넣을 수 없는 정보가 있습니다.');
  const o = await c.env.DB.prepare('SELECT o.*, s.name AS site FROM orders o LEFT JOIN sites s ON s.id=o.site_id WHERE o.id=? AND o.org_id=?').bind(c.req.param('id'), m.orgId).first<any>();
  if (!o || !(await orderRecipients(c.env, o)).includes(me.id)) throw new HttpError(404, '지시를 찾을 수 없습니다.');
  const cur = (await orderStates(c.env, o.id)).get(me.id);
  if (cur?.status === 'done' && status !== 'done') throw bad('이미 했음으로 끝낸 지시입니다.');
  await c.env.DB.prepare('INSERT INTO order_events (order_id,user_id,status,reason,at) VALUES (?,?,?,?,?)').bind(o.id, me.id, status, reason, nowIso()).run();
  if (status === 'cannot') {
    const msg = { title: `[못 함] ${me.name}${o.site ? ' · ' + o.site : ''}`, body: `${String(o.text).slice(0, 60)} → ${reason.slice(0, 80)}`, url: '/#orders', tag: 'ordc-' + o.id, urgent: true };
    // 못 함은 운영·그 현장 소장에게, 긴급(작업중지) 지시면 대표에게도
    await later(c, notify(c.env, o.org_id, ['ops', ...(o.site_id ? [`boss:${o.site_id}` as const] : []), ...(String(o.text).startsWith('[긴급]') ? ['owner' as const] : [])], msg, 'remind', `ordc:${o.id}:${me.id}`));
    await later(c, notify(c.env, o.org_id, [], msg, 'remind', `ordc:${o.id}:${me.id}`, o.from_id));
  }
  return c.json({ ok: true, status });
});

// 보낸 지시(운영·책임자·대표): 했음·진행·못 함·안 봄 숫자, 전화 대상, 못 함 이유. 전원 했음이면 끝남.
app.get('/api/orders/sent', async (c) => {
  const m = mem(c, 'admin');
  const since = new Date(Date.now() - 14 * 864e5).toISOString();
  const rows = (await c.env.DB.prepare(`SELECT o.*, u.name AS from_name, s.name AS site FROM orders o LEFT JOIN users u ON u.id=o.from_id LEFT JOIN sites s ON s.id=o.site_id WHERE o.org_id=? AND o.created_at>=? ORDER BY o.created_at DESC LIMIT 40`).bind(m.orgId, since).all<any>()).results;
  const names = async (ids: string[]) => ids.length ? new Map((await c.env.DB.prepare(`SELECT id, name FROM users WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<any>()).results.map((r: any) => [r.id, r.name])) : new Map();
  const out = [];
  for (const o of rows) {
    const s = await orderSummary(c.env, o);
    const nm = await names([...new Set([...s.call.slice(0, 10), ...s.cannot.slice(0, 10).map((x) => x.user), ...(o.to_user ? [o.to_user] : [])])]);
    out.push({ id: o.id, text: o.text, label: SRC_LABEL[o.src] || '지시', from: o.said_by ? `${o.said_by}(대신 ${o.from_name || ''})` : o.from_name || '', to: o.to_user ? nm.get(o.to_user) || '' : o.site || (o.to_role === 'admin' ? '운영' : '회사 전체'),
      due: o.due, at: o.created_at, total: s.total, done: s.done, doing: s.doing, cannot: s.cannot.length, none: s.none, overdue: s.overdue, closed: s.closed,
      call: s.call.slice(0, 10).map((u) => nm.get(u) || ''), reasons: s.cannot.slice(0, 10).map((x) => ({ who: nm.get(x.user) || '', reason: x.reason })) });
  }
  // 끝난 지시는 아래로
  out.sort((a: any, b: any) => (a.closed ? 1 : 0) - (b.closed ? 1 : 0));
  return c.json(out);
});

// 소장: 받은 지시를 반장에게 전달(한 번). 원래 지시는 '진행 중'으로, 반장 답은 소장 화면에서 봄
app.post('/api/orders/:id/forward', async (c) => {
  const m = mem(c, 'member');
  const me = c.get('me');
  const o = await c.env.DB.prepare('SELECT * FROM orders WHERE id=? AND org_id=?').bind(c.req.param('id'), m.orgId).first<any>();
  if (!o || (!(await orderRecipients(c.env, o)).includes(me.id) && !(await isOps(c, m)))) throw new HttpError(404, '지시를 찾을 수 없습니다.');
  const b = await body(c);
  const siteId = String(b.siteId || o.site_id || '');
  const boss = await c.env.DB.prepare('SELECT 1 FROM site_members WHERE site_id=? AND user_id=? AND can_approve=1').bind(siteId, me.id).first();
  // 소장 부재 때는 운영이 대신 반장에게 내린다(대표 Stop 결정·회장 전화 지시가 현장에서 멈추지 않게)
  if (!boss && !(await isOps(c, m))) throw new HttpError(403, '이 현장 책임자만 반장에게 전달할 수 있습니다.');
  if (!(await c.env.DB.prepare(`SELECT 1 FROM sites WHERE id=? AND org_id=? AND state='active'`).bind(siteId, m.orgId).first())) throw bad('현장을 골라 주세요.');
  const dup = await c.env.DB.prepare('SELECT id FROM orders WHERE parent_id=? AND site_id=?').bind(o.id, siteId).first<any>();
  if (dup) return c.json({ ok: true, id: dup.id, duplicate: true });
  const r = await createOrder(c.env, { orgId: m.orgId, fromId: me.id, fromName: me.name, text: o.text, due: o.due < kstDay() ? kstDay() : o.due, saidBy: o.said_by || '', siteId, toRole: 'crew' as any, src: o.src, refId: o.ref_id, title: `[지시] 소장 ${me.name}` });
  await c.env.DB.prepare('UPDATE orders SET parent_id=? WHERE id=?').bind(o.id, r.id).run();
  await c.env.DB.prepare('INSERT INTO order_events (order_id,user_id,status,reason,at) VALUES (?,?,?,?,?)').bind(o.id, me.id, 'doing', '반장에게 전달', nowIso()).run();
  return c.json({ ok: true, ...r });
});

// ───────── 운영 허가 대장: 본사 운영(관리자·소유자)과 현장 소장(승인권)을 한 장에. 누가·언제·누가 줬는지, 매주 확인 ─────────
app.get('/api/grants', async (c) => {
  const m = mem(c, 'admin');
  const ops = (await c.env.DB.prepare(`SELECT u.id, u.name, mm.role, mm.ops,
      (SELECT a.at FROM audit a WHERE a.org_id=mm.org_id AND a.target=u.id AND a.action IN ('member.ops','member.role','member.join','auth.link') ORDER BY a.id DESC LIMIT 1) AS at,
      (SELECT g.name FROM audit a JOIN users g ON g.id=a.user_id WHERE a.org_id=mm.org_id AND a.target=u.id AND a.action IN ('member.ops','member.role') ORDER BY a.id DESC LIMIT 1) AS byName
    FROM members mm JOIN users u ON u.id=mm.user_id WHERE mm.org_id=? AND mm.status='active' AND mm.role IN ('owner','admin') ORDER BY mm.role DESC, u.name`).bind(m.orgId).all<any>()).results;
  const bosses = (await c.env.DB.prepare(`SELECT u.id, u.name, s.name AS site FROM site_members sm JOIN sites s ON s.id=sm.site_id AND s.org_id=? AND s.state='active' JOIN users u ON u.id=sm.user_id JOIN members mm ON mm.org_id=s.org_id AND mm.user_id=u.id AND mm.status='active' AND mm.role IN ('member','viewer') WHERE sm.can_approve=1 ORDER BY s.name, u.name`).bind(m.orgId).all<any>()).results;
  const checked = await c.env.DB.prepare(`SELECT a.at, u.name FROM audit a LEFT JOIN users u ON u.id=a.user_id WHERE a.org_id=? AND a.action='grants.checked' ORDER BY a.id DESC LIMIT 1`).bind(m.orgId).first<any>();
  // 그 밖의 사람(직원·열람자) 수와 최근 회수 기록도 한 장에(세정 19차: 대장에 빠진 사람이 없게)
  const others = (await c.env.DB.prepare(`SELECT role, COUNT(*) AS n FROM members WHERE org_id=? AND status='active' AND role IN ('member','viewer') GROUP BY role`).bind(m.orgId).all<any>()).results;
  const revoked = (await c.env.DB.prepare(`SELECT a.at, u.name AS who, g.name AS by, a.detail FROM audit a LEFT JOIN users u ON u.id=a.target LEFT JOIN users g ON g.id=a.user_id WHERE a.org_id=? AND a.action IN ('member.ops','member.remove','member.role') ORDER BY a.id DESC LIMIT 10`).bind(m.orgId).all<any>()).results;
  return c.json({ ops: ops.map((x: any) => ({ ...x, ops: x.role === 'owner' || !!x.ops })), bosses, others, revoked, checked: checked ? { at: checked.at, by: checked.name || '' } : null });
});
// 운영 허가: 소유자만 관리자 한 사람씩 켜고 끈다(누가·언제 준 것은 audit)
app.post('/api/members/:userId/ops', async (c) => {
  const m = mem(c, 'owner');
  const uid = c.req.param('userId');
  const b = await body(c);
  const r = await c.env.DB.prepare(`UPDATE members SET ops=? WHERE org_id=? AND user_id=? AND status='active' AND role='admin'`).bind(b.on === true ? 1 : 0, m.orgId, uid).run();
  if (!r.meta.changes) throw bad('관리자에게만 운영 허가를 줄 수 있습니다.');
  await audit(c.env, m.orgId, c.get('me').id, 'member.ops', uid, b.on === true ? '운영 허가' : '운영 회수');
  return c.json({ ok: true });
});
app.post('/api/grants/checked', async (c) => {
  const m = mem(c, 'admin');
  await audit(c.env, m.orgId, c.get('me').id, 'grants.checked', '', '');
  return c.json({ ok: true });
});

// ───────── 작업자 명부: 신규자 안전교육 자리에서 등록 → 소장 승인 = 출입 허용. 얼굴 정보는 앱에 두지 않음 ─────────
const workerOut = (w: any, today: string) => ({ id: w.id, name: w.name, company: w.company, crew: w.crew, trade: w.trade, certNo: w.cert_no, basicEduDate: w.basic_edu_date || '',
  siteEdu: !!w.site_edu_at, licenseExpiry: w.license_expiry || '', consent: !!w.consent_at, faceConsent: !!w.face_consent, cardNo: w.card_no || '', state: w.state, blockReason: w.block_reason,
  allowed: w.state === 'active' && (!w.license_expiry || w.license_expiry >= today), expiresSoon: !!w.license_expiry && w.license_expiry >= today && w.license_expiry <= addDays(today, 14) });
function workerFields(b: any) {
  const name = str(b.name, 30, '이름');
  if (findSensitive(name).length || /\d/.test(name)) throw new HttpError(422, '이름만 적어 주세요.');
  const company = str(b.company, 40, '협력사', false), crew = str(b.crew, 20, '반', false), trade = str(b.trade, 20, '직종', false);
  for (const t of [company, crew, trade]) if (findSensitive(t).length) throw new HttpError(422, '넣을 수 없는 정보가 있습니다.');
  const certNo = str(b.certNo, 30, '이수증 번호', false).replace(/\s/g, '');
  if (certNo && (!/^[A-Za-z0-9-]{4,30}$/.test(certNo) || /^\d{6}-?[1-8]\d{6}$/.test(certNo))) throw bad('이수증 번호를 확인해 주세요. (주민번호는 넣지 않습니다)');
  const day = (v: unknown, f: string) => { const x = String(v || ''); if (x && !isDay(x)) throw bad(`${f} 날짜를 확인해 주세요.`); return x || null; };
  return { name, company, crew, trade, certNo, basicEduDate: day(b.basicEduDate, '기초교육'), licenseExpiry: day(b.licenseExpiry, '자격 만료') };
}
app.get('/api/site/:id/workers', async (c) => {
  const { m, site } = await bossOf(c, c.req.param('id'));
  const rows = (await c.env.DB.prepare(`SELECT * FROM workers WHERE org_id=? AND site_id=? AND state<>'left' ORDER BY state='active', crew, name`).bind(m.orgId, site.id).all<any>()).results;
  const today = kstDay();
  const list = rows.map((w: any) => workerOut(w, today));
  return c.json({ workers: list, allowed: list.filter((w) => w.allowed).length, pending: list.filter((w) => w.state === 'pending').length, blocked: list.filter((w) => !w.allowed && w.state !== 'pending').length });
});
// 교육장 등록: 동의(필수)·얼굴 동의(선택, 거부면 QR 카드)·이수증 번호(필수)·신규자 교육 이수(필수)
app.post('/api/site/:id/workers', async (c) => {
  const { m, site } = await bossOf(c, c.req.param('id'));
  const b = await body(c);
  const f = workerFields(b);
  if (b.consent !== true) throw bad('개인정보 동의서를 먼저 받아 주세요.');
  if (!f.certNo) throw bad('기초안전보건교육 이수증 번호가 없으면 등록할 수 없습니다.');
  if (b.siteEdu !== true) throw bad('현장 신규자 교육을 마친 뒤 등록합니다.');
  const dup = await c.env.DB.prepare(`SELECT id FROM workers WHERE org_id=? AND site_id=? AND cert_no=? AND state<>'left'`).bind(m.orgId, site.id, f.certNo).first<any>();
  if (dup) throw new HttpError(409, '이미 이 현장 명부에 있는 이수증 번호입니다.');
  const id = newId('wk_'), t = nowIso();
  await c.env.DB.prepare(`INSERT INTO workers (id,org_id,site_id,name,company,crew,trade,cert_no,basic_edu_date,site_edu_at,license_expiry,consent_at,face_consent,card_no,state,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?)`)
    .bind(id, m.orgId, site.id, f.name, f.company, f.crew, f.trade, f.certNo, f.basicEduDate, t, f.licenseExpiry, t, b.faceConsent === true ? 1 : 0, b.faceConsent === true ? null : 'QR-' + id.slice(-8).toUpperCase(), c.get('me').id, t, t).run();
  await audit(c.env, m.orgId, c.get('me').id, 'worker.add', id, site.id);
  return c.json({ ok: true, id, cardNo: b.faceConsent === true ? '' : 'QR-' + id.slice(-8).toUpperCase() });
});
async function workerOf(c: C) {
  const w = await c.env.DB.prepare('SELECT * FROM workers WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!w) throw new HttpError(404, '명부에 없는 사람입니다.');
  const r = await bossOf(c, w.site_id);
  if (r.m.orgId !== w.org_id) throw new HttpError(404, '명부에 없는 사람입니다.');
  return { ...r, w };
}
// 소장 승인 = 출입 허용. 승인은 그 현장 소장(또는 운영)만
app.post('/api/workers/:id/approve', async (c) => {
  const { m, w } = await workerOf(c);
  const b = await body(c).catch(() => ({} as any));
  // 자격 갱신 확인: 새 만료일을 함께 보내면 고치고 다시 승인(07:00 자동 차단된 사람)
  if (b?.licenseExpiry) { if (!isDay(String(b.licenseExpiry))) throw bad('자격 만료 날짜를 확인해 주세요.'); w.license_expiry = String(b.licenseExpiry); await c.env.DB.prepare('UPDATE workers SET license_expiry=? WHERE id=?').bind(w.license_expiry, w.id).run(); }
  if (!w.consent_at || !w.cert_no || !w.site_edu_at) throw bad('동의·이수증·신규자 교육 중 빠진 것이 있습니다.');
  if (w.license_expiry && w.license_expiry < kstDay()) throw bad('자격이 만료된 사람입니다.');
  await c.env.DB.prepare(`UPDATE workers SET state='active', block_reason='', approved_by=?, approved_at=?, updated_at=? WHERE id=?`).bind(c.get('me').id, nowIso(), nowIso(), w.id).run();
  await audit(c.env, m.orgId, c.get('me').id, 'worker.approve', w.id, '');
  return c.json({ ok: true });
});
app.patch('/api/workers/:id', async (c) => {
  const { m, w } = await workerOf(c);
  const b = await body(c);
  const f = workerFields({ name: w.name, company: w.company, crew: w.crew, trade: w.trade, certNo: w.cert_no, basicEduDate: w.basic_edu_date, licenseExpiry: w.license_expiry, ...b });
  await c.env.DB.prepare('UPDATE workers SET name=?, company=?, crew=?, trade=?, cert_no=?, basic_edu_date=?, license_expiry=?, updated_at=? WHERE id=?').bind(f.name, f.company, f.crew, f.trade, f.certNo, f.basicEduDate, f.licenseExpiry, nowIso(), w.id).run();
  await audit(c.env, m.orgId, c.get('me').id, 'worker.edit', w.id, '');
  return c.json({ ok: true });
});
app.post('/api/workers/:id/block', async (c) => {
  const { m, w } = await workerOf(c);
  const b = await body(c);
  const leave = b.leave === true;
  const reason = str(b.reason, 100, '사유', !leave);
  await c.env.DB.prepare('UPDATE workers SET state=?, block_reason=?, updated_at=? WHERE id=?').bind(leave ? 'left' : 'blocked', reason, nowIso(), w.id).run();
  await audit(c.env, m.orgId, c.get('me').id, leave ? 'worker.leave' : 'worker.block', w.id, reason);
  return c.json({ ok: true });
});

// ───────── 1인 현장: 현장 사람이 한 명뿐이면 그 사람이 소장 겸 작업자. 일보를 올리면 그대로 현장 일보로 확정돼 같은 계통(운영→대표)으로 올라간다 ─────────
async function siteHeadcount(env: Env, orgId: string, siteId: string) {
  const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM site_members sm JOIN members mm ON mm.org_id=? AND mm.user_id=sm.user_id AND mm.status='active' AND mm.role IN ('member','admin','owner') WHERE sm.site_id=?`).bind(orgId, siteId).first<any>();
  return Number(r?.n || 0);
}
async function soloReport(c: C, orgId: string, siteId: string, day: string, userId: string) {
  const mine = await c.env.DB.prepare('SELECT 1 FROM site_members WHERE site_id=? AND user_id=?').bind(siteId, userId).first();
  if (!mine || (await siteHeadcount(c.env, orgId, siteId)) !== 1) return;
  const d = await c.env.DB.prepare('SELECT raw, tags, people FROM dailies WHERE org_id=? AND site_id=? AND day=? AND author_id=? AND hidden=0').bind(orgId, siteId, day, userId).first<any>();
  if (!d) return;
  const tags = new Set<string>(String(d.tags).split(',').filter((t: string) => t === '안전'));
  for (const t of autoTags(d.raw)) if (t === '안전') tags.add(t);
  if (/(어제 계획: (?!계획대로)|오늘 진행: (?!정상)|지연|중지)/.test(d.raw)) tags.add('지연');
  tags.add('1인');
  const cur = await c.env.DB.prepare('SELECT id, state FROM site_reports WHERE site_id=? AND day=?').bind(siteId, day).first<any>();
  const t = nowIso();
  if (cur?.state === 'approved') return;
  if (cur) await c.env.DB.prepare(`UPDATE site_reports SET raw=?, people=?, tags=?, state='confirmed', boss_id=?, updated_at=? WHERE id=?`).bind(d.raw, d.people || 1, [...tags].join(','), userId, t, cur.id).run();
  else await c.env.DB.prepare(`INSERT INTO site_reports (id,org_id,site_id,day,raw,people,tags,state,boss_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'confirmed',?,?,?)`).bind(newId('sr_'), orgId, siteId, day, d.raw, d.people || 1, [...tags].join(','), userId, t, t).run();
}

// ───────── 출퇴근: 앱 체크(1인 현장·명단 체크). 출입 단말기·QR도 같은 칸으로 들어온다 ─────────
/** 지금 근무 줄: 오늘 줄, 없으면 어제 출근하고 아직 퇴근 안 한 줄(18시간 안) — 자정 넘는 야간조(세정 19차) */
async function shiftRow(c: C, siteId: string, userId: string) {
  const today = await c.env.DB.prepare('SELECT id, day, in_at, out_at, src FROM attendance WHERE site_id=? AND user_id=? AND day=?').bind(siteId, userId, kstDay()).first<any>();
  if (today?.in_at) return today;
  const y = await c.env.DB.prepare('SELECT id, day, in_at, out_at, src FROM attendance WHERE site_id=? AND user_id=? AND day=? AND in_at IS NOT NULL AND out_at IS NULL').bind(siteId, userId, addDays(kstDay(), -1)).first<any>();
  if (y && Date.now() - Date.parse(y.in_at) < 18 * 3600e3) return y;
  return today;
}
app.get('/api/attend', async (c) => {
  const m = mem(c, 'member');
  const siteId = String(c.req.query('siteId') || '');
  const sm = await c.env.DB.prepare('SELECT 1 FROM site_members WHERE site_id=? AND user_id=?').bind(siteId, c.get('me').id).first();
  if (!sm) throw new HttpError(404, '내 현장이 아닙니다.');
  const a = await shiftRow(c, siteId, c.get('me').id);
  return c.json({ day: a?.day || kstDay(), in: a?.in_at || null, out: a?.out_at || null, src: a?.src || null, solo: (await siteHeadcount(c.env, m.orgId, siteId)) === 1 });
});
app.post('/api/attend', async (c) => {
  const m = mem(c, 'member');
  const b = await body(c);
  const siteId = String(b.siteId || '');
  const site = await c.env.DB.prepare(`SELECT s.state FROM sites s JOIN site_members sm ON sm.site_id=s.id AND sm.user_id=? WHERE s.id=? AND s.org_id=?`).bind(c.get('me').id, siteId, m.orgId).first<any>();
  if (!site) throw new HttpError(404, '내 현장이 아닙니다.');
  if (site.state === 'closed') throw new HttpError(403, '종료된 현장입니다.');
  const action = b.action === 'out' ? 'out' : 'in';
  const day = kstDay(), t = nowIso();
  const cur = await shiftRow(c, siteId, c.get('me').id);
  if (action === 'in') {
    if (cur?.in_at && !(cur.day !== day && cur.out_at)) return c.json({ ok: true, in: cur.in_at, duplicate: true }); // 출근은 처음 찍은 시각을 지킴(어젯밤 출근한 야간조는 그 줄)
    if (cur) await c.env.DB.prepare('UPDATE attendance SET in_at=? WHERE id=?').bind(t, cur.id).run();
    else await c.env.DB.prepare(`INSERT INTO attendance (id,org_id,site_id,user_id,day,in_at,src) VALUES (?,?,?,?,?,?,'app')`).bind(newId('at_'), m.orgId, siteId, c.get('me').id, day, t).run();
    return c.json({ ok: true, in: t });
  }
  if (!cur?.in_at) throw bad('출근 체크를 먼저 해 주세요.');
  await c.env.DB.prepare('UPDATE attendance SET out_at=? WHERE id=?').bind(t, cur.id).run(); // 야간조면 어제 줄에 퇴근
  return c.json({ ok: true, out: t });
});

// ───────── 현장 운영 화면(소장): 반 일보 모으기 → 현장 일보 1장, 지시 나눠 주기, 오늘 인원 ─────────
/** 운영 = 소유자 또는 소유자가 허가한 관리자(members.ops=1). 관리자라고 다 운영이 아님(세정 19차) */
async function isOps(c: C, m: any): Promise<boolean> {
  if (m.role === 'owner') return true;
  if (m.role !== 'admin') return false;
  const r = await c.env.DB.prepare('SELECT ops FROM members WHERE org_id=? AND user_id=?').bind(m.orgId, c.get('me').id).first<any>();
  return !!r?.ops;
}
async function opsOnly(c: C) {
  const m = mem(c, 'admin');
  if (!(await isOps(c, m))) throw new HttpError(403, '운영 허가를 받은 사람만 볼 수 있습니다. 소유자에게 운영 허가를 요청해 주세요.');
  return m;
}
/** 현장 일보가 이미 확정·검토된 뒤 들어온 사고는 1장 끝에 덧붙이고 안전 표시(덧붙이기만, 지우지 않음) */
async function safetyToReport(c: C, orgId: string, siteId: string, day: string, text: string) {
  const r = await c.env.DB.prepare('SELECT id, raw, tags FROM site_reports WHERE site_id=? AND day=?').bind(siteId, day).first<any>();
  if (!r) return;
  const all = flagLines(text);
  let add = all.filter((l) => autoTags(l).includes('안전') && !String(r.raw).includes(l));
  // [안전] 버튼만 누르고 낱말이 안 잡힌 글은 줄 전체를 붙임
  if (!add.length && !all.some((l) => autoTags(l).includes('안전'))) add = all.filter((l) => !String(r.raw).includes(l)).slice(-3);
  if (!add.length) return;
  const tags = new Set(String(r.tags).split(',').filter(Boolean)); tags.add('안전');
  await c.env.DB.prepare('UPDATE site_reports SET raw=raw || ?, tags=?, updated_at=? WHERE id=?').bind('\n' + add.map((l) => `[뒤에 들어온 사고] ${l}`).join('\n'), [...tags].join(','), nowIso(), r.id).run();
}
async function bossOf(c: C, siteId: string) {
  const m = mem(c, 'member');
  const site = await c.env.DB.prepare('SELECT * FROM sites WHERE id=? AND org_id=?').bind(siteId, m.orgId).first<any>();
  if (!site) throw new HttpError(404, '현장을 찾을 수 없습니다.');
  const admin = await isOps(c, m);
  const sm = await c.env.DB.prepare('SELECT can_approve FROM site_members WHERE site_id=? AND user_id=?').bind(siteId, c.get('me').id).first<any>();
  // 1인 현장(배정된 사람이 나 하나)은 본인이 소장 겸 작업자 → 명부도 직접
  const solo = !!sm && !sm.can_approve && (await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM site_members sm JOIN members mm ON mm.org_id=? AND mm.user_id=sm.user_id AND mm.status='active' WHERE sm.site_id=?`).bind(m.orgId, siteId).first<any>()).n === 1;
  if (!admin && !sm?.can_approve && !solo) throw new HttpError(403, '현장 책임자만 들어갈 수 있습니다.');
  return { m, site, admin };
}
const flagLines = (raw: string) => String(raw || '').split('\n').map((l) => l.replace(/^\[\d{2}:\d{2}\]\s*/, '')).filter(Boolean);

app.get('/api/site/:id/today', async (c) => {
  const { m, site, admin: opsView } = await bossOf(c, c.req.param('id'));
  const day = isDay(c.req.query('day') || '') ? c.req.query('day')! : kstDay();
  const crew = (await c.env.DB.prepare(`SELECT sm.user_id, sm.crew, sm.can_approve, u.name FROM site_members sm JOIN users u ON u.id=sm.user_id JOIN members mm ON mm.org_id=? AND mm.user_id=sm.user_id AND mm.status='active' WHERE sm.site_id=? ORDER BY sm.can_approve DESC, sm.crew, u.name`).bind(m.orgId, site.id).all<any>()).results;
  const ds = (await c.env.DB.prepare(`SELECT id, author_id, raw, tags, people, state, updated_at FROM dailies WHERE org_id=? AND site_id=? AND day=? AND hidden=0`).bind(m.orgId, site.id, day).all<any>()).results;
  const rep = await c.env.DB.prepare('SELECT r.*, u.name AS reviewer FROM site_reports r LEFT JOIN users u ON u.id=r.reviewer_id WHERE r.site_id=? AND r.day=?').bind(site.id, day).first<any>();
  const rows = crew.filter((x: any) => !x.can_approve || ds.some((d: any) => d.author_id === x.user_id)).map((x: any) => {
    const d = ds.find((y: any) => y.author_id === x.user_id);
    return { userId: x.user_id, name: x.name, crew: x.crew || '', boss: !!x.can_approve, dailyId: d?.id || null, lines: d ? flagLines(d.raw) : [], people: d?.people || 0, tags: d ? String(d.tags).split(',').filter(Boolean) : [] };
  });
  // 초안(규칙): 반마다 '[반] 줄들', 어제 계획·오늘 진행 중 정상 아닌 것은 맨 위에
  const flags: string[] = [], body: string[] = [];
  for (const r of rows.filter((x: any) => x.lines.length)) {
    const who = r.crew || r.name;
    for (const l of r.lines) {
      if (/^(어제 계획: (?!계획대로)|오늘 진행: (?!정상))/.test(l)) flags.push(`${who} ${l}`);
      else if (!/^(어제 계획|오늘 진행):/.test(l)) body.push(`[${who}] ${l}`);
    }
  }
  const draft = [...new Set(flags), ...body].join('\n');
  const people = rows.reduce((a: number, r: any) => a + (r.people || 0), 0);
  const att = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM attendance WHERE site_id=? AND day=? AND in_at IS NOT NULL').bind(site.id, day).first<any>();
  const inbox = [];
  const ords = (await c.env.DB.prepare(`SELECT o.*, u.name AS from_name FROM orders o LEFT JOIN users u ON u.id=o.from_id WHERE o.org_id=? AND o.created_at>=? AND o.to_role<>'crew' AND (o.site_id=? OR o.site_id IS NULL) AND (o.from_id<>? OR ?=1) ORDER BY o.created_at DESC LIMIT 30`).bind(m.orgId, new Date(Date.now() - 14 * 864e5).toISOString(), site.id, c.get('me').id, opsView ? 1 : 0).all<any>()).results;
  for (const o of ords) {
    // 운영이 연 소장 화면: 소장 부재 때 대신 전달하도록 이 현장 지시를 보여 줌(대신 전달만)
    const mine = (await orderRecipients(c.env, o)).includes(c.get('me').id);
    if (!mine && !(opsView && o.site_id === site.id)) continue;
    const my = (await orderStates(c.env, o.id)).get(c.get('me').id)?.status || 'none';
    const ch = await c.env.DB.prepare('SELECT * FROM orders WHERE parent_id=? AND site_id=?').bind(o.id, site.id).first<any>();
    const cs = ch ? await orderSummary(c.env, ch) : null;
    if (my === 'done' && (!cs || cs.closed)) continue;
    inbox.push({ id: o.id, text: o.text, from: o.said_by || o.from_name || '', due: o.due, status: my, forwarded: !!ch, proxy: !mine, crew: cs ? { total: cs.total, done: cs.done, doing: cs.doing, cannot: cs.cannot.length, none: cs.none } : null });
  }
  return c.json({ site: { id: site.id, name: site.name }, day, crew: rows, missing: rows.filter((x: any) => !x.boss && !x.dailyId).map((x: any) => x.crew || x.name), draft, people, attended: Number(att?.n || 0),
    byCrew: rows.filter((x: any) => !x.boss).map((x: any) => ({ crew: x.crew || x.name, people: x.people, wrote: !!x.dailyId })),
    report: rep ? { id: rep.id, raw: rep.raw, people: rep.people, state: rep.state, reviewNote: rep.review_note, reviewer: rep.reviewer || '' } : null, orders: inbox });
});

// 반 이름 붙이기(소장·관리자): 반장 한 사람씩
app.patch('/api/site/:id/crew/:userId', async (c) => {
  const { m, site } = await bossOf(c, c.req.param('id'));
  const b = await body(c);
  const crew = str(b.crew, 20, '반 이름', false);
  if (findSensitive(crew).length) throw new HttpError(422, '넣을 수 없는 정보가 있습니다.');
  const r = await c.env.DB.prepare('UPDATE site_members SET crew=? WHERE site_id=? AND user_id=?').bind(crew, site.id, c.req.param('userId')).run();
  if (!r.meta.changes) throw new HttpError(404, '이 현장 사람이 아닙니다.');
  await audit(c.env, m.orgId, c.get('me').id, 'site.crew', site.id, `${c.req.param('userId')} ${crew}`);
  return c.json({ ok: true });
});

// 소장 확정: 현장 일보 1장(고쳐 쓴 그대로). 다시 확정하면 고친 전 판은 남김. 운영이 확정한 뒤에는 운영이 반려해야 고침.
app.post('/api/site/:id/report', async (c) => {
  const { m, site } = await bossOf(c, c.req.param('id'));
  const me = c.get('me');
  const b = await body(c);
  const raw = str(b.raw, 8000, '현장 일보');
  const day = typeof b.day === 'string' && isDay(b.day) ? b.day : kstDay();
  if (day > kstDay() || day < addDays(kstDay(), -7)) throw bad('7일 안의 날짜만 확정할 수 있습니다.');
  const hit = findSensitive(raw);
  if (hit.length) throw new HttpError(422, `넣을 수 없는 정보가 있어 저장하지 않았습니다: ${hit.join(', ')}`, { sensitive: hit });
  const people = Math.max(0, Math.min(5000, Math.floor(Number(b.people) || 0)));
  const ds = (await c.env.DB.prepare(`SELECT tags FROM dailies WHERE org_id=? AND site_id=? AND day=? AND hidden=0`).bind(m.orgId, site.id, day).all<any>()).results;
  const tags = new Set<string>(autoTags(raw));
  for (const d of ds) for (const t of String(d.tags).split(',')) if (t === '안전') tags.add('안전'); // 반 일보의 사고는 소장이 지워도 남김
  if (/(어제 계획: (?!계획대로)|오늘 진행: (?!정상)|지연|중지)/.test(raw)) tags.add('지연');
  // 반 일보의 사고 줄은 소장이 지우거나 고쳐도 원문 그대로 덧붙여 남긴다
  let rawOut = raw;
  const safeDs = (await c.env.DB.prepare(`SELECT d.raw, u.name, sm.crew FROM dailies d JOIN users u ON u.id=d.author_id LEFT JOIN site_members sm ON sm.site_id=d.site_id AND sm.user_id=d.author_id WHERE d.org_id=? AND d.site_id=? AND d.day=? AND d.hidden=0 AND d.tags LIKE '%안전%'`).bind(m.orgId, site.id, day).all<any>()).results;
  const keep: string[] = [];
  for (const d of safeDs) for (const l of flagLines(d.raw)) if (autoTags(l).includes('안전') && !rawOut.includes(l)) keep.push(`[원문 ${d.crew || d.name}] ${l}`);
  if (keep.length) rawOut += '\n' + keep.join('\n');
  // 소장이 아닌 운영이 대신 확정하면 표시(소장 부재·대행)
  const isBoss = await c.env.DB.prepare('SELECT 1 FROM site_members WHERE site_id=? AND user_id=? AND (can_approve=1 OR (SELECT COUNT(*) FROM site_members x WHERE x.site_id=site_members.site_id)=1)').bind(site.id, me.id).first();
  if (!isBoss) tags.add('대신확정');
  const cur = await c.env.DB.prepare('SELECT * FROM site_reports WHERE site_id=? AND day=?').bind(site.id, day).first<any>();
  // 다시 확정할 때 앞 판에 있던 사고 줄을 빼도 남긴다(소장 본인이 적은 사고 포함)
  if (cur) { const prevSafe = flagLines(cur.raw).filter((l) => autoTags(l).includes('안전') && !rawOut.includes(l.replace(/^\[[^\]]+\]\s*/, ''))); if (prevSafe.length) { rawOut += '\n' + prevSafe.map((l) => l.startsWith('[') ? l : `[앞 판 사고] ${l}`).join('\n'); tags.add('안전'); } }
  const t = nowIso();
  if (cur) {
    if (cur.state === 'approved') throw bad('운영이 확정한 현장 일보입니다. 고치려면 운영에 반려를 요청해 주세요.');
    await c.env.DB.prepare('INSERT INTO site_report_revisions (report_id,raw,state,saved_by,saved_at) VALUES (?,?,?,?,?)').bind(cur.id, cur.raw, cur.state, me.id, t).run();
    await c.env.DB.prepare(`UPDATE site_reports SET raw=?, people=?, tags=?, state='confirmed', boss_id=?, updated_at=? WHERE id=?`).bind(rawOut, people, [...tags].join(','), me.id, t, cur.id).run();
  } else await c.env.DB.prepare(`INSERT INTO site_reports (id,org_id,site_id,day,raw,people,tags,state,boss_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'confirmed',?,?,?)`).bind(newId('sr_'), m.orgId, site.id, day, rawOut, people, [...tags].join(','), me.id, t, t).run();
  // 행사 현장(quick): 소장 확정이 최종 — 운영 확정 단계 없이 바로 대표 보고로(그날 반 일보도 확정)
  if (site.quick) {
    await c.env.DB.prepare(`UPDATE site_reports SET state='approved', reviewer_id=?, review_note='행사 현장: 소장 확정=최종', updated_at=? WHERE site_id=? AND day=?`).bind(me.id, t, site.id, day).run();
    await c.env.DB.prepare(`UPDATE dailies SET state='approved', reviewer_id=?, reviewed_at=?, updated_at=? WHERE org_id=? AND site_id=? AND day=? AND state='pending' AND hidden=0`).bind(me.id, t, t, m.orgId, site.id, day).run();
  }
  await audit(c.env, m.orgId, me.id, 'site.report', site.id, day);
  // 소장(또는 운영 대신 확정)이 1장에만 적은 사고도 바로 위로(반 일보에 없던 사고)
  const own = flagLines(raw).filter((l) => autoTags(l).includes('안전') && !safeDs.some((d: any) => String(d.raw).includes(l)));
  if (own.length) await later(c, notify(c.env, m.orgId, ['owner', 'ops'], { title: `[안전] ${site.name} 현장 일보`, body: own.join(' / ').slice(0, 120), url: `/#site-${site.id}`, tag: 'srsafe-' + site.id, urgent: true }, 'safety', `srsafe:${site.id}:${day}:${own.join('').length}`));
  return c.json({ ok: true, kept: keep.length, final: !!site.quick });
});

app.get('/api/site-reports', async (c) => {
  const m = await opsOnly(c);
  const st = c.req.query('state') || 'confirmed';
  const rows = (await c.env.DB.prepare(`SELECT r.id, r.day, r.people, r.tags, r.state, s.name AS site, u.name AS boss, r.updated_at FROM site_reports r JOIN sites s ON s.id=r.site_id LEFT JOIN users u ON u.id=r.boss_id WHERE r.org_id=? AND r.state=? ORDER BY r.day DESC, r.updated_at DESC LIMIT 100`).bind(m.orgId, st).all<any>()).results;
  return c.json(rows.map((r: any) => ({ ...r, tags: String(r.tags).split(',').filter(Boolean) })));
});

app.get('/api/site-reports/:id', async (c) => {
  const m = mem(c);
  const r = await c.env.DB.prepare(`SELECT r.*, s.name AS site, u.name AS boss, v.name AS reviewer FROM site_reports r JOIN sites s ON s.id=r.site_id LEFT JOIN users u ON u.id=r.boss_id LEFT JOIN users v ON v.id=r.reviewer_id WHERE r.id=? AND r.org_id=?`).bind(c.req.param('id'), m.orgId).first<any>();
  if (!r) throw new HttpError(404, '현장 일보를 찾을 수 없습니다.');
  const admin = await isOps(c, m);
  const boss = await c.env.DB.prepare('SELECT 1 FROM site_members WHERE site_id=? AND user_id=? AND can_approve=1').bind(r.site_id, c.get('me').id).first();
  if (!admin && !boss) throw new HttpError(403, '볼 권한이 없습니다.');
  return c.json({ id: r.id, siteId: r.site_id, site: r.site, day: r.day, raw: r.raw, people: r.people, tags: String(r.tags).split(',').filter(Boolean), state: r.state, boss: r.boss || '', reviewer: r.reviewer || '', reviewNote: r.review_note, canReview: admin });
});

// 운영: 현장 일보 확정(그날 반 일보도 함께 확정) 또는 반려(소장에게 지시로)
app.post('/api/site-reports/:id/review', async (c) => {
  const m = await opsOnly(c);
  const me = c.get('me');
  const r = await c.env.DB.prepare('SELECT r.*, s.name AS site FROM site_reports r JOIN sites s ON s.id=r.site_id WHERE r.id=? AND r.org_id=?').bind(c.req.param('id'), m.orgId).first<any>();
  if (!r) throw new HttpError(404, '현장 일보를 찾을 수 없습니다.');
  const b = await body(c);
  const action = String(b.action || '');
  if (!['approve', 'return'].includes(action)) throw bad('처리 방법을 골라 주세요.');
  const note = str(b.note, 300, '사유', action === 'return');
  if (findSensitive(note).length) throw new HttpError(422, '사유에 넣을 수 없는 정보가 있습니다.');
  const t = nowIso();
  await c.env.DB.prepare('UPDATE site_reports SET state=?, reviewer_id=?, review_note=?, updated_at=? WHERE id=?').bind(action === 'approve' ? 'approved' : 'returned', me.id, note, t, r.id).run();
  if (action === 'approve') await c.env.DB.prepare(`UPDATE dailies SET state='approved', reviewer_id=?, reviewed_at=?, updated_at=? WHERE org_id=? AND site_id=? AND day=? AND state='pending' AND hidden=0`).bind(me.id, t, t, m.orgId, r.site_id, r.day).run();
  else await later(c, createOrder(c.env, { orgId: m.orgId, fromId: me.id, fromName: me.name, text: `${r.site} ${r.day.slice(5)} 현장 일보 고쳐 주세요: ${note}`, siteId: r.site_id, src: 'return', refId: r.id, title: '[반려] 현장 일보' }));
  await audit(c.env, m.orgId, me.id, `site.report.${action}`, r.id, note);
  return c.json({ ok: true });
});

app.patch('/api/dailies/:id', async (c) => {
  const m = mem(c, 'member');
  const me = c.get('me');
  const d = await c.env.DB.prepare('SELECT * FROM dailies WHERE id=? AND org_id=?').bind(c.req.param('id'), m.orgId).first<any>();
  if (!d) throw new HttpError(404, '일보를 찾을 수 없습니다.');
  if (d.author_id !== me.id) throw new HttpError(403, '본인이 쓴 일보만 고칠 수 있습니다.');
  if (d.state === 'approved') throw bad('승인된 일보는 고칠 수 없습니다. 관리자에게 반려를 요청해 주세요.');
  const site = await c.env.DB.prepare('SELECT kind_id, state FROM sites WHERE id=?').bind(d.site_id).first<any>();
  if (site.state === 'closed') throw new HttpError(403, '종료된 현장입니다. 고치려면 관리자가 현장을 다시 열어야 합니다.');
  const kind = await c.env.DB.prepare('SELECT items FROM kinds WHERE id=?').bind(site.kind_id).first<any>();
  const f = dailyFields(await body(c), parseJson<string[]>(kind?.items, []));
  // 세정 19차: 반장이 사고 줄을 '특이사항 없음'으로 고쳐도 사고 줄은 원문 그대로 남는다(안전 표시도 유지)
  for (const l of flagLines(d.raw)) if (autoTags(l).includes('안전') && !f.raw.includes(l)) f.raw += `\n[고치기 전 원문] ${l}`;
  const tags = tagList(String(d.tags || '').split(',').filter(Boolean), f.raw);
  if (String(d.tags || '').includes('안전') && !tags.includes('안전')) tags.push('안전');
  // 고치기 전 원문은 지우지 않고 남긴다(사고 기록 덮어쓰기 방지·감사용).
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO daily_revisions (id,daily_id,raw,state,reviewed_at,saved_by,saved_at) VALUES (?,?,?,?,?,?,?)').bind(newId('r_'), d.id, d.raw, d.state, d.reviewed_at ?? null, me.id, nowIso()),
    c.env.DB.prepare(`UPDATE dailies SET raw=?, summary=?, missing=?, tags=?, state='pending', updated_at=? WHERE id=?`)
      .bind(f.raw, JSON.stringify(f.summary), f.missing.join('|'), tags.join(','), nowIso(), d.id),
  ]);
  await audit(c.env, m.orgId, me.id, 'daily.update', d.id);
  // 고쳐 넣은 사고도 처음 쓴 사고와 같이: 즉시 알림 + 확정된 1장에 덧붙임(세정 19차 2회)
  const newSafe = flagLines(f.raw).filter((l) => autoTags(l).includes('안전') && !String(d.raw).includes(l));
  if (newSafe.length) {
    const sn = (await c.env.DB.prepare('SELECT name FROM sites WHERE id=?').bind(d.site_id).first<any>())?.name || '';
    await later(c, notify(c.env, m.orgId, ['owner', 'ops', `boss:${d.site_id}`], { title: `[안전] ${sn}`, body: newSafe.join(' / ').slice(0, 120), url: `/#d-${d.id}`, tag: 'safety-' + d.id, urgent: true }, 'safety', `safety:${d.id}:${f.raw.length}`));
    await safetyToReport(c, m.orgId, d.site_id, d.day, newSafe.join('\n'));
  }
  return c.json({ ok: true });
});

app.post('/api/dailies/:id/review', async (c) => {
  const m = mem(c, 'member');
  const me = c.get('me');
  const d = await c.env.DB.prepare('SELECT * FROM dailies WHERE id=? AND org_id=?').bind(c.req.param('id'), m.orgId).first<any>();
  if (!d) throw new HttpError(404, '일보를 찾을 수 없습니다.');
  const acc = await siteAccess(c, d.site_id);
  if (!acc.canApprove) throw new HttpError(403, '이 현장 일보를 승인할 권한이 없습니다.');
  if (d.author_id === me.id && m.role !== 'owner') throw new HttpError(403, '자기 일보는 다른 사람이 승인해야 합니다.');
  const b = await body(c);
  const action = b.action;
  if (!['approve', 'return', 'reopen'].includes(action)) throw bad('처리 방법을 골라 주세요.');
  const note = str(b.note, 300, '사유', action === 'return');
  if (findSensitive(note).length) throw new HttpError(422, '사유에 넣을 수 없는 정보가 있습니다.');
  const state = action === 'approve' ? 'approved' : action === 'return' ? 'returned' : 'pending';
  await c.env.DB.prepare('UPDATE dailies SET state=?, reviewer_id=?, review_note=?, reviewed_at=?, updated_at=? WHERE id=?')
    .bind(state, me.id, note, nowIso(), nowIso(), d.id).run();
  await audit(c.env, m.orgId, me.id, `daily.${action}`, d.id, note);
  if (action === 'return') await later(c, createOrder(c.env, { orgId: m.orgId, fromId: me.id, fromName: me.name, text: `일보를 고쳐 주세요: ${note}`, toUser: d.author_id, src: 'return', refId: d.id, title: '[반려] 일보를 고쳐 주세요' }));
  return c.json({ ok: true, state });
});

// ───────── 결정(Go/Stop): 관리자는 올리고 보기, 소유자만 결정 ─────────
app.get('/api/decisions', async (c) => {
  const m = mem(c, 'admin');
  const rows = (await c.env.DB.prepare(`SELECT d.*, u.name AS decided_name FROM decisions d LEFT JOIN users u ON u.id=d.decided_by WHERE d.org_id=?
    ORDER BY CASE d.status WHEN 'pending' THEN 0 ELSE 1 END, CASE WHEN d.due='' THEN 1 ELSE 0 END, d.due, d.created_at DESC LIMIT 200`).bind(m.orgId).all<any>()).results;
  return c.json(rows);
});

app.post('/api/decisions', async (c) => {
  const m = mem(c, 'admin');
  const b = await body(c);
  const title = str(b.title, 200, '안건');
  const detail = str(b.detail, 2000, '설명', false);
  const due = str(b.due, 10, '마감', false);
  if (due && !isDay(due)) throw bad('마감 날짜 형식을 확인해 주세요.');
  if (findSensitive(title, detail, b.biz).length) throw new HttpError(422, '넣을 수 없는 정보가 있습니다.');
  const id = newId('q_');
  await c.env.DB.prepare('INSERT INTO decisions (id,org_id,title,biz,due,detail,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .bind(id, m.orgId, title, str(b.biz, 40, '사업', false), due, detail, c.get('me').id, nowIso()).run();
  await audit(c.env, m.orgId, c.get('me').id, 'decision.create', id, title);
  await later(c, notify(c.env, m.orgId, ['owner'], { title: `[결정 필요] ${title.slice(0, 60)}`, body: (due ? `마감 ${due} · ` : '') + (detail.slice(0, 100) || '알림에서 바로 Go/Stop 할 수 있습니다.'), url: `/#q-${id}`, tag: 'q-' + id, decisionId: id }, 'decision', `q:${id}`));
  return c.json({ ok: true, id });
});

app.post('/api/decisions/:id/decide', async (c) => {
  // 결정은 안건이 속한 회사의 소유자만. 지금 보고 있는 회사와 달라도 된다(대표 하루 한 장·알림에서 바로 결정).
  const dq = await c.env.DB.prepare('SELECT org_id FROM decisions WHERE id=?').bind(c.req.param('id')).first<any>();
  const own = dq && await c.env.DB.prepare(`SELECT 1 FROM members WHERE org_id=? AND user_id=? AND role='owner' AND status='active'`).bind(dq.org_id, c.get('me').id).first();
  if (!own || !inScope(c, dq.org_id)) throw new HttpError(dq ? 403 : 404, dq ? '권한이 없습니다.' : '안건을 찾을 수 없습니다.');
  const m = { orgId: dq.org_id as string };
  const b = await body(c);
  const status = b.status;
  if (!['go', 'stop', 'hold', 'pending'].includes(status)) throw bad('Go·Stop·보류 중 하나를 골라 주세요.');
  const comment = str(b.comment, 300, '이유', false);
  if (findSensitive(comment).length) throw new HttpError(422, '이유에 넣을 수 없는 정보가 있습니다.');
  const pending = status === 'pending';
  const prev = await c.env.DB.prepare('SELECT d.status, d.decided_by, u.name FROM decisions d LEFT JOIN users u ON u.id=d.decided_by WHERE d.id=?').bind(c.req.param('id')).first<any>();
  if (prev?.decided_by && prev.decided_by !== c.get('me').id && ['go', 'stop', 'hold'].includes(prev.status) && b.override !== true)
    throw new HttpError(409, `이미 ${prev.name || '다른 소유자'}님이 ${prev.status === 'go' ? 'Go' : prev.status === 'hold' ? '보류' : 'Stop'}로 결정했습니다. 바꾸려면 한 번 더 누르세요.`, { decidedBy: prev.name, status: prev.status });
  const r = await c.env.DB.prepare('UPDATE decisions SET status=?, comment=?, decided_by=?, decided_at=? WHERE id=? AND org_id=?')
    .bind(status, pending ? '' : comment, pending ? null : c.get('me').id, pending ? null : nowIso(), c.req.param('id'), m.orgId).run();
  if (!r.meta.changes) throw new HttpError(404, '안건을 찾을 수 없습니다.');
  await audit(c.env, m.orgId, c.get('me').id, `decision.${status}`, c.req.param('id'), `${prev?.status || ''}→${status} ${comment}`.trim());
  // 남의 결정을 바꾸면 앞 결정자에게 알림
  // Go/Stop은 운영에게 '내려가는 지시'로: 운영이 받아 현장에 전한다(전하지 않으면 독촉·전화 대상)
  if (status === 'go' || status === 'stop') {
    const dq = await c.env.DB.prepare('SELECT title FROM decisions WHERE id=?').bind(c.req.param('id')).first<any>();
    await later(c, createOrder(c.env, { orgId: m.orgId, fromId: c.get('me').id, fromName: c.get('me').name, text: `${dq?.title || ''}: ${status === 'go' ? 'Go' : 'Stop'}${comment ? ' — ' + comment : ''}`, toRole: 'admin', src: 'decision', refId: c.req.param('id'), title: `[결정 ${status === 'go' ? 'Go' : 'Stop'}] 현장에 전해 주세요` }));
  }
  if (prev?.decided_by && prev.decided_by !== c.get('me').id && prev.status !== status)
    await later(c, notify(c.env, m.orgId, [], { title: '[결정 바뀜] 내가 결정한 안건', body: `${c.get('me').name}님이 ${prev.status}→${status}로 바꿨습니다. ${comment}`.slice(0, 120), url: `/#q-${c.req.param('id')}`, tag: 'qc-' + c.req.param('id'), urgent: true }, 'decision', `qc:${c.req.param('id')}:${Date.now()}`, prev.decided_by));
  return c.json({ ok: true });
});

// ───────── 마감 ─────────
app.get('/api/deadlines', async (c) => {
  const m = mem(c);
  if (m.role === 'viewer') return c.json([]); // 열람자(외부 감리·CM)는 회사 마감을 보지 않는다
  const rows = (await c.env.DB.prepare(`SELECT * FROM deadlines WHERE org_id=? ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, due LIMIT 300`).bind(m.orgId).all<any>()).results;
  return c.json(rows);
});

app.post('/api/deadlines', async (c) => {
  const m = mem(c, 'admin');
  const b = await body(c);
  const due = str(b.due, 10, '마감일');
  if (!isDay(due)) throw bad('마감일 형식을 확인해 주세요.');
  if (findSensitive(b.title, b.owner, b.biz).length) throw new HttpError(422, '넣을 수 없는 정보가 있습니다.');
  const id = newId('l_');
  await c.env.DB.prepare('INSERT INTO deadlines (id,org_id,due,title,biz,owner_text,created_at) VALUES (?,?,?,?,?,?,?)')
    .bind(id, m.orgId, due, str(b.title, 200, '내용'), str(b.biz, 40, '사업', false), str(b.owner, 40, '담당', false), nowIso()).run();
  await audit(c.env, m.orgId, c.get('me').id, 'deadline.create', id);
  return c.json({ ok: true, id });
});

app.patch('/api/deadlines/:id', async (c) => {
  const m = mem(c, 'admin');
  const b = await body(c);
  if (!['open', 'done', 'missed'].includes(b.status)) throw bad('상태를 골라 주세요.');
  const r = await c.env.DB.prepare('UPDATE deadlines SET status=? WHERE id=? AND org_id=?').bind(b.status, c.req.param('id'), m.orgId).run();
  if (!r.meta.changes) throw new HttpError(404, '마감을 찾을 수 없습니다.');
  await audit(c.env, m.orgId, c.get('me').id, 'deadline.' + b.status, c.req.param('id'));
  return c.json({ ok: true });
});

// ───────── 구성원·초대·회수 ─────────
app.get('/api/members', async (c) => {
  const m = mem(c, 'admin');
  const rows = (await c.env.DB.prepare(`SELECT u.id, u.name, u.email, m.role, m.status, m.title, m.created_at, m.removed_at FROM members m JOIN users u ON u.id=m.user_id WHERE m.org_id=? ORDER BY m.status, m.role DESC, u.name`)
    .bind(m.orgId).all<any>()).results;
  const invites = (await c.env.DB.prepare(`SELECT substr(token_hash,1,16) AS k, email, name, role, expires_at, used_at FROM invites WHERE org_id=? AND expires_at>? AND (used_at IS NULL OR (role IN ('member','viewer') AND site_ids<>'[]' AND uses<3 AND used_at>?)) ORDER BY expires_at DESC`)
    .bind(m.orgId, nowIso(), new Date(Date.now() - REUSE_MS).toISOString()).all<any>()).results;
  return c.json({ members: rows, invites });
});

app.post('/api/invites', async (c) => {
  const m = mem(c, 'admin');
  const b = await body(c);
  // 이메일이 없는 현장 직원(반장·협력·외국인)은 이름만으로 초대 → 링크를 카톡으로. 내부용 주소를 붙인다(화면에 안 보임).
  const invName = str(b.name, 40, '이름', false);
  const invTitle = str(b.title, 30, '직함', false);
  if (findSensitive(invName, invTitle).length) throw new HttpError(422, '이름·직함에 넣을 수 없는 정보가 있습니다.');
  const rawEmail = str(b.email, 200, '이메일', false).toLowerCase();
  if (!rawEmail && !invName) throw bad('이름이나 이메일 중 하나는 적어 주세요.');
  const email = rawEmail || `p-${randomToken(9).toLowerCase()}@link.local`;
  if (rawEmail && await c.env.DB.prepare(`SELECT 1 FROM members mm JOIN users uu ON uu.id=mm.user_id WHERE mm.org_id=? AND uu.email=? AND mm.status='active'`).bind(m.orgId, email).first()) throw bad('이미 이 회사 구성원입니다. 다시 들어오게 하려면 구성원 목록의 [링크]를 쓰세요.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('이메일 형식을 확인해 주세요.');
  const role = b.role as Role;
  if (!['owner', 'admin', 'member', 'viewer'].includes(role)) throw bad('등급을 골라 주세요.');
  if ((role === 'admin' || role === 'owner') && m.role !== 'owner') throw new HttpError(403, '관리자·소유자 초대는 소유자만 할 수 있습니다.');
  const siteIds: string[] = Array.isArray(b.siteIds) ? b.siteIds.map(String) : [];
  if (siteIds.length) {
    const ok = (await c.env.DB.prepare(`SELECT id FROM sites WHERE org_id=?`).bind(m.orgId).all<any>()).results.map((r) => r.id);
    if (siteIds.some((s) => !ok.includes(s))) throw bad('현장을 확인해 주세요.');
  }
  const token = randomToken(24);
  await c.env.DB.prepare('INSERT INTO invites (token_hash,org_id,email,role,site_ids,created_by,expires_at,name,title) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(await sha256(token), m.orgId, email, role, JSON.stringify(siteIds), c.get('me').id, new Date(Date.now() + 7 * 864e5).toISOString(), invName, invTitle).run();
  const link = `${new URL(c.req.url).origin}/?invite=${token}`;
  const mailed = rawEmail && await sendMail(c.env, email, `[${c.env.APP_NAME || '현장일보'}] ${m.orgName} 초대`,
    `${m.orgName}에서 현장 업무 앱에 초대했습니다.\n아래 링크를 휴대폰에서 열면 바로 들어옵니다(7일 안, 한 번만).\n${link}`);
  await audit(c.env, m.orgId, c.get('me').id, 'invite.create', email, role);
  return c.json({ ok: true, link, mailed });
});

// 사용 전 초대: 링크 잃어버림 → 새 링크(옛 것은 무효), 잘못 보냄 → 취소
app.post('/api/invites/:k/:act', async (c) => {
  const m = mem(c, 'admin');
  const act = c.req.param('act');
  if (!['renew', 'cancel'].includes(act)) throw new HttpError(404, '없는 기능입니다.');
  const inv = await c.env.DB.prepare(`SELECT * FROM invites WHERE org_id=? AND substr(token_hash,1,16)=?`).bind(m.orgId, c.req.param('k')).first<any>();
  if (!inv) throw new HttpError(404, '초대를 찾을 수 없습니다(이미 쓰였거나 취소됨).');
  if ((inv.role === 'admin' || inv.role === 'owner') && m.role !== 'owner') throw new HttpError(403, '관리자·소유자 초대는 소유자만 바꿀 수 있습니다.');
  if (act === 'renew' && inv.used_at) throw bad('이미 들어온 사람입니다. 구성원 목록의 [링크]로 재로그인 링크를 만들어 주세요.');
  await c.env.DB.prepare('DELETE FROM invites WHERE token_hash=?').bind(inv.token_hash).run();
  // 이미 쓴 초대를 취소하면 그 링크로 이 회사에 들어온 로그인도 끊는다(잘못 보낸 링크)
  if (inv.used_at) {
    const u = await c.env.DB.prepare('SELECT id FROM users WHERE email=?').bind(inv.email).first<any>();
    if (u) {
      // 이 링크로 처음 들어온 사람이면 구성원에서도 뺀다(원래 있던 사람은 로그인만 끊음). 옮기기 코드·이 회사 알림도 지움.
      const joined = await c.env.DB.prepare(`SELECT role FROM members WHERE org_id=? AND user_id=? AND status='active' AND created_at>=?`).bind(m.orgId, u.id, new Date(Date.parse(inv.used_at) - 5000).toISOString()).first<any>();
      await c.env.DB.batch([
        c.env.DB.prepare(`DELETE FROM sessions WHERE user_id=? AND (org_id=? OR ${SCOPE_LIKE})`).bind(u.id, m.orgId, m.orgId),
        c.env.DB.prepare(`DELETE FROM handoffs WHERE user_id=? AND (org_id=? OR ${SCOPE_LIKE})`).bind(u.id, m.orgId, m.orgId),
        c.env.DB.prepare('DELETE FROM push_subs WHERE user_id=? AND org_id=?').bind(u.id, m.orgId),
        ...(joined && joined.role !== 'owner' ? [
          c.env.DB.prepare(`UPDATE members SET status='removed', removed_at=? WHERE org_id=? AND user_id=?`).bind(nowIso(), m.orgId, u.id),
          c.env.DB.prepare(`DELETE FROM site_members WHERE user_id=? AND site_id IN (SELECT id FROM sites WHERE org_id=?)`).bind(u.id, m.orgId),
        ] : []),
      ]);
    }
  }
  await audit(c.env, m.orgId, c.get('me').id, 'invite.' + act, inv.email, inv.role);
  if (act === 'cancel') return c.json({ ok: true });
  const token = randomToken(24);
  await c.env.DB.prepare('INSERT INTO invites (token_hash,org_id,email,role,site_ids,created_by,expires_at,name,title) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(await sha256(token), m.orgId, inv.email, inv.role, inv.site_ids, c.get('me').id, new Date(Date.now() + 7 * 864e5).toISOString(), inv.name, inv.title).run();
  return c.json({ ok: true, link: `${new URL(c.req.url).origin}/?invite=${token}` });
});

// 기존 구성원에게 다시 로그인 링크(휴대폰 바꿈·로그아웃). 등급은 그대로.
app.post('/api/members/:userId/login-link', async (c) => {
  const m = mem(c, 'admin');
  const uid = c.req.param('userId');
  // 링크로 들어온 관리자도 '다른 직원'의 재로그인 링크는 만들 수 있다(분실 복구). 자기 자신 링크는 범위 우회라 막음.
  if (c.get('scope') && uid === c.get('me').id) throw new HttpError(403, '링크로 들어온 상태에서는 내 로그인 링크를 만들 수 없습니다.');
  const t = await c.env.DB.prepare(`SELECT m.role, u.email FROM members m JOIN users u ON u.id=m.user_id WHERE m.org_id=? AND m.user_id=? AND m.status='active'`).bind(m.orgId, uid).first<any>();
  if (!t) throw new HttpError(404, '구성원을 찾을 수 없습니다.');
  // 소유자는 다른 공동 소유자의 재로그인 링크도 만들 수 있다(분실 복구, 당사자 알림). 관리자는 아래 등급에게만.
  if (uid !== c.get('me').id && m.role !== 'owner' && ROLE_RANK[t.role as Role] >= ROLE_RANK[m.role]) throw new HttpError(403, '같은 등급 이상에게는 링크를 만들 수 없습니다.');
  // 다른 회사에도 있는 소유자·관리자(회장·그룹 대표 등)의 링크는 이 회사 소유자도 못 만든다 — 계열사 대표가 회장 행세하는 길 막기. 본인은 메일 로그인·다른 소유자로 복구.
  if (uid !== c.get('me').id) {
    // 이 회사 등급을 내려 두고 링크를 만드는 우회도 막음: 다른 회사에서 소유자·관리자이거나, 여기서 소유자·관리자이면서 다른 회사에도 있으면 거부
    const elsewhere = await c.env.DB.prepare(`SELECT COUNT(*) AS n, SUM(CASE WHEN role IN ('owner','admin') THEN 1 ELSE 0 END) AS boss FROM members WHERE user_id=? AND status='active' AND org_id<>?`).bind(uid, m.orgId).first<any>();
    if (elsewhere?.boss || (elsewhere?.n && (t.role === 'owner' || t.role === 'admin'))) throw new HttpError(403, '다른 회사에도 있는 소유자·관리자의 로그인 링크는 만들 수 없습니다. 본인이 메일 코드로 로그인해 주세요.');
  }
  const token = randomToken(24);
  await c.env.DB.prepare('INSERT INTO invites (token_hash,org_id,email,role,site_ids,created_by,expires_at) VALUES (?,?,?,?,?,?,?)')
    // 다른 사람용 링크는 하루만 유효 + 당사자에게 알림(관리자가 직원 행세하는 것 막기, 세정 베타)
    .bind(await sha256(token), m.orgId, t.email, t.role, '[]', c.get('me').id, new Date(Date.now() + (uid === c.get('me').id ? 7 : 1) * 864e5).toISOString()).run();
  await audit(c.env, m.orgId, c.get('me').id, 'member.link', t.email, uid === c.get('me').id ? 'self' : 'for-other');
  if (uid !== c.get('me').id) await later(c, notify(c.env, m.orgId, [], { title: '[보안] 내 로그인 링크가 만들어졌습니다', body: `${c.get('me').name || '관리자'}님이 내 계정 로그인 링크를 만들었습니다. 본인이 요청하지 않았다면 소유자에게 알려 주세요.`, url: '/#home', tag: 'link-' + uid, urgent: true }, 'test', `link:${uid}:${Date.now()}`, uid));
  return c.json({ ok: true, link: `${new URL(c.req.url).origin}/?invite=${token}` });
});

app.patch('/api/members/:userId', async (c) => {
  const m = mem(c, 'admin');
  const me = c.get('me');
  const uid = c.req.param('userId');
  const b = await body(c);
  const target = await c.env.DB.prepare('SELECT role, title FROM members WHERE org_id=? AND user_id=?').bind(m.orgId, uid).first<any>();
  if (!target) throw new HttpError(404, '구성원을 찾을 수 없습니다.');
  const role = (b.role ?? target.role) as Role;
  if (!['owner', 'admin', 'member', 'viewer'].includes(role)) throw bad('등급을 확인해 주세요.');
  if (m.role !== 'owner' && (target.role === 'owner' || target.role === 'admin' || role === 'owner' || role === 'admin')) throw new HttpError(403, '관리자·소유자 등급은 소유자만 바꿀 수 있습니다.');
  if (target.role === 'owner' && role !== 'owner') await ensureAnotherOwner(c, m.orgId, uid);
  if (b.title !== undefined && findSensitive(String(b.title)).length) throw new HttpError(422, '직함에 넣을 수 없는 정보가 있습니다.');
  await c.env.DB.prepare("UPDATE members SET role=?, title=?, ops=CASE WHEN ?='admin' THEN ops ELSE 0 END WHERE org_id=? AND user_id=?")
    .bind(role, b.title !== undefined ? str(b.title, 30, '직함', false) : (target.title ?? ''), role, m.orgId, uid).run();
  await audit(c.env, m.orgId, me.id, 'member.role', uid, `${target.role}→${role}`);
  return c.json({ ok: true });
});

async function ensureAnotherOwner(c: C, orgId: string, uid: string) {
  const n = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM members WHERE org_id=? AND role='owner' AND status='active' AND user_id<>?`).bind(orgId, uid).first<any>();
  if (!n || n.n < 1) throw bad('소유자가 한 명은 있어야 합니다.');
}

// 회수: 구성원에서 빼면 다음 요청부터 바로 막힌다. 쓴 일보는 회사에 남는다.
app.delete('/api/members/:userId', async (c) => {
  const m = mem(c, 'admin');
  const uid = c.req.param('userId');
  const target = await c.env.DB.prepare('SELECT role, title FROM members WHERE org_id=? AND user_id=?').bind(m.orgId, uid).first<any>();
  if (!target) throw new HttpError(404, '구성원을 찾을 수 없습니다.');
  if (m.role !== 'owner' && (target.role === 'owner' || target.role === 'admin')) throw new HttpError(403, '관리자·소유자는 소유자만 뺄 수 있습니다.');
  if (target.role === 'owner') await ensureAnotherOwner(c, m.orgId, uid);
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE members SET status='removed', removed_at=? WHERE org_id=? AND user_id=?`).bind(nowIso(), m.orgId, uid),
    c.env.DB.prepare(`DELETE FROM site_members WHERE user_id=? AND site_id IN (SELECT id FROM sites WHERE org_id=?)`).bind(uid, m.orgId),
    c.env.DB.prepare(`DELETE FROM sessions WHERE user_id=? AND org_id=?`).bind(uid, m.orgId),
    // 아직 안 쓴 초대·로그인 링크도 무효(내보낸 사람이 옛 링크로 다시 들어오지 못하게)
    c.env.DB.prepare(`DELETE FROM invites WHERE org_id=? AND email=(SELECT email FROM users WHERE id=?)`).bind(m.orgId, uid),
  ]);
  // 그 회사 알림을 받던 휴대폰 구독도 지운다(퇴사자 휴대폰에 회사 알림이 가지 않게). 다른 회사 일은 그 사람이 앱을 열면 다시 등록된다.
  const stay = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM members WHERE user_id=? AND status='active'`).bind(uid).first<any>();
  if (!stay?.n) await c.env.DB.prepare('DELETE FROM push_subs WHERE user_id=?').bind(uid).run();
  else await c.env.DB.prepare(`DELETE FROM push_subs WHERE user_id=? AND (org_id IS NULL OR instr(',' || org_id || ',', ',' || ? || ',')>0)`).bind(uid, m.orgId).run();
  await audit(c.env, m.orgId, c.get('me').id, 'member.remove', uid);
  return c.json({ ok: true });
});

// ───────── 내보내기·감사 기록 ─────────
const csvCell = (v: unknown) => {
  let s = String(v ?? '');
  if (/^[=+\-@]/.test(s)) s = "'" + s; // 엑셀 수식 주입 방지
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

app.get('/api/export/dailies.csv', async (c) => {
  const m = await opsOnly(c);
  const q = c.req.query();
  const where = ['d.org_id=?', 'd.hidden=0'];
  const args: unknown[] = [m.orgId];
  if (q.site) { where.push('d.site_id=?'); args.push(q.site); }
  if (q.from && isDay(q.from)) { where.push('d.day>=?'); args.push(q.from); }
  if (q.to && isDay(q.to)) { where.push('d.day<=?'); args.push(q.to); }
  const rows = (await c.env.DB.prepare(`${DAILY_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.name, d.day LIMIT 5000`).bind(...args).all<any>()).results;
  const keys: string[] = [];
  for (const r of rows) for (const k of Object.keys(parseJson(r.summary, {}))) if (!keys.includes(k)) keys.push(k);
  const head = ['현장', '날짜', '작성자', '상태', '표시', ...keys, '빠진 것', '원문', '승인자', '사유'];
  const st: Record<string, string> = { pending: '확인 대기', approved: '승인', returned: '반려' };
  const lines = [head.map(csvCell).join(',')].concat(rows.map((r) => {
    const s = parseJson<Record<string, string>>(r.summary, {});
    return [r.site_name, r.day, r.author_name, st[r.state], String(r.tags || '').replace(/,/g, ' '), ...keys.map((k) => s[k] || ''), r.missing.replace(/\|/g, ', '), r.raw, r.reviewer_name || '', r.review_note].map(csvCell).join(',');
  }));
  await audit(c.env, m.orgId, c.get('me').id, 'export.dailies', '', `${rows.length}건`);
  return new Response('﻿' + lines.join('\r\n'), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="dailies-${kstDay()}.csv"`, 'Cache-Control': 'no-store' },
  });
});

// 회사 자료 전체 내보내기(다른 시스템으로 옮길 때). 소유자만. 사진은 목록만(본문은 /api/photos/:id).
app.get('/api/export/all.json', async (c) => {
  const m = mem(c, 'owner');
  const q = (sql: string) => c.env.DB.prepare(sql).bind(m.orgId).all<any>().then((r) => r.results);
  const out = {
    format: 'field-app-export', version: 1, exportedAt: nowIso(),
    org: await c.env.DB.prepare('SELECT id, name, created_at FROM orgs WHERE id=?').bind(m.orgId).first(),
    members: await q(`SELECT u.id, u.name, u.email, m.role, m.status, m.title, m.created_at, m.removed_at FROM members m JOIN users u ON u.id=m.user_id WHERE m.org_id=?`),
    kinds: (await q('SELECT * FROM kinds WHERE org_id=?')).map((k: any) => ({ ...k, items: parseJson(k.items, []), checks: parseJson(k.checks, []) })),
    sites: await q('SELECT * FROM sites WHERE org_id=?'),
    siteMembers: await q('SELECT x.* FROM site_members x JOIN sites s ON s.id=x.site_id WHERE s.org_id=?'),
    dailies: (await q('SELECT * FROM dailies WHERE org_id=? ORDER BY day, created_at')).map((d: any) => ({ ...d, summary: parseJson(d.summary, {}), tags: String(d.tags || '').split(',').filter(Boolean) })),
    visits: await q('SELECT * FROM visits WHERE org_id=? ORDER BY created_at'),
    photos: await q('SELECT id, daily_id, visit_id, kind, mime, bytes, caption, author_id, created_at FROM photos WHERE org_id=?'),
    decisions: await q('SELECT * FROM decisions WHERE org_id=?'),
    deadlines: await q('SELECT * FROM deadlines WHERE org_id=?'),
    revisions: await q('SELECT r.* FROM daily_revisions r JOIN dailies d ON d.id=r.daily_id WHERE d.org_id=? ORDER BY r.saved_at'),
    audit: await q('SELECT * FROM audit WHERE org_id=? ORDER BY id'),
  };
  await audit(c.env, m.orgId, c.get('me').id, 'export.all', '', `일보 ${out.dailies.length}건`);
  return new Response(JSON.stringify(out, null, 1), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="company-${kstDay()}.json"`, 'Cache-Control': 'no-store' } });
});

app.get('/api/audit', async (c) => {
  const m = await opsOnly(c);
  const rows = (await c.env.DB.prepare(`SELECT a.action, a.target, a.detail, a.at, u.name FROM audit a LEFT JOIN users u ON u.id=a.user_id WHERE a.org_id=? ORDER BY a.id DESC LIMIT 200`).bind(m.orgId).all<any>()).results;
  return c.json(rows);
});

// ───────── 사진·서명 ─────────
const PHOTO_MAX = 600 * 1024, PHOTO_PER_DAILY = 40;
const IMG_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const blobBytes = (v: any) => (v instanceof Uint8Array ? v : new Uint8Array(v));

async function addPhoto(c: C, orgId: string, dailyId: string, mime: string, data: ArrayBuffer, kind: 'photo' | 'sign', caption = '', visitId: string | null = null) {
  if (!IMG_TYPES.includes(mime)) throw bad('사진 형식(JPG·PNG·WEBP)만 올릴 수 있습니다.');
  if (data.byteLength > PHOTO_MAX) throw bad('사진이 너무 큽니다(600KB까지). 앱에서 줄여 다시 올려 주세요.');
  // 서명은 사진 한도와 따로 센다(AS 하루 방문이 많아도 서명 때문에 막히지 않게)
  const n = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM photos WHERE daily_id=? AND kind=?').bind(dailyId, kind).first<any>();
  const cap = kind === 'sign' ? 300 : PHOTO_PER_DAILY;
  if (n.n >= cap) throw bad(kind === 'sign' ? '오늘 서명이 너무 많습니다. 관리자에게 알려 주세요.' : `일보 하나에 사진은 ${PHOTO_PER_DAILY}장까지입니다.`);
  if (caption && findSensitive(caption).length) throw new HttpError(422, '사진 설명에 넣을 수 없는 정보가 있습니다.');
  const id = newId('p_');
  await c.env.DB.prepare('INSERT INTO photos (id,org_id,daily_id,visit_id,kind,mime,data,bytes,caption,author_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, orgId, dailyId, visitId, kind, mime, data, data.byteLength, caption.slice(0, 200), c.get('me').id, nowIso()).run();
  return id;
}

// 사진 올리기: 오늘 일보에 붙인다(일보가 없으면 만든다). 여러 장은 한 장씩 보낸다.
app.post('/api/photos', async (c) => {
  const m = mem(c, 'member');
  const form = await c.req.formData().catch(() => null);
  if (!form) throw bad('사진을 골라 주세요.');
  const file = form.get('file') as unknown as File | null;
  if (!file || typeof file === 'string') throw bad('사진을 골라 주세요.');
  const clientId = form.get('clientId');
  const prev = await seenClient(c, m.orgId, clientId);
  if (prev) return c.json({ ok: true, id: prev, duplicate: true });
  const siteId = String(form.get('siteId') || '');
  const day = String(form.get('day') || '') || kstDay();
  const caption = str(String(form.get('caption') || ''), 200, '사진 설명', false);
  let daily = await dayDaily(c, m.orgId, siteId, day, c.get('me').id);
  if (!daily) {
    const r = await saveDaily(c, siteId, day, caption || '(사진)', []);
    daily = { id: r.id };
  } else {
    const acc = await siteAccess(c, siteId);
    if (!acc.canWrite) throw new HttpError(403, '이 현장에 쓸 권한이 없습니다.');
    if (caption) await saveDaily(c, siteId, day, '사진: ' + caption, []);
  }
  const id = await addPhoto(c, m.orgId, daily.id, file.type, await file.arrayBuffer(), 'photo', caption);
  await rememberClient(c, m.orgId, clientId, id);
  return c.json({ ok: true, id, dailyId: daily.id });
});

app.get('/api/photos/:id', async (c) => {
  const m = mem(c);
  const p = await c.env.DB.prepare('SELECT p.*, d.site_id, d.hidden, d.author_id AS daily_author FROM photos p JOIN dailies d ON d.id=p.daily_id WHERE p.id=? AND p.org_id=?').bind(c.req.param('id'), m.orgId).first<any>();
  if (!p || (p.hidden && !(await isOps(c, m)))) throw new HttpError(404, '사진을 찾을 수 없습니다.');
  const acc = await siteAccess(c, p.site_id);
  if (!acc.canSee && p.daily_author !== c.get('me').id) throw new HttpError(403, '볼 권한이 없습니다.');
  return new Response(blobBytes(p.data), { headers: { 'Content-Type': p.mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" } });
});

app.get('/api/dailies/:id/photos', async (c) => {
  const m = mem(c);
  const d = await c.env.DB.prepare('SELECT site_id, author_id, hidden FROM dailies WHERE id=? AND org_id=?').bind(c.req.param('id'), m.orgId).first<any>();
  if (!d || (d.hidden && !(await isOps(c, m)))) throw new HttpError(404, '일보를 찾을 수 없습니다.');
  const acc = await siteAccess(c, d.site_id);
  if (!acc.canSee && d.author_id !== c.get('me').id) throw new HttpError(403, '볼 권한이 없습니다.');
  const rows = (await c.env.DB.prepare('SELECT id, kind, caption, visit_id AS visitId, created_at AS at FROM photos WHERE daily_id=? ORDER BY created_at').bind(c.req.param('id')).all<any>()).results;
  const visits = (await c.env.DB.prepare('SELECT id, place, arrived_at AS arrivedAt, done_at AS doneAt, body, result, revisit_day AS revisitDay, parts, signer, no_sign_reason AS noSignReason FROM visits WHERE daily_id=? ORDER BY arrived_at').bind(c.req.param('id')).all<any>()).results;
  return c.json({ photos: rows, visits });
});

// ───────── AS 방문: 한 방문 = 한 카드. 오늘 AS 일보에 한 줄로 덧붙는다 ─────────
const RESULT_KO: Record<string, string> = { done: '완료', revisit: '재방문', quote: '견적' };
app.post('/api/visits', async (c) => {
  const m = mem(c, 'member');
  const b = await body(c);
  const prev = await seenClient(c, m.orgId, b.clientId);
  if (prev) return c.json({ ok: true, id: prev, duplicate: true });
  const siteId = String(b.siteId || '');
  const place = str(b.place, 80, '장소');
  const text = str(b.body, 2000, '내용', false);
  const result = ['done', 'revisit', 'quote'].includes(b.result) ? b.result : 'done';
  const revisitDay = str(b.revisitDay, 10, '재방문 날짜', false);
  if (revisitDay && !isDay(revisitDay)) throw bad('재방문 날짜를 확인해 주세요.');
  if (result === 'revisit' && !revisitDay) throw bad('재방문 날짜를 골라 주세요.');
  if (revisitDay && revisitDay < kstDay()) throw bad('재방문 날짜는 오늘 이후로 골라 주세요.');
  const parts = str(b.parts, 200, '부품', false);
  const signer = str(b.signer, 30, '확인자', false);
  const noSign = str(b.noSignReason, 60, '서명 못 받은 이유', false);
  if (signer && findSensitive(signer).length) throw new HttpError(422, '확인자 칸에는 이름(또는 "고객")만 적어 주세요.');
  const sign = typeof b.sign === 'string' ? b.sign : '';
  if (!sign && !noSign) throw bad('고객 서명을 받거나, 못 받은 이유를 골라 주세요.');
  let signBytes: ArrayBuffer | null = null;
  if (sign) {
    const mm = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(sign);
    if (!mm || mm[1].length > 200_000) throw bad('서명 그림을 다시 그려 주세요.');
    const bin = atob(mm[1]);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    signBytes = u.buffer;
  }
  const day = typeof b.day === 'string' && isDay(b.day) ? b.day : kstDay(); // 어제 밤 방문·지난 날 반려 보완은 그 날짜로(30일 안)
  const arrivedAt = typeof b.arrivedAt === 'string' && /^\d{2}:\d{2}$/.test(b.arrivedAt) ? b.arrivedAt : kstTime();
  const line = [`${place}`, `결과 ${RESULT_KO[result]}${result === 'revisit' ? ` ${revisitDay}` : ''}`, text, parts && `부품 ${parts}`,
    sign ? `확인 ${signer || '고객'}(서명)` : `서명 없음(${noSign})`].filter(Boolean).join(' / ');
  // 안전 판별은 기사가 쓴 본문·장소만 본다('서명 없음' 같은 양식 말이 부정으로 읽히지 않게)
  const safeVisit = autoTags(`${place} ${text}`).includes('안전') || autoTags(text).includes('안전') || autoTags(`${place}에서 ${text}`).includes('안전') || (Array.isArray(b.tags) && b.tags.includes('안전'));
  const r = await saveDaily(c, siteId, day, line, safeVisit ? [...new Set([...(Array.isArray(b.tags) ? b.tags : []), '안전'])] : b.tags);
  if (r.site.kind_id) {
    const k = await c.env.DB.prepare('SELECT mode FROM kinds WHERE id=?').bind(r.site.kind_id).first<any>();
    if (k?.mode !== 'as') { /* 시공 현장에서도 방문 기록은 허용(하자 처리 등) */ }
  }
  const id = newId('v_');
  await c.env.DB.prepare(`INSERT INTO visits (id,org_id,daily_id,place,arrived_at,done_at,body,result,revisit_day,parts,signer,no_sign_reason,author_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(id, m.orgId, r.id, place, arrivedAt, kstTime(), text, result, revisitDay, parts, signer, sign ? '' : noSign, c.get('me').id, nowIso()).run();
  if (signBytes) await addPhoto(c, m.orgId, r.id, 'image/png', signBytes, 'sign', `${place} 확인`, id);
  await rememberClient(c, m.orgId, b.clientId, id);
  if (safeVisit) await later(c, notify(c.env, m.orgId, ['owner', 'ops', `boss:${r.site.id}`], { title: `[안전] ${r.site.name}`, body: line.slice(0, 120), url: `/#d-${r.id}`, tag: 'safety-' + r.id, urgent: true }, 'safety', `safety:${id}`));
  else await later(c, aiSafety(c, m.orgId, r.id, r.site.name, line));
  return c.json({ ok: true, id, dailyId: r.id, tags: r.tags });
});

// 최근 다녀온 장소(칩으로 한 번에 고르기)
app.get('/api/visits/places', async (c) => {
  const m = mem(c, 'member');
  const rows = (await c.env.DB.prepare(`SELECT v.place, MAX(v.created_at) AS last FROM visits v JOIN dailies d ON d.id=v.daily_id
    WHERE v.org_id=? AND v.author_id=? AND (? = '' OR d.site_id=?) GROUP BY v.place ORDER BY last DESC LIMIT 8`)
    .bind(m.orgId, c.get('me').id, c.req.query('site') || '', c.req.query('site') || '').all<any>()).results;
  return c.json(rows.map((r) => r.place));
});

// ───────── 관리자 처리함: 확인할 것만, 표시 있는 것 먼저 ─────────
async function approvableWhere(c: C, m: { orgId: string; role: Role }) {
  const admin = (await isOps(c, m));
  return { admin, cond: admin ? '1' : 'd.site_id IN (SELECT site_id FROM site_members WHERE user_id=? AND can_approve=1)', args: admin ? [] : [c.get('me').id] };
}

app.get('/api/inbox', async (c) => {
  const m = mem(c, 'member');
  const me = c.get('me');
  const w = await approvableWhere(c, m);
  const q = c.req.query();
  if (q.mine === '1' && w.admin && (await c.env.DB.prepare('SELECT 1 FROM site_members sm JOIN sites s ON s.id=sm.site_id WHERE sm.user_id=? AND s.org_id=?').bind(me.id, m.orgId).first())) { w.cond = 'd.site_id IN (SELECT site_id FROM site_members WHERE user_id=?)'; w.args = [me.id]; } // 배정이 하나도 없으면 전체
  if (q.site) { w.cond += ' AND d.site_id=?'; w.args = [...w.args, q.site]; }
  const selfOk = m.role === 'owner' ? 1 : 0;
  const sql = c.env.DB.prepare(`SELECT d.id, d.day, d.raw, d.tags, d.state, d.updated_at, s.name AS site, s.id AS siteId, a.name AS author,
      (SELECT COUNT(*) FROM photos p WHERE p.daily_id=d.id AND p.kind='photo') AS photo_count,
      (SELECT COUNT(*) FROM visits v WHERE v.daily_id=d.id) AS visit_count
    FROM dailies d JOIN sites s ON s.id=d.site_id JOIN users a ON a.id=d.author_id
    WHERE d.org_id=? AND d.state='pending' AND d.hidden=0 AND (d.author_id!=? OR ?) AND ${w.cond}
    AND (d.tags!='') = ? ORDER BY CASE WHEN d.tags LIKE '%안전%' THEN 0 WHEN d.tags!='' THEN 1 ELSE 2 END, d.day DESC, d.updated_at DESC LIMIT 200`);
  // 표시 있는 것 200 + 표시 없는 것 200(표시 있는 글이 많아도 한꺼번에 승인할 글이 목록에 들어오게)
  const rows = [...(await sql.bind(m.orgId, me.id, selfOk, ...w.args, 1).all<any>()).results, ...(await sql.bind(m.orgId, me.id, selfOk, ...w.args, 0).all<any>()).results];
  return c.json(rows.map((r) => ({ id: r.id, day: r.day, site: r.site, siteId: r.siteId, author: r.author, preview: (() => { const ls = r.raw.split('\n'); const hot = ls.filter((l: string) => autoTags(l).includes('안전')); return (hot.length ? [...hot, ...ls.filter((l: string) => !hot.includes(l))] : ls).join('\n').slice(0, 240); })(), length: r.raw.length,
    tags: String(r.tags || '').split(',').filter(Boolean), photos: r.photo_count, visits: r.visit_count, updatedAt: r.updated_at })));
});

// 처리함 전체 수(목록은 200건씩) + 내가 써서 소유자가 확인할 건수 — 한 장·상황판 숫자와 같게
app.get('/api/inbox/count', async (c) => {
  const m = mem(c, 'member');
  const me = c.get('me');
  const w = await approvableWhere(c, m);
  const q = c.req.query();
  if (q.mine === '1' && w.admin && (await c.env.DB.prepare('SELECT 1 FROM site_members sm JOIN sites s ON s.id=sm.site_id WHERE sm.user_id=? AND s.org_id=?').bind(me.id, m.orgId).first())) { w.cond = 'd.site_id IN (SELECT site_id FROM site_members WHERE user_id=?)'; w.args = [me.id]; }
  const selfOk = m.role === 'owner' ? 1 : 0;
  const r = await c.env.DB.prepare(`SELECT SUM(CASE WHEN d.author_id!=? OR ? THEN 1 ELSE 0 END) AS total, SUM(CASE WHEN d.author_id=? AND NOT ? THEN 1 ELSE 0 END) AS own
    FROM dailies d WHERE d.org_id=? AND d.state='pending' AND d.hidden=0 AND ${w.cond}`).bind(me.id, selfOk, me.id, selfOk, m.orgId, ...w.args).first<any>();
  return c.json({ total: r?.total ?? 0, own: r?.own ?? 0, limit: 200 });
});

// 한꺼번에 승인(반려는 사유가 필요해 한 건씩)
app.post('/api/review/bulk', async (c) => {
  const m = mem(c, 'member');
  const me = c.get('me');
  const b = await body(c);
  const ids: string[] = (Array.isArray(b.ids) ? b.ids : []).map(String).slice(0, 200);
  if (!ids.length) throw bad('승인할 일보를 골라 주세요.');
  const w = await approvableWhere(c, m);
  let ok = 0; const skipped: string[] = [];
  for (const id of ids) {
    const d = await c.env.DB.prepare(`SELECT d.id, d.author_id, d.tags, d.updated_at FROM dailies d WHERE d.id=? AND d.org_id=? AND d.state='pending' AND d.hidden=0 AND ${w.cond}`).bind(id, m.orgId, ...w.args).first<any>();
    // 안전 표시 일보는 한 건씩 읽고 승인. 불러온 뒤 내용이 바뀐 일보(seen 시각과 다름)도 건너뜀.
    const seen = b.seen && typeof b.seen === 'object' ? b.seen[id] : undefined;
    if (!d || (d.author_id === me.id && m.role !== 'owner') || String(d.tags || '').includes('안전') || (seen && seen !== d.updated_at)) { skipped.push(id); continue; }
    await c.env.DB.prepare(`UPDATE dailies SET state='approved', reviewer_id=?, review_note='', reviewed_at=?, updated_at=? WHERE id=?`).bind(me.id, nowIso(), nowIso(), id).run();
    await audit(c.env, m.orgId, me.id, 'daily.approve', id, '한꺼번에');
    ok++;
  }
  return c.json({ ok: true, approved: ok, skipped });
});

// 잘못 올린 일보 숨기기(지우지 않음, 기록 남김)
app.post('/api/dailies/:id/hide', async (c) => {
  const m = await opsOnly(c);
  const b = await body(c);
  const hidden = b.hidden === false ? 0 : 1;
  const reason = str(b.reason, 100, '이유');
  if (findSensitive(reason).length) throw new HttpError(422, '이유에 넣을 수 없는 정보가 있습니다.');
  const cur = await c.env.DB.prepare('SELECT tags FROM dailies WHERE id=? AND org_id=?').bind(c.req.param('id'), m.orgId).first<any>();
  // 세정 19차: 사고 기록은 대표도 숨기지 못한다(잘못 쓴 사고는 '오보' 사유를 덧붙임)
  if (hidden && String(cur?.tags || '').includes('안전')) throw new HttpError(403, '안전 표시가 있는 일보는 숨길 수 없습니다. 잘못 쓴 것이면 덧붙여 바로잡아 주세요.');
  const r = await c.env.DB.prepare('UPDATE dailies SET hidden=?, updated_at=? WHERE id=? AND org_id=?').bind(hidden, nowIso(), c.req.param('id'), m.orgId).run();
  if (!r.meta.changes) throw new HttpError(404, '일보를 찾을 수 없습니다.');
  await audit(c.env, m.orgId, c.get('me').id, hidden ? 'daily.hide' : 'daily.unhide', c.req.param('id'), reason);
  return c.json({ ok: true });
});

// ───────── 대표 하루 한 장: 내가 소유자·관리자인 회사 전부 ─────────
app.get('/api/overview', async (c) => {
  const me = c.get('me');
  const today = kstDay();
  // 대표 보고(level=final): 운영이 확정(승인)한 것만
  const fin = c.req.query('level') === 'final';
  // 단, 사고는 운영 확정을 기다리지 않고 대표 판에 바로(세정 19차)
  const FIN = fin ? " AND (d.state='approved' OR d.tags LIKE '%안전%')" : '';
  const orgs = (await c.env.DB.prepare(`SELECT o.id, o.name, m.role FROM members m JOIN orgs o ON o.id=m.org_id WHERE m.user_id=? AND m.status='active' AND (m.role='owner' OR (m.role='admin' AND m.ops=1)) ORDER BY o.name`).bind(me.id).all<any>()).results
    .filter((o: any) => inScope(c, o.id));
  const out = [];
  for (const o of orgs) {
    const sites = (await c.env.DB.prepare(`SELECT id, name FROM sites WHERE org_id=? AND state='active' ORDER BY name`).bind(o.id).all<any>()).results;
    const got = (await c.env.DB.prepare(`SELECT d.id, d.site_id, d.state, d.tags, d.raw, d.people, d.updated_at, s.name AS site, u.name AS who FROM dailies d JOIN sites s ON s.id=d.site_id LEFT JOIN users u ON u.id=d.author_id WHERE d.org_id=? AND d.day=? AND d.hidden=0${FIN}`).bind(o.id, today).all<any>()).results;
    // 지난 날짜로 오늘 올라온 안전 건도 대표 한 장에(날짜 보완·늦은 보고)
    // 지난 사고: 사흘 안에 올라오거나 고친 것(금요일 저녁 사고가 월요일 한 장에 남게) + 2주 안 아직 승인 안 된 것
    const since = new Date(Date.now() - 3 * 864e5).toISOString();
    const lateWhere = `d.org_id=? AND d.day<? AND (d.created_at>=? OR d.updated_at>=? OR (d.state<>'approved' AND d.day>='${addDays(today, -14)}')) AND d.hidden=0 AND d.tags LIKE '%안전%'${FIN}`;
    const late = (await c.env.DB.prepare(`SELECT d.id, d.site_id, d.state, d.tags, d.raw, d.day, d.updated_at, s.name || ' (' || substr(d.day,6) || ')' AS site FROM dailies d JOIN sites s ON s.id=d.site_id WHERE ${lateWhere} ORDER BY d.updated_at DESC LIMIT 60`).bind(o.id, today, since, since).all<any>()).results;
    const lateTotal = (await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM dailies d WHERE ${lateWhere}`).bind(o.id, today, since, since).first<any>()).n;
    const active = new Set(sites.map((s: any) => s.id));
    const wrote = new Set(got.map((g: any) => g.site_id).filter((x: string) => active.has(x)));
    // 사람 단위: 진행 현장에 배정된 직원 중 오늘 안 쓴 사람(현장 하나에 여럿이면 현장 단위로는 안 보임)
    // 사람마다 한 번: 진행 현장에 배정된 직원 중 오늘 이 회사 어디에도 안 쓴 사람
    const quiet = (await c.env.DB.prepare(`SELECT u.name, MIN(s.name) AS site FROM site_members sm JOIN sites s ON s.id=sm.site_id JOIN users u ON u.id=sm.user_id
        JOIN members mm ON mm.org_id=s.org_id AND mm.user_id=sm.user_id AND mm.status='active' AND mm.role='member'
      WHERE s.org_id=? AND s.state='active' AND NOT EXISTS (SELECT 1 FROM dailies d WHERE d.org_id=s.org_id AND d.author_id=sm.user_id AND d.day=? AND d.hidden=0)
      GROUP BY u.id ORDER BY site, u.name`).bind(o.id, today).all<any>()).results;
    // 순서: 늦게 올린 사고(놓치기 쉬움) → 오늘 사고 → 나머지 신호
    // 사고 먼저, 그 안에서는 가장 최근에 쓰인 것부터(첫날 새 사고가 잘리지 않게)
    // 승인 등으로 처리된 건은 아래로(승인하며 바뀐 시각이 새 사고를 밀어내지 않게)
    const rank = (x: any) => (x.tags.includes('안전') ? 2 : 0) + (x.state !== 'approved' ? 1 : 0);
    const signalsAll = [...got, ...late].filter((g: any) => g.tags).map((g: any) => ({ id: g.id, site: g.site, at: g.updated_at || '', state: g.state, tags: String(g.tags).split(',').filter(Boolean), preview: (() => { const ls = g.raw.split('\n'); const hot = ls.filter((l: string) => autoTags(l).includes('안전')); return (hot.length ? hot.slice(-2) : ls.slice(-2)).join(' / '); })().replace(/\[\d{2}:\d{2}\]\s*/g, '').slice(-160) }))
      .sort((a: any, b: any) => rank(b) - rank(a) || (b.at > a.at ? 1 : b.at < a.at ? -1 : 0));
    const signals = signalsAll.slice(0, 60);
    const safetyTotal = got.filter((g: any) => String(g.tags).includes('안전')).length + lateTotal;
    const decAll = (await c.env.DB.prepare(`SELECT id, title, due, detail, status FROM decisions WHERE org_id=? AND status IN ('pending','hold') ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, CASE WHEN due='' THEN 1 ELSE 0 END, due, created_at`).bind(o.id).all<any>()).results;
    // 결정 대기 20 + 보류 10(보류가 대기에 밀려 사라지지 않게)
    const decisions = [...decAll.filter((d: any) => d.status === 'pending').slice(0, 20), ...decAll.filter((d: any) => d.status === 'hold').slice(0, 10)].map((d: any) => ({ ...d, detail: d.detail.slice(0, 160) }));
    // 오늘 결정된 안건(누가 무엇으로) — 다른 소유자가 바꾼 결정도 사라지지 않고 하루 동안 보임
    const decidedToday = (await c.env.DB.prepare(`SELECT d.id, d.title, d.status, u.name AS by FROM decisions d LEFT JOIN users u ON u.id=d.decided_by WHERE d.org_id=? AND d.status IN ('go','stop') AND d.decided_at>=? ORDER BY d.decided_at DESC LIMIT 10`).bind(o.id, new Date(Date.now() - 864e5).toISOString()).all<any>()).results;
    const dlAll = (await c.env.DB.prepare(`SELECT id, due, title FROM deadlines WHERE org_id=? AND status='open' AND due<=? ORDER BY due, created_at DESC`).bind(o.id, addDays(today, 7)).all<any>()).results;
    const overdue = dlAll.filter((d: any) => d.due < today);
    const upcoming = dlAll.filter((d: any) => d.due >= today);
    const soon = upcoming.filter((d: any) => d.due <= addDays(today, 1));
    const deadlines = [...overdue.slice(0, 10), ...soon.slice(0, 40), ...upcoming.filter((d: any) => d.due > addDays(today, 1)).slice(0, Math.max(5, 20 - soon.length))]; // 오늘·내일 마감은 잘리지 않게(40까지)
    const dueSoon = upcoming.filter((d: any) => d.due <= addDays(today, 1)).length;
    const pending = (await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM dailies WHERE org_id=? AND state='pending' AND hidden=0`).bind(o.id).first<any>()).n;
    // 현장 한 줄 판: 현장마다 오늘 일보 여부·안전·요청·확인 대기(문제 있는 현장 먼저, 60곳까지)
    // 지휘 계통: 소장이 확정한 현장 일보가 있으면 현장당 그 1건으로(확정 단계는 운영 확정분만)
    const reps = (await c.env.DB.prepare(`SELECT id, site_id, raw, people, tags, state FROM site_reports WHERE org_id=? AND day=?${fin ? " AND (state='approved' OR tags LIKE '%안전%')" : ''}`).bind(o.id, today).all<any>()).results;
    const board = sites.map((s: any) => { const g = got.filter((x: any) => x.site_id === s.id); const t = g.map((x: any) => String(x.tags));
      const rp = reps.find((x: any) => x.site_id === s.id);
      const lt = late.filter((x: any) => x.site_id === s.id);
      const gs = [...g].sort((a: any, b: any) => (b.updated_at > a.updated_at ? 1 : -1));
      const alarm = [...gs.filter((x: any) => String(x.tags).includes('안전')), ...lt][0] || gs.find((x: any) => /요청|부족/.test(String(x.tags))) || gs.find((x: any) => /지연|날씨/.test(String(x.tags)));
      // 한 줄: 지연이면 '날씨로 지연 · 어제 일부만 · ' 앞에 붙이고, 오늘 어디서 무엇을(마지막 글 줄)
      const lastLine = (r: any) => { if (!r) return ''; const ls = String(r.raw).split('\n').filter(Boolean).map((l) => l.replace(/^\[\d{2}:\d{2}\]\s*/, ''));
        const flag = ls.filter((l) => /^(오늘 진행: (?!정상)|어제 계획: (?!계획대로))/.test(l)).map((l) => l.replace(/^오늘 진행: /, '').replace(/^어제 계획: /, '어제 '));
        const work = ls.filter((l) => !/^(오늘 진행|어제 계획):/.test(l)).pop() || '';
        return [...new Set(flag), work].filter(Boolean).join(' · ').slice(0, 80); };
      return { id: s.id, name: s.name, wrote: g.length > 0, safety: t.filter((x: string) => x.includes('안전')).length + lt.length, req: t.filter((x: string) => /요청|부족/.test(x)).length, delay: t.filter((x: string) => /지연|날씨/.test(x)).length, pending: g.filter((x: any) => x.state === 'pending').length,
        who: [...new Set(gs.map((x: any) => x.who || ''))].filter(Boolean), dailyId: (alarm || gs[0])?.id || null, line: lastLine(alarm || gs[0]),
        ...(rp ? { reportId: rp.id, reportState: rp.state, wrote: true, people: rp.people, line: lastLine(rp), delay: String(rp.tags).includes('지연') ? 1 : 0, safety: Math.max(String(rp.tags).includes('안전') ? 1 : 0, t.filter((x: string) => x.includes('안전')).length + lt.length), proxy: String(rp.tags).includes('대신확정') }
          : { people: g.reduce((a: number, x: any) => a + (x.people || 0), 0), pre: g.length > 0 }) }; })
      .sort((a: any, b: any) => (b.safety - a.safety) || ((a.wrote ? 1 : 0) - (b.wrote ? 1 : 0)) || (b.req - a.req) || (b.delay - a.delay) || a.name.localeCompare(b.name)).slice(0, 80);
    out.push({ id: o.id, name: o.name, role: o.role, canDecide: o.role === 'owner', sites: sites.length, wrote: wrote.size,
      missing: sites.filter((s: any) => !wrote.has(s.id)).map((s: any) => s.name), pending, board, signals, decisions, deadlines,
      decisionsTotal: decAll.length, decisionsPending: decAll.filter((d: any) => d.status === 'pending').length, deadlinesTotal: dlAll.length, overdue: overdue.length,
      signalsTotal: got.filter((g: any) => g.tags).length + lateTotal, safetyTotal, dueSoon, decidedToday, quietPeople: quiet.slice(0, 30).map((q: any) => `${q.site} ${q.name}`), quietTotal: quiet.length });
  }
  return c.json({ today, orgs: out });
});

// ───────── 휴대폰 알림 켜기 ─────────
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /^push\.services\.mozilla\.com$/];
app.get('/api/push/key', (c) => c.json({ key: c.env.VAPID_PUBLIC || null }));
app.post('/api/push/subscribe', async (c) => {
  const b = await body(c);
  const endpoint = str(b.endpoint, 1000, '알림 주소');
  let u: URL;
  try { u = new URL(endpoint); } catch { throw bad('알림 주소가 올바르지 않습니다.'); }
  if (u.protocol !== 'https:' || !PUSH_HOSTS.some((r) => r.test(u.hostname))) throw bad('지원하지 않는 알림 서비스입니다.');
  const p256dh = str(b.keys?.p256dh, 200, '알림 키'), auth = str(b.keys?.auth, 100, '알림 키');
  const h = await sha256(endpoint);
  const owner = await c.env.DB.prepare('SELECT user_id FROM push_subs WHERE endpoint_hash=?').bind(h).first<any>();
  // 남의 이름으로 켜진 알림은 넘겨받지 않는다(공용 태블릿에서 열람자가 소유자 안전 알림을 가로채지 않게). 분실폰은 관리자 '로그인 끊기'가 구독을 지운다.
  if (owner && owner.user_id !== c.get('me').id) throw new HttpError(409, '이 휴대폰 알림은 다른 사람 이름으로 켜져 있습니다. 그 사람이 로그아웃한 뒤 다시 켜 주세요.');
  // 한 회사로 묶인 로그인(링크로 들어온 직원)에서 켠 알림은 그 회사 것만 받는다
  const sc = c.get('scope') ?? null;
  const scope = sc || null;
  await c.env.DB.prepare(`INSERT INTO push_subs (endpoint_hash,user_id,endpoint,p256dh,auth,created_at,org_id,skip_orgs) VALUES (?,?,?,?,?,?,?,'')
    ON CONFLICT(endpoint_hash) DO UPDATE SET user_id=excluded.user_id, p256dh=excluded.p256dh, auth=excluded.auth, org_id=excluded.org_id, skip_orgs='', created_at=excluded.created_at`).bind(h, c.get('me').id, endpoint, p256dh, auth, nowIso(), scope).run();
  await audit(c.env, c.get('mem')?.orgId ?? null, c.get('me').id, 'push.on', u.hostname);
  return c.json({ ok: true });
});
app.delete('/api/push/subscribe', async (c) => {
  const b = await body(c);
  await c.env.DB.prepare('DELETE FROM push_subs WHERE endpoint_hash=? AND user_id=?').bind(await sha256(String(b.endpoint || '')), c.get('me').id).run();
  return c.json({ ok: true });
});
app.post('/api/push/test', async (c) => {
  const n = await notify(c.env, c.get('mem')?.orgId ?? '', [], { title: '알림 시험', body: '이렇게 알림이 옵니다.', url: '/#home', tag: 'test', urgent: true }, 'test', `test:${Date.now()}`, c.get('me').id);
  return c.json({ ok: true, sent: n });
});

// 휴대폰 분실 등: 그 사람의 이 회사 로그인을 모두 끊는다
app.post('/api/members/:userId/logout', async (c) => {
  const m = mem(c, 'admin');
  const uid = c.req.param('userId');
  const t = await c.env.DB.prepare('SELECT role FROM members WHERE org_id=? AND user_id=?').bind(m.orgId, uid).first<any>();
  if (!t) throw new HttpError(404, '구성원을 찾을 수 없습니다.');
  if (m.role !== 'owner' && (t.role === 'owner' || t.role === 'admin')) throw new HttpError(403, '관리자·소유자는 소유자만 할 수 있습니다.');
  // 분실 폰은 다른 회사 화면을 보고 있을 수도 있다 → 그 사람의 모든 로그인과 그 폰들의 알림 구독을 끊는다(본인은 링크로 다시 들어옴)
  // 이 회사 화면에 있는 로그인은 끊고, 다른 회사 화면에 있는 로그인은 그 회사에 묶어 이 회사로 못 돌아오게 한다.
  // (다른 회사 일은 그 회사 관리자 몫. 회장처럼 여러 회사 소유자의 다른 회사 로그인·알림은 건드리지 않는다)
  // 이 회사 화면에 있는 로그인은 끊고(분실 폰), 다른 회사 화면에 있는 로그인은 범위에서 이 회사만 뺀다. 끊긴 사람은 구성원 [링크]로 복구(여러 회사 사람도 통과).
  const others0 = (await c.env.DB.prepare(`SELECT org_id FROM members WHERE user_id=? AND status='active' AND org_id<>?`).bind(uid, m.orgId).all<any>()).results.map((x: any) => x.org_id);
  const ss = (await c.env.DB.prepare('SELECT id_hash, org_id, scope_org FROM sessions WHERE user_id=?').bind(uid).all<any>()).results;
  const bossElse = !!(await c.env.DB.prepare(`SELECT 1 FROM members WHERE user_id=? AND status='active' AND org_id<>? AND role IN ('owner','admin')`).bind(uid, m.orgId).first());
  // 20회차: 끊는 사람이 권한을 가진 회사는 모두 뺀다(대표가 상무 분실폰을 한 번에 끊게). 권한 없는 회사(다른 회사 관리자 몫)는 남긴다.
  const ctl = new Set<string>([m.orgId]);
  for (const o of others0) {
    const a = await c.env.DB.prepare(`SELECT (SELECT role FROM members WHERE org_id=? AND user_id=? AND status='active') AS me, (SELECT role FROM members WHERE org_id=? AND user_id=?) AS t`).bind(o, c.get('me').id, o, uid).first<any>();
    if (a?.me === 'owner' || (a?.me === 'admin' && !['owner', 'admin'].includes(a?.t))) ctl.add(o);
  }
  let ended = 0, kept = 0;
  for (const x of ss) {
    const list: string[] = x.scope_org ? String(x.scope_org).split(',') : others0.concat(m.orgId);
    if (!list.some((o) => ctl.has(o)) && !(x.org_id && ctl.has(x.org_id))) continue;
    const rest = list.filter((o) => !ctl.has(o) && others0.includes(o));
    if (rest.length) kept++;
    // 다른 회사에서 소유자·관리자인 사람(회장·그룹 대표)은 이 회사만 빼고 로그인을 남긴다(한 회사 관리자가 전 회사 로그아웃시키지 못하게)
    if (rest.length && bossElse) { await c.env.DB.prepare('UPDATE sessions SET scope_org=?, org_id=? WHERE id_hash=?').bind(rest.join(','), rest.includes(x.org_id) ? x.org_id : rest[0], x.id_hash).run(); continue; }
    if (!rest.length || !x.org_id || ctl.has(x.org_id)) { if (rest.length && x.org_id) { await c.env.DB.prepare('UPDATE sessions SET scope_org=?, org_id=? WHERE id_hash=?').bind(rest.join(','), rest[0], x.id_hash).run(); continue; } await c.env.DB.prepare('DELETE FROM sessions WHERE id_hash=?').bind(x.id_hash).run(); ended++; }
    else await c.env.DB.prepare('UPDATE sessions SET scope_org=?, org_id=? WHERE id_hash=?').bind(rest.join(','), rest.includes(x.org_id) ? x.org_id : rest[0], x.id_hash).run();
  }
  const r = { meta: { changes: ended } };
  await c.env.DB.prepare(`DELETE FROM invites WHERE org_id=? AND email=(SELECT email FROM users WHERE id=?)`).bind(m.orgId, uid).run();
  await c.env.DB.prepare('DELETE FROM handoffs WHERE user_id=?').bind(uid).run();
  const others = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM members WHERE user_id=? AND status='active' AND org_id<>?`).bind(uid, m.orgId).first<any>();
  if (!others?.n) await c.env.DB.prepare('DELETE FROM push_subs WHERE user_id=?').bind(uid).run();
  else {
    // 다른 회사에도 있는 사람: 이 회사에 묶인 구독은 지우고, 전 회사 구독은 이 회사 알림만 끊는다
    // 이 회사 알림을 받던 휴대폰(분실폰일 수 있음)의 구독은 통째로 지운다 — 다른 회사 사고도 분실폰에 가지 않게.
    // 로그인이 살아 있는 휴대폰은 앱을 열 때 화면이 남은 회사 목록으로 구독을 다시 등록한다.
    for (const o of ctl) {
      await c.env.DB.prepare(`DELETE FROM push_subs WHERE user_id=? AND org_id IS NOT NULL AND instr(',' || org_id || ',', ',' || ? || ',')>0`).bind(uid, o).run();
      // 메일 로그인 휴대폰(회사 묶임 없는 구독)도 이 회사 알림을 받던 폰이므로 지운다
      await c.env.DB.prepare(`DELETE FROM push_subs WHERE user_id=? AND org_id IS NULL AND instr(',' || skip_orgs || ',', ',' || ? || ',')=0`).bind(uid, o).run();
    }
  }
  await audit(c.env, m.orgId, c.get('me').id, 'member.logout', uid, `${r.meta.changes}개·회사 ${ctl.size}곳`);
  return c.json({ ok: true, ended: r.meta.changes, orgs: ctl.size, kept });
});

// 20회차: 본인이 지금 휴대폰에서 '다른 휴대폰 모두 로그아웃'(소유자 분실폰은 끊어 줄 사람이 없으므로)
app.post('/api/me/logout-others', async (c) => {
  const me = c.get('me');
  const r = await c.env.DB.prepare('DELETE FROM sessions WHERE user_id=? AND id_hash<>?').bind(me.id, c.get('sid')).run();
  // 알림 구독도 모두 지운다 — 지금 휴대폰은 앱을 열 때 다시 등록된다
  await c.env.DB.prepare('DELETE FROM push_subs WHERE user_id=?').bind(me.id).run();
  await c.env.DB.prepare('DELETE FROM handoffs WHERE user_id=?').bind(me.id).run();
  await audit(c.env, c.get('mem')?.orgId ?? null, me.id, 'me.logout_others', me.id, `${r.meta.changes}개`);
  return c.json({ ok: true, ended: r.meta.changes });
});

app.all('/api/*', () => { throw new HttpError(404, '없는 주소입니다.'); });

export { app };
export default { fetch: app.fetch, scheduled };
