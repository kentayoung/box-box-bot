import { afterEach, expect, it, vi } from 'vitest';
import { handleRaces, renderRaceDigest, syncMonthlyGuilds, type MonthlyEnv } from './monthly-races.js';
import { loadRaceCalendar } from './race-calendar.js';
import { racesCommand } from '../commands/races.js';
import type { DiscordInteraction } from '../types.js';
import worker from '../worker.js';
vi.mock('discord-interactions', async (original) => ({ ...await original<typeof import('discord-interactions')>(), verifyKey: vi.fn(async () => true) }));

it('puts actual data age before bounded coverage gaps instead of implying freshly verified schedules', async () => {
  const digest = await loadRaceCalendar('2027-06', undefined, new Date('2026-12-20T12:00:00Z'));
  const coverage = renderRaceDigest(digest).embeds[1].description;
  expect(coverage).toContain('Data age:');
  expect(coverage).toContain('oldest 2026-12-15 (5 days old)');
  expect(coverage).toContain('2 never verified');
  expect(coverage.indexOf('Data age:')).toBeLessThan(coverage.indexOf('Coverage gaps'));
});

it('routes refresh through a single ephemeral webhook reply and never channel delivery', async () => {
  const stored = new Map<string, unknown>();
  const delivered = vi.fn();
  const env = { CONFIG: { get: async (key: string) => stored.get(key) ?? null, put: async (key: string, value: string) => { stored.set(key, JSON.parse(value)); } }, MONTHLY_POSTS: { get: delivered }, DISCORD_PUBLIC_KEY: 'synthetic', DISCORD_TOKEN: 'synthetic' };
  const request = vi.fn(async (url: string) => url.includes('discord.com') ? Response.json({}) : new Response('Forbidden', { status: 403 }));
  vi.stubGlobal('fetch', request);
  const pending: Promise<unknown>[] = [];
  const response = await worker.fetch(new Request('https://synthetic/', { method: 'POST', headers: { 'x-signature-ed25519': 'synthetic', 'x-signature-timestamp': 'synthetic' }, body: JSON.stringify(command('refresh')) }), env as never, { waitUntil: (p: Promise<unknown>) => pending.push(p) } as unknown as ExecutionContext);
  expect(await response.json()).toMatchObject({ data: { flags: 64 } });
  await Promise.all(pending);
  const discordCalls = request.mock.calls.filter(([url]) => url.includes('discord.com'));
  expect(discordCalls).toHaveLength(1);
  expect(discordCalls[0][0]).toContain('/webhooks/app/synthetic/messages/@original');
  const init = (discordCalls[0] as unknown as [string, RequestInit])[1];
  expect(init.method).toBe('PATCH');
  expect(JSON.parse(init.body as string)).toMatchObject({ flags: 64, content: expect.stringContaining('Refreshed') });
  expect(delivered).not.toHaveBeenCalled();
});

it('reports refresh storage failures without implying a public digest was changed', async () => {
  const reply = vi.fn();
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('Forbidden', { status: 403 })));
  const env = { CONFIG: { get: async () => null, put: async () => { throw new Error('Synthetic storage outage'); } } } as unknown as MonthlyEnv;
  await handleRaces(command('refresh'), env, reply);
  expect(reply.mock.calls[0][0]).toContain('No public message was posted or edited');
  expect(reply.mock.calls[0][0]).not.toContain('partially updated');
  error.mockRestore();
});

it('renders every checked-in month with explicit age inside the single-message budget', async () => {
  for (let number = 1; number <= 12; number++) {
    const month = `2027-${String(number).padStart(2, '0')}`;
    const digest = await loadRaceCalendar(month);
    const message = renderRaceDigest(digest);
    expect(message.embeds).toHaveLength(2);
    expect(message.embeds[1].description).toContain('Data age:');
    expect(message.embeds.reduce((size, embed) => size + embed.title.length + embed.description.length, 100)).toBeLessThanOrEqual(6000);
    for (const embed of message.embeds) expect(embed.description.length).toBeLessThanOrEqual(4096);
    expect(message.allowed_mentions.parse).toEqual([]);
  }
});

const command = (name: string): DiscordInteraction => ({ type: 2, application_id: 'app', token: 'synthetic', guild_id: 'guild', data: { name: 'races', options: [{ name }] } });
afterEach(() => vi.unstubAllGlobals());
it('refresh saves JSON only and the next default preview and post consume it', async () => {
  const stored = new Map<string, unknown>([['monthly:guild:guild', { enabled: true, channelId: 'channel' }]]);
  const deliver = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response('ok'));
  const env = { CONFIG: {
    get: async (key: string) => structuredClone(stored.get(key) ?? null),
    list: async () => ({ keys: [...stored.keys()].filter((key) => key.startsWith('monthly:guild:')).map((name) => ({ name })), list_complete: true }),
    put: async (key: string, value: string) => { stored.set(key, JSON.parse(value)); },
  }, MONTHLY_POSTS: { idFromName: (name: string) => name, get: () => ({ fetch: deliver }) }, DISCORD_TOKEN: 'synthetic' } as unknown as MonthlyEnv;
  // Entirely synthetic markup: parser unit contract, not captured external HTML.
  const html = '<h1>2027 FIA Formula One World Championship</h1><a href="/en/racing/2027/synthetic"><span>Round 1</span> Synthetic FORMULA 1 REFRESHED GRAND PRIX 2027 12 - 14 Jan</a>';
  const request = vi.fn(async (url: string) => new Response(url.includes('formula1.com') ? html : 'Unavailable', { headers: { 'content-type': 'text/html' } }));
  vi.stubGlobal('fetch', request);
  const reply = vi.fn();
  const now = new Date('2027-01-02T17:00:00Z');
  await handleRaces(command('refresh'), env, reply, undefined, now);
  expect(reply.mock.calls[0][0]).toContain('Refreshed');
  expect(reply.mock.calls[0][0]).toContain('11 failed refreshes');
  expect(deliver).not.toHaveBeenCalled();
  expect(request.mock.calls.every(([url]) => !url.includes('discord'))).toBe(true);
  expect(stored.has('races:calendar:v1:2027-01:f1')).toBe(true);
  request.mockClear(); reply.mockClear();
  await handleRaces(command('preview'), env, reply, undefined, now);
  expect(JSON.stringify(reply.mock.calls)).toContain('REFRESHED GRAND PRIX');
  expect(request).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
  await handleRaces(command('post'), env, reply, undefined, now);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(deliver.mock.calls[0][1].body).toContain('REFRESHED GRAND PRIX');
  await syncMonthlyGuilds(env, now);
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(deliver.mock.calls[1][1].body).toContain('REFRESHED GRAND PRIX');
  expect(request).not.toHaveBeenCalled();
  expect(racesCommand.default_member_permissions).toBe('32');
  expect(racesCommand.options.find((option) => option.name === 'refresh')?.options).toBeTruthy();
});
