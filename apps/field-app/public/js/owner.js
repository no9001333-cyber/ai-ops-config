// 보고 화면(대표·책임자): 한 화면에 어느 현장에서 누가 무엇을 했는지 결과만. 이상(안전·요청·일보 없음·결정)만 위로 올리고 눌러서 확인.
// 승인·마감·구성원 같은 운영 일은 운영 화면에서 걸러 낸다. 책임자는 기록을 보고 피드백만 남긴다.
import { $, esc, api, toast, dday, ddLabel, V, isAdmin, isOwner, store, mine } from './core.js';
import { pushState, pushOn, PUSH_TEXT } from './push.js';

const KST = () => new Date(Date.now() + 9 * 36e5).toISOString().slice(5, 10).replace('-', '/');

function row(b) {
  const bad = b.safety ? 'hot' : (b.req || b.delay) ? 'warn' : !b.wrote ? 'idle' : 'ok';
  const chips = [b.safety ? `<span class="tag hot">안전 ${b.safety}</span>` : '', b.req ? `<span class="tag pending">요청 ${b.req}</span>` : '', b.delay ? '<span class="tag pending">지연</span>' : '', !b.wrote ? '<span class="tag">일보 없음</span>' : ''].join('');
  const who = b.who.length ? esc(b.who.slice(0, 3).join(', ')) + (b.who.length > 3 ? ` 외 ${b.who.length - 3}` : '') : '';
  const inner = `<span class="dot ${bad}"></span><div class="bd"><div class="bh"><b>${esc(b.name)}</b>${chips}</div>
    <div class="meta">${who ? who + ' · ' : ''}${esc(b.line || (b.wrote ? '' : '오늘 올라온 일보 없음'))}</div></div>`;
  return b.dailyId ? `<a class="brow ${bad}" href="#d-${esc(b.dailyId)}">${inner}</a>` : `<div class="brow ${bad}">${inner}</div>`;
}

export async function viewOverview() {
  V.innerHTML = '<p class="empty">불러오는 중…</p>';
  // 두 단계: 진행 중(책임자 — 운영이 받은 것 전부) / 확정(대표 — 운영이 확정·종료한 것만)
  const lv = store.get(mine('level'), isOwner() ? 'final' : 'live');
  const fin = lv === 'final';
  const [ov, ps] = await Promise.all([api('GET', '/api/overview' + (fin ? '?level=final' : '')), pushState().catch(() => 'unsupported')]);
  const orgs = ov.orgs.map((o) => ({ ...o, board: (o.board || []).filter((b) => !fin || b.wrote || b.safety) }));
  const isBad = (b) => b.safety || b.req || b.delay || (!fin && !b.wrote);
  const nBad = orgs.reduce((a, o) => a + o.board.filter(isBad).length + (o.decisionsPending ? 1 : 0), 0);
  V.innerHTML = `
  <div class="seg"><button data-lv="live" class="${fin ? '' : 'on'}">진행 중 · 책임자</button><button data-lv="final" class="${fin ? 'on' : ''}">확정 · 대표</button></div>
  <div class="bhead"><b>${KST()} 현장</b><span class="meta">${nBad ? `이상 ${nBad}곳 · 눌러서 확인` : '이상 없음'}</span></div>
  ${fin ? '<p class="meta">운영이 현장과 확인해 확정한 일만 보입니다.</p>' : ''}
  ${ps === 'ready' ? `<div class="card note slim"><span class="meta">${PUSH_TEXT[ps]}</span> <button class="small" id="pon">알림 켜기</button></div>` : ''}
  ${orgs.map((o) => {
    const board = o.board || [];
    const bad = board.filter(isBad), ok = board.filter((b) => !isBad(b));
    return `<section class="org-block">${orgs.length > 1 ? `<h2>${esc(o.name)}</h2>` : ''}
      ${o.decisionsPending ? `<a class="brow warn" href="#go-${esc(o.id)}"><span class="dot warn"></span><div class="bd"><div class="bh"><b>결정 기다림 ${o.decisionsPending}건</b></div><div class="meta">${esc(o.decisions[0]?.title || '')}${o.decisionsPending > 1 ? ' 외' : ''}</div></div></a>` : ''}
      ${bad.map(row).join('')}
      ${ok.length ? `<div class="bok">${ok.map(row).join('')}</div>` : ''}
      ${!board.length ? `<p class="empty">${fin ? '오늘 확정된 일보가 아직 없습니다.' : '진행 중인 현장이 없습니다.'}</p>` : ''}
    </section>`;
  }).join('') || '<p class="empty">맡은 회사가 없습니다.</p>'}
  <p class="meta center">현장 이름을 누르면 오늘 일보 원문과 피드백 칸이 나옵니다. 전체 기록은 아래 [기록].${isAdmin() ? ' <a href="#ops">운영 화면 →</a>' : ''}</p>`;
  $('#pon')?.addEventListener('click', async () => { try { await pushOn(); viewOverview(); } catch (e) { toast(e.message); } });
  V.querySelectorAll('[data-lv]').forEach((b) => b.addEventListener('click', () => { store.set(mine('level'), b.dataset.lv); viewOverview(); }));
}

// 결정 기다림: Go·Stop·보류 하나만 누르면 끝
export async function viewGo(orgId = '') {
  V.innerHTML = '<p class="empty">불러오는 중…</p>';
  const ov = await api('GET', '/api/overview');
  const orgs = ov.orgs.filter((o) => (!orgId || o.id === orgId) && o.decisions.length);
  V.innerHTML = `<p><a href="#home">← 현장</a></p>
  ${orgs.map((o) => `<section class="org-block"><h2>${esc(o.name)}</h2>${o.decisions.map((d) => `<div class="card dec" data-q="${esc(d.id)}">
      ${d.status === 'hold' ? '<span class="tag pending">보류 중</span> ' : ''}<b>${esc(d.title)}</b>${d.due ? ` <span class="tag ${(dday(d.due) ?? 9) <= 1 ? 'hot' : 'pending'}">${ddLabel(dday(d.due))}</span>` : ''}
      ${d.detail ? `<p class="meta pre">${esc(d.detail)}</p>` : ''}
      ${o.canDecide ? `<input data-c maxlength="300" placeholder="한마디 (선택)"><div class="btns"><button class="go" data-a="go">Go</button><button class="stop" data-a="stop">Stop</button><button data-a="hold">보류</button></div>` : '<p class="meta">결정은 소유자만 합니다.</p>'}</div>`).join('')}</section>`).join('') || '<p class="empty">기다리는 결정이 없습니다.</p>'}`;
  V.querySelectorAll('.dec [data-a]').forEach((b) => b.addEventListener('click', async () => {
    const c = b.closest('[data-q]');
    try { await api('POST', `/api/decisions/${c.dataset.q}/decide`, { status: b.dataset.a, comment: c.querySelector('[data-c]').value, override: b.dataset.ov === '1' }); toast(`${b.textContent}(으)로 기록했습니다.`); viewGo(orgId); }
    catch (e) { if (e.status === 409) b.dataset.ov = '1'; toast(e.message); }
  }));
}
