// 알림(웹 푸시). 대표는 앱을 열지 않고 알림만으로 확인한다.
// 규칙: 안전·긴급은 바로, 나머지는 하루 3건까지, 밤 21:00~07:00(한국)은 안전만, 같은 건은 한 번만.
import type { Env, Role } from './util';
import { kstDay, kstTime, addDays, nowIso } from './util';
import { sendPush, type PushMessage } from './push';
import { orderRemind, orderTrouble, orderFlush } from './orders';

export type AlertKind = 'safety' | 'decision' | 'deadline' | 'anomaly' | 'summary' | 'remind' | 'nag' | 'test';
// 독촉(nag)은 한 사람에게 하루 2번까지(기획회의 12-12). 안전·새 지시는 따로.
const NAG_CAP = 2;
const DAILY_CAP = 3;

function quiet(now = new Date()): boolean {
  const h = Number(kstTime(now).slice(0, 2));
  return h >= 21 || h < 7;
}

/** 한 회사의 정해진 역할 사람들에게 보내기. key 는 같은 알림을 두 번 보내지 않기 위한 이름. 보낸 사람 수를 돌려준다. */
/** 운영 = 소유자가 허가한 관리자(ops=1). 아무도 없으면 소유자 */
export const SAFETY_CAP = 20;
export async function opsUsers(env: Env, orgId: string): Promise<string[]> {
  const a = (await env.DB.prepare(`SELECT user_id FROM members WHERE org_id=? AND status='active' AND role='admin' AND ops=1`).bind(orgId).all<any>()).results;
  if (a.length) return a.map((r: any) => r.user_id);
  return (await env.DB.prepare(`SELECT user_id FROM members WHERE org_id=? AND status='active' AND role='owner'`).bind(orgId).all<any>()).results.map((r: any) => r.user_id);
}
export async function notify(env: Env, orgId: string, roles: (Role | 'ops' | `boss:${string}`)[], msg: PushMessage, kind: AlertKind, key: string, onlyUser?: string): Promise<number> {
  if (!env.VAPID_PUBLIC || !env.VAPID_PRIVATE_JWK) return 0;
  const urgent = !!msg.urgent;
  if (!urgent && quiet()) return 0;
  const day = kstDay();
  // 역할 외에 'ops'(소유자가 허가한 운영, 없으면 소유자)·'boss:<현장>'(그 현장 소장·대행)도 받는다
  const plain = roles.filter((r) => r !== 'ops' && !String(r).startsWith('boss:'));
  const ph = plain.map(() => '?').join(',');
  let users: { user_id: string }[] = onlyUser ? [{ user_id: onlyUser }]
    : plain.length ? (await env.DB.prepare(`SELECT user_id FROM members WHERE org_id=? AND status='active' AND role IN (${ph})`).bind(orgId, ...plain).all<any>()).results : [];
  if (!onlyUser && (roles as string[]).includes('ops')) users.push(...(await opsUsers(env, orgId)).map((u) => ({ user_id: u })));
  if (!onlyUser) for (const r of roles as string[]) if (r.startsWith('boss:')) users.push(...(await env.DB.prepare(`SELECT sm.user_id FROM site_members sm JOIN members m ON m.org_id=? AND m.user_id=sm.user_id AND m.status='active' WHERE sm.site_id=? AND sm.can_approve=1`).bind(orgId, r.slice(5)).all<any>()).results);
  users = [...new Map(users.map((u) => [u.user_id, u])).values()];
  let sent = 0;
  for (const u of users) {
    // 사고 알림은 회사 표시를 붙여 회사마다 상한을 센다(여러 회사 소유자가 한 회사 사고 때문에 다른 회사 사고를 놓치지 않게)
    const k = kind === 'safety' ? `${key}@${orgId}:${u.user_id}` : `${key}:${u.user_id}`;
    if (await env.DB.prepare('SELECT 1 FROM alerts_sent WHERE key=?').bind(k).first()) continue;
    if (kind === 'nag') {
      // 독촉은 같은 종류·같은 현장(이름표 앞 두 칸)마다 하루 2번 — 현장 둘 맡은 소장이 두 번째 현장 독촉을 못 받던 것 고침
      const scope = key.split(':').slice(0, 2).join(':') + ':%';
      const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM alerts_sent WHERE user_id=? AND day=? AND kind='nag' AND key LIKE ?`).bind(u.user_id, day, scope).first<any>();
      if (n.n >= NAG_CAP) continue;
    } else if (kind === 'safety') {
      // 사고는 한 사람·한 회사에 하루 20건까지 낱개로, 넘으면 대표 판·아침 보고 숫자로(휴대폰이 수백 번 울리지 않게)
      const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM alerts_sent WHERE user_id=? AND day=? AND kind='safety' AND key LIKE ?`).bind(u.user_id, day, `%@${orgId}:%`).first<any>();
      if (n.n >= SAFETY_CAP) continue;
    } else if (!urgent && kind !== 'summary' && kind !== 'remind') {
      const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM alerts_sent WHERE user_id=? AND day=? AND kind NOT IN ('safety','summary','test','decision','remind','nag')`).bind(u.user_id, day).first<any>();
      if (n.n >= DAILY_CAP) continue;
    }
    // 회사에 묶인 구독은 그 회사 알림만, 로그인 끊긴 회사(skip_orgs)는 빼고
    const subs = (await env.DB.prepare(`SELECT endpoint_hash, endpoint, p256dh, auth FROM push_subs WHERE user_id=? AND (?='' OR ((org_id IS NULL OR instr(',' || org_id || ',', ',' || ? || ',')>0) AND instr(',' || skip_orgs || ',', ',' || ? || ',')=0))`).bind(u.user_id, orgId || '', orgId || '', orgId || '').all<any>()).results;
    if (!subs.length) continue;
    let ok = false;
    for (const s of subs) {
      const r = await sendPush(env, s, { ...msg, orgId });
      if (r === 'ok') ok = true;
      if (r === 'gone') await env.DB.prepare('DELETE FROM push_subs WHERE endpoint_hash=?').bind(s.endpoint_hash).run();
    }
    if (ok) {
      await env.DB.prepare('INSERT OR IGNORE INTO alerts_sent (key,user_id,day,kind,at) VALUES (?,?,?,?,?)').bind(k, u.user_id, day, kind, nowIso()).run();
      sent++;
    }
  }
  return sent;
}

/** 마감 알림: 오늘·내일 마감 */
export async function deadlineAlerts(env: Env) {
  const today = kstDay(), tomorrow = addDays(today, 1);
  // 밤사이 조용한 시간에 생겨 못 보낸 결정 안건은 아침에 보낸다(같은 이름표라 이미 받은 사람은 다시 안 감).
  // 세정 19차: 밀린 안건이 많으면 대표 휴대폰이 수백 번 울렸다 → 하루 안에 생긴 것만, 회사마다 3건 넘으면 한 건으로 묶음
  const since = new Date(Date.now() - 864e5).toISOString();
  const decs = (await env.DB.prepare(`SELECT id, org_id, title, due FROM decisions WHERE status='pending' AND created_at>=? ORDER BY created_at`).bind(since).all<any>()).results;
  const byOrg = new Map<string, any[]>();
  for (const q of decs) byOrg.set(q.org_id, [...(byOrg.get(q.org_id) || []), q]);
  for (const [org, qs] of byOrg) {
    if (qs.length <= 3) { for (const q of qs) await notify(env, org, ['owner'], { title: `[결정 필요] ${String(q.title).slice(0, 60)}`, body: q.due ? `마감 ${q.due}` : '알림에서 바로 Go/Stop 할 수 있습니다.', url: `/#q-${q.id}`, tag: 'q-' + q.id, decisionId: q.id }, 'decision', `q:${q.id}`); continue; }
    await notify(env, org, ['owner'], { title: `[결정 필요] ${qs.length}건`, body: qs.slice(0, 3).map((q) => String(q.title).slice(0, 24)).join(' · ') + ' 외', url: '/#home', tag: 'qb-' + org }, 'decision', `qb:${org}:${today}`);
  }
  const rows = (await env.DB.prepare(`SELECT id, org_id, due, title FROM deadlines WHERE status='open' AND due IN (?,?)`).bind(today, tomorrow).all<any>()).results;
  for (const d of rows) {
    const when = d.due === today ? '오늘' : '내일';
    await notify(env, d.org_id, ['owner', 'admin'], { title: `[마감 ${when}] ${d.title}`, body: `${d.due} 마감입니다.`, url: '/#home', tag: 'dl-' + d.id }, 'deadline', `dl:${d.id}:${d.due === today ? 'd0' : 'd1'}`);
  }
}

