import { $, esc, api, S, toast, today, dday, ddLabel, isOwner, ROLE, V } from './core.js';
const SITE_STATE = { planned: '예정', active: '진행', closed: '닫힘' };
const DEC = { pending: '대기', go: 'Go', stop: 'Stop', hold: '보류' };

// ───────── 관리 ─────────
const ADMIN_TABS = [['decisions', '결정 안건'], ['members', '구성원'], ['sites', '현장'], ['kinds', '양식'], ['deadlines', '마감'], ['export', '내보내기'], ['audit', '기록']];
const ACT = { 'auth.login': '로그인', 'org.create': '회사 만듦', 'member.join': '가입', 'member.remove': '구성원 내보냄', 'member.role': '등급 바꿈', 'member.link': '로그인 링크 발급', 'invite.create': '초대', 'site.create': '현장 추가', 'site.update': '현장 수정', 'site.members': '현장 배정 바꿈', 'kind.create': '양식 추가', 'kind.update': '양식 수정', 'daily.create': '일보 올림', 'daily.update': '일보 고침', 'daily.approve': '일보 승인', 'daily.return': '일보 반려', 'daily.reopen': '일보 되돌림', 'decision.create': '안건 올림', 'decision.go': 'Go 결정', 'decision.stop': 'Stop 결정', 'decision.hold': '보류', 'decision.pending': '결정 되돌림', 'deadline.create': '마감 추가', 'deadline.done': '마감 완료', 'deadline.open': '마감 다시 열기', 'deadline.missed': '마감 놓침', 'export.dailies': '엑셀 내보내기', 'export.all': '전체 내보내기', 'daily.append': '일보 이어 씀', 'daily.hide': '일보 숨김', 'daily.unhide': '숨김 해제', 'member.logout': '로그인 끊음', 'push.on': '알림 켬' };
export async function viewAdmin(tab) {
  V.innerHTML = `<h2>관리</h2><div class="tabs">${ADMIN_TABS.map(([k, l]) => `<a href="#admin-${k}"><button class="small" aria-pressed="${k === tab}" ${k === tab ? 'style="background:var(--dark);color:#fff"' : ''}>${l}</button></a>`).join('')}<a href="#me"><button class="small">내 정보</button></a></div><div id="ad"><p class="empty">불러오는 중…</p></div>`;
  const ad = $('#ad');
  if (tab === 'decisions') return viewDecide(ad);
  if (tab === 'members') return adminMembers(ad);
  if (tab === 'sites') return adminSites(ad);
  if (tab === 'kinds') return adminKinds(ad);
  if (tab === 'deadlines') return adminDeadlines(ad);
  if (tab === 'export') return adminExport(ad);
  if (tab === 'audit') return adminAudit(ad);
}

