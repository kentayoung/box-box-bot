import { afterEach, describe, expect, it, vi } from 'vitest';
import * as monthly from './monthly-races.js';
import type { RaceDigest, RaceEvent } from './race-types.js';
import type { DiscordInteraction } from '../types.js';
import { MonthlyRacePosts } from './monthly-delivery.js';

import { verifyKey } from 'discord-interactions';
import worker from '../worker.js';
import { syncAllGuilds } from './weekly.js';
import { researchRaceMonth } from './race-research.js';
vi.mock('./race-research.js', () => ({ researchRaceMonth: vi.fn() }));
import { racesCommand } from '../commands/races.js';
vi.mock('./weekly.js', () => ({ syncAllGuilds: vi.fn().mockResolvedValue(undefined) }));
vi.mock('discord-interactions', () => ({ InteractionType: { PING: 1, APPLICATION_COMMAND: 2, APPLICATION_COMMAND_AUTOCOMPLETE: 4 }, InteractionResponseType: { PONG: 1, DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE: 5 }, verifyKey: vi.fn().mockResolvedValue(true) }));

const digest = (events: RaceEvent[] = []): RaceDigest => ({ month: '2028-02', checkedAt: '2028-02-01T17:00:00Z', events, gaps: ['Fixture source unavailable'] });
const event = (name: string, startDate: string, category: RaceEvent['category'] = 'GT & Endurance'): RaceEvent => ({ name, startDate, endDate: startDate, category, series: 'Fixture series', sourceUrl: 'https://example.org/official' });

