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
      <div class="btns">${o.forwarded ? '' : `<button class="small main" data-f>${o.proxy ? '소장 대신 반장에게 전달' : '반장에게 전달'}</button>`}${o.proxy ? '' : '<button class="small go" data-s="done">했음</button><button class="small stop" data-s="cannot">못 함</button>'}</div></div>`).join('') : '<p class="meta">받은 지시가 없습니다.</p>'}
  </section>

  <section class="card">
    <b>③ 오늘 인원 ${t.people}명</b>
    ${t.byCrew.length ? `<table class="mini">${t.byCrew.map((c) => `<tr><td>${esc(c.crew)}</td><td>${c.wrote ? `${c.people}명` : '<span class="warn">안 올림</span>'}</td></tr>`).join('')}</table>` : '<p class="meta">반장이 아직 없습니다. 반장을 배정하면 반별 인원이 저절로 모입니다.</p>'}
    ${crew.length ? `<details><summary class="meta">반 이름 붙이기</summary>${crew.map((c) => `<div class="row"><span>${esc(c.name)}</span><input data-crew="${esc(c.userId)}" value="${esc(c.crew)}" maxlength="20" placeholder="예: 통신1반" style="width:9em"></div>`).join('')}</details>` : ''}
  </section>
  <section class="card" id="wkBox"><b>④ 명부·출입</b> <span class="meta">불러오는 중…</span></section>`;

  workersCard(siteId);
  $('#rok')?.addEventListener('click', async () => {
    const raw = $('#rraw').value.trim();
    if (!raw) return toast('현장 일보가 비어 있습니다.');
    const hits = findSensitiveDetail(raw);
    if (hits.length) return toast(`넣을 수 없는 정보: ${hits.map((h) => h.text).join(', ')}`);
    try { const r = await api('POST', `/api/site/${encodeURIComponent(siteId)}/report`, { raw, people: Number($('#rppl').value) || 0, day: t.day }); toast((r.kept ? `사고 원문 ${r.kept}줄은 그대로 붙였습니다. ` : '') + (r.final ? '확정했습니다. 행사 현장이라 바로 대표 보고에 들어갑니다.' : '확정했습니다. 운영이 확인하면 위로 올라갑니다.')); viewSite(siteId); }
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

// ④ 명부: 신규자 안전교육 자리에서 등록 → 소장 [승인] = 출입 허용. 얼굴 사진은 앱에 넣지 않음(게이트 쪽만)
async function workersCard(siteId) {
  const el = $('#wkBox');
  let r; try { r = await api('GET', `/api/site/${encodeURIComponent(siteId)}/workers`); } catch (e) { el.innerHTML = `<b>④ 명부·출입</b> <span class="meta">${esc(e.message)}</span>`; return; }
  const pend = r.workers.filter((w) => w.state === 'pending');
  const bad = r.workers.filter((w) => !w.allowed && w.state !== 'pending');
  const soon = r.workers.filter((w) => w.allowed && w.expiresSoon);
  el.innerHTML = `<b>④ 명부·출입</b> <span class="meta">출입 가능 ${r.allowed} · 승인 대기 ${r.pending} · 막힘 ${r.blocked}</span>
    ${pend.map((w) => `<div class="ord" data-w="${esc(w.id)}"><b>${esc(w.name)}</b> <span class="meta">${esc([w.company, w.crew, w.trade].filter(Boolean).join(' · '))}${w.faceConsent ? ' · 얼굴' : ' · QR ' + esc(w.cardNo)}</span><div class="btns"><button class="small go" data-wa>승인</button></div></div>`).join('')}
    ${bad.map((w) => `<div class="ord" data-w="${esc(w.id)}" data-exp="${esc(w.licenseExpiry)}"><span class="warn"><b>${esc(w.name)}</b> 막힘: ${esc(w.blockReason || (w.licenseExpiry ? '자격 만료 ' + w.licenseExpiry : ''))}</span><div class="btns"><button class="small go" data-wr>다시 승인</button><button class="small" data-wl>퇴사</button></div></div>`).join('')}
    ${r.allowed ? `<details><summary class="meta">출입 가능 ${r.allowed}명 · 차단·퇴사</summary>${r.workers.filter((w) => w.allowed).map((w) => `<div class="ord" data-w="${esc(w.id)}"><b>${esc(w.name)}</b> <span class="meta">${esc([w.company, w.crew].filter(Boolean).join(' · '))}</span><div class="btns"><button class="small stop" data-wb>차단</button><button class="small" data-wl>퇴사</button></div></div>`).join('')}</details>` : ''}
    ${soon.map((w) => `<div class="meta">${esc(w.name)} 자격 ${esc(w.licenseExpiry)} 만료 예정</div>`).join('')}
    <details><summary class="meta">신규자 등록 (안전교육 자리에서)</summary><form id="wkf">
      <label><input type="checkbox" id="wc"> 개인정보 동의서 받음</label>
      <label><input type="checkbox" id="wfc"> 얼굴 정보 별도 동의 (안 하면 QR 카드)</label>
      <input id="wn" maxlength="30" placeholder="이름">
      <div class="two"><input id="wco" maxlength="40" placeholder="협력사"><input id="wcr" maxlength="20" placeholder="반 (예: 통신1반)"></div>
      <div class="two"><input id="wtr" maxlength="20" placeholder="직종"><input id="wcert" maxlength="30" placeholder="기초교육 이수증 번호"></div>
      <div class="two"><label class="meta">기초교육 이수일<input id="wbe" type="date"></label><label class="meta">자격 만료일(있으면)<input id="wle" type="date"></label></div>
      <label><input type="checkbox" id="wse"> 현장 신규자 교육 마침</label>
      <div class="btns"><button class="main">등록</button></div>
      <p class="hint">주민번호·계좌·전화번호·이수증 사진은 받지 않습니다. 앱 QR은 법정 전자카드를 대신하지 않습니다.</p></form></details>`;
  el.querySelectorAll('[data-wa]').forEach((b) => b.addEventListener('click', async () => {
    try { await api('POST', `/api/workers/${b.closest('[data-w]').dataset.w}/approve`); toast('승인했습니다. 지금부터 출입할 수 있습니다.'); workersCard(siteId); } catch (e) { toast(e.message); }
  }));
  // 막힌 사람 다시 승인: 자격 만료면 새 만료일을 받아 갱신 확인 후 승인. 차단·퇴사는 사유 한 줄
  el.querySelectorAll('[data-wr]').forEach((b) => b.addEventListener('click', async () => {
    const row = b.closest('[data-w]'); let licenseExpiry;
    if (row.dataset.exp && row.dataset.exp < new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)) { licenseExpiry = (prompt('갱신된 자격 만료일 (예: 2027-12-31)') || '').trim(); if (!licenseExpiry) return; }
    try { await api('POST', `/api/workers/${row.dataset.w}/approve`, licenseExpiry ? { licenseExpiry } : {}); toast('다시 승인했습니다.'); workersCard(siteId); } catch (e) { toast(e.message); }
  }));
  el.querySelectorAll('[data-wb],[data-wl]').forEach((b) => b.addEventListener('click', async () => {
    const leave = b.hasAttribute('data-wl');
    const reason = leave ? '퇴사' : (prompt('차단 사유 한 줄') || '').trim(); if (!reason) return;
    try { await api('POST', `/api/workers/${b.closest('[data-w]').dataset.w}/block`, { reason, leave }); toast(leave ? '퇴사 처리했습니다.' : '차단했습니다. 게이트도 막힙니다.'); workersCard(siteId); } catch (e) { toast(e.message); }
  }));
  $('#wkf')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r2 = await api('POST', `/api/site/${encodeURIComponent(siteId)}/workers`, { consent: $('#wc').checked, faceConsent: $('#wfc').checked, siteEdu: $('#wse').checked,
        name: $('#wn').value, company: $('#wco').value, crew: $('#wcr').value, trade: $('#wtr').value, certNo: $('#wcert').value, basicEduDate: $('#wbe').value, licenseExpiry: $('#wle').value });
      toast(r2.cardNo ? `등록했습니다. QR 카드 ${r2.cardNo}를 주세요. 소장 승인 뒤 출입됩니다.` : '등록했습니다. 얼굴 등록 뒤 소장 승인하면 출입됩니다.'); workersCard(siteId);
    } catch (er) { toast(er.message); }
  });
}