/** 하루 요약(소유자): 일보 들어온 수·승인 대기·안전·안 쓴 현장·결정 대기 */
export async function summaryAlerts(env: Env) {
  const day = kstDay();
  const orgs = (await env.DB.prepare('SELECT id, name FROM orgs').all<any>()).results;
  for (const o of orgs) {
    const sites = (await env.DB.prepare(`SELECT id, name FROM sites WHERE org_id=? AND state='active'`).bind(o.id).all<any>()).results;
    if (!sites.length) continue;
    const got = (await env.DB.prepare(`SELECT site_id, state, tags FROM dailies WHERE org_id=? AND day=? AND hidden=0`).bind(o.id, day).all<any>()).results;
    const active = new Set(sites.map((s: any) => s.id));
    const wrote = new Set(got.map((g: any) => g.site_id).filter((x: string) => active.has(x)));
    const missing = sites.filter((s: any) => !wrote.has(s.id)).map((s: any) => s.name);
    // 대표 화면과 같은 기준: 확인 대기는 날짜 상관없이 전부, 결정은 대기+보류, 안전은 오늘 것+지난 날짜로 하루 안 올라온 것
    const pending = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM dailies WHERE org_id=? AND state='pending' AND hidden=0`).bind(o.id).first<any>()).n;
    const since = new Date(Date.now() - 3 * 864e5).toISOString();
    const lateSafe = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM dailies WHERE org_id=? AND day<? AND (created_at>=? OR updated_at>=? OR (state<>'approved' AND day>=?)) AND hidden=0 AND tags LIKE '%안전%'`).bind(o.id, day, since, since, addDays(day, -14)).first<any>()).n;
    const safety = got.filter((g: any) => String(g.tags).includes('안전')).length + lateSafe;
    const dec = await env.DB.prepare(`SELECT SUM(status='pending') AS n, SUM(status='hold') AS h FROM decisions WHERE org_id=? AND status IN ('pending','hold')`).bind(o.id).first<any>();
    const parts = [`일보 들어온 현장 ${wrote.size}/${sites.length}`];
    if (pending) parts.push(`확인 대기 ${pending}`);
    if (safety) parts.push(`안전 ${safety}`);
    if (dec?.n) parts.push(`결정 대기 ${dec.n}`);
    if (dec?.h) parts.push(`보류 ${dec.h}`);
    if (missing.length) parts.push(`안 들어온 현장: ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ` 외 ${missing.length - 3}` : ''}`);
    await notify(env, o.id, await opsRoles(env, o.id), { title: `[책임자 보고] ${o.name}`, body: parts.join(' · '), url: '/#home', tag: 'sum-' + o.id }, 'summary', `sum:${o.id}:${day}`);
  }
}