// 휴대폰 공유창(카톡·문자) → 안 되면 복사. 보낼 글을 같이 붙인다.
export async function share(link, name = '') {
  const text = `${name ? name + '님, ' : ''}현장일보 앱 링크입니다. 눌러서 들어오신 뒤 마이크 누르고 오늘 한 일 말하고 '올리기' 한 번이면 끝입니다.`;
  try { if (navigator.share) { await navigator.share({ title: '현장일보', text, url: link }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(`${text}\n${link}`); toast('글과 링크를 복사했습니다. 카톡에 붙여 넣으세요.'); } catch { prompt('복사해서 보내세요', link); }
}

async function adminMembers(ad) {
  const { members, invites } = await api('GET', '/api/members');
  const roles = isOwner() ? ['owner', 'admin', 'member', 'viewer'] : ['member', 'viewer'];
  ad.innerHTML = `<details class="card" open><summary><b>초대하기</b></summary><form id="inv">
    <div class="two"><div><label for="in">이름 (여러 명은 쉼표로)</label><input id="in" maxlength="400" placeholder="홍길동, 김철수"></div><div><label for="it">직함</label><input id="it" maxlength="30" placeholder="반장"></div></div>
    <div class="two"><div><label for="ie">이메일 (없으면 비워 두기)</label><input id="ie" type="email"></div><div><label for="ir">등급</label><select id="ir">${(isOwner() ? ['admin', 'member', 'viewer'] : ['member', 'viewer']).map((r) => `<option value="${r}" ${r === 'member' ? 'selected' : ''}>${ROLE[r]}</option>`).join('')}</select></div></div>
    <label>배정 현장 (직원은 고른 현장만 보고 씁니다)</label><div class="chips" id="isites" style="flex-wrap:wrap">${S.sites.map((s) => `<button type="button" data-s="${esc(s.id)}" aria-pressed="false">${esc(s.name)}</button>`).join('')}</div>
    <div class="btns"><button class="main">초대 링크 만들기</button></div><div id="il"></div></form></details>
  <p class="meta">등급: 소유자=전부·결정 / 관리자=구성원·현장·양식·승인 / 직원=배정 현장 일보 쓰기 / 열람자=보기만. 빼면 그 즉시 접속이 끊기고, 쓴 일보는 회사에 남습니다.</p>
  <table><thead><tr><th>이름</th><th style="white-space:nowrap">등급</th><th></th></tr></thead><tbody>${members.map((m) => `<tr data-u="${esc(m.id)}"><td>${esc(m.name)}<div class="meta">${m.email.endsWith("@link.local") ? "링크로 가입" : esc(m.email)}${m.status === 'removed' ? ' · 회수됨' : ''}</div></td>
    <td style="white-space:nowrap">${m.status === 'active' && m.id !== S.me.id && roles.includes(m.role) ? `<select data-role aria-label="등급">${roles.map((r) => `<option value="${r}" ${r === m.role ? 'selected' : ''}>${ROLE[r]}</option>`).join('')}</select>` : ROLE[m.role]}</td>
    <td><div style="display:flex;flex-direction:column;gap:4px;align-items:flex-end">${m.status === 'active' && (m.id === S.me.id || roles.includes(m.role)) ? '<button class="small" data-ln style="white-space:nowrap">링크</button> ' : ''}${m.status === 'active' && m.id !== S.me.id && roles.includes(m.role) ? '<button class="small" data-lo style="white-space:nowrap">로그인 끊기</button><button class="small stop" data-rm>빼기</button>' : ''}</div></td></tr>`).join('')}</tbody></table>
  ${invites.length ? `<h3>사용 전 초대</h3>${invites.map((i) => `<div class="meta" data-k="${esc(i.k)}" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">${esc(i.name || (i.email.endsWith("@link.local") ? "링크" : i.email))} · ${ROLE[i.role]} · ${i.used_at ? '들어옴(하루 안 다시 누르기 가능)' : esc(i.expires_at.slice(0, 10)) + '까지'} <button class="small" data-rn>새 링크</button><button class="small stop" data-cx>취소</button></div>`).join('')}` : ''}`;
  grantsCard(ad);
  ad.querySelectorAll('[data-k] button').forEach((b) => b.addEventListener('click', async () => {
    const row = b.closest('[data-k]');
    try {
      const r = await api('POST', `/api/invites/${row.dataset.k}/${b.hasAttribute('data-rn') ? 'renew' : 'cancel'}`);
      if (r.link) { await share(r.link, row.firstChild.textContent.trim()); row.innerHTML = `<input readonly value="${esc(r.link)}">`; } else { row.remove(); toast('초대를 취소했습니다.'); }
    } catch (er) { toast(er.message); }
  }));
  const picked = new Set();
  $('#isites').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', on); on ? picked.add(b.dataset.s) : picked.delete(b.dataset.s); });
  $('#inv').addEventListener('submit', async (e) => {
    e.preventDefault();
    if ($('#ir').value === 'member' && !picked.size) { toast('직원은 일할 현장을 하나 이상 눌러 주세요.'); return; }
    const names = $('#in').value.split(/[,，\n]/).map((x) => x.trim()).filter(Boolean);
    if (names.length > 1) { // 여러 명 한 번에: 사람마다 링크 하나, 각자 보내기 버튼
      if ($('#ie').value) { toast('여러 명은 이메일 없이 이름만 적어 주세요.'); return; }
      const out = [];
      for (const n of names.slice(0, 30)) {
        try { const r = await api('POST', '/api/invites', { name: n, title: $('#it').value, role: $('#ir').value, siteIds: [...picked] }); out.push({ n, link: r.link }); }
        catch (er) { out.push({ n, err: er.message }); }
      }
      $('#il').innerHTML = `<p class="ok">${out.filter((o) => o.link).length}명 링크를 만들었습니다. 사람마다 [보내기]를 눌러 그 사람에게만 카톡·문자로 보내세요(단톡방에 올리면 남이 대신 들어올 수 있음, 7일 안, 처음 연 뒤 하루 3번).</p>` +
        out.map((o, i) => `<div class="meta" style="display:flex;gap:6px;align-items:center">${esc(o.n)} ${o.link ? `<button type="button" class="small" data-sh="${i}">보내기</button>` : `<span class="warn">${esc(o.err)}</span>`}</div>`).join('');
      $('#il').querySelectorAll('[data-sh]').forEach((b) => b.addEventListener('click', () => { const o = out[+b.dataset.sh]; share(o.link, o.n); b.textContent = '보냄'; }));
      return;
    }
    try {
      const r = await api('POST', '/api/invites', { email: $('#ie').value, name: $('#in').value, title: $('#it').value, role: $('#ir').value, siteIds: [...picked] });
      $('#il').innerHTML = `<p class="ok">${r.mailed ? '초대 메일을 보냈습니다. ' : ''}아래 링크를 문자·카톡으로 보내세요. 링크를 열면 바로 들어옵니다(7일 안, 처음 연 뒤 2시간 안 3번까지 — 카톡에서 열고 사파리·홈 화면에서 다시 눌러도 됨).</p><p class="meta">보낼 글 예: "${esc($('#in').value || '')}님, 현장일보 앱 링크입니다. 눌러서 들어오신 뒤 마이크 누르고 오늘 한 일 말하고 '올리기' 한 번이면 끝입니다."</p><input readonly id="lk" value="${esc(r.link)}"><div class="btns"><button type="button" class="main" id="shr">카톡·문자로 보내기</button><button type="button" id="cp">링크 복사</button></div>`;
      $('#shr').addEventListener('click', () => share(r.link, $('#in').value));
      $('#cp').addEventListener('click', async () => { try { await navigator.clipboard.writeText(r.link); toast('복사했습니다.'); } catch { $('#lk').select(); } });
    } catch (er) { $('#il').innerHTML = `<p class="warn">${esc(er.message)}</p>`; }
  });
  ad.querySelectorAll('select[data-role]').forEach((s) => s.addEventListener('change', async () => { try { await api('PATCH', '/api/members/' + s.closest('tr').dataset.u, { role: s.value }); toast('등급을 바꿨습니다.'); } catch (er) { toast(er.message); adminMembers(ad); } }));
  ad.querySelectorAll('button[data-ln]').forEach((b) => b.addEventListener('click', async () => {
    try {
      const r = await api('POST', '/api/members/' + b.closest('tr').dataset.u + '/login-link');
      const tr = b.closest('tr'); const row = document.createElement('tr');
      row.innerHTML = `<td colspan="3"><p class="ok">이 링크를 본인에게 문자·카톡으로 보내세요(7일, 한 번만).</p><input readonly value="${esc(r.link)}"></td>`; tr.after(row);
      try { await navigator.clipboard.writeText(r.link); toast('링크를 복사했습니다.'); } catch {}
    } catch (er) { toast(er.message); }
  }));
  ad.querySelectorAll('button[data-lo]').forEach((b) => b.addEventListener('click', async () => {
    if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = '정말 끊기(휴대폰 분실)'; return; }
    try { const r = await api('POST', '/api/members/' + b.closest('tr').dataset.u + '/logout'); toast(`로그인 ${r.ended}곳을 끊었습니다${r.orgs > 1 ? `(내가 관리하는 회사 ${r.orgs}곳)` : ''}.${r.kept ? ' 다른 회사 화면은 그 회사 관리자가 끊어야 합니다.' : ''} 본인은 [링크]로 다시 들어옵니다.`); adminMembers(ad); } catch (er) { toast(er.message); }
  }));
  ad.querySelectorAll('button[data-rm]').forEach((b) => b.addEventListener('click', async () => {
    if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = '정말 빼기'; return; }
    try { await api('DELETE', '/api/members/' + b.closest('tr').dataset.u); toast('뺐습니다. 접속이 바로 끊깁니다.'); adminMembers(ad); } catch (er) { toast(er.message); }
  }));
}

