// 현장 운영(소장) 한 화면, 세 칸: ① 반 일보가 모인 현장 일보 1장 → [확정] ② 받은 지시를 반장에게 전달·반장 답 숫자 ③ 오늘 인원.
// 소장 손에는 확인과 확정만. 반장 글은 소장에게만 오고, 위로는 현장당 이 1장만 올라간다.
import { $, esc, api, S, toast, today, V, isAdmin, bossSites, ordersBox } from './core.js';
import { findSensitiveDetail } from '../lib/rules.js';

const STATE = { confirmed: '소장 확정 · 운영 확인 중', approved: '운영 확정', returned: '반려됨 · 고쳐서 다시 확정' };

export async function viewSite(siteId) {
  const mine = isAdmin() ? S.sites.filter((s) => s.state === 'active') : bossSites();
  if (!siteId) siteId = mine[0]?.id;
  if (!siteId) { V.innerHTML = '<p class="empty">맡은 현장이 없습니다.</p>'; return; }
  V.innerHTML = '<p class="empty">불러오는 중…</p>';
  const t = await api('GET', `/api/site/${encodeURIComponent(siteId)}/today`);
  const crew = t.crew.filter((x) => !x.boss);
  const wrote = crew.filter((x) => x.dailyId).length;
  const rep = t.report;
  const base = rep && rep.state !== 'returned' ? rep.raw : (rep?.raw && rep.state === 'returned' ? rep.raw : t.draft);
  V.innerHTML = `
  ${mine.length > 1 ? `<div class="chips">${mine.map((s) => `<a class="chip" href="#site-${esc(s.id)}" aria-pressed="${s.id === siteId}">${esc(s.name)}</a>`).join('')}</div>` : `<p class="sitename">${esc(t.site.name)}</p>`}
  <div id="ordBox"></div>

  <section class="card">
    <div class="row"><b>① 현장 일보 ${esc(t.day.slice(5))}</b><span class="meta">반 ${wrote}/${crew.length} 올라옴${t.missing.length ? ` · 안 올림: ${esc(t.missing.join(', '))}` : ''}</span></div>
    ${rep ? `<p class="tag ${rep.state === 'approved' ? 'approved' : rep.state === 'returned' ? 'hot' : 'pending'}">${STATE[rep.state]}${rep.reviewNote ? ' · ' + esc(rep.reviewNote) : ''}</p>` : '<p class="meta">반 일보를 반별로 모은 초안입니다. 고칠 곳만 고치고 [확정]. 사고 줄은 지워도 원문이 남습니다.</p>'}
    <textarea id="rraw" maxlength="8000" ${rep?.state === 'approved' ? 'readonly' : ''}>${esc(base)}</textarea>
    <div class="row"><label>인원 <input id="rppl" type="number" min="0" max="5000" value="${rep?.people || t.people}" style="width:6em" ${rep?.state === 'approved' ? 'readonly' : ''}> 명</label><span class="meta">반 합계 ${t.people}명</span></div>
    ${rep?.state === 'approved' ? '' : `<button class="main big" id="rok">${rep ? '다시 확정' : '확정'}</button>`}
    ${crew.length ? `<details><summary class="meta">반별 원문 ${wrote}건</summary>${crew.map((c) => `<div class="fb"><b>${esc(c.crew || c.name)}</b>${c.crew ? ` <span class="meta">${esc(c.name)}</span>` : ''} ${c.dailyId ? c.lines.map((l) => `<div>${esc(l)}</div>`).join('') : '<span class="warn">안 올림</span>'}</div>`).join('')}</details>` : ''}
  </section>

  <section class="card">
    <b>② 받은 지시 → 반장에게</b>
    ${t.orders.length ? t.orders.map((o) => `<div class="ord" data-o="${esc(o.id)}">
      <div>${esc(o.text)}</div><div class="meta">${esc(o.from)} · 기한 ${esc(o.due.slice(5))}${o.crew ? ` · 반장 했음 ${o.crew.done}/${o.crew.total}${o.crew.cannot ? ` · <b class="warn">못 함 ${o.crew.cannot}</b>` : ''}${o.crew.none ? ` · 안 봄 ${o.crew.none}` : ''}` : ''}</div>
      <div class="btns">${o.forwarded ? '' : '<button class="small main" data-f>반장에게 전달</button>'}<button class="small go" data-s="done">했음</button><button class="small stop" data-s="cannot">못 함</button></div></div>`).join('') : '<p class="meta">받은 지시가 없습니다.</p>'}
  </section>

  <section class="card">
    <b>③ 오늘 인원 ${t.people}명</b>
    ${t.byCrew.length ? `<table class="mini">${t.byCrew.map((c) => `<tr><td>${esc(c.crew)}</td><td>${c.wrote ? `${c.people}명` : '<span class="warn">안 올림</span>'}</td></tr>`).join('')}</table>` : '<p class="meta">반장이 아직 없습니다. 반장을 배정하면 반별 인원이 저절로 모입니다.</p>'}
    ${crew.length ? `<details><summary class="meta">반 이름 붙이기</summary>${crew.map((c) => `<div class="row"><span>${esc(c.name)}</span><input data-crew="${esc(c.userId)}" value="${esc(c.crew)}" maxlength="20" placeholder="예: 통신1반" style="width:9em"></div>`).join('')}</details>` : ''}
  </section>`;

  $('#rok')?.addEventListener('click', async () => {
    const raw = $('#rraw').value.trim();
    if (!raw) return toast('현장 일보가 비어 있습니다.');
    const hits = findSensitiveDetail(raw);
    if (hits.length) return toast(`넣을 수 없는 정보: ${hits.map((h) => h.text).join(', ')}`);
    try { const r = await api('POST', `/api/site/${encodeURIComponent(siteId)}/report`, { raw, people: Number($('#rppl').value) || 0, day: t.day }); toast(r.kept ? `확정했습니다. 사고 원문 ${r.kept}줄은 그대로 붙였습니다.` : '확정했습니다. 운영이 확인하면 위로 올라갑니다.'); viewSite(siteId); }
    catch (e) { toast(e.message); }
  });
  V.querySelectorAll('[data-o]').forEach((el) => el.addEventListener('click', async (e) => {
    const id = el.dataset.o;
    try {
      if (e.target.closest('[data-f]')) { const r = await api('POST', `/api/orders/${id}/forward`, { siteId }); toast(`반장 ${r.recipients ?? ''}명에게 전달했습니다.`); return viewSite(siteId); }
      const b = e.target.closest('[data-s]'); if (!b) return;
      let reason = '';
      if (b.dataset.s === 'cannot') { reason = (prompt('못 하는 이유를 한 줄로 적어 주세요.') || '').trim(); if (!reason) return; }
      await api('POST', `/api/orders/${id}/ack`, { status: b.dataset.s, reason }); toast('답을 올렸습니다.'); viewSite(siteId);
    } catch (er) { toast(er.message); }
  }));
  V.querySelectorAll('[data-crew]').forEach((i) => i.addEventListener('change', async () => {
    try { await api('PATCH', `/api/site/${encodeURIComponent(siteId)}/crew/${encodeURIComponent(i.dataset.crew)}`, { crew: i.value }); toast('반 이름을 바꿨습니다.'); } catch (e) { toast(e.message); }
  }));
  // 현장 지시 말고 회사 전체 지시·피드백 등은 맨 위 상자(소장 본인 몫)
  ordersBox($('#ordBox'));
}