// Fake Durable Object binding boundary: a real MonthlyRacePosts instance per
// idFromName key, backed by an in-memory stand-in for ctx.storage.sql. This
// exercises the real message-ID delivery logic end to end; only the
// Cloudflare SQLite storage engine and global fetch (Discord) are faked.
function fakeSql() {
  const rows = new Map<number, Record<string, unknown>>();
  return {
    exec: vi.fn((query: string, ...args: unknown[]) => {
      if (query.startsWith('CREATE')) return [];
      if (query.startsWith('SELECT')) {
        const row = rows.get(args[0] as number);
        return row ? [row] : [];
      }
      const [channelVersion, channelId, status, attempted, messageId, footerMarker, updatedAt] = args;
      rows.set(channelVersion as number, { channel_version: channelVersion, channel_id: channelId, status, attempted, message_id: messageId, footer_marker: footerMarker, updated_at: updatedAt });
      return [];
    }),
  };
}
function fakeMonthlyPostsNamespace(token: string) {
  const instances = new Map<string, MonthlyRacePosts>();
  return {
    idFromName: (name: string) => name,
    get: (id: string) => {
      if (!instances.has(id)) {
        const ctx = { storage: { sql: fakeSql() }, blockConcurrencyWhile: async (cb: () => Promise<void>) => { await cb(); } };
        instances.set(id, new MonthlyRacePosts(ctx, { DISCORD_TOKEN: token }));
      }
      return instances.get(id)!;
    },
  };
}
function setup() {
  const stored = new Map<string, unknown>();
  const env = { CONFIG: {
    get: vi.fn(async (key: string) => structuredClone(stored.get(key) ?? null)),
    put: vi.fn(async (key: string, value: string) => { stored.set(key, JSON.parse(value)); }),
    list: vi.fn(async () => ({ keys: [...stored.keys()].filter((k) => k.startsWith('monthly:guild:')).map((name) => ({ name })), list_complete: true })),
  }, MONTHLY_POSTS: fakeMonthlyPostsNamespace('fixture-only'), DISCORD_TOKEN: 'fixture-only' } as unknown as monthly.MonthlyEnv;
  return { env, stored };
}
const interaction = (name: string, options: { name: string; value: string }[] = []): DiscordInteraction => ({ type: 2, application_id: 'app', token: 'fixture', guild_id: 'guild', data: { name: 'races', options: [{ name, options }] } });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('rendering', () => {
  it.each([
    ['2027-01-08', '2027-01-10', 'Jan 8–10, 2027'],
    ['2027-01-08', '2027-01-08', 'Jan 8, 2027'],
    ['2027-01-30', '2027-02-02', 'Jan 30 – Feb 2, 2027'],
    ['2027-12-31', '2028-01-02', 'Dec 31, 2027 – Jan 2, 2028'],
    ['2028-02-28', '2028-02-29', 'Feb 28–29, 2028'],
  ])('formats event dates %s to %s as %s in both render modes', (startDate, endDate, label) => {
    const input = { ...event('Endurance race', startDate), endDate };
    for (const includeCoverage of [true, false]) {
      const text = monthly.renderRaceDigest(digest([input]), { includeCoverage }).embeds[0].description;
      expect(text).toContain(label);
      expect(text).not.toContain(startDate);
    }
    expect(input.startDate).toBe(startDate);
    expect(input.endDate).toBe(endDate);
  });
  it.each([['2026-12', 'December 2026'], ['2027-01', 'January 2027'], ['2027-12', 'December 2027']])('uses a UTC-safe English month title for %s in preview and public output', (month, label) => {
    for (const includeCoverage of [true, false]) {
      expect(monthly.renderRaceDigest({ ...digest(), month }, { includeCoverage }).embeds[0].title).toBe(`Real-world races · ${label}`);
    }
  });
  it('renders watch-label parentheses without visible backslash escapes', () => {
    const input = { ...event('Endurance race', '2028-02-15'), watchUrl: 'https://example.org/watch', watchLabel: 'Official watch hub (availability/region varies)' };
    const text = monthly.renderRaceDigest(digest([input]), { includeCoverage: false }).embeds[0].description;
    expect(text).toContain('[Official watch hub (availability/region varies)](https://example.org/watch)');
  });
  it('omits the omission footer when every event fits, including an empty month', () => {
    for (const events of [[], [event('Endurance race', '2028-02-15')]]) {
      for (const includeCoverage of [true, false]) {
        const message = monthly.renderRaceDigest(digest(events), { includeCoverage });
        expect(message.embeds[0].description).not.toContain('Omitted:');
        expect(message.embeds[0].description).not.toContain('See official calendars for additional coverage.');
      }
    }
  });
  it('keeps one message, prioritizes GT/endurance and visibly counts omitted events', () => {
    const events = [event('Major first', '2028-02-01', 'Major Series & Specials'), event('GT later', '2028-02-20'), event('GT early', '2028-02-02'), ...Array.from({ length: 90 }, (_, i) => event(`Fixture ${i} ${'x'.repeat(100)}`, '2028-02-21'))];
    const messages = [monthly.renderRaceDigest(digest(events))];
    const text = messages[0].embeds.map((embed) => embed.description).join('\n');
    expect(messages).toHaveLength(1);
    expect(text.indexOf('GT early')).toBeLessThan(text.indexOf('GT later'));
    const shown = (text.match(/\[Official source\]/g) ?? []).length;
    const omitted = Number(text.match(/Omitted: (\d+)/)?.[1]);
    expect(shown + omitted).toBe(events.length);
    expect(omitted).toBeGreaterThan(0);
    expect(text).toContain('Official calendars');
    const small = monthly.renderRaceDigest(digest([events[0], events[1], events[2]])).embeds[0].description;
    expect(small.indexOf('GT later')).toBeLessThan(small.indexOf('Major first'));
    expect(text).toContain('Fixture source unavailable');
    expect(text).toContain('2028-02-01T17:00:00Z');
    expect(text).toContain('not race start times');
    for (const message of messages) {
      expect(message.embeds[0].description.length).toBeLessThanOrEqual(4096);
      expect(message.embeds.reduce((sum, embed) => sum + embed.description.length + embed.title.length, 0)).toBeLessThanOrEqual(6000);
      expect(message.embeds.length).toBeLessThanOrEqual(10);
      for (const embed of message.embeds) expect(embed.description.length).toBeLessThanOrEqual(4096);
    }
  });
  it('fits large preview coverage and event lists within the full embed budget without footers', () => {
    const events = Array.from({ length: 35 }, (_, i) => ({ ...event(`${'x'.repeat(100)}${i}`, '2028-02-15'), series: 'y'.repeat(10) }));
    const gaps = Array.from({ length: 35 }, (_, i) => `${'z'.repeat(60)}${i}`);
    const message = monthly.renderRaceDigest({ ...digest(events), gaps });
    expect(message.embeds.reduce((sum, embed) => sum + embed.title.length + embed.description.length, 0)).toBeLessThanOrEqual(6000);
    expect(message.embeds.every((embed) => !('footer' in embed))).toBe(true);
  });
  it('fits distinct event URLs and long gap lists into the same single message', () => {
    const events = Array.from({ length: 100 }, (_, i) => ({ ...event(`Race ${i}`, '2028-02-20'), sourceUrl: `https://example.org/official/race-${i}-${'x'.repeat(80)}` }));
    const input = { ...digest(events), gaps: Array.from({ length: 40 }, (_, i) => `Source ${i}: ${'unavailable '.repeat(15)}`) };
    const message = monthly.renderRaceDigest(input);
    expect(message.embeds.reduce((sum, embed) => sum + embed.title.length + embed.description.length, 0)).toBeLessThanOrEqual(6000);
    expect(message.embeds[1].description).toContain('additional');
    expect(message.embeds[0].description).toMatch(/Omitted: \d+ events/);
  });
  it('renders user input as text and labels manually confirmed events', () => {
    const input = { ...event('[Fake](https://evil.example) @everyone', '2028-02-20'), verification: 'user-confirmed' as const };
    const message = monthly.renderRaceDigest(digest([input]));
    expect(message.embeds[0].description).not.toContain('[Fake](https://evil.example)');
    expect(message.embeds[0].description).toContain('User-confirmed');
    expect(message.allowed_mentions.parse).toEqual([]);
  });
  it('states honestly when no events have been verified', () => {
    expect(monthly.renderRaceDigest(digest()).embeds[0].description).toContain('No verified events');
  });
});