async function adminSites(ad) {
  if (!S.kinds.length) S.kinds = await api('GET', '/api/kinds');
  const all = S.sites;
  ad.innerHTML = `<details class="card" ${all.length ? '' : 'open'}><summary><b>현장 추가</b></summary><form id="sf">
    <label for="sn">현장 이름</label><input id="sn" required maxlength="60" placeholder="예: 고양탄현 A-3BL 2공구">
    <div class="two"><div><label for="sk">현장 유형(일보 양식)</label><select id="sk">${S.kinds.map((k) => `<option value="${esc(k.id)}">${esc(k.name)}</option>`).join('')}</select></div><div><label for="sb">사업·회사</label><input id="sb" maxlength="40"></div></div>
    <label for="ss">상태</label><select id="ss"><option value="active">진행</option><option value="planned">예정</option></select>
    <div class="btns"><button class="main">추가</button></div><p id="sm" class="hint"></p></form></details>
  ${all.map((s) => `<div class="card" data-s="${esc(s.id)}"><div class="row"><b>${esc(s.name)}</b><span class="tag">${SITE_STATE[s.state]}</span></div><div class="meta">${esc(s.kindName)}${s.biz ? ' · ' + esc(s.biz) : ''}</div>
    <div class="btns"><select data-st aria-label="상태" style="width:auto">${Object.entries(SITE_STATE).map(([k, v]) => `<option value="${k}" ${k === s.state ? 'selected' : ''}>${v}</option>`).join('')}</select><button class="small" data-mem>담당·승인자</button><label class="meta"><input type="checkbox" data-quick ${s.quick ? 'checked' : ''}> 행사 현장(1~3일): 소장 확정=최종</label></div><div data-box></div></div>`).join('') || '<p class="empty">현장이 없습니다.</p>'}`;
  $('#sf').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('POST', '/api/sites', { name: $('#sn').value, kindId: $('#sk').value, biz: $('#sb').value, state: $('#ss').value }); S.sites = await api('GET', '/api/sites'); toast('현장을 추가했습니다.'); adminSites(ad); } catch (er) { $('#sm').textContent = er.message; } });
  ad.querySelectorAll('[data-quick]').forEach((q) => q.addEventListener('change', async () => { try { await api('PATCH', '/api/sites/' + q.closest('.card').dataset.s, { quick: q.checked }); S.sites = await api('GET', '/api/sites'); toast(q.checked ? '행사 현장: 소장이 확정하면 바로 대표 보고로 갑니다.' : '운영 확정 단계를 다시 거칩니다.'); } catch (er) { toast(er.message); } }));
  ad.querySelectorAll('select[data-st]').forEach((s) => s.addEventListener('change', async () => { try { await api('PATCH', '/api/sites/' + s.closest('.card').dataset.s, { state: s.value }); S.sites = await api('GET', '/api/sites'); toast('바꿨습니다.'); } catch (er) { toast(er.message); } }));
  ad.querySelectorAll('button[data-mem]').forEach((b) => b.addEventListener('click', async () => {
    const card = b.closest('.card'); const sid = card.dataset.s; const box = card.querySelector('[data-box]');
    const [{ members }, cur] = await Promise.all([api('GET', '/api/members'), api('GET', `/api/sites/${sid}/members`)]);
    const map = new Map(cur.map((x) => [x.userId, x.canApprove]));
    box.innerHTML = `<p class="hint">체크한 직원만 이 현장을 보고 일보를 씁니다. 승인자는 이 현장 일보를 승인합니다.</p>
      <table><tbody>${members.filter((m) => m.status === 'active' && (m.role === 'member' || m.role === 'viewer')).map((m) => `<tr data-u="${esc(m.id)}"><td>${esc(m.name)}<div class="meta">${ROLE[m.role]}</div></td><td><label style="margin:0;font-weight:500"><input type="checkbox" data-in ${map.has(m.id) ? 'checked' : ''} style="width:auto;min-height:0"> 배정</label></td><td><label style="margin:0;font-weight:500"><input type="checkbox" data-ap ${map.get(m.id) ? 'checked' : ''} style="width:auto;min-height:0"> 승인자</label></td></tr>`).join('') || '<tr><td class="meta">직원이 없습니다. 먼저 초대하세요.</td></tr>'}</tbody></table>
      <div class="btns"><button class="small main" data-save>저장</button></div>`;
    box.querySelector('[data-save]').addEventListener('click', async () => {
      const list = [...box.querySelectorAll('tr[data-u]')].filter((tr) => tr.querySelector('[data-in]').checked || tr.querySelector('[data-ap]').checked).map((tr) => ({ userId: tr.dataset.u, canApprove: tr.querySelector('[data-ap]').checked }));
      try { await api('PUT', `/api/sites/${sid}/members`, { members: list, shown: [...box.querySelectorAll('tr[data-u]')].map((tr) => tr.dataset.u) }); toast('저장했습니다.'); box.innerHTML = ''; } catch (er) { toast(er.message); }
    });
  }));
}

