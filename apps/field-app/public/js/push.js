// 휴대폰 알림 켜기. 아이폰은 홈 화면에 설치한 앱에서만 알림을 받을 수 있다(iOS 16.4 이상).
import { api, toast } from './core.js';

const b64 = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(r, (c) => c.charCodeAt(0)); };
export const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
export const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

export async function pushState() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return isIOS() && !standalone() ? 'install' : 'unsupported';
  const { key } = await api('GET', '/api/push/key');
  if (!key) return 'off';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await navigator.serviceWorker.ready;
  return (await reg.pushManager.getSubscription()) ? 'on' : 'ready';
}
export async function pushOn() {
  const { key } = await api('GET', '/api/push/key');
  if (!key) throw new Error('알림 키가 아직 설정되지 않았습니다.');
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('알림이 허용되지 않았습니다. 휴대폰 설정에서 허용해 주세요.');
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) }));
  const j = sub.toJSON();
  await api('POST', '/api/push/subscribe', { endpoint: j.endpoint, keys: j.keys });
  const t = await api('POST', '/api/push/test');
  toast(t.sent ? '알림을 켰습니다. 시험 알림을 보냈습니다.' : '알림을 켰습니다.');
}
export async function pushOff() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) { await api('DELETE', '/api/push/subscribe', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
  toast('이 휴대폰 알림을 껐습니다.');
}
export const PUSH_TEXT = {
  install: '아이폰은 사파리 공유 버튼 → "홈 화면에 추가"로 설치한 뒤, 설치한 앱에서 알림을 켤 수 있습니다.',
  unsupported: '이 브라우저는 알림을 지원하지 않습니다. 크롬(안드로이드)이나 설치한 앱(아이폰)에서 켜 주세요.',
  off: '서버에 알림 키가 아직 없습니다(설치 단계).',
  denied: '알림이 차단되어 있습니다. 휴대폰 설정 → 알림에서 이 앱을 허용해 주세요.',
  ready: '결정 필요·마감 임박·안전·하루 요약을 알림으로 받습니다. 밤 9시~아침 7시는 안전만 옵니다.',
  on: '알림이 켜져 있습니다.',
};
