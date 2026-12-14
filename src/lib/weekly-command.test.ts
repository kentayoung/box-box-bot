import { describe, expect, it, vi } from 'vitest';
import type { DiscordInteraction } from '../types.js';
import { autocompleteWeekly, handleWeekly } from './weekly-command.js';
import type { WeeklyEnv } from './weekly.js';

vi.mock('./schedule.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./schedule.js')>();
  return {
    ...actual,
    loadSchedule: vi.fn().mockResolvedValue([{
      name: 'Global Mazda MX-5 Cup by Fanatec - 2027 Season 1',
      category: 'Sports Car', weeklyCars: false, cars: '', races: '', team: false, weeks: [],
    }]),
  };
});

describe('weekly refresh catalog', () => {
  it('replaces stale dropdown choices with the freshly loaded season', async () => {
    const stored = new Map<string, unknown>([
      ['guild:test', { series: ['Global Mazda MX-5 Cup by Fanatec - 2026 Season 4'] }],
      ['catalog', [{ name: 'Week 13 Mazda', label: 'Week 13 Mazda' }]],
    ]);
    const env = {
      CONFIG: {
        get: vi.fn(async (key: string) => stored.get(key) ?? null),
        put: vi.fn(async (key: string, value: string) => { stored.set(key, JSON.parse(value)); }),
      },
      DISCORD_TOKEN: 'local-test-only',
    } as unknown as WeeklyEnv;
    const interaction = (name: string) => ({
      guild_id: 'test', data: { options: [{ name, options: [{ name: 'series', value: '', focused: true }] }] },
    }) as unknown as DiscordInteraction;
    const ctx = { waitUntil: vi.fn() } as unknown as ExecutionContext;
    expect(await autocompleteWeekly(interaction('add'), env, ctx)).toEqual([{ name: 'Week 13 Mazda', value: 'Week 13 Mazda' }]);
    await handleWeekly(interaction('refresh'), env, vi.fn());
    expect(await autocompleteWeekly(interaction('add'), env, ctx)).toEqual([{
      name: 'Global Mazda MX-5 Cup', value: 'Global Mazda MX-5 Cup by Fanatec - 2027 Season 1',
    }]);
  });
});
