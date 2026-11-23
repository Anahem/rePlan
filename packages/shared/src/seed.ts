import { z } from 'zod';
import {
  LIBRARY_DATA_VERSION,
  normalizeName,
  normalizeTags,
  type ExerciseData,
  type LogType,
  type MovementPattern,
} from './library.js';

/**
 * One exercise in free-exercise-db `dist/exercises.json` (SPEC §11). Field names
 * checked against the file at the pinned commit (DECISIONS.md #28).
 */
export const seedExerciseSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  force: z.string().nullable(),
  level: z.string().nullable().optional(),
  mechanic: z.string().nullable(),
  equipment: z.string().nullable(),
  primaryMuscles: z.array(z.string()),
  secondaryMuscles: z.array(z.string()),
  category: z.string().nullable(),
  instructions: z.array(z.string()).optional(),
  images: z.array(z.string()).optional(),
});
export type SeedExercise = z.infer<typeof seedExerciseSchema>;

export const seedFileSchema = z.array(seedExerciseSchema).min(1);

/** What the seed writes for one exercise. */
export interface MappedExercise {
  seedId: string;
  name: string;
  tags: string[];
  data: ExerciseData;
}

const PER_SIDE_WORDS = [
  'single',
  'one arm',
  'one leg',
  'alternating',
  'alternate',
  'lunge',
  'split squat',
  'unilateral',
];

/** SPEC §11: true if the name says the exercise is done one side at a time. */
export function isPerSide(name: string): boolean {
  const n = normalizeName(name); // "One-Arm" → "one arm"
  return PER_SIDE_WORDS.some((w) => n.includes(w));
}

/** SPEC §11 log_type rule. */
export function seedLogType(e: Pick<SeedExercise, 'name' | 'category' | 'equipment'>): LogType {
  const n = normalizeName(e.name);
  if (e.category === 'cardio') return 'distance_time';
  if (e.category === 'stretching' || /\b(plank|hold)\b/.test(n)) return 'timed';
  if (e.equipment === 'body only') return 'bodyweight_reps';
  return 'weight_reps';
}

/**
 * Keyword table for movement_pattern, checked in order on the normalised name
 * (SPEC §11). The first match wins; more specific patterns come first.
 */
export const MOVEMENT_KEYWORDS: readonly [MovementPattern, RegExp][] = [
  ['carry', /\b(farmers?|carry|carries|yoke|suitcase walk)\b/],
  ['lunge', /\b(lunges?|split squats?|step ups?|bulgarian)\b/],
  ['vertical_pull', /\b(pull ?ups?|chin ?ups?|pulldowns?|pull downs?|muscle ups?)\b/],
  [
    'vertical_push',
    /\b(overhead press|military press|shoulder press|push press|jerk|arnold press|handstand push ups?|landmine press)\b/,
  ],
  [
    'horizontal_push',
    /\b(bench press|push ?ups?|chest press|floor press|dips?|board press|pin press)\b/,
  ],
  ['horizontal_pull', /\b(rows?|rowing|face pulls?|inverted row)\b/],
  [
    'hinge',
    /\b(deadlifts?|romanian|rdl|good mornings?|hip thrusts?|glute bridges?|bridge|swings?|rack pulls?|hyperextensions?|back extensions?|clean|snatch|pull through)\b/,
  ],
  ['squat', /\b(squats?|leg press|hack|wall sit|pistol)\b/],
  [
    'core',
    /\b(crunch(es)?|plank|sit ups?|leg raises?|knee raises?|russian twist|rollouts?|ab roller|ab wheel|v ups?|dead bug|hollow|pallof|woodchop|side bend|jackknife|flutter kicks?|mountain climbers?)\b/,
  ],
];

/** SPEC §11 movement_pattern: keyword table, then `isolation` for isolation lifts; null when unsure. */
export function seedMovementPattern(
  e: Pick<SeedExercise, 'name' | 'category' | 'mechanic' | 'primaryMuscles'>,
): MovementPattern | null {
  if (e.category === 'stretching' || e.category === 'cardio') return null;
  const n = normalizeName(e.name);
  for (const [pattern, re] of MOVEMENT_KEYWORDS) if (re.test(n)) return pattern;
  if (e.primaryMuscles.includes('abdominals')) return 'core';
  if (e.mechanic === 'isolation') return 'isolation';
  return null;
}

/** SPEC §11 tags: primary muscles, mechanic, equipment, category and force, lowercase, hyphenated. */
export function seedTags(e: SeedExercise): string[] {
  const parts = [...e.primaryMuscles, e.mechanic, e.equipment, e.category, e.force];
  return normalizeTags(parts.filter((p): p is string => typeof p === 'string'));
}

/** Maps one free-exercise-db entry to a library exercise (SPEC §11). */
export function mapSeedExercise(e: SeedExercise): MappedExercise {
  return {
    seedId: e.id,
    name: e.name.replace(/\s+/g, ' ').trim(),
    tags: seedTags(e),
    data: {
      schema_version: LIBRARY_DATA_VERSION,
      log_type: seedLogType(e),
      per_side: isPerSide(e.name),
      primary_muscles: e.primaryMuscles,
      secondary_muscles: e.secondaryMuscles,
      movement_pattern: seedMovementPattern(e),
      equipment: e.equipment,
      category: e.category,
      seed_id: e.id,
    },
  };
}

/** Item fields the seed may set; anything listed in `edited_fields` is left alone. */
export const SEED_FIELDS = [
  'name',
  'tags',
  'log_type',
  'per_side',
  'primary_muscles',
  'secondary_muscles',
  'movement_pattern',
  'equipment',
  'category',
] as const;
export type SeedField = (typeof SEED_FIELDS)[number];