// 현장 일보 1장 보기(운영: 확정·반려, 대표·책임자: 보기)
export async function viewReport(id) {
  V.innerHTML = '<p class="empty">불러오는 중…</p>';
  const r = await api('GET', `/api/site-reports/${encodeURIComponent(id)}`);
  V.innerHTML = `<p><a href="#home">← 현장</a></p>
  <div class="card">
    <div class="row"><b>${esc(r.site)} ${esc(r.day.slice(5))} 현장 일보</b><span class="tag ${r.state === 'approved' ? 'approved' : r.state === 'returned' ? 'hot' : 'pending'}">${STATE[r.state]}</span></div>
    <div class="meta">소장 ${esc(r.boss)}${r.tags.includes('대신확정') ? ' · <b class="warn">소장 미확정(운영 대신)</b>' : ''} · 인원 ${r.people}명</div>
    <div class="lines pre">${r.raw.split('\n').map((l) => `<div class="${/^\[원문/.test(l) ? 'warn' : ''}">${esc(l)}</div>`).join('')}</div>
    ${r.canReview && r.state === 'confirmed' ? `<input id="rn" maxlength="300" placeholder="반려 사유(반려할 때만)"><div class="btns"><button class="go" id="ap">확정</button><button class="stop" id="rt">반려</button></div>` : ''}
  </div>`;
  const go = async (action) => { try { await api('POST', `/api/site-reports/${encodeURIComponent(id)}/review`, { action, note: $('#rn').value }); toast(action === 'approve' ? '확정했습니다. 대표 보고에 들어갑니다.' : '소장에게 반려했습니다.'); viewReport(id); } catch (e) { toast(e.message); } };
  $('#ap')?.addEventListener('click', () => go('approve'));
  $('#rt')?.addEventListener('click', () => go('return'));
}