// ───────── 하루 시각표(한국 시각) — 지휘 계통: 반장 → 소장 → 운영 → 대표. 일보는 오전에 끝낸다 ─────────
// 07:00 밤사이 지시 발송(TBM 전) → 08:00 반장 독촉 → 08:30 반장 마감·소장에게 수합 현황 → 09:00 소장 현장 일보 마감
// → 09:30 소장·반장 2차 독촉 + 운영 독촉 → 10:00 운영 확정·책임자 보고 → 10:30 대표 보고
export const SCHEDULE = { tbm: '07:00', fieldRemind: '08:00', crewClose: '08:30', fieldClose: '09:00', fieldLate: '09:30', opsRemind: '09:30', opsClose: '10:00', lead: '10:00', ceo: '10:30' };

/** 운영(관리자)에게: 관리자가 없는 회사는 소유자에게 */
async function opsRoles(_env: Env, _orgId: string): Promise<'ops'[]> {
  return ['ops'];
}

/** 08:30·09:30 현장 독촉: 진행 현장에 배정된 직원 중 오늘 아무 일보도 안 쓴 사람에게 */
export async function fieldRemind(env: Env, late = false) {
  const day = kstDay();
  // 현장마다: 두 현장을 맡은 반장이 한 곳만 써도 나머지 현장 독촉은 간다
  const rows = (await env.DB.prepare(`SELECT DISTINCT s.org_id, s.id AS site_id, s.name AS site, sm.user_id FROM site_members sm JOIN sites s ON s.id=sm.site_id
      JOIN members m ON m.org_id=s.org_id AND m.user_id=sm.user_id AND m.status='active' AND m.role='member'
    WHERE s.state='active' AND sm.can_approve=0 AND NOT EXISTS (SELECT 1 FROM dailies d WHERE d.org_id=s.org_id AND d.site_id=s.id AND d.author_id=sm.user_id AND d.day=? AND d.hidden=0)
      AND NOT EXISTS (SELECT 1 FROM site_reports r WHERE r.site_id=s.id AND r.day=?)`).bind(day, day).all<any>()).results; // 소장은 반장 독촉 대신 소장 독촉만, 1장 확정된 현장은 독촉 끝
  for (const r of rows) await notify(env, r.org_id, [], late
    ? { title: `[마감 지남] ${r.site} 일보`, body: `${SCHEDULE.fieldClose} 마감이 지났습니다. 어제 계획·오늘 진행만 눌러도 됩니다.`, url: '/#write', tag: 'remind-field', urgent: true }
    : { title: `${r.site} 일보 아직 안 올라왔습니다`, body: `${SCHEDULE.fieldClose}까지: 어제 계획대로? 오늘 진행? 오늘 어디서 무엇을?`, url: '/#write', tag: 'remind-field' }, 'nag', `rf:${r.site_id}:${day}:${late ? 2 : 1}`, r.user_id);
}

