export interface SensitiveHit { label: string; text: string; start: number; end: number }
export function findSensitiveDetail(...texts: (string | undefined | null)[]): SensitiveHit[];
export function findSensitive(...texts: (string | undefined | null)[]): string[];
export function maskSensitive(text: string): string;
export const TAG_RULES: Record<string, RegExp>;
export function autoTags(text: string): string[];