async function adminKinds(ad) {
  S.kinds = await api('GET', '/api/kinds');
  const form = (k = {}) => `<form data-k="${esc(k.id || '')}"><label>양식 이름</label><input name="name" required maxlength="40" value="${esc(k.name || '')}">
    <label>정리 항목 (한 줄에 하나, 최대 15)</label><textarea name="items" style="min-height:120px">${esc((k.items || []).join('\n'))}</textarea>
    <label>꼭 확인할 것 (빠지면 표시, 한 줄에 하나)</label><textarea name="checks" style="min-height:80px">${esc((k.checks || []).join('\n'))}</textarea>
    <label>입력 방식</label><select name="mode"><option value="daily" ${!k.mode || k.mode === 'daily' ? 'selected' : ''}>시공 일보 (하루 한 장에 이어 쓰기)</option><option value="as" ${k.mode === 'as' ? 'selected' : ''}>AS 방문 (방문마다 카드·서명)</option><option value="office" ${k.mode === 'office' ? 'selected' : ''}>사무·기획 업무 기록</option></select>
    <label>정리 기준 (자동 정리에 알려 줄 현장 특성)</label><input name="guide" maxlength="300" value="${esc(k.guide || '')}">
    <div class="btns"><button class="main small">${k.id ? '저장' : '추가'}</button></div><p class="hint" data-m></p></form>`;
  ad.innerHTML = `<p class="meta">현장 유형마다 일보 정리 항목이 다릅니다. 고치면 그 뒤에 쓰는 일보부터 적용됩니다.</p>
    ${S.kinds.map((k) => `<details class="card"><summary><b>${esc(k.name)}</b> <span class="meta">${k.mode === 'as' ? 'AS 방문 · ' : ''}${k.items.length}항목</span></summary>${form(k)}</details>`).join('')}
    <details class="card"><summary><b>새 양식</b></summary>${form()}</details>`;
  ad.querySelectorAll('form').forEach((f) => f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const lines = (n) => f.elements[n].value.split('\n').map((x) => x.trim()).filter(Boolean);
    const b = { name: f.elements.name.value, items: lines('items'), checks: lines('checks'), guide: f.elements.guide.value, mode: f.elements.mode.value };
    try { if (f.dataset.k) await api('PATCH', '/api/kinds/' + f.dataset.k, b); else await api('POST', '/api/kinds', b); toast('저장했습니다.'); S.sites = await api('GET', '/api/sites'); adminKinds(ad); } catch (er) { f.querySelector('[data-m]').textContent = er.message; }
  }));
}

