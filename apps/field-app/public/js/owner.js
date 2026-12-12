// 대표·소유자 하루 한 장: 내가 맡은 회사 전부를 한 화면에. 위에서부터 결정 → 안전 신호 → 마감 → 안 들어온 현장.
import { $, esc, api, toast, dday, ddLabel, V, store } from './core.js';
import { pushState, pushOn, PUSH_TEXT } from './push.js';

export async function viewOverview(focusId = '') {
  V.innerHTML = '<p class="empty">불러오는 중…</p>';
  const [ov, ps] = await Promise.all([api('GET', '/api/overview'), pushState().catch(() => 'unsupported')]);
  const all = ov.orgs;
  const nDec = all.reduce((a, o) => a + (o.decisionsPending ?? o.decisions.filter((d) => d.status !== 'hold').length), 0);
  const nSafe = all.reduce((a, o) => a + (o.safetyTotal ?? o.signals.filter((s) => s.tags.includes('안전')).length), 0);
  const nDl = all.reduce((a, o) => a + (o.dueSoon ?? o.deadlines.filter((d) => (dday(d.due) ?? 9) <= 1).length), 0);
  const nMiss = all.reduce((a, o) => a + o.missing.length, 0);
  V.innerHTML = `
  <div class="read four"><div><b class="${nDec ? 'hot' : ''}">${nDec}</b><span>결정</span></div><div><b class="${nSafe ? 'hot' : ''}">${nSafe}</b><span>안전</span></div>
    <div><b class="${nDl ? 'hot' : ''}">${nDl}</b><span>마감 D-1</span></div><div><b>${nMiss}</b><span>일보 없음</span></div></div>
  ${store.get('ownerGuide') ? '' : `<div class="card note" id="og"><b>이 화면 쓰는 법</b><p class="meta">하루 한 번 위에서부터 보면 됩니다. <b>결정</b>은 Go·Stop·보류 중 하나만 누르세요. 빨간 <b>안전</b>은 눌러서 원문을 보세요. 아래 <b>알림 켜기</b>를 누르면 결정·안전·마감만 휴대폰으로 옵니다. 직원 초대는 아래 메뉴 <b>관리</b> → 이름을 쉼표로 적고 [보내기].</p><div class="btns"><button class="small" id="ogx">알았습니다</button></div></div>`}
  ${ps === 'ready' || ps === 'install' ? `<div class="card note"><b>휴대폰 알림</b><p class="meta">${PUSH_TEXT[ps]}</p>${ps === 'ready' ? '<div class="btns"><button class="main" id="pon">알림 켜기</button></div>' : ''}</div>` : ''}
  ${all.map((o) => `<section class="org-block">
    <h2>${esc(o.name)} <span class="meta">일보 ${o.wrote}/${o.sites}${o.pending ? ` · 확인 대기 ${o.pending}` : ''}</span></h2>
    ${o.board?.length > 1 ? `<table class="board"><tr><th>현장</th><th>일보</th><th>안전</th><th>요청</th></tr>${o.board.map((b, i) => `<tr class="${i >= 8 ? 'more' : ''}" ${i >= 8 ? 'hidden' : ''}><td>${esc(b.name)}</td><td>${b.wrote ? '✓' : '<span class="hot">없음</span>'}</td><td class="${b.safety ? 'hot' : ''}">${b.safety || '·'}</td><td>${b.req || '·'}</td></tr>`).join('')}</table>${o.board.length > 8 ? `<button class="small" data-more>현장 ${o.board.length - 8}곳 더 보기</button>` : ''}` : ''}
    ${o.decisions.map((d) => `<div class="card dec ${d.id === focusId ? 'focus' : ''}" id="q-${esc(d.id)}" data-q="${esc(d.id)}">
      ${d.status === 'hold' ? '<span class="tag pending">보류 중</span> ' : ''}<b>${esc(d.title)}</b>${d.due ? ` <span class="tag ${(dday(d.due) ?? 9) <= 1 ? 'hot' : 'pending'}">${ddLabel(dday(d.due))}</span>` : ''}
      ${d.detail ? `<p class="meta pre">${esc(d.detail)}</p>` : ''}
      ${o.canDecide ? `<input data-c maxlength="300" placeholder="이유·조건 (선택)"><div class="btns"><button class="go" data-a="go">Go</button><button class="stop" data-a="stop">Stop</button><button data-a="hold">보류</button></div>` : '<p class="meta">결정은 소유자만 합니다.</p>'}</div>`).join('')}
    ${o.decisionsTotal > o.decisions.length ? `<p class="meta">안건 외 ${o.decisionsTotal - o.decisions.length}건 더 있음</p>` : ''}
    ${o.signals.map((s) => `<a class="card sig ${s.tags.includes('안전') ? 'alarm' : ''}" href="#d-${esc(s.id)}">${s.tags.map((t) => `<span class="tag ${t === '안전' ? 'hot' : 'pending'}">${esc(t)}</span>`).join('')}<b>${esc(s.site)}</b><div class="meta">${esc(s.preview)}</div></a>`).join('')}
    ${o.deadlines.map((d) => { const x = dday(d.due); return `<div class="card dl"><div class="dd ${x !== null && x <= 1 ? 'hot' : x !== null && x <= 3 ? 'warn' : ''}">${ddLabel(x)}</div><div>${esc(d.title)}<div class="meta">${esc(d.due)}</div></div></div>`; }).join('')}
    ${o.deadlinesTotal > o.deadlines.length ? `<p class="meta">마감 외 ${o.deadlinesTotal - o.deadlines.length}건 더 있음</p>` : ''}${o.overdue ? `<p class="meta hot">지난 마감 ${o.overdue}건 처리 안 됨</p>` : ''}
    ${o.missing.length ? `<p class="meta">오늘 일보 없음: ${o.missing.map(esc).join(', ')}</p>` : ''}
    ${o.decidedToday?.length ? `<p class="meta">최근 결정: ${o.decidedToday.map((d) => `${esc(d.title)} ${d.status === 'go' ? 'Go' : 'Stop'}(${esc(d.by || '')})`).join(', ')}</p>` : ''}
    ${o.signalsTotal > o.signals.length ? `<p class="meta">신호 외 ${o.signalsTotal - o.signals.length}건 더 있음</p>` : ''}
    ${o.quietTotal ? `<p class="meta">오늘 안 쓴 사람 ${o.quietTotal}명: ${o.quietPeople.map(esc).join(', ')}${o.quietTotal > o.quietPeople.length ? ' 외' : ''}</p>` : ''}
    ${!o.decisions.length && !o.signals.length && !o.deadlines.length && !o.missing.length ? '<p class="empty">특이사항 없음</p>' : ''}
  </section>`).join('') || '<p class="empty">맡은 회사가 없습니다.</p>'}`;
  V.querySelectorAll('[data-more]').forEach((b) => b.addEventListener('click', () => { b.previousElementSibling.querySelectorAll('tr.more').forEach((r) => (r.hidden = false)); b.remove(); }));
  $('#ogx')?.addEventListener('click', () => { store.set('ownerGuide', 1); $('#og').remove(); });
  $('#pon')?.addEventListener('click', async () => { try { await pushOn(); viewOverview(); } catch (e) { toast(e.message); } });
  if (focusId) document.getElementById('q-' + focusId)?.scrollIntoView({ block: 'center' });
  V.querySelectorAll('.dec [data-a]').forEach((b) => b.addEventListener('click', async () => {
    const c = b.closest('[data-q]');
    try { await api('POST', `/api/decisions/${c.dataset.q}/decide`, { status: b.dataset.a, comment: c.querySelector('[data-c]').value, override: b.dataset.ov === '1' }); toast(`${b.textContent}(으)로 기록했습니다.`); viewOverview(); }
    catch (e) { if (e.status === 409) b.dataset.ov = '1'; toast(e.message); }
  }));
}
