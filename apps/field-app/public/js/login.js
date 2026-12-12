import { $, esc, api, S, store, loadMe, route, flushOutbox, logout, V, toast, outbox } from './core.js';

// ───────── 로그인 ─────────
export function viewLogin() {
  const q = new URLSearchParams(location.search);
  const invite = q.get('invite') || store.get('invite', '');
  if (q.get('invite')) store.set('invite', q.get('invite'));
  const setup = q.get('setup');
  const done = async () => { store.set('invite', ''); history.replaceState(null, '', '/' + location.hash); await loadMe(); route(); flushOutbox(); };
  if (invite && !q.get('code')) {
    const kakao = /KAKAOTALK/i.test(navigator.userAgent);
    V.innerHTML = `${kakao ? `<div class="login card note"><b>카톡 안에서 열렸습니다</b><p class="meta">아래 버튼으로 휴대폰 기본 브라우저(사파리·크롬)에서 열어야 다음에도 바로 들어옵니다.</p><div class="btns"><a class="main btn" href="kakaotalk://web/openExternal?url=${encodeURIComponent(location.href)}">브라우저로 열기</a></div></div>` : ''}
      <div class="login card"><h2>들어가기</h2><p class="meta" id="lw">회사에서 보낸 링크입니다. 한 번 들어오면 이 휴대폰에서는 계속 로그인되어 있습니다.</p>
      <form id="lf"><div id="lnb"><label for="ln">이름</label><input id="ln" autocomplete="name" placeholder="예: 홍길동" maxlength="40"></div>
      <div class="btns"><button class="main">들어가기</button></div></form><p id="msg" class="hint"></p></div>`;
    api('POST', '/api/auth/link/peek', { invite }).then((p) => { if (kakao && (p.role === 'owner' || p.role === 'admin')) { $('#lf').hidden = true; $('#lw').innerHTML = '관리자 링크는 <b>한 번만</b> 쓸 수 있습니다. 위 [브라우저로 열기]를 눌러 사파리·크롬에서 들어가세요.'; return; } if (p.me && p.nameOnly && p.used && !p.me.self) { $('#lnb').hidden = true; $('#lw').innerHTML = `이 링크는 이미 다른 곳(카톡 등)에서 열렸습니다. 이 휴대폰의 <b>${esc(p.me.name)}</b>님 로그인은 그대로 둡니다.`; store.set('invite', ''); $('#lf').querySelector('.btns').innerHTML = `<a class="btn main" href="/">홈으로</a>`; return; } if (p.me && p.nameOnly && !p.me.self && !p.me.member) { $('#lnb').hidden = true; $('#lw').innerHTML = `${esc(p.org)} · ${esc(p.name || '')} 자리 링크입니다. 이 휴대폰은 <b>${esc(p.me.name)}</b>님으로 로그인되어 있습니다.`; $('#lf').querySelector('.btns').innerHTML = `<button type="button" class="main" id="asme">내가 ${esc(p.name || '그 사람')}입니다(내 계정으로 합류)</button><button type="button" id="notme">다른 사람입니다</button>`; $('#asme').addEventListener('click', () => go(true)); $('#notme').addEventListener('click', () => { $('#msg').textContent = '이 링크는 받은 사람 휴대폰에서 열어야 합니다. 링크를 받은 사람에게 전달해 주세요.'; }); return; } if (p.name) { $('#lnb').hidden = true; $('#lw').textContent = `${p.org} · ${p.name}님 자리입니다. [들어가기]만 누르세요.`; } else $('#lw').textContent = `${p.org}에서 보낸 링크입니다. 이름을 적고 들어가세요.`; }).catch(() => {});
    const go = async (asMe = false) => {
      $('#msg').textContent = '확인 중…';
      try { await api('POST', '/api/auth/link', { invite, name: $('#ln').value, asMe }); await done(); }
      catch (er) { store.set('invite', ''); $('#msg').innerHTML = `${esc(er.message)}${S.me ? ' <a href="/">홈으로</a>' : ''}`; }
    };
    $('#lf').addEventListener('submit', (e) => { e.preventDefault(); go(false); });
    return;
  }
  if (setup) {
    V.innerHTML = `<div class="login card"><h2>처음 설정</h2><p class="meta">회사 소유자 계정을 만듭니다. 이 주소는 다른 사람에게 보내지 마세요.</p>
      <form id="sf"><label for="se">이메일</label><input id="se" type="email" required autocomplete="email"><label for="sn2">이름</label><input id="sn2" maxlength="40" autocomplete="name">
      <div class="btns"><button class="main">시작</button></div></form><p id="msg" class="hint"></p></div>`;
    $('#sf').addEventListener('submit', async (e) => {
      e.preventDefault(); $('#msg').textContent = '확인 중…';
      try { await api('POST', '/api/auth/setup', { token: setup, email: $('#se').value, name: $('#sn2').value }); history.replaceState(null, '', '/'); await loadMe(); route(); }
      catch (er) { $('#msg').textContent = er.message; }
    });
    return;
  }
  // 로그인이 끊겼는데 휴대폰에 못 보낸 글이 남아 있으면 알리고, 복사해서 관리자에게 보낼 수 있게(사고 글이 휴대폰에 묻히지 않게)
  const lastUser = store.get('lastUser', '');
  if (lastUser) outbox.ofUser(lastUser).then((left) => {
    if (!left.length || !$('#pend')) return;
    const text = left.map((x) => { const p = x.payload || {}; return `[${p.day || ''}] ${p.raw || [p.place, p.body].filter(Boolean).join(' / ') || ''}`; }).join('\n');
    $('#pend').hidden = false;
    $('#pend').innerHTML = `<b>이 휴대폰에 보내지 못한 글 ${left.length}건</b><p class="meta">로그인이 끊겨 아직 회사로 가지 않았습니다. 다시 들어오면 자동으로 보냅니다. 들어올 수 없으면 [글 복사] 후 관리자에게 카톡으로 보내 주세요.${/안전|사고|다침|부상|추락|끼임|감전|화재|119/.test(text) ? ' <b class="warn">사고 글이 들어 있습니다.</b>' : ''}</p><div class="btns"><button type="button" id="pcp">글 복사</button></div>`;
    $('#pcp').addEventListener('click', async () => { try { if (navigator.share) await navigator.share({ text }); else { await navigator.clipboard.writeText(text); toast('복사했습니다. 관리자에게 붙여 넣어 보내 주세요.'); } } catch {} });
  });
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  V.innerHTML = `<div class="login card note" id="pend" hidden></div>${standalone ? '<div class="login card note"><b>홈 화면 앱을 처음 여셨습니다</b><p class="meta">사파리(브라우저)에서 이 앱을 열고 <b>내 정보 → 코드 받기</b>를 누른 뒤, 아래 [코드로 들어오기] 칸에 넣으세요. 한 번만 하면 됩니다.</p></div>' : ''}<div class="login card">
    <h2>로그인</h2><p class="meta">${invite ? '초대받은 이메일을 넣으면 코드를 보내 드립니다.' : '회사 이메일을 넣으면 로그인 코드를 보내 드립니다.'} 비밀번호는 없습니다.</p>
    <form id="f1"><label for="em">이메일</label><input id="em" type="email" autocomplete="email" inputmode="email" required value="${esc(q.get('email') || store.get('email', ''))}">
    <div class="btns"><button class="main" id="b1">코드 받기</button></div></form>
    <form id="f2" hidden><label for="cd">받은 코드 6자리</label><input id="cd" inputmode="numeric" autocomplete="one-time-code" pattern="\\d{6}" maxlength="6" required>
    <label for="nm">이름 (처음 한 번)</label><input id="nm" autocomplete="name" placeholder="예: 홍길동">
    <div class="btns"><button class="main">로그인</button><button type="button" class="link" id="again">코드 다시 받기</button></div></form>
    <p id="msg" class="hint"></p></div>
  <div class="login card"><b>홈 화면 앱에서 처음 여셨나요?</b><p class="meta">받은 링크를 다시 한 번 누르면 바로 들어옵니다(첫 사용 뒤 하루 안, 3번까지). 안 되면 앱이 열려 있는 곳(카톡 안 화면·사파리)에서 <b>내 정보 → 코드 받기</b>를 눌러 그 코드를 여기에 넣으세요.</p>
    <form id="f3"><input id="hc" maxlength="9" placeholder="예: AB12-CD34" autocapitalize="characters" autocomplete="off"><div class="btns"><button class="main">코드로 들어오기</button></div></form></div>`;
  const msg = $('#msg');
  $('#f3').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('POST', '/api/auth/handoff/redeem', { code: $('#hc').value }); await loadMe(); route(); flushOutbox(); } catch (er) { toast(er.message); }
  });
  const send = async (e) => {
    e?.preventDefault(); msg.textContent = '보내는 중…';
    try {
      const d = await api('POST', '/api/auth/request', { email: $('#em').value });
      store.set('email', $('#em').value.trim());
      $('#f2').hidden = false; $('#cd').focus();
      msg.textContent = d.devCode ? `시험 모드 코드: ${d.devCode}` : d.mailed ? '메일로 코드를 보냈습니다(10분 안에 입력).' : '지금은 메일로 코드를 보낼 수 없습니다. 관리자에게 로그인 링크를 받아 주세요.';
    } catch (er) { msg.textContent = er.message; }
  };
  $('#f1').addEventListener('submit', send);
  $('#again').addEventListener('click', send);
  $('#f2').addEventListener('submit', async (e) => {
    e.preventDefault(); msg.textContent = '확인 중…';
    try {
      await api('POST', '/api/auth/verify', { email: $('#em').value, code: $('#cd').value.trim(), name: $('#nm').value, invite: invite || undefined });
      store.set('invite', ''); history.replaceState(null, '', '/' + location.hash);
      await loadMe(); route(); flushOutbox();
    } catch (er) { msg.textContent = er.message; }
  });
}

export function viewNoOrg() {
  V.innerHTML = `<div class="login card"><h2>회사 만들기</h2>
    <p class="meta">이미 쓰는 회사가 있으면 관리자에게 초대 링크를 받아 열어 주세요. 새로 시작하면 만든 사람이 소유자가 됩니다.</p>
    <form id="f"><label for="cn">회사 이름</label><input id="cn" required maxlength="60"><label for="ct">내 직함 (선택)</label><input id="ct" maxlength="30">
    <div class="btns"><button class="main">만들기</button><button type="button" class="link" id="lo">로그아웃</button></div></form><p id="msg" class="hint"></p></div>`;
  $('#f').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('POST', '/api/orgs', { name: $('#cn').value, title: $('#ct').value }); await loadMe(); location.hash = '#admin-sites'; route(); } catch (er) { $('#msg').textContent = er.message; } });
  $('#lo').addEventListener('click', logout);
}

