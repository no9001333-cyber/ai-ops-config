import { $, esc, api, S, toast, route, renderNav, loadMe, logout, STATE, ROLE, V, store, mine, outbox, reportMode } from './core.js';
import { pushState, pushOn, pushOff, PUSH_TEXT } from './push.js';

// ───────── 일보 목록·상세 ─────────
let listFilter = { site: '', state: '' };
export async function viewList() {
  const sites = S.sites;
  V.innerHTML = `<h2>일보</h2>
  <div class="chips" id="cs"><button data-s="" aria-pressed="${!listFilter.site}">전체 현장</button>${sites.map((s) => `<button data-s="${esc(s.id)}" aria-pressed="${listFilter.site === s.id}">${esc(s.name)}</button>`).join('')}</div>
  <div class="chips" id="ct"><button data-t="" aria-pressed="${!listFilter.state}">모든 상태</button>${Object.entries(STATE).map(([k, v]) => `<button data-t="${k}" aria-pressed="${listFilter.state === k}">${v}</button>`).join('')}</div>
  <div id="ls"><p class="empty">불러오는 중…</p></div>`;
  $('#cs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { listFilter.site = b.dataset.s; viewList(); } });
  $('#ct').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { listFilter.state = b.dataset.t; viewList(); } });
  const q = new URLSearchParams(Object.entries(listFilter).filter(([, v]) => v)); q.set('limit', '100');
  const rows = await api('GET', '/api/dailies?' + q);
  $('#ls').innerHTML = rows.map((d) => {
    const first = (Object.values(d.summary).find((v) => v) || d.raw).replace(/^\[\d{2}:\d{2}\]\s*/, '');
    return `<a class="card" href="#d-${esc(d.id)}"><div class="meta"><span class="tag ${d.state}">${STATE[d.state]}</span>${d.tags.map((t) => `<span class="tag ${t === '안전' ? 'hot' : 'pending'}">${esc(t)}</span>`).join('')}${esc(d.site)} · ${esc(d.day)} · ${esc(d.author)}</div>
      <div style="margin-top:4px">${esc(first.length > 90 ? first.slice(0, 90) + '…' : first)}</div>${d.missing.length ? `<div class="meta" style="color:var(--red)">빠진 것: ${esc(d.missing.join(', '))}</div>` : ''}</a>`;
  }).join('') || '<p class="empty">일보가 없습니다.</p>';
}