/** 08:30·09:30 소장 독촉: 현장 일보 1장 확정 전인 현장의 소장(대행 포함)에게 반 수합 현황과 함께 */
export async function bossRemind(env: Env, late = false) {
  const day = kstDay();
  const rows = (await env.DB.prepare(`SELECT s.id, s.org_id, s.name FROM sites s WHERE s.state='active' AND EXISTS (SELECT 1 FROM site_members b WHERE b.site_id=s.id AND b.can_approve=1)
      AND NOT EXISTS (SELECT 1 FROM site_reports r WHERE r.site_id=s.id AND r.day=?)`).bind(day).all<any>()).results;
  for (const s of rows) {
    const crew = (await env.DB.prepare(`SELECT COUNT(*) AS n, SUM(EXISTS (SELECT 1 FROM dailies d WHERE d.site_id=sm.site_id AND d.author_id=sm.user_id AND d.day=? AND d.hidden=0)) AS w FROM site_members sm JOIN members m ON m.org_id=? AND m.user_id=sm.user_id AND m.status='active' WHERE sm.site_id=? AND sm.can_approve=0`).bind(day, s.org_id, s.id).first<any>());
    const bosses = (await env.DB.prepare(`SELECT sm.user_id FROM site_members sm JOIN members m ON m.org_id=? AND m.user_id=sm.user_id AND m.status='active' WHERE sm.site_id=? AND sm.can_approve=1`).bind(s.org_id, s.id).all<any>()).results;
    for (const b of bosses) await notify(env, s.org_id, [], { title: late ? `[마감 지남] ${s.name} 현장 일보` : `${s.name} 현장 일보 ${SCHEDULE.fieldClose}까지`, body: `반 ${crew?.w || 0}/${crew?.n || 0} 올라옴 · 초안 보고 [확정]`, url: `/#site-${s.id}`, tag: 'boss-' + s.id }, 'nag', `boss:${s.id}:${day}:${late ? 2 : 1}`, b.user_id);
  }
}

