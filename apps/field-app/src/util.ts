import type { Context } from 'hono';

export type Role = 'owner' | 'admin' | 'member' | 'viewer';
export const ROLE_RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  APP_NAME?: string;
  AI_MODEL?: string;
  DEV_MODE?: string;
  ANTHROPIC_API_KEY?: string;
  OTP_PEPPER?: string;
  SETUP_TOKEN?: string;
  RESEND_API_KEY?: string;
  MAIL_FROM?: string;
  VAPID_PUBLIC?: string;
  VAPID_PRIVATE_JWK?: string;
  VAPID_SUBJECT?: string;
}

export interface Me { id: string; email: string; name: string }
export interface Membership { orgId: string; role: Role; orgName: string }
export type Vars = { me: Me; mem: Membership; sid: string; scope: string | null };
export type C = Context<{ Bindings: Env; Variables: Vars }>;

export const nowIso = () => new Date().toISOString();

/** 한국 날짜(YYYY-MM-DD). 일보 날짜·AI 하루 한도에 쓴다. */
export function kstDay(d = new Date()): string {
  return new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);
}

export function newId(prefix: string): string {
  const b = crypto.getRandomValues(new Uint8Array(10));
  return prefix + Array.from(b, (x) => x.toString(36).padStart(2, '0')).join('').slice(0, 16);
}

export function randomToken(bytes = 32): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256(s: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(h), (x) => x.toString(16).padStart(2, '0')).join('');
}

export function parseJson<T>(s: string | null | undefined, fallback: T): T {
  try { return s ? (JSON.parse(s) as T) : fallback; } catch { return fallback; }
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public extra: Record<string, unknown> = {}) { super(message); }
}
export const bad = (msg: string, extra = {}) => new HttpError(400, msg, extra);

export function str(v: unknown, max: number, field: string, required = true): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw bad(`${field}을(를) 입력해 주세요.`);
  if (s.length > max) throw bad(`${field}이(가) 너무 깁니다(최대 ${max}자).`);
  return s;
}

export function isDay(s: string): boolean { return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)); }
/** 한국 시각 HH:MM */
export function kstTime(d = new Date()): string { return new Date(d.getTime() + 9 * 3600e3).toISOString().slice(11, 16); }
/** 한국 날짜 기준 n일 더하기 */
export function addDays(day: string, n: number): string { return new Date(Date.parse(day + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10); }

export async function audit(env: Env, orgId: string | null, userId: string | null, action: string, target = '', detail = '') {
  await env.DB.prepare('INSERT INTO audit (org_id,user_id,action,target,detail,at) VALUES (?,?,?,?,?,?)')
    .bind(orgId, userId, action, target, detail.slice(0, 500), nowIso()).run();
}
