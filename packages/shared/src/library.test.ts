import { describe, expect, it } from 'vitest';
import {
  cleanAliases,
  normalizeName,
  normalizeTags,
  parseLibraryData,
  resolveMerged,
  searchScore,
} from './library.js';
import { isPerSide, mapSeedExercise, seedLogType, seedMovementPattern, seedTags } from './seed.js';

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
  it('fills defaults per kind', () => {
    expect(parseLibraryData('staple', { unit: 'scoop' })).toEqual({
      schema_version: 1,
      unit: 'scoop',
      notes: null,
    });
    expect(parseLibraryData('exercise', {})).toMatchObject({
      log_type: 'weight_reps',
      per_side: false,
    });
  });

  it('rejects unknown enum values', () => {
    expect(() => parseLibraryData('exercise', { movement_pattern: 'dance' })).toThrow();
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

describe('seed mapping (SPEC §11)', () => {
  const base = {
    id: 'x',
    name: 'Barbell Squat',
    force: 'push',
    mechanic: 'compound',
    equipment: 'barbell',
    primaryMuscles: ['quadriceps'],
    secondaryMuscles: [],
    category: 'strength',
  };

  it('builds tags from muscles, mechanic, equipment, category and force', () => {
    expect(seedTags({ ...base, equipment: 'body only', primaryMuscles: ['middle back'] })).toEqual([
      'body-only',
      'compound',
      'middle-back',
      'push',
      'strength',
    ]);
    expect(seedTags({ ...base, force: null, mechanic: null })).toEqual([
      'barbell',
      'quadriceps',
      'strength',
    ]);
  });

  it('picks log_type in the spec order', () => {
    expect(seedLogType({ ...base, category: 'cardio' })).toBe('distance_time');
    expect(seedLogType({ ...base, category: 'stretching' })).toBe('timed');
    expect(seedLogType({ ...base, name: 'Plank' })).toBe('timed');
    expect(seedLogType({ ...base, name: 'Isometric Hold' })).toBe('timed');
    expect(seedLogType({ ...base, equipment: 'body only' })).toBe('bodyweight_reps');
    expect(seedLogType(base)).toBe('weight_reps');
  });

  it('marks one-side exercises as per_side', () => {
    for (const n of [
      'Single-Leg Press',
      'One-Arm Dumbbell Row',
      'One Leg Squat',
      'Alternating Curl',
      'Dumbbell Lunges',
      'Split Squat',
      'Unilateral Row',
    ]) {
      expect(isPerSide(n), n).toBe(true);
    }
    expect(isPerSide('Barbell Squat')).toBe(false);
  });

  it('guesses movement patterns from the keyword table', () => {
    const mp = (name: string, extra = {}) => seedMovementPattern({ ...base, name, ...extra });
    expect(mp('Barbell Squat')).toBe('squat');
    expect(mp('Romanian Deadlift')).toBe('hinge');
    expect(mp('Dumbbell Lunges')).toBe('lunge');
    expect(mp('Split Squat')).toBe('lunge');
    expect(mp('Barbell Bench Press - Medium Grip')).toBe('horizontal_push');
    expect(mp('Standing Military Press')).toBe('vertical_push');
    expect(mp('Bent Over Barbell Row')).toBe('horizontal_pull');
    expect(mp('Wide-Grip Lat Pulldown')).toBe('vertical_pull');
    expect(mp("Farmer's Walk")).toBe('carry');
    expect(mp('Cable Crunch')).toBe('core');
    expect(mp('Barbell Curl', { mechanic: 'isolation' })).toBe('isolation');
    expect(mp('Hamstring Stretch', { category: 'stretching' })).toBeNull();
    expect(mp('Mystery Move')).toBeNull();
  });

  it('maps a whole entry with its seed id', () => {
    expect(mapSeedExercise({ ...base, id: 'Barbell_Squat' })).toMatchObject({
      seedId: 'Barbell_Squat',
      name: 'Barbell Squat',
      data: {
        seed_id: 'Barbell_Squat',
        log_type: 'weight_reps',
        per_side: false,
        movement_pattern: 'squat',
      },
    });
  });
});