async function adminDeadlines(ad) {
  const rows = await api('GET', '/api/deadlines');
  ad.innerHTML = `<details class="card"><summary><b>마감 추가</b></summary><form id="df"><div class="two"><div><label for="dd">마감일</label><input id="dd" type="date" required></div><div><label for="db">사업</label><input id="db" maxlength="40"></div></div><label for="dt">내용</label><input id="dt" required maxlength="200"><label for="do">담당</label><input id="do" maxlength="40"><div class="btns"><button class="main">추가</button></div><p id="dm" class="hint"></p></form></details>
  ${rows.map((d) => `<div class="card dl" data-l="${esc(d.id)}"><div class="dd ${d.status === 'open' && (dday(d.due) ?? 9) <= 1 ? 'hot' : ''}">${d.status === 'open' ? ddLabel(dday(d.due)) : d.status === 'done' ? '처리' : '지남'}</div><div>${esc(d.title)}<div class="meta">${esc(d.due)} · ${esc(d.biz)} ${esc(d.owner_text)}</div>${d.status === 'open' ? '<div class="btns"><button class="small go" data-x="done">처리</button><button class="small" data-x="missed">지남</button></div>' : ''}</div></div>`).join('') || '<p class="empty">마감이 없습니다.</p>'}`;
  $('#df').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('POST', '/api/deadlines', { due: $('#dd').value, biz: $('#db').value, title: $('#dt').value, owner: $('#do').value }); adminDeadlines(ad); } catch (er) { $('#dm').textContent = er.message; } });
  ad.querySelectorAll('button[data-x]').forEach((b) => b.addEventListener('click', async () => { try { await api('PATCH', '/api/deadlines/' + b.closest('[data-l]').dataset.l, { status: b.dataset.x }); adminDeadlines(ad); } catch (er) { toast(er.message); } }));
}

