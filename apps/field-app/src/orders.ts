// 내려가는 지시(대표·책임자·운영 → 현장): 받는 사람·상태·독촉·전화 대상
import type { Env } from './util';
import { newId, nowIso, kstDay } from './util';
import { notify } from './alerts';

export const SRC_LABEL: Record<string, string> = { order: '지시', feedback: '피드백', return: '반려', decision: '결정' };
export const ST_LABEL: Record<string, string> = { none: '안 봄', seen: '확인', doing: '진행 중', done: '했음', cannot: '못 함' };

/** 이 지시를 받아야 하는 사람(활성 구성원만, 보낸 사람 빼고) */
export async function orderRecipients(env: Env, o: { org_id: string; site_id: string | null; to_user: string | null; to_role: string; from_id?: string }): Promise<string[]> {
  let ids: string[];
  // 지휘 계통: 현장 지시는 그 현장 책임자(소장)에게, 소장이 '반장에게 전달'하면 to_role=crew 로 반장·개인에게.
  // 회사 전체 지시는 현장마다 소장(소장이 없는 현장 = 혼자 일하는 AS 기사 등은 그 사람)에게.
  const active = `JOIN members m ON m.org_id=? AND m.user_id=sm.user_id AND m.status='active' AND m.role IN ('member','admin')`;
  const bossOr = `(sm.can_approve=1 OR NOT EXISTS (SELECT 1 FROM site_members b JOIN members bm ON bm.org_id=? AND bm.user_id=b.user_id AND bm.status='active' WHERE b.site_id=sm.site_id AND b.can_approve=1))`;
  if (o.to_user) ids = [o.to_user];
  else if (o.to_role === 'admin') ids = (await env.DB.prepare(`SELECT user_id FROM members WHERE org_id=? AND status='active' AND role='admin'`).bind(o.org_id).all<any>()).results.map((r: any) => r.user_id);
  else if (o.site_id && o.to_role === 'all') ids = (await env.DB.prepare(`SELECT sm.user_id FROM site_members sm ${active} WHERE sm.site_id=?`).bind(o.org_id, o.site_id).all<any>()).results.map((r: any) => r.user_id);
  else if (!o.site_id && o.to_role === 'all') ids = (await env.DB.prepare(`SELECT DISTINCT sm.user_id FROM site_members sm JOIN sites s ON s.id=sm.site_id AND s.org_id=? AND s.state='active' ${active}`).bind(o.org_id, o.org_id).all<any>()).results.map((r: any) => r.user_id);
  else if (o.site_id && o.to_role === 'crew') ids = (await env.DB.prepare(`SELECT sm.user_id FROM site_members sm ${active} WHERE sm.site_id=? AND sm.can_approve=0`).bind(o.org_id, o.site_id).all<any>()).results.map((r: any) => r.user_id);
  else if (o.site_id) ids = (await env.DB.prepare(`SELECT sm.user_id FROM site_members sm ${active} WHERE sm.site_id=? AND ${bossOr}`).bind(o.org_id, o.site_id, o.org_id).all<any>()).results.map((r: any) => r.user_id);
  else ids = (await env.DB.prepare(`SELECT DISTINCT sm.user_id FROM site_members sm JOIN sites s ON s.id=sm.site_id AND s.org_id=? AND s.state='active' ${active} WHERE ${bossOr}`).bind(o.org_id, o.org_id, o.org_id).all<any>()).results.map((r: any) => r.user_id);
  return ids.filter((u) => u !== o.from_id);
}

/** 사람마다 마지막 상태 */
export async function orderStates(env: Env, orderId: string): Promise<Map<string, { status: string; reason: string; at: string }>> {
  const rows = (await env.DB.prepare(`SELECT user_id, status, reason, at FROM order_events e WHERE order_id=? AND at=(SELECT MAX(at) FROM order_events WHERE order_id=e.order_id AND user_id=e.user_id)`).bind(orderId).all<any>()).results;
  return new Map(rows.map((r: any) => [r.user_id, { status: r.status, reason: r.reason, at: r.at }]));
}

/** 한 지시의 숫자: 했음·진행·못 함·안 봄, 전화 대상(독촉 두 번 뒤에도 안 봄), 끝남(전원 했음) */
export async function orderSummary(env: Env, o: any, now = Date.now()) {
  const to = await orderRecipients(env, o);
  const st = await orderStates(env, o.id);
  const n = { done: 0, doing: 0, cannot: 0, none: 0 };
  const call: string[] = [], cannot: { user: string; reason: string }[] = [];
  const overdue = o.due < kstDay(new Date(now));
  for (const u of to) {
    const s = st.get(u)?.status || 'none';
    if (s === 'done') n.done++; else if (s === 'cannot') { n.cannot++; cannot.push({ user: u, reason: st.get(u)!.reason }); } else if (s === 'none') n.none++; else n.doing++;
    // 독촉 두 번(1시간 뒤·다음 날 아침) 뒤에도 안 봤거나, 기한이 지났는데 안 끝남 → 운영이 전화
    if ((s === 'none' && Date.parse(o.created_at) <= now - 864e5) || (overdue && (s === 'none' || s === 'seen' || s === 'doing'))) call.push(u);
  }
  return { total: to.length, ...n, call, cannot, overdue, closed: to.length > 0 && n.done === to.length };
}