describe('posting', () => {
  it('keeps coverage in private previews but omits it from public creates and edits', async () => {
    const { env, stored } = setup();
    stored.set('monthly:guild:guild', { channelId: 'channel', enabled: true });
    const input = digest([event('Endurance race', '2028-02-15')]);
    const reply = vi.fn();
    await monthly.handleRaces(interaction('preview'), env, reply, async () => input, new Date('2028-02-01T17:00:00Z'));
    expect(reply.mock.calls[0][0].embeds[0].title).toBe('Real-world races · February 2028');
    expect(reply.mock.calls[0][0].embeds[1].title).toBe('Checked sources & coverage');
    const request = vi.fn().mockImplementation(async () => Response.json({ id: 'message' }));
    vi.stubGlobal('fetch', request);
    await monthly.postRaceDigest(env, 'guild', input);
    await monthly.postRaceDigest(env, 'guild', input);
    expect(request.mock.calls.map((call) => call[1].method)).toEqual(['POST', 'PATCH']);
    for (const call of request.mock.calls) {
      const body = JSON.parse(call[1].body);
      expect(body.embeds).toHaveLength(1);
      expect(body.embeds[0].title).toBe('Real-world races · February 2028');
      expect(body.embeds[0].description).toContain('Endurance race');
      expect(body.embeds[0].description).toContain('[Official source]');
      expect(body.embeds.every((embed: Record<string, unknown>) => !('footer' in embed))).toBe(true);
      expect(JSON.stringify(body)).not.toContain('box-box-monthly:');
      expect(body.allowed_mentions.parse).toEqual([]);
      expect(JSON.stringify(body)).not.toContain('Checked sources & coverage');
      expect(JSON.stringify(body)).not.toContain('Fixture source unavailable');
    }
  });
  it('fails closed without the durable delivery binding', async () => {
    const { env, stored } = setup();
    delete env.MONTHLY_POSTS;
    stored.set('monthly:guild:guild', { channelId: 'channel', enabled: true });
    const request = vi.fn().mockResolvedValue(Response.json({ id: 'message' }));
    vi.stubGlobal('fetch', request);
    await expect(monthly.postRaceDigest(env, 'guild', digest())).rejects.toThrow('MONTHLY_POSTS');
    expect(request).not.toHaveBeenCalled();
  });
  it('does not rely on KV delivery writes and keeps editing the durable ID when KV puts fail', async () => {
    const { env, stored } = setup();
    stored.set('monthly:guild:guild', { channelId: 'channel', enabled: true });
    vi.mocked(env.CONFIG.put).mockRejectedValue(new Error('KV write unavailable'));
    const request = vi.fn().mockImplementation(async () => Response.json({ id: 'durable-id' }));
    vi.stubGlobal('fetch', request);
    await monthly.postRaceDigest(env, 'guild', digest());
    await monthly.postRaceDigest(env, 'guild', digest());
    expect(env.CONFIG.put).not.toHaveBeenCalled();
    expect(request.mock.calls.map(([, init]) => init.method)).toEqual(['POST', 'PATCH']);
    expect(request.mock.calls[1][0]).toContain('/messages/durable-id');
  });
  it('creates once then edits the same durable intent on repeat posts', async () => {
    const { env, stored } = setup();
    stored.set('monthly:guild:guild', { channelId: 'channel', enabled: true });
    const request = vi.fn().mockImplementation(async () => Response.json({ id: 'same-message' }));
    vi.stubGlobal('fetch', request);
    await monthly.postRaceDigest(env, 'guild', digest());
    await monthly.postRaceDigest(env, 'guild', digest());
    expect(request.mock.calls[0][1].method).toBe('POST');
    expect(request.mock.calls[1][1].method).toBe('PATCH');
    expect(request.mock.calls).toHaveLength(2);
  });
  it('fails closed, without ever double-posting, when a successful POST response is lost before state is confirmed', async () => {
    const { env, stored } = setup();
    stored.set('monthly:guild:guild', { channelId: 'channel', enabled: true });
    // Discord actually creates the message server-side, but the caller never sees a usable response.
    const created: { id: string; author: { id: string }; embeds: unknown[] }[] = [];
    const request = vi.fn(async (url: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      if (url.includes('/users/@me')) return Response.json({ id: 'bot-self' });
      if (method === 'POST') {
        const body = JSON.parse(String(init.body));
        created.push({ id: 'created-1', author: { id: 'bot-self' }, embeds: body.embeds });
        throw new Error('connection reset'); // response lost even though Discord created the message
      }
      if (method === 'PATCH') return Response.json({ id: 'created-1' });
      return Response.json(created); // Must never be fetched, even if a message exists.
    });
    vi.stubGlobal('fetch', request);
    await expect(monthly.postRaceDigest(env, 'guild', digest())).rejects.toThrow();
    const postsAfterFirstFailure = request.mock.calls.filter(([, init]) => init.method === 'POST').length;
    expect(postsAfterFirstFailure).toBe(1);
    // Retry: no history lookup and no second POST, even if the original landed.
    await expect(monthly.postRaceDigest(env, 'guild', digest())).rejects.toThrow();
    const posts = request.mock.calls.filter(([, init]) => init.method === 'POST');
    const gets = request.mock.calls.filter(([, init]) => (init.method ?? 'GET') === 'GET');
    expect(posts).toHaveLength(1);
    expect(gets).toHaveLength(0);
  });
  it('fails closed on retry even when the initial create never landed', async () => {
    const { env, stored } = setup();
    stored.set('monthly:guild:guild', { channelId: 'channel', enabled: true });
    const request = vi.fn(async (url: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      if (url.includes('/users/@me')) return Response.json({ id: 'bot-self' });
      if (method === 'POST') throw new Error('timeout'); // nothing ever created
      return Response.json([]); // Must never fetch history to guess the outcome.
    });
    vi.stubGlobal('fetch', request);
    await expect(monthly.postRaceDigest(env, 'guild', digest())).rejects.toThrow();
    await expect(monthly.postRaceDigest(env, 'guild', digest())).rejects.toThrow();
    expect(request.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  });
  it('serves one public create even for concurrent requests to the same guild/month', async () => {
    const { env, stored } = setup();
    stored.set('monthly:guild:guild', { channelId: 'channel', enabled: true });
    const request = vi.fn().mockImplementation(async () => Response.json({ id: 'concurrent-message' }));
    vi.stubGlobal('fetch', request);
    await Promise.all([
      monthly.postRaceDigest(env, 'guild', digest()),
      monthly.postRaceDigest(env, 'guild', digest()),
      monthly.postRaceDigest(env, 'guild', digest()),
    ]);
    expect(request.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  });
  it('returns a bounded error on 403/500 Discord failures', async () => {
    const { env, stored } = setup();
    stored.set('monthly:guild:guild', { channelId: 'channel', enabled: true });
    const request = vi.fn().mockResolvedValue(new Response('forbidden', { status: 403 }));
    vi.stubGlobal('fetch', request);
    await expect(monthly.postRaceDigest(env, 'guild', digest())).rejects.toThrow();
    const serverError = vi.fn().mockResolvedValue(new Response('unavailable', { status: 500 }));
    vi.stubGlobal('fetch', serverError);
    await expect(monthly.postRaceDigest(env, 'guild2', digest())).rejects.toThrow();
  });
  it('replaces a message that Discord reports as 404 deleted with one fresh post', async () => {
    const { env, stored } = setup();
    stored.set('monthly:guild:guild', { channelId: 'channel', enabled: true });
    const request = vi.fn().mockImplementation(async () => Response.json({ id: 'created-1' }));
    vi.stubGlobal('fetch', request);
    await monthly.postRaceDigest(env, 'guild', digest());
    request.mockImplementationOnce(async () => new Response('unknown message', { status: 404 }));
    request.mockImplementation(async (_url: string, init: RequestInit) => (init.method === 'POST' ? Response.json({ id: 'replacement-1' }) : Response.json({ id: 'created-1' })));
    await monthly.postRaceDigest(env, 'guild', digest());
    const posts = request.mock.calls.filter(([, init]) => init.method === 'POST');
    expect(posts).toHaveLength(2);
  });
  it('invalidates month message IDs on channel changes without deleting old messages', async () => {
    const { env, stored } = setup();
    stored.set('monthly:guild:guild', { channelId: 'old', enabled: true });
    const request = vi.fn().mockImplementation(async () => Response.json({ id: 'new-message' }));
    vi.stubGlobal('fetch', request);
    await monthly.handleRaces(interaction('channel', [{ name: 'channel', value: 'new' }]), env, vi.fn());
    await monthly.handleRaces(interaction('channel', [{ name: 'channel', value: 'old' }]), env, vi.fn());
    expect(request).not.toHaveBeenCalled();
    await monthly.postRaceDigest(env, 'guild', digest());
    expect(request.mock.calls[0][1].method).toBe('POST');
    await monthly.postRaceDigest(env, 'guild', digest());
    expect(request.mock.calls[1][1].method).toBe('PATCH');
    expect(request.mock.calls.some(([, init]) => init.method === 'DELETE')).toBe(false);
  });
  it('bounds Discord requests with an abort signal', async () => {
    const { env, stored } = setup();
    stored.set('monthly:guild:guild', { channelId: 'channel', enabled: true });
    const request = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.signal).toBeInstanceOf(AbortSignal);
      return Response.json({ id: 'message' });
    });
    vi.stubGlobal('fetch', request);
    await monthly.postRaceDigest(env, 'guild', digest());
    await monthly.postRaceDigest(env, 'guild', digest());
  });
  it('isolates separate months into independent durable intents', async () => {
    const { env, stored } = setup();
    const many = digest(Array.from({ length: 45 }, (_, i) => event(`Fixture ${i} ${'x'.repeat(100)}`, '2028-02-21')));
    stored.set('monthly:guild:guild', { channelId: 'channel', enabled: true });
    let sends = 0;
    const request = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.method === 'POST') sends++;
      return Response.json({ id: `message-${sends}` });
    });
    vi.stubGlobal('fetch', request);
    await monthly.postRaceDigest(env, 'guild', many);
    const posts = request.mock.calls.filter(([, init]) => init.method === 'POST').length;
    await monthly.postRaceDigest(env, 'guild', many);
    expect(request.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(posts);
    await monthly.postRaceDigest(env, 'guild', { ...digest(), month: '2028-03' });
    const postsAfterSecondMonth = request.mock.calls.filter(([, init]) => init.method === 'POST').length;
    expect(postsAfterSecondMonth).toBe(posts + 1);
  });
});