/** 09:30 운영 독촉: 확인 안 한 일보·안 들어온 현장 */
export async function opsRemind(env: Env) {
  const day = kstDay();
  const orgs = (await env.DB.prepare('SELECT id, name FROM orgs').all<any>()).results;
  for (const o of orgs) {
    const pending = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM dailies WHERE org_id=? AND day<=? AND state='pending' AND hidden=0`).bind(o.id, day).first<any>()).n;
    const miss = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM sites s WHERE s.org_id=? AND s.state='active' AND NOT EXISTS (SELECT 1 FROM dailies d WHERE d.site_id=s.id AND d.day=? AND d.hidden=0)`).bind(o.id, day).first<any>()).n;
    // 소장이 있는데 09:30까지 현장 일보를 확정 안 한 곳 → 운영이 소장 화면에서 대신 확정(표시 남음)
    const noRep = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM sites s WHERE s.org_id=? AND s.state='active' AND EXISTS (SELECT 1 FROM site_members b WHERE b.site_id=s.id AND b.can_approve=1) AND NOT EXISTS (SELECT 1 FROM site_reports r WHERE r.site_id=s.id AND r.day=?)`).bind(o.id, day).first<any>()).n;
    const conf = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM site_reports WHERE org_id=? AND day=? AND state='confirmed'`).bind(o.id, day).first<any>()).n;
    if (!pending && !miss && !noRep && !conf) continue;
    const parts = [conf ? `확정 기다리는 현장 일보 ${conf}건` : '', noRep ? `소장 미확정 ${noRep}곳(대신 확정 가능)` : '', pending ? `확인 안 한 일보 ${pending}건` : '', miss ? `안 들어온 현장 ${miss}곳` : ''].filter(Boolean).join(' · ');
    await notify(env, o.id, await opsRoles(env, o.id), { title: `[운영 확정 ${SCHEDULE.opsClose}까지] ${o.name}`, body: `${parts} · 대표 보고 ${SCHEDULE.ceo}`, url: '/#home', tag: 'remind-ops-' + o.id }, 'remind', `ro:${o.id}:${day}`);
  }
}

/** 10:30 대표 보고: 회사마다 한 줄(확정 현장·인원·지연·사고·결정). 사고는 운영 확정을 기다리지 않고 센다.
 *  여러 회사 소유자(회장)는 회사마다 따로가 아니라 한 건으로 묶어 받는다(세정 19차). */
export async function ceoReport(env: Env) {
  const day = kstDay();
  const orgs = (await env.DB.prepare('SELECT id, name FROM orgs').all<any>()).results;
  const lines = new Map<string, string>();
  for (const o of orgs) {
    const sites = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM sites WHERE org_id=? AND state='active'`).bind(o.id).first<any>()).n;
    if (!sites) continue;
    const ok = await env.DB.prepare(`SELECT COUNT(DISTINCT CASE WHEN state='approved' AND (tags LIKE '%지연%' OR tags LIKE '%날씨%') THEN site_id END) AS late FROM dailies WHERE org_id=? AND day=? AND hidden=0`).bind(o.id, day).first<any>();
    // 사고: 오늘 일보에 안전 표시(상태 무관) + 소장 1장에만 적힌 사고 현장
    const safe = (await env.DB.prepare(`SELECT COUNT(*) AS n, SUM(state='approved') AS a FROM dailies WHERE org_id=? AND day=? AND hidden=0 AND tags LIKE '%안전%'`).bind(o.id, day).first<any>());
    const repSafe = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM site_reports r WHERE org_id=? AND day=? AND tags LIKE '%안전%' AND NOT EXISTS (SELECT 1 FROM dailies d WHERE d.site_id=r.site_id AND d.day=r.day AND d.hidden=0 AND d.tags LIKE '%안전%')`).bind(o.id, day).first<any>()).n;
    const left = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM dailies WHERE org_id=? AND day<=? AND state='pending' AND hidden=0`).bind(o.id, day).first<any>()).n;
    const dec = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM decisions WHERE org_id=? AND status='pending'`).bind(o.id).first<any>()).n;
    const sr = await env.DB.prepare(`SELECT COUNT(*) AS s, COALESCE(SUM(people),0) AS p, SUM(tags LIKE '%지연%') AS late, SUM(tags LIKE '%대신확정%') AS proxy FROM site_reports r WHERE org_id=? AND day=? AND state='approved' AND EXISTS (SELECT 1 FROM sites s WHERE s.id=r.site_id AND s.state='active')`).bind(o.id, day).first<any>();
    const solo = await env.DB.prepare(`SELECT COUNT(DISTINCT site_id) AS s FROM dailies d WHERE org_id=? AND day=? AND state='approved' AND hidden=0 AND NOT EXISTS (SELECT 1 FROM site_members b WHERE b.site_id=d.site_id AND b.can_approve=1) AND NOT EXISTS (SELECT 1 FROM site_reports r WHERE r.site_id=d.site_id AND r.day=d.day) AND EXISTS (SELECT 1 FROM sites s WHERE s.id=d.site_id AND s.state='active')`).bind(o.id, day).first<any>();
    const done = (sr?.s || 0) + (solo?.s || 0);
    const parts = [`확정 ${done}/${sites}개 현장${sr?.p ? ` · ${sr.p}명` : ''}`];
    const safeN = (safe?.n || 0) + repSafe;
    if (safeN) parts.push(`사고 ${safeN}건${safe?.a ? `(운영 확인 ${safe.a})` : '(운영 확인 전)'}`);
    if (sr?.late || ok?.late) parts.push(`지연 ${(sr?.late || 0) + (ok?.late || 0)}곳`);
    if (sr?.proxy) parts.push(`대신 확정 ${sr.proxy}곳`);
    if (dec) parts.push(`결정 ${dec}건`);
    const ot = await orderTrouble(env, o.id);
    if (ot) parts.push(`지시 못 함·기한 지남 ${ot}건`);
    if (left) parts.push(`운영 확인 중 ${left}건`);
    lines.set(o.id, `${o.name}: ${parts.join(' · ')}`);
  }
  if (!lines.size) return;
  const owners = (await env.DB.prepare(`SELECT user_id, org_id FROM members WHERE role='owner' AND status='active'`).all<any>()).results;
  const byUser = new Map<string, string[]>();
  for (const r of owners) if (lines.has(r.org_id)) byUser.set(r.user_id, [...(byUser.get(r.user_id) || []), r.org_id]);
  for (const [uid, os] of byUser) {
    const body = os.map((x) => lines.get(x)!).join('\n');
    const title = os.length === 1 ? `[아침 보고] ${lines.get(os[0])!.split(':')[0]}` : `[아침 보고] ${os.length}개 회사`;
    await notify(env, os[0], [], { title, body: body.slice(0, 600), url: '/#home', tag: 'ceo-' + uid }, 'summary', `ceo:${os.length === 1 ? os[0] : 'all'}:${day}`, uid);
  }
}

