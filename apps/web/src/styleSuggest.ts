import { normalizeStyle, type StyleGroup } from '@batidj/core';

/** Lowercase, accent-free and single-spaced, with separators as spaces: for matching what is typed. */
function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[-_/']+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The text up to the last comma (the styles already written) and the term being typed after it. */
export function splitTerm(text: string): { before: string; term: string } {
  const cut = text.lastIndexOf(',');
  return cut < 0
    ? { before: '', term: text.trim() }
    : { before: text.slice(0, cut + 1), term: text.slice(cut + 1).trim() };
}

/**
 * Suggestions for the term being typed, by family: styles whose name starts with it first, then
 * those with a word that starts with it, then those that contain it; all of them for an empty
 * term. Styles already written are left out.
 */
export function suggestStyles(text: string, groups: readonly StyleGroup[]): StyleGroup[] {
  const { before, term } = splitTerm(text);
  const chosen = new Set(before.split(',').map(normalizeStyle).filter(Boolean));
  const wanted = fold(term);
  const squashed = wanted.replace(/ /g, '');
  const rank = (style: string): number | undefined => {
    const name = fold(style);
    if (!wanted || name.startsWith(wanted)) return 0;
    if (name.split(' ').some((w) => w.startsWith(wanted))) return 1;
    if (name.includes(wanted) || name.replace(/ /g, '').includes(squashed)) return 2;
    return undefined;
  };
  const out: StyleGroup[] = [];
  for (const group of groups) {
    const tiers: string[][] = [[], [], []];
    for (const style of group.styles) {
      if (chosen.has(normalizeStyle(style))) continue;
      const r = rank(style);
      if (r !== undefined) tiers[r]?.push(style);
    }
    const styles = tiers.flat();
    if (styles.length > 0) out.push({ family: group.family, styles });
  }
  return out;
}

/** Replaces the term being typed with `style`, ready for the next one. */
export function completeStyle(text: string, style: string): string {
  const { before } = splitTerm(text);
  return `${before}${before ? ' ' : ''}${style}, `;
}