describe('commands', () => {
  it('tells the operator storage repair is required after a lost create response', async () => {
    const { env, stored } = setup();
    stored.set('monthly:guild:guild', { channelId: 'channel', enabled: true });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const request = vi.fn().mockRejectedValue(new Error('response lost'));
    vi.stubGlobal('fetch', request);
    const reply = vi.fn();
    const research = async () => digest();
    await monthly.handleRaces(interaction('post'), env, reply, research, new Date('2028-02-01T17:00:00Z'));
    expect(reply.mock.calls.at(-1)?.[0]).toMatch(/operator.*message ID.*SQLite storage/i);
    expect(reply.mock.calls.at(-1)?.[0]).toContain('Retrying alone will not recover');
    await monthly.handleRaces(interaction('post'), env, reply, research, new Date('2028-02-01T17:00:00Z'));
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('hides a series from the digest without removing its saved source or events', async () => {
    const { env, stored } = setup();
    stored.set('monthly:catalog:guild', { events: [], sources: [], hiddenSeries: ['F1'] });
    const research = vi.fn().mockResolvedValue(digest([
      event('Grand Prix', '2028-02-10', 'Major Series & Specials'), event('Endurance race', '2028-02-12'),
    ].map((entry, i) => i === 0 ? { ...entry, series: 'F1' } : entry)));
    const reply = vi.fn();
    await monthly.handleRaces(interaction('preview'), env, reply, research, new Date('2028-02-01T17:00:00Z'));
    const description = reply.mock.calls[0][0].embeds[0].description;
    expect(description).not.toContain('Grand Prix');
    expect(description).toContain('Endurance race');
  });
  it('merges saved individual events into refreshes and forwards watched sources to research', async () => {
    const { env, stored } = setup();
    const manual = { ...event('Saved endurance race', '2028-02-15'), id: 'saved', verification: 'user-confirmed' };
    const outside = { ...manual, id: 'outside', name: 'Outside month', startDate: '2028-03-02', endDate: '2028-03-02' };
    const sources = [{ id: 'source', name: 'New championship', url: 'https://example.org/calendar' }];
    stored.set('monthly:catalog:guild', { events: [manual, outside], sources });
    const research = vi.fn().mockResolvedValue(digest([{ ...event('Automatic calendar race', '2028-02-15'), sourceUrl: 'https://example.org/automatic' }]));
    const reply = vi.fn();
    await monthly.handleRaces(interaction('preview', [{ name: 'month', value: 'next' }]), env, reply, research, new Date('2028-01-31T17:00:00Z'));
    expect(research).toHaveBeenCalledWith('2028-02', { sources });
    expect(reply.mock.calls[0][0].embeds[0].description).toContain('Automatic calendar race');
    expect(reply.mock.calls[0][0].embeds[0].description).toContain('Saved endurance race');
    expect(reply.mock.calls[0][0].embeds[0].description).not.toContain('Outside month');
    expect(stored.get('monthly:catalog:guild')).toMatchObject({ events: [manual, outside] });
  });
  it('saves channel without posting, previews privately and stops independently of weekly history', async () => {
    const { env, stored } = setup();
    stored.set('guild:guild', { series: ['weekly fixture'] });
    stored.set('monthly:post:guild:2028-02', { channelId: 'old', messageId: 'history' });
    const research = vi.fn().mockResolvedValue(digest(Array.from({ length: 35 }, (_, i) => event(`Fixture ${i} ${'x'.repeat(100)}`, '2028-02-21'))));
    const reply = vi.fn().mockResolvedValue(undefined);
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    await monthly.handleRaces(interaction('channel', [{ name: 'channel', value: 'selected' }]), env, reply, research);
    expect(stored.get('monthly:guild:guild')).toEqual({ channelId: 'selected', enabled: true, channelVersion: 1 });
    expect(research).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    await monthly.handleRaces(interaction('preview', [{ name: 'month', value: 'next' }]), env, reply, research, new Date('2028-01-31T17:00:00Z'));
    expect(research).toHaveBeenCalledWith('2028-02');
    expect(request).not.toHaveBeenCalled();
    expect(reply.mock.calls.filter(([value]) => typeof value === 'object')).toHaveLength(1);
    await monthly.handleRaces(interaction('stop'), env, reply, research);
    expect(stored.get('monthly:guild:guild')).toEqual({ channelId: 'selected', enabled: false, channelVersion: 1 });
    expect(stored.get('guild:guild')).toEqual({ series: ['weekly fixture'] });
    expect(stored.get('monthly:post:guild:2028-02')).toEqual({ channelId: 'old', messageId: 'history' });
    await monthly.handleRaces(interaction('status'), env, reply, research);
    expect(reply.mock.calls.at(-1)?.[0]).toContain('off');
  });
  it('returns a bounded error on research failure and requires channel for manual post', async () => {
    const { env } = setup();
    const reply = vi.fn().mockResolvedValue(undefined);
    const research = vi.fn().mockRejectedValue(new Error('offline'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await monthly.handleRaces(interaction('preview'), env, reply, research);
    expect(console.error).toHaveBeenCalled();
    expect(String(reply.mock.calls.at(-1)?.[0]).length).toBeLessThanOrEqual(2000);
    expect(reply.mock.calls.at(-1)?.[0]).toContain("Couldn't");
    research.mockClear();
    await monthly.handleRaces(interaction('post'), env, reply, research);
    expect(research).not.toHaveBeenCalled();
    expect(reply.mock.calls.at(-1)?.[0]).toContain('/races channel');
  });
});

describe('wiring and schedule', () => {
  it('registers Manage Server guild-only commands and defers races privately', async () => {
    expect(racesCommand).toMatchObject({ name: 'races', default_member_permissions: '32', dm_permission: false });
    const { env } = setup();
    const pending: Promise<unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({})));
    vi.mocked(verifyKey).mockResolvedValue(true);
    const response = await worker.fetch(new Request('https://fixture/', { method: 'POST', headers: { 'x-signature-ed25519': 'fixture', 'x-signature-timestamp': 'fixture' }, body: JSON.stringify(interaction('status')) }), env as never, { waitUntil: (p: Promise<unknown>) => pending.push(p) } as unknown as ExecutionContext);
    expect(await response.json()).toEqual({ type: 5, data: { flags: 64 } });
    await Promise.all(pending);
  });
  it('delivers a single ephemeral preview without channel posts', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2028-01-31T17:00:00Z'));
      const { env, stored } = setup();
      stored.set('monthly:guild:guild', { channelId: 'must-not-post', enabled: true });
      const many = digest(Array.from({ length: 65 }, (_, i) => event(`Fixture ${i} ${'x'.repeat(100)}`, '2028-02-21')));
      vi.mocked(researchRaceMonth).mockResolvedValue(many);
      vi.mocked(verifyKey).mockResolvedValue(true);
      const request = vi.fn().mockImplementation(async () => Response.json({}));
      vi.stubGlobal('fetch', request);
      const pending: Promise<unknown>[] = [];
      await worker.fetch(new Request('https://fixture/', { method: 'POST', headers: { 'x-signature-ed25519': 'fixture', 'x-signature-timestamp': 'fixture' }, body: JSON.stringify(interaction('preview', [{ name: 'month', value: 'next' }])) }), env as never, { waitUntil: (p: Promise<unknown>) => pending.push(p) } as unknown as ExecutionContext);
      await Promise.all(pending);
      expect(request.mock.calls).toHaveLength(1);
      expect(researchRaceMonth).toHaveBeenCalledWith('2028-02', { searchApiKey: undefined, geminiApiKey: undefined, model: undefined, sources: undefined, calendarStore: env.CONFIG });
      for (const [url, init] of request.mock.calls) {
        expect(url).toContain('/webhooks/');
        expect(url).not.toContain('/channels/');
        expect(JSON.parse(init.body).flags).toBe(64);
      }
      expect(request.mock.calls[0][1].method).toBe('PATCH');
      expect(request.mock.calls).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });
  it('returns a graceful timeout reply when research does not finish within the deferred deadline', async () => {
    vi.useFakeTimers();
    try {
      const { env } = setup();
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      vi.mocked(researchRaceMonth).mockImplementation(() => new Promise(() => undefined));
      vi.mocked(verifyKey).mockResolvedValue(true);
      const request = vi.fn().mockImplementation(async () => Response.json({}));
      vi.stubGlobal('fetch', request);
      const pending: Promise<unknown>[] = [];
      const response = await worker.fetch(new Request('https://fixture/', { method: 'POST', headers: { 'x-signature-ed25519': 'fixture', 'x-signature-timestamp': 'fixture' }, body: JSON.stringify(interaction('preview')) }), env as never, { waitUntil: (p: Promise<unknown>) => pending.push(p) } as unknown as ExecutionContext);
      expect(await response.json()).toMatchObject({ data: { flags: 64 } });
      await vi.advanceTimersByTimeAsync(25_000);
      await Promise.all(pending);
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0][0]).toContain('/webhooks/');
      expect(request.mock.calls[0][1].method).toBe('PATCH');
      expect(JSON.parse(request.mock.calls[0][1].body).content.length).toBeLessThanOrEqual(2000);
      expect(console.error).toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('separates cron expressions, gates DST using scheduledTime, and retains weekly runs', async () => {
    const { env } = setup();
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p) } as unknown as ExecutionContext;
    vi.mocked(syncAllGuilds).mockReset().mockResolvedValue(undefined);
    await worker.scheduled({ cron: '0 16,17 1 * *', scheduledTime: Date.parse('2028-02-01T17:00:00Z') } as ScheduledController, env as never, ctx);
    await Promise.all(pending);
    expect(syncAllGuilds).not.toHaveBeenCalled();
    const before = pending.length;
    await worker.scheduled({ cron: '0 16,17 1 * *', scheduledTime: Date.parse('2028-07-01T17:00:00Z') } as ScheduledController, env as never, ctx);
    expect(pending).toHaveLength(before);
    await worker.scheduled({ cron: '0 16,17 * * MON', scheduledTime: Date.parse('2028-02-07T17:00:00Z') } as ScheduledController, env as never, ctx);
    await Promise.all(pending);
    expect(syncAllGuilds).toHaveBeenCalledTimes(1);
    await worker.scheduled({ cron: 'unknown', scheduledTime: Date.parse('2028-02-07T17:00:00Z') } as ScheduledController, env as never, ctx);
    expect(syncAllGuilds).toHaveBeenCalledTimes(1);
  });
  it('paginates monthly configs and researches once across enabled guilds', async () => {
    const { env, stored } = setup();
    stored.set('monthly:guild:one', { channelId: 'one-channel', enabled: true });
    stored.set('monthly:guild:two', { channelId: 'two-channel', enabled: true });
    stored.set('monthly:guild:stopped', { channelId: 'old-channel', enabled: false });
    vi.mocked(env.CONFIG.list).mockResolvedValueOnce({ keys: [{ name: 'monthly:guild:one' }], list_complete: false, cursor: 'page-two' } as never).mockResolvedValueOnce({ keys: [{ name: 'monthly:guild:two' }, { name: 'monthly:guild:stopped' }], list_complete: true } as never);
    const research = vi.fn().mockResolvedValue(digest());
    const request = vi.fn().mockImplementation(async () => Response.json({ id: 'message' }));
    vi.stubGlobal('fetch', request);
    await monthly.syncMonthlyGuilds(env, new Date('2028-02-01T17:00:00Z'), research);
    expect(research).toHaveBeenCalledTimes(1);
    expect(research).toHaveBeenCalledWith('2028-02');
    expect(env.CONFIG.list).toHaveBeenLastCalledWith({ prefix: 'monthly:guild:', cursor: 'page-two' });
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe('monthly dates', () => {
  it('selects local months across December and leap-year rollover', () => {
    expect(monthly.raceMonth(new Date('2027-12-31T23:00:00Z'), 'next')).toBe('2028-01');
    expect(monthly.raceMonth(new Date('2028-03-01T00:30:00Z'), 'this')).toBe('2028-02');
    expect(monthly.raceMonth(new Date('2028-02-29T17:00:00Z'), 'next')).toBe('2028-03');
    expect(monthly.raceMonth(new Date('2028-01-01T17:00:00Z'), 'this')).toBe('2028-01');
  });
});