/** 지시 만들기 + 받는 사람에게 알림 */
export async function createOrder(env: Env, x: { orgId: string; fromId: string; fromName: string; text: string; due?: string; saidBy?: string; siteId?: string | null; toUser?: string | null; toRole?: 'member' | 'admin' | 'crew' | 'all'; urgent?: boolean; src?: string; refId?: string | null; title?: string }) {
  const id = newId('o_');
  const row = { org_id: x.orgId, site_id: x.siteId || null, to_user: x.toUser || null, to_role: x.toRole || 'member', from_id: x.fromId };
  const due = x.due || kstDay();
  await env.DB.prepare('INSERT INTO orders (id,org_id,site_id,to_user,to_role,from_id,said_by,text,due,src,ref_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, row.org_id, row.site_id, row.to_user, row.to_role, x.fromId, x.saidBy || '', x.text, due, x.src || 'order', x.refId || null, nowIso()).run();
  const to = await orderRecipients(env, row);
  const label = SRC_LABEL[x.src || 'order'] || '지시';
  const who = x.saidBy || x.fromName || '';
  for (const u of to) await notify(env, x.orgId, [], { title: x.title || `[${label}] ${who}`.trim(), body: `${x.text.slice(0, 100)} · 기한 ${due.slice(5)} · 눌러서 답하기`, url: '/#home', tag: 'ord-' + id, urgent: !!x.urgent }, x.urgent ? 'safety' : 'remind', `ord:${id}`, u);
  return { id, recipients: to.length, due };
}

/** 독촉: 1차 = 보낸 지 1시간 지나도 안 봄, 2차 = 다음 날 아침(현장 독촉 때) 아직 안 끝남. 사람마다 한 번씩. */
export async function orderRemind(env: Env, stage: 1 | 2, now = Date.now()) {
  const since = new Date(now - 7 * 864e5).toISOString();
  const rows = (await env.DB.prepare(`SELECT * FROM orders WHERE created_at>=? AND created_at<=?`).bind(since, new Date(now - (stage === 1 ? 36e5 : 12 * 36e5)).toISOString()).all<any>()).results;
  for (const o of rows) {
    if (stage === 1 && Date.parse(o.created_at) < now - 864e5) continue;
    const st = await orderStates(env, o.id);
    for (const u of await orderRecipients(env, o)) {
      const s = st.get(u)?.status || 'none';
      if (s === 'done' || s === 'cannot' || (stage === 1 && s !== 'none')) continue;
      await notify(env, o.org_id, [], { title: `[${stage === 1 ? '확인 안 함' : '기한 ' + String(o.due).slice(5)}] ${SRC_LABEL[o.src] || '지시'}`, body: `${String(o.text).slice(0, 100)} · 눌러서 답하기`, url: '/#home', tag: 'ord-' + o.id }, 'remind', `ordr${stage}:${o.id}`, u);
    }
  }
}

/** 대표 아침 보고에 넣을 것: 기한 지났는데 안 끝났거나 '못 함'이 있는 지시 수 */
export async function orderTrouble(env: Env, orgId: string) {
  const rows = (await env.DB.prepare(`SELECT * FROM orders WHERE org_id=? AND created_at>=?`).bind(orgId, new Date(Date.now() - 14 * 864e5).toISOString()).all<any>()).results;
  let n = 0;
  for (const o of rows) { const s = await orderSummary(env, o); if (!s.closed && (s.cannot || (s.overdue && s.done < s.total))) n++; }
  return n;
}

/** 07:00: 밤사이(조용한 시간) 만든 지시를 TBM 전에 한꺼번에 보냄. 이미 받은 사람은 다시 안 감(같은 이름표). */
export async function orderFlush(env: Env, now = Date.now()) {
  const rows = (await env.DB.prepare(`SELECT o.*, u.name AS from_name FROM orders o LEFT JOIN users u ON u.id=o.from_id WHERE o.created_at>=?`).bind(new Date(now - 12 * 36e5).toISOString()).all<any>()).results;
  for (const o of rows) for (const u of await orderRecipients(env, o)) {
    const label = SRC_LABEL[o.src] || '지시';
    await notify(env, o.org_id, [], { title: `[${label}] ${o.said_by || o.from_name || ''}`.trim(), body: `${String(o.text).slice(0, 100)} · 기한 ${String(o.due).slice(5)} · 눌러서 답하기`, url: '/#home', tag: 'ord-' + o.id }, 'remind', `ord:${o.id}`, u);
  }
}