function adminExport(ad) {
  const first = today().slice(0, 8) + '01';
  ad.innerHTML = `<div class="card"><p class="meta">기간과 현장을 골라 일보를 엑셀(CSV)로 받습니다. 현장 양식 항목이 열로 나옵니다.</p>
    <div class="two"><div><label for="xf">시작</label><input id="xf" type="date" value="${first}"></div><div><label for="xt">끝</label><input id="xt" type="date" value="${today()}"></div></div>
    <label for="xs">현장</label><select id="xs"><option value="">전체</option>${S.sites.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select>
    <div class="btns"><a id="xa" class="noprint"><button type="button" class="main">엑셀로 받기</button></a></div></div>
    ${isOwner() ? `<div class="card"><b>회사 자료 전체 내보내기</b><p class="meta">현장·양식·일보·방문·결정·마감·구성원·기록을 한 파일(JSON)로 받습니다. 다른 시스템으로 옮길 때 씁니다. 사진은 목록만 들어갑니다.</p><div class="btns"><a href="/api/export/all.json"><button type="button">전체 받기</button></a></div></div>` : ''}`;
  const upd = () => { const q = new URLSearchParams({ from: $('#xf').value, to: $('#xt').value }); if ($('#xs').value) q.set('site', $('#xs').value); $('#xa').href = '/api/export/dailies.csv?' + q; };
  ad.querySelectorAll('input,select').forEach((x) => x.addEventListener('change', upd)); upd();
}

