import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import {
  type Env, type Vars, type Role, type C, ROLE_RANK, HttpError, bad, str, isDay, nowIso, kstDay,
  newId, randomToken, sha256, parseJson, audit,
} from './util';
import { findSensitive } from './sensitive';
import { DEFAULT_KINDS } from './templates';
import { tidyDaily } from './ai';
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
async function loginAs(c: C, email: string, name: unknown, invite?: unknown) {
  let user = await c.env.DB.prepare('SELECT * FROM users WHERE email=?').bind(email).first<any>();
  if (!user) {
    user = { id: newId('u_'), email, name: str(name, 40, '이름', false) || email.split('@')[0] };
    await c.env.DB.prepare('INSERT INTO users (id,email,name,created_at) VALUES (?,?,?,?)').bind(user.id, email, user.name, nowIso()).run();
  }
  let orgId: string | null = null;
  if (invite) {
    const inv = await validInvite(c, invite);
    if (inv.email !== email) throw bad('초대받은 이메일로 로그인해 주세요.');
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO members (org_id,user_id,role,status,created_at) VALUES (?,?,?,'active',?)
        ON CONFLICT(org_id,user_id) DO UPDATE SET role=excluded.role, status='active', removed_at=NULL`).bind(inv.org_id, user.id, inv.role, nowIso()),
      c.env.DB.prepare('UPDATE invites SET used_at=? WHERE token_hash=?').bind(nowIso(), inv.token_hash),
      ...parseJson<string[]>(inv.site_ids, []).map((sid) =>
        c.env.DB.prepare('INSERT OR IGNORE INTO site_members (site_id,user_id,can_approve) VALUES (?,?,0)').bind(sid, user.id)),
    ]);
    orgId = inv.org_id;
    await audit(c.env, orgId, user.id, 'member.join', user.id, inv.role);
  } else {
    const m = await c.env.DB.prepare(`SELECT org_id FROM members WHERE user_id=? AND status='active' ORDER BY created_at LIMIT 1`).bind(user.id).first<any>();
    orgId = m?.org_id ?? null;
  }
  const sid = randomToken();
  await c.env.DB.prepare('INSERT INTO sessions (id_hash,user_id,org_id,expires_at,created_at) VALUES (?,?,?,?,?)')
    .bind(await sha256(sid), user.id, orgId, new Date(Date.now() + SESSION_DAYS * 864e5).toISOString(), nowIso()).run();
  setCookie(c, COOKIE, sid, { httpOnly: true, secure: !devMode(c), sameSite: 'Lax', path: '/', maxAge: SESSION_DAYS * 86400 });
  await audit(c.env, orgId, user.id, 'auth.login');
  return c.json({ ok: true });
}

async function validInvite(c: C, token: unknown) {
  const inv = await c.env.DB.prepare('SELECT * FROM invites WHERE token_hash=?').bind(await sha256(String(token))).first<any>();
  if (!inv || inv.used_at || Date.parse(inv.expires_at) < Date.now()) throw bad('링크가 만료되었거나 이미 쓰였습니다. 관리자에게 새 링크를 받아 주세요.');
  return inv;
}

// 초대·로그인 링크 자체로 로그인(문자·카톡으로 받은 일회용 링크). 메일 서비스 없이도 쓸 수 있다.
app.post('/api/auth/link', async (c) => {
  const b = await body(c);
  const inv = await validInvite(c, str(b.invite, 100, '링크'));
  return loginAs(c, inv.email, b.name, b.invite);
});

// 최초 소유자 들어오기: 서버 비밀값 SETUP_TOKEN 을 아는 사람만. 소유자가 휴대폰을 바꿨을 때 복구용으로도 쓴다.
app.post('/api/auth/setup', async (c) => {
  const b = await body(c);
  const want = c.env.SETUP_TOKEN;
  if (!want || want.length < 24) throw new HttpError(404, '사용할 수 없습니다.');
  if ((await sha256(str(b.token, 200, '설치 키'))) !== (await sha256(want))) throw new HttpError(403, '설치 키가 맞지 않습니다.');
  const email = str(b.email, 200, '이메일').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('이메일 형식을 확인해 주세요.');
  return loginAs(c, email, b.name);
});

// ───────── 세션·권한 확인(매 요청마다 구성원 상태를 다시 본다 → 회수 즉시 반영) ─────────
app.use('/api/*', async (c, next) => {
  const p = new URL(c.req.url).pathname;
  if (['/api/auth/request', '/api/auth/verify', '/api/auth/link', '/api/auth/setup', '/api/health'].includes(p)) return next();
  const sid = getCookie(c, COOKIE);
  if (!sid) throw new HttpError(401, '로그인이 필요합니다.');
  const s = await c.env.DB.prepare(`SELECT s.id_hash, s.org_id, s.expires_at, u.id, u.email, u.name FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id_hash=?`)
    .bind(await sha256(sid)).first<any>();
  if (!s || Date.parse(s.expires_at) < Date.now()) { deleteCookie(c, COOKIE, { path: '/' }); throw new HttpError(401, '로그인이 필요합니다.'); }
  c.set('me', { id: s.id, email: s.email, name: s.name });
  c.set('sid', s.id_hash);
  if (s.org_id) {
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

app.get('/api/health', (c) => c.json({ ok: true }));

app.post('/api/auth/logout', async (c) => {
  await c.env.DB.prepare('DELETE FROM sessions WHERE id_hash=?').bind(c.get('sid')).run();
  deleteCookie(c, COOKIE, { path: '/' });
  return c.json({ ok: true });
});

app.get('/api/me', async (c) => {
  const me = c.get('me');
  const orgs = (await c.env.DB.prepare(`SELECT o.id, o.name, m.role FROM members m JOIN orgs o ON o.id=m.org_id WHERE m.user_id=? AND m.status='active' ORDER BY o.name`).bind(me.id).all<any>()).results;
  return c.json({ me, org: c.get('mem') ?? null, orgs, aiEnabled: !!c.env.ANTHROPIC_API_KEY, appName: c.env.APP_NAME || '현장일보' });
});

app.patch('/api/me', async (c) => {
  const b = await body(c);
  const name = str(b.name, 40, '이름');
  await c.env.DB.prepare('UPDATE users SET name=? WHERE id=?').bind(name, c.get('me').id).run();
  return c.json({ ok: true });
});

app.post('/api/me/org', async (c) => {
  const b = await body(c);
  const ok = await c.env.DB.prepare(`SELECT 1 FROM members WHERE org_id=? AND user_id=? AND status='active'`).bind(String(b.orgId || ''), c.get('me').id).first();
  if (!ok) throw new HttpError(403, '그 회사에 소속되어 있지 않습니다.');
  await c.env.DB.prepare('UPDATE sessions SET org_id=? WHERE id_hash=?').bind(b.orgId, c.get('sid')).run();
  return c.json({ ok: true });
});

// 회사 만들기: 만든 사람이 소유자. 기본 현장 유형 5개를 넣는다.
app.post('/api/orgs', async (c) => {
  const b = await body(c);
  const name = str(b.name, 60, '회사 이름');
  const me = c.get('me');
  const orgId = newId('o_');
  const t = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO orgs (id,name,created_at) VALUES (?,?,?)').bind(orgId, name, t),
    c.env.DB.prepare(`INSERT INTO members (org_id,user_id,role,status,title,created_at) VALUES (?,?,'owner','active',?,?)`).bind(orgId, me.id, str(b.title, 30, '직함', false), t),
    ...DEFAULT_KINDS.map((k) => c.env.DB.prepare('INSERT INTO kinds (id,org_id,name,items,checks,guide,created_at) VALUES (?,?,?,?,?,?,?)')
      .bind(newId('k_'), orgId, k.name, JSON.stringify(k.items), JSON.stringify(k.checks), k.guide, t)),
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
  const admin = ROLE_RANK[m.role] >= ROLE_RANK.admin;
  const sm = await c.env.DB.prepare('SELECT can_approve FROM site_members WHERE site_id=? AND user_id=?').bind(siteId, c.get('me').id).first<any>();
  const assigned = !!sm;
  const anyAssigned = assigned || !!(await c.env.DB.prepare('SELECT 1 FROM site_members WHERE site_id=? LIMIT 1').bind(siteId).first());
  const canSee = admin || m.role === 'viewer' || assigned || !anyAssigned;
  const canWrite = site.state !== 'closed' && (admin || (m.role === 'member' && (assigned || !anyAssigned)));
  const canApprove = admin || !!sm?.can_approve;
  return { site, canSee, canWrite, canApprove };
}

// ───────── 상황판 ─────────
app.get('/api/board', async (c) => {
  const m = mem(c);
  const me = c.get('me');
  const today = kstDay();
  const admin = ROLE_RANK[m.role] >= ROLE_RANK.admin;
  const deadlines = (await c.env.DB.prepare(`SELECT * FROM deadlines WHERE org_id=? AND status='open' ORDER BY due LIMIT 20`).bind(m.orgId).all<any>()).results;
  const decisions = admin ? (await c.env.DB.prepare(`SELECT id,title,biz,due,created_at FROM decisions WHERE org_id=? AND status='pending' ORDER BY CASE WHEN due='' THEN 1 ELSE 0 END, due, created_at LIMIT 20`).bind(m.orgId).all<any>()).results : [];
  const sites = (await c.env.DB.prepare(`SELECT s.id, s.name, s.state,
      (SELECT COUNT(*) FROM dailies d WHERE d.site_id=s.id AND d.day=?) AS today_count,
      (SELECT COUNT(*) FROM dailies d WHERE d.site_id=s.id AND d.state='pending') AS pending_count,
      (SELECT MAX(day) FROM dailies d WHERE d.site_id=s.id) AS last_day
    FROM sites s WHERE s.org_id=? AND s.state='active' ORDER BY s.name`).bind(today, m.orgId).all<any>()).results;
  const toReview = (await c.env.DB.prepare(`SELECT d.id, d.day, s.name AS site, u.name AS author FROM dailies d JOIN sites s ON s.id=d.site_id JOIN users u ON u.id=d.author_id
      WHERE d.org_id=? AND d.state='pending' AND (? OR d.site_id IN (SELECT site_id FROM site_members WHERE user_id=? AND can_approve=1))
      ORDER BY d.day DESC LIMIT 20`).bind(m.orgId, admin ? 1 : 0, me.id).all<any>()).results;
  const returned = (await c.env.DB.prepare(`SELECT d.id, d.day, s.name AS site, d.review_note FROM dailies d JOIN sites s ON s.id=d.site_id WHERE d.org_id=? AND d.author_id=? AND d.state='returned' ORDER BY d.day DESC LIMIT 10`)
    .bind(m.orgId, me.id).all<any>()).results;
  return c.json({ today, deadlines, decisions, sites, toReview, returned });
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
  return { name: str(b.name, 40, '양식 이름'), items, checks, guide: str(b.guide, 300, '정리 기준', false) };
}

app.post('/api/kinds', async (c) => {
  const m = mem(c, 'admin');
  const k = kindFields(await body(c));
  const id = newId('k_');
  await c.env.DB.prepare('INSERT INTO kinds (id,org_id,name,items,checks,guide,created_at) VALUES (?,?,?,?,?,?,?)')
    .bind(id, m.orgId, k.name, JSON.stringify(k.items), JSON.stringify(k.checks), k.guide, nowIso()).run();
  await audit(c.env, m.orgId, c.get('me').id, 'kind.create', id, k.name);
  return c.json({ ok: true, id });
});

app.patch('/api/kinds/:id', async (c) => {
  const m = mem(c, 'admin');
  const k = kindFields(await body(c));
  const r = await c.env.DB.prepare('UPDATE kinds SET name=?, items=?, checks=?, guide=? WHERE id=? AND org_id=?')
    .bind(k.name, JSON.stringify(k.items), JSON.stringify(k.checks), k.guide, c.req.param('id'), m.orgId).run();
  if (!r.meta.changes) throw new HttpError(404, '양식을 찾을 수 없습니다.');
  await audit(c.env, m.orgId, c.get('me').id, 'kind.update', c.req.param('id'), k.name);
  return c.json({ ok: true });
});

app.get('/api/sites', async (c) => {
  const m = mem(c);
  const me = c.get('me');
  const admin = ROLE_RANK[m.role] >= ROLE_RANK.admin;
  const rows = (await c.env.DB.prepare(`SELECT s.*, k.name AS kind_name, k.items, k.checks,
      (SELECT COUNT(*) FROM site_members x WHERE x.site_id=s.id) AS assigned_count,
      (SELECT can_approve FROM site_members x WHERE x.site_id=s.id AND x.user_id=?) AS my_approve,
      (SELECT COUNT(*) FROM site_members x WHERE x.site_id=s.id AND x.user_id=?) AS mine
    FROM sites s JOIN kinds k ON k.id=s.kind_id WHERE s.org_id=? ORDER BY CASE s.state WHEN 'active' THEN 0 WHEN 'planned' THEN 1 ELSE 2 END, s.name`)
    .bind(me.id, me.id, m.orgId).all<any>()).results;
  const out = rows.map((s) => {
    const open = s.assigned_count === 0;
    const canSee = admin || m.role === 'viewer' || s.mine > 0 || open;
    return {
      id: s.id, name: s.name, biz: s.biz, state: s.state, kindId: s.kind_id, kindName: s.kind_name,
      items: parseJson(s.items, []), checks: parseJson(s.checks, []),
      canSee, canWrite: s.state !== 'closed' && (admin || (m.role === 'member' && (s.mine > 0 || open))),
      canApprove: admin || !!s.my_approve,
    };
  }).filter((s) => s.canSee);
  return c.json(out);
});

app.post('/api/sites', async (c) => {
  const m = mem(c, 'admin');
  const b = await body(c);
  const name = str(b.name, 60, '현장 이름');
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
  await c.env.DB.prepare('UPDATE sites SET name=?, state=?, kind_id=?, biz=? WHERE id=?').bind(name, state, kindId, biz, site.id).run();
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
  const m = mem(c, 'admin');
  const siteId = c.req.param('id');
  if (!(await c.env.DB.prepare('SELECT 1 FROM sites WHERE id=? AND org_id=?').bind(siteId, m.orgId).first())) throw new HttpError(404, '현장을 찾을 수 없습니다.');
  const b = await body(c);
  const list: { userId: string; canApprove: boolean }[] = Array.isArray(b.members) ? b.members : [];
  const valid = new Set((await c.env.DB.prepare(`SELECT user_id FROM members WHERE org_id=? AND status='active'`).bind(m.orgId).all<any>()).results.map((r) => r.user_id));
  for (const x of list) if (!valid.has(x.userId)) throw bad('회사 구성원이 아닌 사람이 있습니다.');
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM site_members WHERE site_id=?').bind(siteId),
    ...list.map((x) => c.env.DB.prepare('INSERT INTO site_members (site_id,user_id,can_approve) VALUES (?,?,?)').bind(siteId, x.userId, x.canApprove ? 1 : 0)),
  ]);
  await audit(c.env, m.orgId, c.get('me').id, 'site.members', siteId, `${list.length}명`);
  return c.json({ ok: true });
});

// ───────── 일보 ─────────
function dailyOut(d: any) {
  return { id: d.id, siteId: d.site_id, site: d.site_name, day: d.day, raw: d.raw, summary: parseJson(d.summary, {}), missing: d.missing ? d.missing.split('|') : [],
    author: d.author_name, authorId: d.author_id, state: d.state, reviewer: d.reviewer_name || '', reviewNote: d.review_note, reviewedAt: d.reviewed_at, createdAt: d.created_at, updatedAt: d.updated_at };
}
const DAILY_SELECT = `SELECT d.*, s.name AS site_name, a.name AS author_name, r.name AS reviewer_name FROM dailies d
  JOIN sites s ON s.id=d.site_id JOIN users a ON a.id=d.author_id LEFT JOIN users r ON r.id=d.reviewer_id`;

app.get('/api/dailies', async (c) => {
  const m = mem(c);
  const me = c.get('me');
  const admin = ROLE_RANK[m.role] >= ROLE_RANK.admin || m.role === 'viewer';
  const q = c.req.query();
  const where = ['d.org_id=?'];
  const args: unknown[] = [m.orgId];
  if (q.site) { where.push('d.site_id=?'); args.push(q.site); }
  if (q.state && ['pending', 'approved', 'returned'].includes(q.state)) { where.push('d.state=?'); args.push(q.state); }
  if (q.from && isDay(q.from)) { where.push('d.day>=?'); args.push(q.from); }
  if (q.to && isDay(q.to)) { where.push('d.day<=?'); args.push(q.to); }
  if (q.mine === '1') { where.push('d.author_id=?'); args.push(me.id); }
  if (!admin) { // 직원: 배정 현장 + 배정이 없는 현장 + 본인 일보
    where.push(`(d.author_id=? OR d.site_id IN (SELECT site_id FROM site_members WHERE user_id=?) OR NOT EXISTS (SELECT 1 FROM site_members x WHERE x.site_id=d.site_id))`);
    args.push(me.id, me.id);
  }
  const limit = Math.min(Math.max(parseInt(q.limit || '50', 10) || 50, 1), 200);
  const rows = (await c.env.DB.prepare(`${DAILY_SELECT} WHERE ${where.join(' AND ')} ORDER BY d.day DESC, d.created_at DESC LIMIT ${limit}`).bind(...args).all<any>()).results;
  return c.json(rows.map(dailyOut));
});

function dailyFields(b: Record<string, any>, items: string[]) {
  const raw = str(b.raw, 4000, '일보 내용');
  const summary: Record<string, string> = {};
  const src = b.summary && typeof b.summary === 'object' ? b.summary : {};
  for (const it of items) if (typeof src[it] === 'string' && src[it].trim()) summary[it] = src[it].trim().slice(0, 1000);
  const missing = (Array.isArray(b.missing) ? b.missing : []).filter((x: unknown) => typeof x === 'string').slice(0, 10) as string[];
  const hit = findSensitive(raw, ...Object.values(summary));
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

app.post('/api/dailies', async (c) => {
  const m = mem(c, 'member');
  const me = c.get('me');
  const b = await body(c);
  const acc = await siteAccess(c, String(b.siteId || ''));
  if (!acc.canWrite) throw new HttpError(403, '이 현장에 일보를 쓸 권한이 없습니다.');
  const day = String(b.day || '');
  if (!isDay(day)) throw bad('날짜를 확인해 주세요.');
  const kind = await c.env.DB.prepare('SELECT items FROM kinds WHERE id=?').bind(acc.site.kind_id).first<any>();
  const f = dailyFields(b, parseJson<string[]>(kind?.items, []));
  // 같은 기기에서 재전송(오프라인 대기분)이면 한 번만 저장
  const clientId = typeof b.clientId === 'string' && /^[\w-]{8,64}$/.test(b.clientId) ? b.clientId : null;
  const id = clientId ? 'd_' + (await sha256(m.orgId + clientId)).slice(0, 20) : newId('d_');
  if (clientId && (await c.env.DB.prepare('SELECT 1 FROM dailies WHERE id=?').bind(id).first())) return c.json({ ok: true, id, duplicate: true });
  const t = nowIso();
  await c.env.DB.prepare(`INSERT INTO dailies (id,org_id,site_id,day,raw,summary,missing,author_id,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?, 'pending', ?, ?)`)
    .bind(id, m.orgId, acc.site.id, day, f.raw, JSON.stringify(f.summary), f.missing.join('|'), me.id, t, t).run();
  await audit(c.env, m.orgId, me.id, 'daily.create', id, `${acc.site.name} ${day}`);
  return c.json({ ok: true, id });
});

app.get('/api/dailies/:id', async (c) => {
  const m = mem(c);
  const d = await c.env.DB.prepare(`${DAILY_SELECT} WHERE d.id=? AND d.org_id=?`).bind(c.req.param('id'), m.orgId).first<any>();
  if (!d) throw new HttpError(404, '일보를 찾을 수 없습니다.');
  const acc = await siteAccess(c, d.site_id);
  if (!acc.canSee && d.author_id !== c.get('me').id) throw new HttpError(403, '볼 권한이 없습니다.');
  return c.json({ ...dailyOut(d), canApprove: acc.canApprove, canEdit: d.author_id === c.get('me').id && d.state !== 'approved' });
});

app.patch('/api/dailies/:id', async (c) => {
  const m = mem(c, 'member');
  const me = c.get('me');
  const d = await c.env.DB.prepare('SELECT * FROM dailies WHERE id=? AND org_id=?').bind(c.req.param('id'), m.orgId).first<any>();
  if (!d) throw new HttpError(404, '일보를 찾을 수 없습니다.');
  if (d.author_id !== me.id) throw new HttpError(403, '본인이 쓴 일보만 고칠 수 있습니다.');
  if (d.state === 'approved') throw bad('승인된 일보는 고칠 수 없습니다. 관리자에게 반려를 요청해 주세요.');
  const site = await c.env.DB.prepare('SELECT kind_id FROM sites WHERE id=?').bind(d.site_id).first<any>();
  const kind = await c.env.DB.prepare('SELECT items FROM kinds WHERE id=?').bind(site.kind_id).first<any>();
  const f = dailyFields(await body(c), parseJson<string[]>(kind?.items, []));
  await c.env.DB.prepare(`UPDATE dailies SET raw=?, summary=?, missing=?, state='pending', updated_at=? WHERE id=?`)
    .bind(f.raw, JSON.stringify(f.summary), f.missing.join('|'), nowIso(), d.id).run();
  await audit(c.env, m.orgId, me.id, 'daily.update', d.id);
  return c.json({ ok: true });
});

app.post('/api/dailies/:id/review', async (c) => {
  const m = mem(c, 'member');
  const me = c.get('me');
  const d = await c.env.DB.prepare('SELECT * FROM dailies WHERE id=? AND org_id=?').bind(c.req.param('id'), m.orgId).first<any>();
  if (!d) throw new HttpError(404, '일보를 찾을 수 없습니다.');
  const acc = await siteAccess(c, d.site_id);
  if (!acc.canApprove) throw new HttpError(403, '이 현장 일보를 승인할 권한이 없습니다.');
  const b = await body(c);
  const action = b.action;
  if (!['approve', 'return', 'reopen'].includes(action)) throw bad('처리 방법을 골라 주세요.');
  const note = str(b.note, 300, '사유', action === 'return');
  if (findSensitive(note).length) throw new HttpError(422, '사유에 넣을 수 없는 정보가 있습니다.');
  const state = action === 'approve' ? 'approved' : action === 'return' ? 'returned' : 'pending';
  await c.env.DB.prepare('UPDATE dailies SET state=?, reviewer_id=?, review_note=?, reviewed_at=?, updated_at=? WHERE id=?')
    .bind(state, me.id, note, nowIso(), nowIso(), d.id).run();
  await audit(c.env, m.orgId, me.id, `daily.${action}`, d.id, note);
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
  if (findSensitive(title, detail).length) throw new HttpError(422, '넣을 수 없는 정보가 있습니다.');
  const id = newId('q_');
  await c.env.DB.prepare('INSERT INTO decisions (id,org_id,title,biz,due,detail,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .bind(id, m.orgId, title, str(b.biz, 40, '사업', false), due, detail, c.get('me').id, nowIso()).run();
  await audit(c.env, m.orgId, c.get('me').id, 'decision.create', id, title);
  return c.json({ ok: true, id });
});

app.post('/api/decisions/:id/decide', async (c) => {
  const m = mem(c, 'owner');
  const b = await body(c);
  const status = b.status;
  if (!['go', 'stop', 'hold', 'pending'].includes(status)) throw bad('Go·Stop·보류 중 하나를 골라 주세요.');
  const comment = str(b.comment, 300, '이유', false);
  if (findSensitive(comment).length) throw new HttpError(422, '이유에 넣을 수 없는 정보가 있습니다.');
  const pending = status === 'pending';
  const r = await c.env.DB.prepare('UPDATE decisions SET status=?, comment=?, decided_by=?, decided_at=? WHERE id=? AND org_id=?')
    .bind(status, pending ? '' : comment, pending ? null : c.get('me').id, pending ? null : nowIso(), c.req.param('id'), m.orgId).run();
  if (!r.meta.changes) throw new HttpError(404, '안건을 찾을 수 없습니다.');
  await audit(c.env, m.orgId, c.get('me').id, `decision.${status}`, c.req.param('id'), comment);
  return c.json({ ok: true });
});

// ───────── 마감 ─────────
app.get('/api/deadlines', async (c) => {
  const m = mem(c);
  const rows = (await c.env.DB.prepare(`SELECT * FROM deadlines WHERE org_id=? ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, due LIMIT 300`).bind(m.orgId).all<any>()).results;
  return c.json(rows);
});

app.post('/api/deadlines', async (c) => {
  const m = mem(c, 'admin');
  const b = await body(c);
  const due = str(b.due, 10, '마감일');
  if (!isDay(due)) throw bad('마감일 형식을 확인해 주세요.');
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
  const invites = (await c.env.DB.prepare(`SELECT email, role, expires_at FROM invites WHERE org_id=? AND used_at IS NULL AND expires_at>? ORDER BY expires_at DESC`)
    .bind(m.orgId, nowIso()).all<any>()).results;
  return c.json({ members: rows, invites });
});

app.post('/api/invites', async (c) => {
  const m = mem(c, 'admin');
  const b = await body(c);
  const email = str(b.email, 200, '이메일').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('이메일 형식을 확인해 주세요.');
  const role = b.role as Role;
  if (!['admin', 'member', 'viewer'].includes(role)) throw bad('등급을 골라 주세요.');
  if (role === 'admin' && m.role !== 'owner') throw new HttpError(403, '관리자 초대는 소유자만 할 수 있습니다.');
  const siteIds: string[] = Array.isArray(b.siteIds) ? b.siteIds.map(String) : [];
  if (siteIds.length) {
    const ok = (await c.env.DB.prepare(`SELECT id FROM sites WHERE org_id=?`).bind(m.orgId).all<any>()).results.map((r) => r.id);
    if (siteIds.some((s) => !ok.includes(s))) throw bad('현장을 확인해 주세요.');
  }
  const token = randomToken(24);
  await c.env.DB.prepare('INSERT INTO invites (token_hash,org_id,email,role,site_ids,created_by,expires_at) VALUES (?,?,?,?,?,?,?)')
    .bind(await sha256(token), m.orgId, email, role, JSON.stringify(siteIds), c.get('me').id, new Date(Date.now() + 7 * 864e5).toISOString()).run();
  const link = `${new URL(c.req.url).origin}/?invite=${token}&email=${encodeURIComponent(email)}`;
  const mailed = await sendMail(c.env, email, `[${c.env.APP_NAME || '현장일보'}] ${m.orgName} 초대`,
    `${m.orgName}에서 현장 업무 앱에 초대했습니다.\n아래 링크를 휴대폰에서 열면 바로 들어옵니다(7일 안, 한 번만).\n${link}`);
  await audit(c.env, m.orgId, c.get('me').id, 'invite.create', email, role);
  return c.json({ ok: true, link, mailed });
});

// 기존 구성원에게 다시 로그인 링크(휴대폰 바꿈·로그아웃). 등급은 그대로.
app.post('/api/members/:userId/login-link', async (c) => {
  const m = mem(c, 'admin');
  const uid = c.req.param('userId');
  const t = await c.env.DB.prepare(`SELECT m.role, u.email FROM members m JOIN users u ON u.id=m.user_id WHERE m.org_id=? AND m.user_id=? AND m.status='active'`).bind(m.orgId, uid).first<any>();
  if (!t) throw new HttpError(404, '구성원을 찾을 수 없습니다.');
  if (uid !== c.get('me').id && ROLE_RANK[t.role as Role] >= ROLE_RANK[m.role]) throw new HttpError(403, '같은 등급 이상에게는 링크를 만들 수 없습니다.');
  const token = randomToken(24);
  await c.env.DB.prepare('INSERT INTO invites (token_hash,org_id,email,role,site_ids,created_by,expires_at) VALUES (?,?,?,?,?,?,?)')
    .bind(await sha256(token), m.orgId, t.email, t.role, '[]', c.get('me').id, new Date(Date.now() + 7 * 864e5).toISOString()).run();
  await audit(c.env, m.orgId, c.get('me').id, 'member.link', t.email);
  return c.json({ ok: true, link: `${new URL(c.req.url).origin}/?invite=${token}` });
});

app.patch('/api/members/:userId', async (c) => {
  const m = mem(c, 'admin');
  const me = c.get('me');
  const uid = c.req.param('userId');
  const b = await body(c);
  const target = await c.env.DB.prepare('SELECT role FROM members WHERE org_id=? AND user_id=?').bind(m.orgId, uid).first<any>();
  if (!target) throw new HttpError(404, '구성원을 찾을 수 없습니다.');
  const role = (b.role ?? target.role) as Role;
  if (!['owner', 'admin', 'member', 'viewer'].includes(role)) throw bad('등급을 확인해 주세요.');
  if (m.role !== 'owner' && (target.role === 'owner' || target.role === 'admin' || role === 'owner' || role === 'admin')) throw new HttpError(403, '관리자·소유자 등급은 소유자만 바꿀 수 있습니다.');
  if (target.role === 'owner' && role !== 'owner') await ensureAnotherOwner(c, m.orgId, uid);
  await c.env.DB.prepare('UPDATE members SET role=?, title=? WHERE org_id=? AND user_id=?')
    .bind(role, b.title !== undefined ? str(b.title, 30, '직함', false) : '', m.orgId, uid).run();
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
  const target = await c.env.DB.prepare('SELECT role FROM members WHERE org_id=? AND user_id=?').bind(m.orgId, uid).first<any>();
  if (!target) throw new HttpError(404, '구성원을 찾을 수 없습니다.');
  if (m.role !== 'owner' && (target.role === 'owner' || target.role === 'admin')) throw new HttpError(403, '관리자·소유자는 소유자만 뺄 수 있습니다.');
  if (target.role === 'owner') await ensureAnotherOwner(c, m.orgId, uid);
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE members SET status='removed', removed_at=? WHERE org_id=? AND user_id=?`).bind(nowIso(), m.orgId, uid),
    c.env.DB.prepare(`DELETE FROM site_members WHERE user_id=? AND site_id IN (SELECT id FROM sites WHERE org_id=?)`).bind(uid, m.orgId),
    c.env.DB.prepare(`DELETE FROM sessions WHERE user_id=? AND org_id=?`).bind(uid, m.orgId),
    // 아직 안 쓴 초대·로그인 링크도 무효(내보낸 사람이 옛 링크로 다시 들어오지 못하게)
    c.env.DB.prepare(`DELETE FROM invites WHERE org_id=? AND used_at IS NULL AND email=(SELECT email FROM users WHERE id=?)`).bind(m.orgId, uid),
  ]);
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
  const m = mem(c, 'admin');
  const q = c.req.query();
  const where = ['d.org_id=?'];
  const args: unknown[] = [m.orgId];
  if (q.site) { where.push('d.site_id=?'); args.push(q.site); }
  if (q.from && isDay(q.from)) { where.push('d.day>=?'); args.push(q.from); }
  if (q.to && isDay(q.to)) { where.push('d.day<=?'); args.push(q.to); }
  const rows = (await c.env.DB.prepare(`${DAILY_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.name, d.day LIMIT 5000`).bind(...args).all<any>()).results;
  const keys: string[] = [];
  for (const r of rows) for (const k of Object.keys(parseJson(r.summary, {}))) if (!keys.includes(k)) keys.push(k);
  const head = ['현장', '날짜', '작성자', '상태', ...keys, '빠진 것', '원문', '승인자', '사유'];
  const st: Record<string, string> = { pending: '확인 대기', approved: '승인', returned: '반려' };
  const lines = [head.map(csvCell).join(',')].concat(rows.map((r) => {
    const s = parseJson<Record<string, string>>(r.summary, {});
    return [r.site_name, r.day, r.author_name, st[r.state], ...keys.map((k) => s[k] || ''), r.missing.replace(/\|/g, ', '), r.raw, r.reviewer_name || '', r.review_note].map(csvCell).join(',');
  }));
  await audit(c.env, m.orgId, c.get('me').id, 'export.dailies', '', `${rows.length}건`);
  return new Response('﻿' + lines.join('\r\n'), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="dailies-${kstDay()}.csv"`, 'Cache-Control': 'no-store' },
  });
});

app.get('/api/audit', async (c) => {
  const m = mem(c, 'admin');
  const rows = (await c.env.DB.prepare(`SELECT a.action, a.target, a.detail, a.at, u.name FROM audit a LEFT JOIN users u ON u.id=a.user_id WHERE a.org_id=? ORDER BY a.id DESC LIMIT 200`).bind(m.orgId).all<any>()).results;
  return c.json(rows);
});

app.all('/api/*', () => { throw new HttpError(404, '없는 주소입니다.'); });

export default app;
