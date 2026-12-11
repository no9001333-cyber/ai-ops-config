// 알림(웹 푸시). 대표는 앱을 열지 않고 알림만으로 확인한다.
// 규칙: 안전·긴급은 바로, 나머지는 하루 3건까지, 밤 21:00~07:00(한국)은 안전만, 같은 건은 한 번만.
import type { Env, Role } from './util';
import { kstDay, kstTime, addDays, nowIso } from './util';
import { sendPush, type PushMessage } from './push';

export type AlertKind = 'safety' | 'decision' | 'deadline' | 'anomaly' | 'summary' | 'test';
const DAILY_CAP = 3;

function quiet(now = new Date()): boolean {
  const h = Number(kstTime(now).slice(0, 2));
  return h >= 21 || h < 7;
}

/** 한 회사의 정해진 역할 사람들에게 보내기. key 는 같은 알림을 두 번 보내지 않기 위한 이름. 보낸 사람 수를 돌려준다. */
export async function notify(env: Env, orgId: string, roles: Role[], msg: PushMessage, kind: AlertKind, key: string, onlyUser?: string): Promise<number> {
  if (!env.VAPID_PUBLIC || !env.VAPID_PRIVATE_JWK) return 0;
  const urgent = !!msg.urgent;
  if (!urgent && quiet()) return 0;
  const day = kstDay();
  const ph = roles.map(() => '?').join(',');
  const users = onlyUser
    ? [{ user_id: onlyUser }]
    : (await env.DB.prepare(`SELECT user_id FROM members WHERE org_id=? AND status='active' AND role IN (${ph})`).bind(orgId, ...roles).all<any>()).results;
  let sent = 0;
  for (const u of users) {
    const k = `${key}:${u.user_id}`;
    if (await env.DB.prepare('SELECT 1 FROM alerts_sent WHERE key=?').bind(k).first()) continue;
    if (!urgent && kind !== 'summary') {
      const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM alerts_sent WHERE user_id=? AND day=? AND kind NOT IN ('safety','summary','test','decision')`).bind(u.user_id, day).first<any>();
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
  const decs = (await env.DB.prepare(`SELECT id, org_id, title, due FROM decisions WHERE status='pending'`).all<any>()).results;
  for (const q of decs) await notify(env, q.org_id, ['owner'], { title: `[결정 필요] ${String(q.title).slice(0, 60)}`, body: q.due ? `마감 ${q.due}` : '알림에서 바로 Go/Stop 할 수 있습니다.', url: `/#q-${q.id}`, tag: 'q-' + q.id, decisionId: q.id }, 'decision', `q:${q.id}`);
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
    await notify(env, o.id, ['owner'], { title: `[오늘 요약] ${o.name}`, body: parts.join(' · '), url: '/#home', tag: 'sum-' + o.id }, 'summary', `sum:${o.id}:${day}`);
  }
}

/** Workers 예약 실행. 23:00 UTC = 한국 08:00 마감, 09:30 UTC = 한국 18:30 요약 */
export async function scheduled(event: { cron: string }, env: Env, ctx?: { waitUntil(p: Promise<unknown>): void }) {
  const job = event.cron.startsWith('30 9') ? summaryAlerts(env) : deadlineAlerts(env);
  if (ctx) ctx.waitUntil(job); else await job;
}