export async function viewDaily(id) {
  let d = await api('GET', '/api/dailies/' + id);
  const fo = d.foreign;
  const items = Object.entries(d.summary);
  const rep = reportMode();
  V.innerHTML = `<p class="noprint">${rep ? '<a href="#home">← 현장</a> · <a href="#list">기록</a>' : '<a href="#list">← 일보 목록</a>'}</p>
  ${fo && rep ? `<p class="meta">${esc(fo.org)}</p>` : ''}${fo && !rep ? `<div class="card note"><b>${esc(fo.org)}</b> 일보입니다(보기만). 승인·반려하려면 <button type="button" id="fgo">${esc(fo.org)}로 바꾸기</button></div>` : ''}
  <div class="card">
    <h2 style="margin-top:0">${esc(d.site)} 일보 · ${esc(d.day)}</h2>
    <div class="meta"><span class="tag ${d.state}">${STATE[d.state]}</span>작성 ${esc(d.author)}${d.reviewer ? ` · ${d.state === 'approved' ? '승인' : '처리'} ${esc(d.reviewer)}` : ''}</div>
    ${d.state === 'returned' ? `<p class="warn">반려 사유: ${esc(d.reviewNote)}</p>` : ''}
    ${items.length ? `<dl class="sum">${items.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
    ${d.missing.length ? `<p class="warn">빠진 것: ${esc(d.missing.join(', '))}</p>` : ''}
    ${d.tags.length ? `<div>${d.tags.map((t) => `<span class="tag ${t === '안전' ? 'hot' : 'pending'}">${esc(t)}</span>`).join('')}</div>` : ''}
    <h3>원문</h3><p style="white-space:pre-wrap;margin:0">${esc(d.raw)}</p>
    ${d.revisions?.length ? `<details><summary class="meta">고치기 전 원문 ${d.revisions.length}건</summary>${d.revisions.map((v) => `<p class="meta" style="white-space:pre-wrap">${esc(v.savedAt.slice(0, 16).replace('T', ' '))} (${STATE[v.state] || esc(v.state)})\n${esc(v.raw)}</p>`).join('')}</details>` : ''}
    <div id="ph"></div>
    ${(d.feedback || []).map((f) => `<div class="fb"><b>${esc(f.by || '')}</b> <span class="meta">${esc(String(f.at).slice(5, 16).replace('T', ' '))}</span><div>${esc(f.text)}</div></div>`).join('')}
    ${d.canFeedback || fo ? `<form id="fbf" class="noprint"><label for="fbt">피드백</label><div class="row"><input id="fbt" maxlength="300" placeholder="한마디 남기면 쓴 사람에게 바로 갑니다"><button class="small main">보내기</button></div></form>` : ''}
    <div class="btns">
      ${d.canEdit ? `<button type="button" class="${d.state === 'returned' ? 'main' : ''}" id="cont">${d.state === 'returned' ? '고쳐서 다시 올리기' : '이어서 쓰기'}</button>` : ''}
      ${d.canApprove && !rep && d.state === 'pending' ? '<button class="go" id="ap">승인</button><button class="stop" id="rt">반려</button>' : ''}
      ${d.canApprove && !rep && d.state !== 'pending' ? '<button id="ro">확인 대기로 되돌리기</button>' : ''}
      <button id="pr">인쇄·PDF</button>
    </div>
    <p id="st" class="hint"></p>
  </div>`;
  api('GET', `/api/dailies/${id}/photos`).then((p) => {
    const vis = p.visits.map((v) => `<div class="card"><b>${esc(v.arrivedAt)} ${esc(v.place)}</b> <span class="tag">${{ done: '완료', revisit: '재방문 ' + esc(v.revisitDay), quote: '견적' }[v.result]}</span><div class="meta">${esc(v.body)}${v.parts ? ' · 부품 ' + esc(v.parts) : ''} · ${v.signer || !v.noSignReason ? '확인 ' + esc(v.signer || '고객') : '서명 없음(' + esc(v.noSignReason) + ')'}</div></div>`).join('');
    $('#ph').innerHTML = (vis ? `<h3>방문 ${p.visits.length}건</h3>${vis}` : '') + (p.photos.length ? `<h3>사진·서명</h3><div class="thumbs">${p.photos.map((x) => `<a href="/api/photos/${esc(x.id)}" target="_blank" rel="noopener"><img loading="lazy" src="/api/photos/${esc(x.id)}" alt="${esc(x.caption || '사진')}"></a>`).join('')}</div>` : '');
  }).catch(() => {});
  const review = async (action, note = '') => { try { await api('POST', `/api/dailies/${id}/review`, { action, note }); toast(action === 'approve' ? '승인했습니다.' : action === 'return' ? '반려했습니다.' : '되돌렸습니다.'); viewDaily(id); } catch (e) { $('#st').textContent = e.message; } };
  // 이어 쓰기·반려 보완은 그 일보의 날짜로(지난 날 반려도 그날 일보에 붙음)
  $('#fbf')?.addEventListener('submit', async (e) => { e.preventDefault(); const t = $('#fbt').value.trim(); if (!t) return; try { await api('POST', `/api/dailies/${id}/feedback`, { text: t }); toast('피드백을 남겼습니다.'); viewDaily(id); } catch (er) { toast(er.message); } });
  $('#fgo')?.addEventListener('click', async () => { await api('POST', '/api/me/org', { orgId: fo.orgId }); await loadMe(); route(); });
  $('#cont')?.addEventListener('click', () => { store.set(mine('draft'), { site: d.siteId, day: d.day, raw: '', tags: [] }); location.hash = 'write-' + d.siteId; });
  $('#ap')?.addEventListener('click', () => review('approve'));
  $('#ro')?.addEventListener('click', () => review('reopen'));
  $('#rt')?.addEventListener('click', () => {
    const st = $('#st'); st.innerHTML = '<label for="rn">반려 사유 (작성자에게 보입니다)</label><input id="rn" maxlength="300"><div class="btns"><button class="stop" id="rok">반려하기</button></div>';
    $('#rn').focus(); $('#rok').addEventListener('click', () => { const v = $('#rn').value.trim(); if (!v) return $('#rn').focus(); review('return', v); });
  });
  $('#pr').addEventListener('click', () => { try { window.print(); } catch { toast('이 화면에서는 인쇄할 수 없습니다.'); } });
}

// ───────── 내 정보 ─────────
export async function viewMe() {
  renderNav('me');
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  V.innerHTML = `<h2>내 정보</h2><div class="card"><form id="pf"><label for="pn">이름</label><input id="pn" value="${esc(S.me.name)}" maxlength="40"><div class="btns"><button class="small">저장</button></div></form>
    ${S.me.email.endsWith('@link.local') ? '<p class="meta">링크로 들어온 계정입니다. 로그아웃하거나 휴대폰을 바꾸면 관리자에게 새 링크를 받아야 합니다.</p>' : `<p class="meta">${esc(S.me.email)}</p>`}</div>
    ${S.orgs.length > 1 ? `<div class="card"><label for="og">회사 바꾸기</label><select id="og">${S.orgs.map((o) => `<option value="${esc(o.id)}" ${o.id === S.org.orgId ? 'selected' : ''}>${esc(o.name)} · ${ROLE[o.role]}</option>`).join('')}</select></div>` : ''}
    ${standalone ? '' : `<div class="card"><b>휴대폰 홈 화면에 설치</b><p class="meta">아이폰: 사파리 아래 공유 버튼 → "홈 화면에 추가". 안드로이드: 크롬 메뉴(⋮) → "앱 설치" 또는 "홈 화면에 추가". 설치하면 앱처럼 열리고, 연결이 끊겨도 일보를 보관했다가 보냅니다. 설치한 앱을 처음 열면 아래 [코드 받기]의 코드를 넣으세요(10분).</p><div class="btns"><button id="hof" class="small">코드 받기</button></div><p id="hoc" class="ok"></p>${S.install ? '<div class="btns"><button id="ins" class="main">지금 설치</button></div>' : ''}</div>`}
    <div class="card note" id="fl" hidden></div>
    <div class="card"><b>휴대폰 알림</b><p class="meta" id="pst">확인 중…</p><div class="btns" id="pbt"></div></div>
    <div class="card"><b>휴대폰을 잃어버렸을 때</b><p class="meta">이 휴대폰만 남기고 다른 휴대폰·브라우저의 로그인과 알림을 모두 끊습니다.</p><div class="btns"><button id="lox" class="small">다른 휴대폰 모두 로그아웃</button></div></div>
    <div class="btns"><button id="lo" class="stop">로그아웃</button></div>`;
  // 서버가 거절해 휴대폰에 남은 글(현장 종료 등): 복사해서 관리자에게, 다 보냈으면 지우기
  outbox.all().then((all) => {
    const bad = all.filter((x) => x.failed && x.kind !== 'photo');
    if (!bad.length) return;
    const text = bad.map((x) => { const p = x.payload || {}; return `[${p.day || ''}] ${p.raw || [p.place, p.body].filter(Boolean).join(' / ')}`; }).join('\n');
    $('#fl').hidden = false;
    $('#fl').innerHTML = `<b>보내지 못한 글 ${bad.length}건</b><p class="meta">${esc(bad[0].failed)} — 아래 [글 복사] 후 관리자에게 보내 주세요.</p><div class="btns"><button id="flc">글 복사</button><button id="fld" class="small">보냈음(지우기)</button></div>`;
    $('#flc').addEventListener('click', async () => { try { if (navigator.share) await navigator.share({ text }); else { await navigator.clipboard.writeText(text); toast('복사했습니다.'); } } catch {} });
    $('#fld').addEventListener('click', async () => { for (const x of bad) await outbox.del(x.id); viewMe(); });
  });
  pushState().catch(() => 'unsupported').then((ps) => {
    $('#pst').textContent = PUSH_TEXT[ps];
    if (ps === 'ready') { $('#pbt').innerHTML = '<button class="main" id="pon">알림 켜기</button>'; $('#pon').addEventListener('click', async () => { try { await pushOn(); viewMe(); } catch (e) { toast(e.message); } }); }
    if (ps === 'on') { $('#pbt').innerHTML = '<button id="poff">이 휴대폰 알림 끄기</button>'; $('#poff').addEventListener('click', async () => { try { await pushOff(); viewMe(); } catch (e) { toast(e.message); } }); }
  });
  $('#pf').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('PATCH', '/api/me', { name: $('#pn').value }); S.me.name = $('#pn').value; toast('저장했습니다.'); } catch (er) { toast(er.message); } });
  $('#og')?.addEventListener('change', async (e) => { await api('POST', '/api/me/org', { orgId: e.target.value }); await loadMe(); location.hash = ''; route(); });
  $('#ins')?.addEventListener('click', async () => { S.install.prompt(); S.install = null; });
  $('#hof')?.addEventListener('click', async () => { try { const r = await api('POST', '/api/auth/handoff'); $('#hoc').textContent = `코드: ${r.code} (10분 안에 설치한 앱에서 넣기)`; } catch (er) { toast(er.message); } });
  $('#lox').addEventListener('click', async () => { if (!confirm('이 휴대폰만 남기고 다른 곳의 로그인을 모두 끊을까요?')) return; try { const r = await api('POST', '/api/me/logout-others'); toast(`다른 로그인 ${r.ended}곳을 끊었습니다.`); } catch (e) { toast(e.message); } });
  $('#lo').addEventListener('click', () => { if (S.me.email.endsWith('@link.local') && !confirm('로그아웃하면 관리자에게 새 링크를 받아야 다시 들어옵니다. 로그아웃할까요?')) return; logout(); });
}

