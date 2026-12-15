import { describe, expect, it } from 'vitest';
import {
  cleanAliases,
  normalizeName,
  normalizeTags,
  parseLibraryData,
  resolveMerged,
  searchScore,
} from './library.js';

describe('normalizeName (SPEC §4)', () => {
  it('applies NFKC, trims, collapses spaces, lowercases and strips punctuation but + and %', () => {
    expect(normalizeName('  bulgarian   split SQAUT ')).toBe('bulgarian split sqaut');
    expect(normalizeName('Push-Up (Wide)')).toBe('push up wide');
    expect(normalizeName('Retinal 0.1%')).toBe('retinal 0 1%');
    expect(normalizeName('Vitamin C+E')).toBe('vitamin c+e');
    expect(normalizeName('ﬁsh oil')).toBe('fish oil'); // NFKC ligature
  });
});

describe('tags and aliases', () => {
  it('lowercases, hyphenates, de-duplicates and sorts tags', () => {
    expect(normalizeTags(['Middle Back', 'barbell', ' BARBELL ', ''])).toEqual([
      'barbell',
      'middle-back',
    ]);
  });

  it('drops duplicate aliases and the item name itself', () => {
    expect(
      cleanAliases(['BSS', 'bss', ' Bulgarian split-squat ', 'RFESS'], 'Bulgarian Split Squat'),
    ).toEqual(['BSS', 'RFESS']);
  });
});

describe('parseLibraryData', () => {
  it('fills defaults', () => {
    expect(parseLibraryData('product', { brand: 'CeraVe' })).toEqual({
      schema_version: 1,
      brand: 'CeraVe',
      notes: null,
    });
  });

  it('rejects values of the wrong type', () => {
    expect(() => parseLibraryData('product', { brand: 5 })).toThrow();
  });
});

describe('searchScore', () => {
  it('ranks exact over prefix over word matches', () => {
    expect(searchScore('squat', 'Squat', [])).toBe(3);
    expect(searchScore('squat', 'Squat Jump', [])).toBe(2);
    expect(searchScore('squat', 'Barbell Squat', [])).toBe(1);
    expect(searchScore('bss', 'Bulgarian Split Squat', ['BSS'])).toBe(3);
    expect(searchScore('curl', 'Barbell Squat', [])).toBe(0);
  });
});

describe('resolveMerged', () => {
  it('follows merge links and stops on cycles', () => {
    const items = new Map([
      ['a', { id: 'a', mergedIntoId: 'b' }],
      ['b', { id: 'b', mergedIntoId: 'c' }],
      ['c', { id: 'c', mergedIntoId: null }],
      ['x', { id: 'x', mergedIntoId: 'y' }],
      ['y', { id: 'y', mergedIntoId: 'x' }],
    ]);
    expect(resolveMerged('a', (id) => items.get(id))?.id).toBe('c');
    expect(resolveMerged('x', (id) => items.get(id))?.id).toBeDefined();
    expect(resolveMerged('nope', (id) => items.get(id))).toBeUndefined();
  });
});
