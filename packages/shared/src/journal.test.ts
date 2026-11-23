import { describe, expect, it } from 'vitest';
import { dateInPostRange, postCreateBodySchema, postRange, roundCoord } from './journal.js';
import {
  currentEntries,
  entryValueIssues,
  formatMetricValue,
  metricCreateBodySchema,
} from './metrics.js';

describe('roundCoord', () => {
  it('keeps 2 decimal places', () => {
    expect(roundCoord(51.507351)).toBe(51.51);
    expect(roundCoord(-0.127758)).toBe(-0.13);
    expect(roundCoord(null)).toBeNull();
    expect(roundCoord(Number.NaN)).toBeNull();
  });
});

describe('post range (SPEC §8)', () => {
  const today = '2026-11-23';
  it('open-ended blocks run to today; ended blocks to their end; drafts take none', () => {
    expect(postRange({ status: 'active', startDate: '2026-11-01', endDate: null }, today)).toEqual({
      from: '2026-11-01',
      to: today,
    });
    expect(
      postRange({ status: 'archived', startDate: '2026-10-01', endDate: '2026-10-31' }, today),
    ).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(postRange({ status: 'draft', startDate: null, endDate: null }, today)).toBeNull();
    expect(
      postRange({ status: 'active', startDate: '2026-12-01', endDate: null }, today),
    ).toBeNull();
  });
  it('a future end date stops at today', () => {
    const b = { status: 'active', startDate: '2026-11-01', endDate: '2026-12-31' };
    expect(dateInPostRange('2026-11-23', b, today)).toBe(true);
    expect(dateInPostRange('2026-11-24', b, today)).toBe(false);
    expect(dateInPostRange('2026-10-31', b, today)).toBe(false);
  });
  it('a post needs text or a photo', () => {
    const base = { id: '01KAPN00000000000000000000', block_id: 'b', date: today };
    expect(postCreateBodySchema.safeParse(base).success).toBe(false);
    expect(postCreateBodySchema.safeParse({ ...base, text: '   ' }).success).toBe(false);
    expect(postCreateBodySchema.safeParse({ ...base, text: 'hi' }).success).toBe(true);
    expect(postCreateBodySchema.safeParse({ ...base, photos: [{ id: base.id }] }).success).toBe(
      true,
    );
  });
});

describe('metrics', () => {
  it('scale metrics need min below max', () => {
    expect(metricCreateBodySchema.safeParse({ name: 'Hair', value_kind: 'scale' }).success).toBe(
      false,
    );
    expect(
      metricCreateBodySchema.safeParse({
        name: 'Hair',
        value_kind: 'scale',
        scale_min: 1,
        scale_max: 5,
      }).success,
    ).toBe(true);
  });
  it('checks entry values by kind', () => {
    const scale = { valueKind: 'scale' as const, scaleMin: 1, scaleMax: 5 };
    expect(entryValueIssues(scale, { value_num: 3, value_text: null })).toEqual([]);
    expect(entryValueIssues(scale, { value_num: 0, value_text: null })).toHaveLength(1);
    expect(entryValueIssues(scale, { value_num: 3.5, value_text: null })).toHaveLength(1);
    const num = { valueKind: 'number' as const, scaleMin: null, scaleMax: null };
    expect(entryValueIssues(num, { value_num: null, value_text: null })).toHaveLength(1);
    const text = { valueKind: 'text' as const, scaleMin: null, scaleMax: null };
    expect(entryValueIssues(text, { value_num: null, value_text: 'ok' })).toEqual([]);
  });
  it('current entries drop superseded and deleted versions, newest first', () => {
    const rows = [
      { id: 'a', supersedesId: null, deleted: false, loggedAt: '2026-11-20T08:00:00Z' },
      { id: 'b', supersedesId: 'a', deleted: false, loggedAt: '2026-11-20T09:00:00Z' },
      { id: 'c', supersedesId: null, deleted: false, loggedAt: '2026-11-22T08:00:00Z' },
      { id: 'd', supersedesId: null, deleted: false, loggedAt: '2026-11-21T08:00:00Z' },
      { id: 'e', supersedesId: 'd', deleted: true, loggedAt: '2026-11-21T09:00:00Z' },
    ];
    expect(currentEntries(rows).map((r) => r.id)).toEqual(['c', 'b']);
  });
  it('formats values', () => {
    expect(
      formatMetricValue(
        { valueKind: 'number', unit: 'kg', scaleMax: null },
        { valueNum: 72.4, valueText: null },
      ),
    ).toBe('72.4 kg');
    expect(
      formatMetricValue(
        { valueKind: 'scale', unit: null, scaleMax: 5 },
        { valueNum: 4, valueText: null },
      ),
    ).toBe('4 / 5');
    expect(
      formatMetricValue(
        { valueKind: 'text', unit: null, scaleMax: null },
        { valueNum: null, valueText: 'Shiny' },
      ),
    ).toBe('Shiny');
  });
});
