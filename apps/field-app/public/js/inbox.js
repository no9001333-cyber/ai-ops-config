// 관리자 처리함: 확인할 일보만, 안전·요청 표시 먼저. 카드에서 바로 승인·반려(들어갔다 나올 필요 없음). 표시 없는 것은 한꺼번에 승인.
import { $, esc, api, S, toast, isAdmin, renderNav, V } from './core.js';

const REASONS = ['사진 필요', '인원 빠짐', '위치 불명확', '내일 계획 빠짐', '다시 확인'];

let ALL = null; // 소유자(대표)는 기본 '회사 전체'(한 장·배지 숫자와 같게), 관리자는 '내 현장' // 관리자는 기본 '내 현장'(배정이 없으면 서버가 전체를 줌), 한 번 눌러 전체
export async function viewInbox() {
  if (ALL === null) ALL = !!(S.org && S.org.role === 'owner');
  V.innerHTML = '<p class="empty">불러오는 중…</p>';
  const qs = isAdmin() && !ALL ? '?mine=1' : '';
  const [rows, cnt] = await Promise.all([api('GET', '/api/inbox' + qs), api('GET', '/api/inbox/count' + qs).catch(() => null)]);
  const total = Math.max(cnt?.total ?? rows.length, rows.length);
  S.badge = total; renderNav('inbox');
  const plain = rows.filter((r) => !r.tags.length).slice(0, 200);
  V.innerHTML = `<div class="read"><div><b class="${total ? 'hot' : ''}">${total}</b><span>확인할 일보</span></div>
      <div><b class="${rows.some((r) => r.tags.includes('안전')) ? 'hot' : ''}">${rows.filter((r) => r.tags.includes('안전')).length}</b><span>안전 표시</span></div>
      <div><b>${rows.filter((r) => r.tags.includes('요청')).length}</b><span>요청·부족</span></div></div>
    ${isAdmin() ? `<div class="chips"><button id="scope" aria-pressed="${ALL}">${ALL ? '회사 전체 보는 중 · 내 현장만' : '내 현장만 보는 중 · 회사 전체'}</button></div>` : ''}
    ${total > rows.length ? `<p class="hint">최근 ${rows.length}건을 먼저 보여 줍니다(안전·요청 표시 먼저). 처리하면 나머지가 이어서 나옵니다.</p>` : ''}
    ${cnt?.own ? `<p class="hint">내가 쓴 ${cnt.own}건은 소유자가 확인합니다(여기엔 안 나옴).</p>` : ''}
    ${plain.length > 1 ? `<div class="btns"><button class="go big" id="bulk">표시 없는 ${plain.length}건 한꺼번에 승인</button></div>` : ''}
    <div id="list">${rows.map(card).join('') || '<p class="empty">확인할 일보가 없습니다. 수고하셨습니다.</p>'}</div>`;

  $('#scope')?.addEventListener('click', () => { ALL = !ALL; viewInbox(); });
  $('#bulk')?.addEventListener('click', async (e) => {
    const b = e.target;
    if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = `정말 ${plain.length}건 승인`; return; }
    try { const r = await api('POST', '/api/review/bulk', { ids: plain.map((x) => x.id), seen: Object.fromEntries(plain.map((x) => [x.id, x.updatedAt])) }); toast(`${r.approved}건 승인했습니다.`); viewInbox(); } catch (er) { toast(er.message); }
  });

  $('#list').addEventListener('click', async (e) => {
    const c = e.target.closest('.card[data-id]'); if (!c) return;
    const id = c.dataset.id;
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.more) return expand(c, id);
    if (b.dataset.a === 'approve') return act(c, id, 'approve');
    if (b.dataset.a === 'return') {
      const box = c.querySelector('[data-box]');
      box.innerHTML = `<div class="chips wrap">${REASONS.map((r) => `<button type="button" data-rs="${esc(r)}">${esc(r)}</button>`).join('')}</div>
        <input data-note maxlength="300" placeholder="또는 직접 적기"><div class="btns"><button class="stop" data-a="returnGo">반려 보내기</button></div>`;
      return;
    }
    if (b.dataset.rs) { c.querySelector('[data-note]').value = b.dataset.rs; return; }
    if (b.dataset.a === 'returnGo') { const v = c.querySelector('[data-note]').value.trim(); if (!v) return toast('사유를 골라 주세요.'); return act(c, id, 'return', v); }
    if (b.dataset.a === 'hide') {
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = '정말 숨기기(중복·잘못 올림)'; return; }
      try { await api('POST', `/api/dailies/${id}/hide`, { reason: '처리함에서 숨김' }); gone(c, '숨겼습니다.'); } catch (er) { toast(er.message); }
    }
  });
}

function card(d) {
  const safe = d.tags.includes('안전');
  return `<div class="card inbox ${safe ? 'alarm' : ''}" data-id="${esc(d.id)}">
    <div class="row"><b>${esc(d.site)}</b><span class="meta">${esc(d.author)} · ${esc(d.day.slice(5))}</span></div>
    ${d.tags.length ? `<div>${d.tags.map((t) => `<span class="tag ${t === '안전' ? 'hot' : 'pending'}">${esc(t)}</span>`).join('')}</div>` : ''}
    <div class="pre" data-text>${esc(d.preview)}${d.length > d.preview.length ? '…' : ''}</div>
    <div class="meta">${d.photos ? `사진 ${d.photos}장 · ` : ''}${d.visits ? `방문 ${d.visits}건 · ` : ''}<button class="link" data-more="1">${d.length > d.preview.length || d.photos ? '전체·사진 보기' : '자세히'}</button></div>
    <div data-full></div>
    <div class="btns"><button class="go" data-a="approve">승인</button><button data-a="return">반려</button>${isAdmin() ? '<button class="link" data-a="hide">숨기기</button>' : ''}</div>
    <div data-box></div></div>`;
}

async function expand(c, id) {
  const full = c.querySelector('[data-full]');
  if (full.innerHTML) { full.innerHTML = ''; return; }
  try {
    const [d, p] = await Promise.all([api('GET', `/api/dailies/${id}`), api('GET', `/api/dailies/${id}/photos`)]);
    c.querySelector('[data-text]').textContent = d.raw;
    full.innerHTML = p.photos.length ? `<div class="thumbs">${p.photos.map((x) => `<a href="/api/photos/${esc(x.id)}" target="_blank" rel="noopener"><img loading="lazy" src="/api/photos/${esc(x.id)}" alt="${esc(x.caption || (x.kind === 'sign' ? '서명' : '사진'))}"></a>`).join('')}</div>` : '';
  } catch (er) { toast(er.message); }
}

async function act(c, id, action, note = '') {
  try { await api('POST', `/api/dailies/${id}/review`, { action, note }); gone(c, action === 'approve' ? '승인했습니다.' : '반려했습니다. 작성자에게 알림이 갑니다.'); }
  catch (er) { toast(er.message); }
}
function gone(c, msg) {
  c.classList.add('done'); toast(msg);
  setTimeout(() => { c.remove(); S.badge = Math.max(0, S.badge - 1); renderNav('inbox'); if (!document.querySelector('.card[data-id]')) { if (S.badge > 0) viewInbox(); else $('#list').innerHTML = '<p class="empty">확인할 일보가 없습니다. 수고하셨습니다.</p>'; } }, 250);
}
