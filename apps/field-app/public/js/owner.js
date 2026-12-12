// 보고 화면(대표·책임자): 한 화면에 어느 현장에서 누가 무엇을 했는지 결과만. 이상(안전·요청·일보 없음·결정)만 위로 올리고 눌러서 확인.
// 승인·마감·구성원 같은 운영 일은 운영 화면에서 걸러 낸다. 책임자는 기록을 보고 피드백만 남긴다.
import { $, esc, api, toast, dday, ddLabel, V, S, isAdmin, isOwner, store, mine, ordersBox } from './core.js';
import { pushState, pushOn, PUSH_TEXT } from './push.js';

const KST = () => new Date(Date.now() + 9 * 36e5).toISOString().slice(5, 10).replace('-', '/');

function row(b) {
  const bad = b.safety ? 'hot' : (b.req || b.delay) ? 'warn' : !b.wrote ? 'idle' : 'ok';
  const chips = [b.safety ? `<span class="tag hot">안전 ${b.safety}</span>` : '', b.req ? `<span class="tag pending">요청 ${b.req}</span>` : '', b.delay ? '<span class="tag pending">지연</span>' : '', !b.wrote ? '<span class="tag">일보 없음</span>' : '', b.pre ? '<span class="tag">소장 확정 전</span>' : '', b.proxy ? '<span class="tag pending">대신확정</span>' : '', b.reportState === 'returned' ? '<span class="tag pending">반려됨</span>' : ''].join('');
  const who = b.who.length ? esc(b.who.slice(0, 3).join(', ')) + (b.who.length > 3 ? ` 외 ${b.who.length - 3}` : '') : '';
  const inner = `<span class="dot ${bad}"></span><div class="bd"><div class="bh"><b>${esc(b.name)}</b>${chips}</div>
    <div class="meta">${b.people ? b.people + '명 · ' : ''}${who ? who + ' · ' : ''}${esc(b.line || (b.wrote ? '' : '오늘 올라온 일보 없음'))}</div></div>`;
  if (b.reportId) return `<a class="brow ${bad}" href="#sr-${esc(b.reportId)}">${inner}</a>`;
  if (b.pre && isAdmin()) return `<a class="brow ${bad}" href="#site-${esc(b.id)}">${inner}</a>`; // 소장 미확정 → 운영이 현장 화면에서 대신 확정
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
  <div id="ordBox"></div>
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
  ordersBox($('#ordBox'));
  if (isAdmin() && !fin) api('GET', '/api/site-reports?state=confirmed').then((r) => {
    const list = Array.isArray(r) ? r : [];
    if (!list.length) return;
    $('#ordBox').insertAdjacentHTML('afterend', `<div class="card orders"><b>운영 확정 기다리는 현장 일보 ${list.length}건</b>${list.slice(0, 10).map((x) => `<p><a href="#sr-${esc(x.id)}">${esc(x.day.slice(5))} ${esc(x.site || '')} · ${esc(x.boss || '')}${x.people ? ' · ' + x.people + '명' : ''}</a></p>`).join('')}</div>`);
  }).catch(() => {});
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


// 지시: 보내기(회사 전체·현장 하나, 기한, 말로 한 지시 대신 올리기) + 보낸 지시 숫자(했음·진행·못 함·안 봄), 전화 대상, 못 함 이유
export async function viewOrders() {
  V.innerHTML = '<p class="empty">불러오는 중…</p>';
  const [ov, sent] = await Promise.all([api('GET', '/api/overview'), api('GET', '/api/orders/sent')]);
  const org = ov.orgs.find((o) => o.id === S.org.orgId) || ov.orgs[0];
  const sites = (org?.board || []).map((b) => [b.id, b.name]);
  const t0 = new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10);
  const t1 = new Date(Date.now() + 33 * 36e5).toISOString().slice(0, 10);
  V.innerHTML = `
  <form id="of" class="card">
    <b>현장에 지시 보내기</b>
    <select id="osite"><option value="">${esc(S.org.orgName)} 현장 직원 전체</option>${sites.map(([id, n]) => `<option value="${esc(id)}">${esc(n)}</option>`).join('')}</select>
    <textarea id="otext" maxlength="300" placeholder="예: 내일 오전 10시 감리 점검, 3층 개구부 덮개 다시 확인"></textarea>
    <div class="seg" id="odue"><button type="button" data-d="${t0}" class="on">오늘까지</button><button type="button" data-d="${t1}">내일까지</button><input type="date" id="odd" min="${t0}"></div>
    <input id="osaid" maxlength="40" placeholder="말로 한 지시를 대신 올릴 때: 지시한 분 (예: 대표)">
    <label class="meta"><input type="checkbox" id="ourg"> 긴급 안전·작업중지 (반장까지 바로, 소장에게도 알림)</label>
    <button class="main">보내기</button>
  </form>
  <h2>보낸 지시</h2>
  ${sent.map((o) => `<div class="card slim ${o.closed ? 'done' : ''}">
    <div><span class="tag ${o.cannot || o.overdue && !o.closed ? 'hot' : o.closed ? 'approved' : 'pending'}">${o.closed ? '끝남' : esc(o.label)}</span> ${esc(o.text)}</div>
    <div class="meta">${esc(o.from)} → ${esc(o.to)} · 기한 ${esc(o.due.slice(5))}${o.overdue && !o.closed ? ' <b class="warn">지남</b>' : ''}</div>
    <div class="ocnt"><b>했음 ${o.done}</b> · 진행 ${o.doing} · <span class="${o.cannot ? 'warn' : ''}">못 함 ${o.cannot}</span> · 안 봄 ${o.none} <span class="meta">/ ${o.total}명</span></div>
    ${o.call.length ? `<div class="warn">전화 대상: ${esc(o.call.join(', '))}</div>` : ''}
    ${o.reasons.map((r) => `<div class="fb"><b>${esc(r.who)}</b> 못 함: ${esc(r.reason)}</div>`).join('')}
  </div>`).join('') || '<p class="empty">보낸 지시가 없습니다.</p>'}`;
  let due = t0;
  $('#odue').addEventListener('click', (e) => { const b = e.target.closest('[data-d]'); if (!b) return; due = b.dataset.d; $('#odue').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); });
  $('#odd').addEventListener('change', (e) => { if (e.target.value) { due = e.target.value; $('#odue').querySelectorAll('button').forEach((x) => x.classList.remove('on')); } });
  $('#of').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { const r = await api('POST', '/api/orders', { text: $('#otext').value, siteId: $('#osite').value, due, saidBy: $('#osaid').value, urgent: $('#ourg').checked }); toast(`${r.recipients}명에게 보냈습니다. 답이 없으면 1시간 뒤·다음 날 아침 다시 알립니다.`); viewOrders(); }
    catch (er) { toast(er.message); }
  });
}
