import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import * as calendar from './race-calendar.js';
import type { RaceSource } from './race-types.js';
import { getMajorSources } from './race-major-sources.js';
import { describe, expect, it, vi } from 'vitest';

const stored = new Map<string, unknown>();
const store = {
  get: vi.fn(async (key: string) => structuredClone(stored.get(key) ?? null)),
  put: vi.fn(async (key: string, value: string) => { stored.set(key, JSON.parse(value)); }),
} as unknown as KVNamespace;
const synthetic: RaceSource = { id: 'imsa', label: 'Synthetic IMSA', url: 'https://www.imsa.com/2027/schedule', parse: () => [{ name: 'Synthetic refreshed race', series: 'IMSA', category: 'GT & Endurance', startDate: '2027-01-20', endDate: '2027-01-21', sourceUrl: 'https://www.imsa.com/race' }] };
const htmlFetch = vi.fn(async () => new Response('<h1>Synthetic parser input</h1>', { headers: { 'content-type': 'text/html' } }));
it('exposes a bounded reusable fetcher whose successful refresh becomes the next calendar read', async () => {
  stored.clear();
  expect(calendar).toHaveProperty('refreshRaceCalendar');
  const result = await calendar.refreshRaceCalendar('2027-01', store, { sources: [synthetic], fetcher: htmlFetch, now: new Date('2026-12-16T12:00:00Z') });
  expect(result.events.some((event) => event.name === 'Synthetic refreshed race')).toBe(true);
  const next = await calendar.loadRaceCalendar('2027-01', store, new Date('2026-12-17T12:00:00Z'));
  expect(next.events.some((event) => event.name === 'Synthetic refreshed race')).toBe(true);
  expect(next.events.some((event) => /Rolex/.test(event.name))).toBe(false);
  expect(next.gaps.join(' ')).toContain('2026-12-16T12:00:00.000Z');
  expect([...stored.keys()]).toEqual(['races:calendar:v1:2027-01:imsa']);
});

it('deduplicates shared championship weekends without mutating immutable JSON snapshots', async () => {
  const before = readFileSync(path, 'utf8');
  const june = await calendar.loadRaceCalendar('2027-06');
  const spa = june.events.filter((event) => /24 Hours of Spa/.test(event.name));
  expect(spa).toHaveLength(1);
  expect(spa[0].series).toContain(' / ');
  expect(spa[0].provisional).toBe(true);
  expect(june.gaps.join(' ')).toContain('disagree');
  spa[0].name = 'Mutated caller copy';
  const again = await calendar.loadRaceCalendar('2027-06');
  expect(again.events.some((event) => event.name === 'Mutated caller copy')).toBe(false);
  expect(readFileSync(path, 'utf8')).toBe(before);
});

it.each(['HTTP failure', 'empty calendar', 'invalid event'])('retains last-good data and its original verification time after %s', async (reason) => {
  stored.clear();
  await calendar.refreshRaceCalendar('2027-01', store, { sources: [synthetic], fetcher: htmlFetch, now: new Date('2026-12-16T12:00:00Z') });
  const source = reason === 'empty calendar' ? { ...synthetic, parse: () => [] } : reason === 'invalid event' ? { ...synthetic, parse: () => synthetic.parse('', '', 2027).map((event) => ({ ...event, startDate: '2027-02-30' })) } : synthetic;
  const fetcher = reason === 'HTTP failure' ? vi.fn(async () => new Response('Forbidden', { status: 403 })) : htmlFetch;
  const result = await calendar.refreshRaceCalendar('2027-01', store, { sources: [source], fetcher, now: new Date('2026-12-20T12:00:00Z') });
  expect(result.events.some((event) => event.name === 'Synthetic refreshed race')).toBe(true);
  expect(stored.get('races:calendar:v1:2027-01:imsa')).toMatchObject({ verifiedAt: '2026-12-16T12:00:00.000Z', checkedAt: '2026-12-20T12:00:00.000Z', status: 'failed' });
  expect(result.gaps.join(' ')).toContain('4 days old');
  expect(result.gaps.join(' ')).toContain('last-good retained');
});