async function adminAudit(ad) {
  const rows = await api('GET', '/api/audit');
  ad.innerHTML = `<p class="meta">누가 언제 무엇을 했는지 최근 200건입니다. 지울 수 없습니다.</p><table><tbody>${rows.map((r) => `<tr><td class="meta" style="white-space:nowrap">${esc(new Date(r.at).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' }))}</td><td>${esc(r.name || '')}</td><td>${esc(ACT[r.action] || r.action)}<div class="meta">${esc(r.detail)}</div></td></tr>`).join('')}</tbody></table>`;
}

// ───────── 결정 ─────────
async function viewDecide(ad) {
  const rows = await api('GET', '/api/decisions');
  const wait = rows.filter((r) => r.status === 'pending'), done = rows.filter((r) => r.status !== 'pending');
  ad.innerHTML = `<h2>결정 대기</h2>
  <p class="meta">${isOwner() ? '누르면 바로 기록됩니다. 이유는 한 줄이면 충분합니다.' : 'Go·Stop·보류는 소유자만 누를 수 있습니다. 안건은 관리자가 올립니다.'}</p>
  ${wait.map((d) => `<div class="card" data-id="${esc(d.id)}"><b>${esc(d.title)}</b><div class="meta">${esc(d.biz)}${d.due ? ` · 마감 ${esc(d.due)} (${ddLabel(dday(d.due))})` : ''}</div>${d.detail ? `<p style="white-space:pre-wrap;margin:6px 0 0">${esc(d.detail)}</p>` : ''}
    ${isOwner() ? `<label for="c-${esc(d.id)}">이유·조건 (선택)</label><input id="c-${esc(d.id)}" maxlength="300"><div class="btns"><button class="go" data-a="go">Go</button><button class="stop" data-a="stop">Stop</button><button data-a="hold">보류</button></div>` : ''}</div>`).join('') || '<p class="empty">기다리는 결정이 없습니다.</p>'}
  <details class="card"><summary><b>안건 올리기</b></summary><form id="nf"><label for="nt">안건</label><input id="nt" required maxlength="200"><div class="two"><div><label for="nb">사업</label><input id="nb" maxlength="40"></div><div><label for="nd">마감 (선택)</label><input id="nd" type="date"></div></div><label for="nx">설명 (선택)</label><textarea id="nx" maxlength="2000" style="min-height:90px"></textarea><div class="btns"><button class="main">올리기</button></div><p id="nm" class="hint"></p></form></details>
  <h2>결정됨</h2>
  ${done.map((d) => `<div class="card"><span class="tag ${d.status === 'go' ? 'approved' : d.status === 'stop' ? 'returned' : 'pending'}">${DEC[d.status]}</span>${esc(d.title)}<div class="meta">${esc(d.decided_name || '')} · ${esc((d.decided_at || '').slice(0, 10))}${d.comment ? ' · ' + esc(d.comment) : ''}${isOwner() ? ` <button class="link" data-undo="${esc(d.id)}">되돌리기</button>` : ''}</div></div>`).join('') || '<p class="empty">아직 없음</p>'}`;
  ad.onclick = (e) => decideClick(e, ad);
  $('#nf').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('POST', '/api/decisions', { title: $('#nt').value, biz: $('#nb').value, due: $('#nd').value, detail: $('#nx').value }); toast('안건을 올렸습니다. 소유자에게 알림이 갑니다.'); viewDecide(ad); } catch (er) { $('#nm').textContent = er.message; } });
}
async function decideClick(e, ad) {
  const b = e.target.closest('button[data-a],button[data-undo]'); if (!b) return;
  try {
    if (b.dataset.undo) await api('POST', `/api/decisions/${b.dataset.undo}/decide`, { status: 'pending' });
    else { const card = b.closest('.card'); await api('POST', `/api/decisions/${card.dataset.id}/decide`, { status: b.dataset.a, comment: card.querySelector('input').value, override: b.dataset.ov === '1' }); toast(`${DEC[b.dataset.a]}로 기록했습니다.`); }
  } catch (er) { toast(er.message); if (er.status === 409) { b.dataset.ov = '1'; return; } }
  viewDecide(ad);
}


