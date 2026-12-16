import { DEFAULT_SETTINGS, settingsResponseSchema } from '@replan/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { events } from './db/schema.js';
import { getSetting } from './settings.js';
import { signedInApp, type TestApp } from './test-helpers.js';

let t: TestApp;
const at = (date: string, time = '10:00') => new Date(`${date}T${time}:00Z`);

beforeEach(async () => {
  t = await signedInApp(at('2026-11-23'));
});

afterEach(async () => {
  await t.close();
});

describe('settings (SPEC §6)', () => {
  it('reads the defaults', async () => {
    const res = await t.call('GET', '/api/settings');
    expect(res.statusCode, res.body).toBe(200);
    expect(settingsResponseSchema.parse(res.json())).toEqual({ settings: DEFAULT_SETTINGS });
  });

  it('has no reminder or push settings any more (DECISIONS.md #96)', async () => {
    const res = await t.call('PATCH', '/api/settings', { notifications: { metrics: true } });
    expect(res.statusCode).toBe(400);
    expect((await t.call('GET', '/api/push/test')).statusCode).toBe(404);
  });

  it('changes only the keys sent and records the change', async () => {
    const res = await t.call('PATCH', '/api/settings', {
      day_end_hour: 4,
      swap_prompts: {
        ...DEFAULT_SETTINGS.swap_prompts,
        skincare: { mode: 'total', threshold: 5 },
      },
      purpose_tags: ['cut', 'bulk'],
    });
    expect(res.statusCode, res.body).toBe(200);
    const s = settingsResponseSchema.parse(res.json()).settings;
    expect(s.day_end_hour).toBe(4);
    expect(s.photo_max_edge).toBe(DEFAULT_SETTINGS.photo_max_edge);
    expect(getSetting(t.db, 'swap_prompts').skincare).toEqual({ mode: 'total', threshold: 5 });
    const ev = t.db.select().from(events).where(eq(events.type, 'settings.changed')).all();
    expect(ev).toHaveLength(1);
    expect(ev[0]!.payload).toEqual({
      changed: expect.objectContaining({ day_end_hour: { from: 3, to: 4 } }),
    });
    // Sending the same values again changes nothing and writes no event.
    await t.call('PATCH', '/api/settings', { day_end_hour: 4 });
    expect(
      t.db.select().from(events).where(eq(events.type, 'settings.changed')).all(),
    ).toHaveLength(1);
  });

  it('refuses bad values with the field path', async () => {
    const res = await t.call('PATCH', '/api/settings', { day_end_hour: 9 });
    expect(res.statusCode).toBe(400);
    expect(res.json().issues[0].path).toBe('day_end_hour');
    expect((await t.call('PATCH', '/api/settings', { theme: 'dark' })).statusCode).toBe(400);
  });

  it('uses the day-end hour for new logs', async () => {
    await t.call('PATCH', '/api/settings', { day_end_hour: 0 });
    t.setNow(new Date('2026-11-24T01:30:00Z'));
    const today = await t.call('GET', '/api/today');
    expect(today.json().today).toBe('2026-11-24');
  });
});