it('retains both last-good F1 races when the real parser encounters a malformed second card', async () => {
  stored.clear();
  const source = getMajorSources(2027).find((entry) => entry.id === 'f1')!;
  // Inline synthetic markup, exercised through the actual official-source adapter.
  const first = '<h1>2027 FIA Formula One World Championship</h1><a href="/en/racing/2027/first">Round 1 First FORMULA 1 FIRST GRAND PRIX 2027 12 - 14 Mar</a>';
  const second = '<a href="/en/racing/2027/second">Round 2 Second FORMULA 1 SECOND GRAND PRIX 2027 26 - 28 Mar</a>';
  let html = first + second;
  const fetcher = async () => new Response(html, { headers: { 'content-type': 'text/html' } });
  const cacheKey = 'races:calendar:v1:2027-03:f1';
  await calendar.refreshRaceCalendar('2027-03', store, { sources: [source], fetcher, now: new Date('2026-12-16T12:00:00Z') });
  const before = structuredClone(stored.get(cacheKey)) as { events: unknown[]; verifiedAt: string };
  expect(before.events).toHaveLength(2);
  html = html.replace('26 - 28 Mar', '30 - 32 Mar');
  const result = await calendar.refreshRaceCalendar('2027-03', store, { sources: [source], fetcher, now: new Date('2026-12-20T12:00:00Z') });
  expect(stored.get(cacheKey)).toMatchObject({ events: before.events, verifiedAt: before.verifiedAt, status: 'failed', checkedAt: '2026-12-20T12:00:00.000Z' });
  expect(result.gaps.join(' ')).toContain('Coverage could not be verified');
  expect(result.gaps.join(' ')).toContain('last-good retained');
  const next = await calendar.loadRaceCalendar('2027-03', store);
  expect(next.events.filter((event) => event.series === 'Formula 1')).toHaveLength(2);
  // A real removal is allowed: do not infer parser failure from a smaller count.
  html = first;
  await calendar.refreshRaceCalendar('2027-03', store, { sources: [source], fetcher, now: new Date('2026-12-21T12:00:00Z') });
  expect(stored.get(cacheKey)).toMatchObject({ status: 'ok', verifiedAt: '2026-12-21T12:00:00.000Z' });
  expect((stored.get(cacheKey) as { events: unknown[] }).events).toHaveLength(1);
});

it('rejects wrong-source last-good overrides even on a failed refresh', async () => {
  stored.clear();
  await calendar.refreshRaceCalendar('2027-01', store, { sources: [synthetic], fetcher: htmlFetch });
  const record = stored.get('races:calendar:v1:2027-01:imsa') as Record<string, unknown>;
  stored.set('races:calendar:v1:2027-01:imsa', { ...record, sourceUrl: 'https://www.formula1.com/calendar' });
  const result = await calendar.refreshRaceCalendar('2027-01', store, { sources: [synthetic], fetcher: async () => new Response('', { status: 403 }) });
  expect(result.events.some((event) => event.name === 'Synthetic refreshed race')).toBe(false);
  expect(result.events.some((event) => /Rolex/.test(event.name))).toBe(true);
});

it('falls back per entry when cached JSON bytes cannot be decoded', async () => {
  const brokenStore = {
    get: vi.fn(async (key: string) => key.endsWith(':imsa') ? JSON.parse('{broken') : null),
    put: vi.fn(),
  } as unknown as KVNamespace;
  const result = await calendar.loadRaceCalendar('2027-01', brokenStore);
  expect(result.events.some((event) => /Rolex/.test(event.name))).toBe(true);
  expect(result.gaps.join(' ')).toContain('invalid cached calendar');
  expect(result.gaps.join(' ')).toContain('IMSA');
});

