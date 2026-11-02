import { describe, expect, it } from 'vitest';
import { STYLE_SUGGESTIONS, type StyleGroup } from '@batidj/core';
import { DEFAULT_FORM } from '../src/form';
import { completeStyle, splitTerm, suggestStyles } from '../src/styleSuggest';

const groups: StyleGroup[] = [
  { family: 'House', styles: ['Deep House', 'Tech House', 'Afro House'] },
  { family: 'Techno', styles: ['Melodic Techno', 'Hard Techno'] },
  { family: 'Latino y urbano', styles: ['Reggaetón', 'RKT', 'Cumbia villera'] },
];
const names = (g: StyleGroup[]) => g.map((x) => [x.family, ...x.styles]);

describe('styles field', () => {
  it('starts blank', () => {
    expect(DEFAULT_FORM.styles).toBe('');
  });

  it('offers everything, by family, before anything is typed', () => {
    expect(suggestStyles('', STYLE_SUGGESTIONS)).toEqual(STYLE_SUGGESTIONS);
  });

  it('completes the first style and any typed after a comma', () => {
    expect(names(suggestStyles('tech', groups))).toEqual([
      ['House', 'Tech House'],
      ['Techno', 'Melodic Techno', 'Hard Techno'],
    ]);
    expect(names(suggestStyles('Deep House, cum', groups))).toEqual([
      ['Latino y urbano', 'Cumbia villera'],
    ]);
    // Accents and case do not matter.
    expect(names(suggestStyles('deep house, REGGAETON', groups))).toEqual([
      ['Latino y urbano', 'Reggaetón'],
    ]);
  });

  it('puts names that start with the term first, then words that do, then the rest', () => {
    const house = [
      { family: 'House', styles: ['Afro Tech', 'Deep Tech', 'Tech House', 'Biotechnic'] },
    ];
    expect(suggestStyles('tech', house)[0]?.styles).toEqual([
      'Tech House',
      'Afro Tech',
      'Deep Tech',
      'Biotechnic',
    ]);
    expect(suggestStyles('house', groups)[0]?.styles).toEqual([
      'Deep House',
      'Tech House',
      'Afro House',
    ]);
    expect(suggestStyles('ouse', groups)[0]?.styles).toEqual([
      'Deep House',
      'Tech House',
      'Afro House',
    ]);
    expect(suggestStyles('h', groups)[0]?.styles).toEqual([
      'Deep House',
      'Tech House',
      'Afro House',
    ]);
  });

  it('leaves out styles already written', () => {
    expect(names(suggestStyles('Tech House, deep house, ', groups))).toEqual([
      ['House', 'Afro House'],
      ['Techno', 'Melodic Techno', 'Hard Techno'],
      ['Latino y urbano', 'Reggaetón', 'RKT', 'Cumbia villera'],
    ]);
  });

  it('replaces only the term being typed', () => {
    expect(splitTerm('deep house, te')).toEqual({ before: 'deep house,', term: 'te' });
    expect(completeStyle('te', 'Tech House')).toBe('Tech House, ');
    expect(completeStyle('Deep House, cum', 'Cumbia villera')).toBe('Deep House, Cumbia villera, ');
  });
});