// 운영 허가 대장: 본사 운영은 한 사람씩 허가·기록, 소장은 자기 현장만. 일주일 넘게 확인 안 하면 노란 표시
async function grantsCard(ad) {
  let g; try { g = await api('GET', '/api/grants'); } catch { return; }
  const old = !g.checked || Date.now() - new Date(g.checked.at).getTime() > 7 * 864e5;
  const d = (x) => x ? new Date(new Date(x).getTime() + 9 * 36e5).toISOString().slice(5, 10).replace('-', '/') : '';
  ad.insertAdjacentHTML('afterbegin', `<details class="card${old ? ' orders' : ''}"><summary><b>운영 허가 대장</b> <span class="meta">운영 ${g.ops.filter((x) => x.ops).length}명 · 관리자 ${g.ops.length}명 · 소장 ${g.bosses.length}명${g.checked ? ` · 확인 ${d(g.checked.at)} ${esc(g.checked.by)}` : ' · 확인 기록 없음'}</span></summary>
    <p class="meta">관리자라고 운영이 아닙니다. 소유자가 한 사람씩 [운영 허가]를 줘야 현장 일보 확정·명부·사고 원문을 봅니다. 소장은 자기 현장만. 매주 한 번 보고 [확인했음]을 눌러 주세요.</p>
    <table class="mini">${g.ops.map((x) => `<tr><td>${esc(x.name)}</td><td>${ROLE[x.role]}${x.ops ? ' · <b>운영</b>' : ''}</td><td class="meta">${d(x.at)}${x.byName ? ' · ' + esc(x.byName) : ''}</td><td>${isOwner() && x.role === 'admin' ? `<button class="small" data-ops="${esc(x.id)}" data-on="${x.ops ? '' : '1'}">${x.ops ? '회수' : '운영 허가'}</button>` : ''}</td></tr>`).join('')}</table>
    <p class="meta" style="margin-top:6px">그 밖: ${(g.others || []).map((o) => `${ROLE[o.role]} ${o.n}명`).join(' · ') || '없음'}</p>
    ${(g.revoked || []).length ? `<details><summary class="meta">최근 허가·회수 기록</summary><table class="mini">${g.revoked.map((x) => `<tr><td>${d(x.at)}</td><td>${esc(x.who || '')}</td><td class="meta">${esc(x.detail || '')} · ${esc(x.by || '')}</td></tr>`).join('')}</table></details>` : ''}
    ${g.bosses.length ? `<p class="meta" style="margin-top:6px">현장 소장</p><table class="mini">${g.bosses.map((x) => `<tr><td>${esc(x.name)}</td><td colspan="2">${esc(x.site)}</td></tr>`).join('')}</table>` : ''}
    <div class="btns"><button class="small" id="gchk">확인했음</button></div></details>`);
  ad.querySelectorAll('[data-ops]').forEach((b) => b.addEventListener('click', async () => { try { await api('POST', `/api/members/${encodeURIComponent(b.dataset.ops)}/ops`, { on: !!b.dataset.on }); toast(b.dataset.on ? '운영 허가를 줬습니다.' : '운영 허가를 회수했습니다.'); adminMembers(ad); } catch (e) { toast(e.message); } }));
  $('#gchk')?.addEventListener('click', async () => { try { await api('POST', '/api/grants/checked'); toast('확인을 기록했습니다.'); adminMembers(ad); } catch (e) { toast(e.message); } });
}