it.each(['failed', 'successful'])('repairs corrupt cached JSON after a %s source refresh', async (outcome) => {
  const bytes = new Map<string, string>([['races:calendar:v1:2027-01:imsa', '{broken']]);
  const jsonStore = {
    get: vi.fn(async (key: string) => bytes.has(key) ? JSON.parse(bytes.get(key)!) : null),
    put: vi.fn(async (key: string, value: string) => { bytes.set(key, value); }),
  } as unknown as KVNamespace;
  const result = await calendar.refreshRaceCalendar('2027-01', jsonStore, {
    sources: [synthetic], fetcher: outcome === 'successful' ? htmlFetch : async () => new Response('', { status: 403 }), now: new Date('2026-12-20T12:00:00Z'),
  });
  const record = JSON.parse(bytes.get('races:calendar:v1:2027-01:imsa')!);
  expect(record).toMatchObject({ status: outcome === 'successful' ? 'ok' : 'failed', verifiedAt: outcome === 'successful' ? '2026-12-20T12:00:00.000Z' : null });
  expect(result.events.some((event) => /Rolex/.test(event.name))).toBe(outcome === 'failed');
  expect(result.events.some((event) => event.name === 'Synthetic refreshed race')).toBe(outcome === 'successful');
  expect(result.gaps.join(' ')).toContain('invalid cached calendar');
  if (outcome === 'failed') expect(result.gaps.join(' ')).toContain('last-good retained');
  const next = await calendar.loadRaceCalendar('2027-01', jsonStore);
  expect(next.events).toEqual(result.events);
});

it.each(['read', 'refresh'])('does not disguise KV operational errors as corrupt JSON during %s', async (operation) => {
  const error = new Error('KV temporarily unavailable');
  const unavailable = { get: vi.fn(async () => { throw error; }), put: vi.fn() } as unknown as KVNamespace;
  await expect(operation === 'read' ? calendar.loadRaceCalendar('2027-01', unavailable) : calendar.refreshRaceCalendar('2027-01', unavailable, { sources: [synthetic], fetcher: htmlFetch })).rejects.toThrow(error);
  expect(unavailable.put).not.toHaveBeenCalled();
});

it('fails closed on malformed cached JSON records without losing the checked-in baseline', async () => {
  stored.clear();
  await calendar.refreshRaceCalendar('2027-01', store, { sources: [synthetic], fetcher: htmlFetch });
  const record = stored.get('races:calendar:v1:2027-01:imsa') as Record<string, unknown>;
  stored.set('races:calendar:v1:2027-01:imsa', { ...record, events: [{ name: 'Malformed record' }] });
  const result = await calendar.loadRaceCalendar('2027-01', store);
  expect(result.events.some((event) => /Rolex/.test(event.name))).toBe(true);
  expect(result.gaps.join(' ')).toContain('invalid cached calendar');
});

it('does not accept an invalid normalized event category as a successful refresh', async () => {
  stored.clear();
  const malformed = { ...synthetic, parse: () => synthetic.parse('', '', 2027).map((event) => ({ ...event, category: 'Made up' })) } as unknown as RaceSource;
  const result = await calendar.refreshRaceCalendar('2027-01', store, { sources: [malformed], fetcher: htmlFetch });
  expect(result.events.some((event) => /Rolex/.test(event.name))).toBe(true);
  expect(stored.get('races:calendar:v1:2027-01:imsa')).toMatchObject({ status: 'failed', verifiedAt: null });
  expect(result.dataAge).toContain('1 failed refreshes');
});

it('honors a caller deadline before issuing any official HTTP requests', async () => {
  stored.clear();
  const request = vi.fn(htmlFetch);
  const result = await calendar.refreshRaceCalendar('2027-01', store, { sources: [synthetic], fetcher: request, deadline: AbortSignal.abort(new Error('synthetic deadline')) });
  expect(request).not.toHaveBeenCalled();
  expect(result.events.some((event) => /Rolex/.test(event.name))).toBe(true);
  expect(result.gaps.join(' ')).toContain('synthetic deadline');
});

