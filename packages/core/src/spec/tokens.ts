// Low-level scanners shared by the --plan grammar and the single-value options.

export const MIN_BPM = 40;
export const MAX_BPM = 250;

const DURATION_UNIT_SECONDS = { h: 3600, min: 60, m: 60, s: 1 } as const;

export interface Scanned<T> {
  value: T;
  end: number;
}

/** Characters commonly typed instead of digits: O/o for 0, l/I for 1. */
export function fixDigitTypos(token: string): string {
  return token.replace(/[Oo]/g, '0').replace(/[lI]/g, '1');
}

/** Scans `mm:ss` or `<n>h|min|m|s` at `pos`. Returns undefined if nothing duration-like is there. */
export function scanDuration(text: string, pos: number): Scanned<number> | undefined {
  const rest = text.slice(pos);
  const clock = /^(\d{1,3}):([0-5]\d)(?![\d.])/.exec(rest);
  if (clock) {
    return { value: Number(clock[1]) * 60 + Number(clock[2]), end: pos + clock[0].length };
  }
  const unit = /^(\d+(?:\.\d+)?)[ \t]*(min|h|m|s)(?![a-zA-Z])/.exec(rest);
  if (unit) {
    const factor = DURATION_UNIT_SECONDS[unit[2] as keyof typeof DURATION_UNIT_SECONDS];
    return { value: Math.round(Number(unit[1]) * factor), end: pos + unit[0].length };
  }
  return undefined;
}

export function scanNumber(text: string, pos: number): Scanned<number> | undefined {
  const m = /^\d+(?:\.\d+)?/.exec(text.slice(pos));
  return m ? { value: Number(m[0]), end: pos + m[0].length } : undefined;
}

/** The run of digit-like characters at `pos`, used to build typo suggestions. */
export function digitLikeRun(text: string, pos: number): string {
  return /^[\dOolI.]*/.exec(text.slice(pos))?.[0] ?? '';
}

export function skipSpaces(text: string, pos: number): number {
  while (pos < text.length && /\s/.test(text.charAt(pos))) pos++;
  return pos;
}

export function formatNumber(n: number): string {
  return String(Number(n.toFixed(2)));
}
