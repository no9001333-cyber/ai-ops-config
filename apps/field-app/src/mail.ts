import type { Env } from './util';

/** 로그인 코드·초대 메일 발송. RESEND_API_KEY 가 없으면 보내지 않고 false(개발 모드에선 화면에 코드 표시). */
export async function sendMail(env: Env, to: string, subject: string, text: string): Promise<boolean> {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) return false;
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text }),
  });
  return r.ok;
}