it.each(['2027-00', '2027-13', '2027-1', '2027-01-01', 'not-a-month'])('rejects invalid month %s before requests or storage', async (month) => {
  const request = vi.fn(htmlFetch);
  await expect(calendar.refreshRaceCalendar(month, store, { fetcher: request })).rejects.toThrow('Invalid target month');
  expect(request).not.toHaveBeenCalled();
});

it('filters cross-month weekends by overlap and never relabels the baseline for another year', async () => {
  const april = await calendar.loadRaceCalendar('2027-04');
  const may = await calendar.loadRaceCalendar('2027-05');
  expect(april.events.find((event) => event.name.includes('MIAMI'))).toMatchObject({ startDate: '2027-04-30', endDate: '2027-05-02' });
  expect(may.events.find((event) => event.name.includes('MIAMI'))).toMatchObject({ startDate: '2027-04-30', endDate: '2027-05-02' });
  const nextYear = await calendar.loadRaceCalendar('2028-01');
  expect(nextYear.events).toEqual([]);
  expect(nextYear.dataAge).toContain('12 never verified');
});

const path = new URL('./calendars/2027.json', import.meta.url);
describe('normalized calendar baseline', () => {
  it('contains genuine normalized source data, provenance and no synthetic NASCAR records', () => {
    const data = JSON.parse(readFileSync(path, 'utf8'));
    expect(data.schemaVersion).toBe(1);
    expect(data.year).toBe(2027);
    expect(data.sources).toHaveLength(12);
    expect(data.sources.map((source: { id: string; events: unknown[] }) => [source.id, source.events.length])).toEqual([
      ['gtwc-europe', 10], ['gtwc-america', 7], ['gtwc-asia', 6], ['gtwc-australia', 6], ['igtc', 5], ['imsa', 11], ['wec', 9], ['24hseries', 6], ['nurburgring24', 0], ['f1', 24], ['indycar', 18], ['nascar-cup', 0],
    ]);
    // Protect the complete normalized output of the genuine captures, not an invented calendar.
    expect(createHash('sha256').update(JSON.stringify(data.sources.flatMap((source: { events: unknown[] }) => source.events))).digest('hex')).toBe('db8677a7af63e98cfddca12d676841d2a7e468a82c9ac48bc96546a5eee56641');
    expect(data.sources.reduce((n: number, s: { events: unknown[] }) => n + s.events.length, 0)).toBe(102);
    expect(data.sources.find((s: { id: string }) => s.id === 'nascar-cup')).toMatchObject({ events: [], verifiedAt: null, status: 'unavailable' });
    for (const source of data.sources) {
      expect(source.sourceUrl).toMatch(/^https:\/\//);
      expect(source.provenance).toBeTruthy();
      for (const event of source.events) {
        expect(event.name).toBeTruthy();
        expect(event.series).toBeTruthy();
        expect(event.category).toMatch(/^(GT & Endurance|Major Series & Specials)$/);
        for (const date of [event.startDate, event.endDate]) {
          expect(date).toMatch(/^2027-\d{2}-\d{2}$/);
          expect(new Date(date).toISOString().slice(0, 10)).toBe(date);
        }
        expect(event.startDate <= event.endDate).toBe(true);
        expect(event.sourceUrl).toMatch(/^https:\/\//);
        expect(event.verification).toBe('official-calendar');
      }
    }
  });
  it('does not retain external HTML fixture files', () => {
    for (const directory of ['races-gt', 'races-major']) {
      expect(readdirSync(new URL(`./fixtures/${directory}/`, import.meta.url)).filter((name) => name.endsWith('.html'))).toEqual([]);
    }
  });
});
