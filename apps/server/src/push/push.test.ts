import {
  DEFAULT_SETTINGS,
  newId,
  parseCsv,
  settingsResponseSchema,
  type BlockDefinitionInput,
  type PushMessage,
} from '@replan/shared';
import { eq } from 'drizzle-orm';
import { unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { events } from '../db/schema.js';
import { getSetting, getState } from '../settings.js';
import { signedInApp, type TestApp } from '../test-helpers.js';
import { runReminders, type PushSender, type SendResult } from './service.js';

let t: TestApp;
let inbox: { endpoint: string; msg: PushMessage }[];
let reply: SendResult;
const sender: PushSender = {
  async send(sub, msg) {
    inbox.push({ endpoint: sub.endpoint, msg });
    return reply;
  },
};
const at = (date: string, time = '10:00') => new Date(`${date}T${time}:00Z`);
const sub = (n = 1) => ({
  endpoint: `https://web.push.apple.com/abc${n}`,
  keys: { p256dh: 'BPk', auth: 'aut' },
});
const deps = () => ({ config: { ORIGIN: 'https://tracker.example.ts.net' }, sender });
const remind = (d: Date) => runReminders(t.db, deps(), { tz: 'Europe/London', now: d });

beforeEach(async () => {
  inbox = [];
  reply = 'sent';
  t = await signedInApp(at('2026-11-23'), { pushSender: sender });
});

afterEach(async () => {
  await t.close();
});

describe('settings (SPEC §6)', () => {
  it('reads the defaults with the AI cap and a push key', async () => {
    const res = await t.call('GET', '/api/settings');
    expect(res.statusCode, res.body).toBe(200);
    const s = settingsResponseSchema.parse(res.json());
    expect(s.settings).toEqual(DEFAULT_SETTINGS);
    expect(s.ai).toEqual({ capGbp: 5, spentGbp: 0, available: false });
    expect(s.push.publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    expect(s.push.devices).toBe(0);
    // The key pair is made once.
    const again = settingsResponseSchema.parse((await t.call('GET', '/api/settings')).json());
    expect(again.push.publicKey).toBe(s.push.publicKey);
  });

  it('changes only the keys sent and records the change', async () => {
    const res = await t.call('PATCH', '/api/settings', {
      day_end_hour: 4,
      swap_prompts: {
        ...DEFAULT_SETTINGS.swap_prompts,
        diet: { mode: 'consecutive', threshold: 5 },
      },
      purpose_tags: ['cut', 'bulk'],
    });
    expect(res.statusCode, res.body).toBe(200);
    const s = settingsResponseSchema.parse(res.json()).settings;
    expect(s.day_end_hour).toBe(4);
    expect(s.block_end_reminder_days).toBe(7);
    expect(getSetting(t.db, 'swap_prompts').diet).toEqual({ mode: 'consecutive', threshold: 5 });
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

describe('push subscriptions', () => {
  it('adds, refreshes and removes a browser', async () => {
    expect((await t.call('POST', '/api/push/subscriptions', sub())).statusCode).toBe(201);
    expect((await t.call('POST', '/api/push/subscriptions', sub())).json()).toEqual({ devices: 1 });
    expect((await t.call('POST', '/api/push/subscriptions', sub(2))).json()).toEqual({
      devices: 2,
    });
    const del = await t.call('DELETE', '/api/push/subscriptions', { endpoint: sub().endpoint });
    expect(del.json()).toEqual({ devices: 1 });
    // Events never hold the endpoint itself (it is a capability URL).
    const ev = t.db.select().from(events).where(eq(events.type, 'push.subscribed')).all();
    expect(JSON.stringify(ev)).not.toContain('abc1');
    expect(ev[0]!.payload).toMatchObject({ service: 'web.push.apple.com' });
  });

  it('refuses a non-https endpoint', async () => {
    const res = await t.call('POST', '/api/push/subscriptions', {
      ...sub(),
      endpoint: 'http://push.example/x',
    });
    expect(res.statusCode).toBe(400);
  });

  it('sends a test message and drops browsers the push service says are gone', async () => {
    await t.call('POST', '/api/push/subscriptions', sub());
    const res = await t.call('POST', '/api/push/test');
    expect(res.json()).toEqual({ sent: 1, failed: 0 });
    expect(inbox[0]!.msg).toMatchObject({ body: 'Notifications are on.' });
    reply = 'gone';
    await t.call('POST', '/api/push/test');
    const s = settingsResponseSchema.parse((await t.call('GET', '/api/settings')).json());
    expect(s.push.devices).toBe(0);
    const sent = t.db.select().from(events).where(eq(events.type, 'notification.sent')).all();
    expect(sent.at(-1)!.payload).toMatchObject({ reason: 'test', removed: 1 });
  });

  it('keeps push keys and subscriptions out of the export', async () => {
    await t.call('GET', '/api/settings');
    await t.call('POST', '/api/push/subscriptions', sub());
    await t.call('PATCH', '/api/settings', { day_end_hour: 4 });
    const { id } = (await t.call('POST', '/api/exports', {})).json();
    const zip = unzipSync((await t.call('GET', `/api/exports/${id}`)).rawPayload);
    const csv = new TextDecoder().decode(zip['settings.csv']);
    expect(csv).toContain('day_end_hour');
    expect(csv).not.toContain('push.');
    expect(csv).not.toContain('abc1');
    expect(parseCsv(csv).length).toBeGreaterThan(1);
  });
});

describe('reminders', () => {
  const ids: Record<string, string> = {};

  async function product(name: string, tags: string[]) {
    const res = await t.call('POST', '/api/library', { kind: 'product', name, tags });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().id as string;
  }

  const skincare = (): BlockDefinitionInput => ({
    schema_version: 1,
    kind: 'skincare',
    name: 'Barrier',
    duration: { weeks: 1 },
    schedule: {
      pattern: 'daily',
      sessions: [
        {
          key: 'am',
          name: 'AM',
          slots: [
            { key: 'cleanse', label: 'Cleanse', tags: ['cleanser'], default: ids.cleanser },
            { key: 'spf', label: 'SPF', tags: ['spf'], default: ids.spf },
          ],
        },
        {
          key: 'pm',
          name: 'PM',
          slots: [{ key: 'cleanse', label: 'Cleanse', tags: ['cleanser'], default: ids.cleanser }],
        },
      ],
    },
  });

  beforeEach(async () => {
    ids.cleanser = await product('Gentle Cleanser', ['cleanser']);
    ids.spf = await product('SPF 50', ['spf']);
    const res = await t.call('POST', '/api/blocks', { definition: skincare() });
    expect(res.statusCode, res.body).toBe(201);
    ids.block = res.json().id;
    const act = await t.call('POST', `/api/blocks/${ids.block}/activate`, {
      start_date: '2026-11-23',
    });
    expect(act.statusCode, act.body).toBe(200);
    await t.call('POST', '/api/push/subscriptions', sub());
  });

  it('sends nothing while no browser is subscribed', async () => {
    await t.call('DELETE', '/api/push/subscriptions', { endpoint: sub().endpoint });
    expect(await remind(at('2026-11-23', '07:31'))).toEqual([]);
  });

  it('fires the AM reminder once, at its time, with what is left to log', async () => {
    expect(await remind(at('2026-11-23', '07:29'))).toEqual([]);
    const sent = await remind(at('2026-11-23', '07:31'));
    expect(sent.map((s) => s.name)).toEqual(['skincare_am']);
    expect(inbox[0]!.msg).toMatchObject({
      title: 'Morning skincare',
      body: '2 steps to log (AM).',
    });
    expect(await remind(at('2026-11-23', '07:40'))).toEqual([]);
  });

  it('skips a reminder when everything is logged, and the block-end one comes once', async () => {
    for (const slot of ['cleanse', 'spf']) {
      const res = await t.call('POST', '/api/logs', {
        id: newId(),
        block_id: ids.block,
        date: '2026-11-23',
        session_key: 'am',
        slot_key: slot,
        status: 'done',
        payload: {},
        logged_at: at('2026-11-23', '07:00').toISOString(),
      });
      expect(res.statusCode, res.body).toBe(201);
    }
    // The block ends on the 29th, inside the 7-day reminder window.
    const sent = await remind(at('2026-11-23', '09:00'));
    expect(sent.map((s) => s.name)).toEqual(['block_end']);
    expect(inbox.at(-1)!.msg.body).toBe('Barrier ends in 6 days (2026-11-29).');
    expect(getState<Record<string, string>>(t.db, 'push.sent', {}).skincare_am).toBe('2026-11-23');
    expect(await remind(at('2026-11-24', '10:00'))).toEqual([]);
  });

  it('follows the notification times and switches', async () => {
    await t.call('PATCH', '/api/settings', {
      notifications: { ...DEFAULT_SETTINGS.notifications, skincare_pm: '21:00', block_end: null },
    });
    const sent = await remind(at('2026-11-23', '21:05'));
    expect(sent.map((s) => s.name)).toEqual(['skincare_pm']);
    expect(inbox[0]!.msg.body).toBe('1 step to log (PM).');
  });

  it("sends a metric's own reminder when nothing was logged today", async () => {
    const m = await t.call('POST', '/api/metrics', {
      name: 'Weight',
      unit: 'kg',
      value_kind: 'number',
      reminder: { type: 'daily', time: '08:00' },
    });
    expect(m.statusCode, m.body).toBe(201);
    const sent = await remind(at('2026-11-23', '08:01'));
    expect(sent).toContainEqual({ name: `metric:${m.json().id}`, title: 'Weight' });

    const e = await t.call('POST', '/api/metric-entries', {
      id: newId(),
      metric_id: m.json().id,
      value_num: 80,
      logged_at: at('2026-11-24', '07:00').toISOString(),
    });
    expect(e.statusCode, e.body).toBe(201);
    t.setNow(at('2026-11-24', '08:01'));
    expect((await remind(at('2026-11-24', '08:01'))).map((s) => s.name)).not.toContain(
      `metric:${m.json().id}`,
    );
  });
});