/** Workers 예약 실행: 30분마다 한 번 깨어나 한국 시각표에 맞는 일만 한다(예약 슬롯 1개만 씀). */
export async function scheduled(event: { cron: string; scheduledTime?: number }, env: Env, ctx?: { waitUntil(p: Promise<unknown>): void }) {
  const t = kstTime(new Date(event.scheduledTime || Date.now())).slice(0, 5);
  const S = SCHEDULE;
  const job = (async () => {
    await orderRemind(env, 1); // 지시 1차 독촉(1시간 뒤 안 봄)은 30분마다 살핌
    if (t === S.tbm) { await rosterSweep(env); await orderFlush(env); }
    if (t === S.fieldRemind) { await fieldRemind(env); await orderRemind(env, 2); }
    if (t === S.crewClose) await bossRemind(env);
    if (t === S.fieldLate) { await fieldRemind(env, true); await bossRemind(env, true); }
    if (t === S.opsRemind) await opsRemind(env);
    if (t === S.lead) await summaryAlerts(env);
    if (t === S.ceo) { await ceoReport(env); await deadlineAlerts(env); }
  })();
  if (ctx) ctx.waitUntil(job); else await job;
}

/** 07:00 명부 점검: 자격이 만료된 사람은 출입을 막고(게이트도 이 목록을 따름) 그 현장 소장에게 알림 */
export async function rosterSweep(env: Env) {
  const day = kstDay();
  const rows = (await env.DB.prepare(`SELECT id, org_id, site_id, name, license_expiry FROM workers WHERE state='active' AND license_expiry IS NOT NULL AND license_expiry < ?`).bind(day).all<any>()).results;
  for (const w of rows) {
    await env.DB.prepare(`UPDATE workers SET state='blocked', block_reason=?, updated_at=? WHERE id=?`).bind(`자격 만료 ${w.license_expiry}`, nowIso(), w.id).run();
    const bosses = (await env.DB.prepare(`SELECT user_id FROM site_members WHERE site_id=? AND can_approve=1`).bind(w.site_id).all<any>()).results;
    for (const b of bosses) await notify(env, w.org_id, [], { title: `[출입 막힘] ${w.name}`, body: `자격 만료(${w.license_expiry}) · 갱신 확인 뒤 다시 승인`, url: `/#site-${w.site_id}`, tag: 'wk-' + w.id }, 'remind', `wkx:${w.id}:${day}`, b.user_id);
  }
  return rows.length;
}
