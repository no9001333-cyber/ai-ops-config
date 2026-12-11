// 휴대폰 알림(웹 푸시). 표준(RFC 8291 내용 암호화 + RFC 8292 VAPID)을 외부 라이브러리 없이 구현.
// 알림 내용은 휴대폰 회사 서버를 지나가지만 암호화되어 있어 그쪽에서 읽을 수 없다.

const te = new TextEncoder();
export const b64u = {
  enc(b: ArrayBuffer | Uint8Array): string {
    const u = b instanceof Uint8Array ? b : new Uint8Array(b);
    let s = ''; for (const x of u) s += String.fromCharCode(x);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  dec(s: string): Uint8Array {
    const t = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
    return Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
  },
};
const cat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}

/** 공개키(65바이트)에서 JWK 만들기 */
function pubJwk(pub: Uint8Array, d?: Uint8Array): JsonWebKey {
  return { kty: 'EC', crv: 'P-256', x: b64u.enc(pub.slice(1, 33)), y: b64u.enc(pub.slice(33, 65)), ...(d ? { d: b64u.enc(d) } : {}), ext: true };
}

export interface Sub { endpoint: string; p256dh: string; auth: string }

/** aes128gcm 본문 만들기. 시험용으로 임시 키·salt를 넣을 수 있다. */
export async function encryptPayload(sub: Sub, payload: Uint8Array, test?: { asPrivate: Uint8Array; asPublic: Uint8Array; salt: Uint8Array }) {
  const uaPublic = b64u.dec(sub.p256dh);
  const authSecret = b64u.dec(sub.auth);
  let asPublic: Uint8Array, asPriv: CryptoKey;
  if (test) {
    asPublic = test.asPublic;
    asPriv = await crypto.subtle.importKey('jwk', pubJwk(test.asPublic, test.asPrivate), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  } else {
    const kp = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    asPublic = new Uint8Array((await crypto.subtle.exportKey('raw', kp.publicKey)) as ArrayBuffer);
    asPriv = kp.privateKey;
  }
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey } as any, asPriv, 256));
  const ikm = await hkdf(authSecret, ecdh, cat(te.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = test?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(payload, new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 0x10, 0]); // 4096
  return cat(salt, rs, new Uint8Array([asPublic.length]), asPublic, ct);
}

async function vapidAuth(endpoint: string, publicKey: string, privateJwk: string, subject: string) {
  const aud = new URL(endpoint).origin;
  const head = b64u.enc(te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u.enc(te.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })));
  const key = await crypto.subtle.importKey('jwk', JSON.parse(privateJwk), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(`${head}.${claims}`));
  return `vapid t=${head}.${claims}.${b64u.enc(sig)}, k=${publicKey}`;
}

export interface PushEnv { VAPID_PUBLIC?: string; VAPID_PRIVATE_JWK?: string; VAPID_SUBJECT?: string }
export interface PushMessage { title: string; body: string; url?: string; tag?: string; decisionId?: string; orgId?: string; urgent?: boolean }

/** 한 기기로 보내기. 결과: 'ok' | 'gone'(구독 끊김, 지워야 함) | 'fail' | 'off'(키 없음) */
export async function sendPush(env: PushEnv, sub: Sub, msg: PushMessage): Promise<'ok' | 'gone' | 'fail' | 'off'> {
  if (!env.VAPID_PUBLIC || !env.VAPID_PRIVATE_JWK) return 'off';
  try {
    const body = await encryptPayload(sub, te.encode(JSON.stringify(msg)));
    const r = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: await vapidAuth(sub.endpoint, env.VAPID_PUBLIC, env.VAPID_PRIVATE_JWK, env.VAPID_SUBJECT || 'https://example.invalid'),
        'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: msg.urgent ? 'high' : 'normal',
      },
      body,
    });
    if (r.status === 404 || r.status === 410) return 'gone';
    return r.ok ? 'ok' : 'fail';
  } catch { return 'fail'; }
}

/** VAPID 키 한 쌍 만들기(설치 때 한 번). */
export async function makeVapidKeys() {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const pub = b64u.enc((await crypto.subtle.exportKey('raw', kp.publicKey)) as ArrayBuffer);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.privateKey)) as JsonWebKey;
  return { VAPID_PUBLIC: pub, VAPID_PRIVATE_JWK: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }) };
}
