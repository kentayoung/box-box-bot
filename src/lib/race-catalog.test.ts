import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleRaceCatalog, loadRaceCatalog } from './race-catalog.js';
import type { DiscordInteraction } from '../types.js';
import { racesCommand } from '../commands/races.js';

function setup(keys: { TAVILY_API_KEY?: string; GEMINI_API_KEY?: string } = { TAVILY_API_KEY: 'configured', GEMINI_API_KEY: 'configured' }) {
  const stored = new Map<string, unknown>();
  const env = { CONFIG: {
    get: vi.fn(async (key: string) => structuredClone(stored.get(key) ?? null)),
    put: vi.fn(async (key: string, value: string) => { stored.set(key, JSON.parse(value)); }),
  }, ...keys } as unknown as { CONFIG: KVNamespace; TAVILY_API_KEY?: string; GEMINI_API_KEY?: string };
  const reply = vi.fn(async (message: string) => { void message; });
  const call = (name: string, values: Record<string, string> = {}, guild_id = 'guild') => handleRaceCatalog({ type: 2, application_id: 'app', token: 'unused', guild_id, data: { name: 'races', options: [{ name, options: Object.entries(values).map(([name, value]) => ({ name, value })) }] } } as DiscordInteraction, env, reply);
  return { env, stored, reply, call };
}
const race = { name: 'Spa', series: 'GT World Challenge', start: '2028-02-29', url: 'https://example.org/race' };
afterEach(() => vi.unstubAllGlobals());
describe('guild race catalog', () => {
  it.each(['add', 'source-add'])('blocks %s without both provider keys and gives secure setup instructions', async (command) => {
    const { call, env, reply } = setup({});
    await call(command, { name: 'F1', url: 'https://example.org/calendar' });
    expect(env.CONFIG.put).not.toHaveBeenCalled();
    expect(reply.mock.calls.at(-1)![0]).toContain('npx wrangler secret put TAVILY_API_KEY');
    expect(reply.mock.calls.at(-1)![0]).toContain('npx wrangler secret put GEMINI_API_KEY');
    expect(reply.mock.calls.at(-1)![0]).toContain('https://docs.tavily.com');
  });
  it('caps events at 100 and sources at 10 while allowing updates at capacity', async () => {
    const { call, env, reply } = setup();
    for (let i = 0; i < 101; i++) await call('event-add', { ...race, url: `https://example.org/race/${i}` });
    expect((await loadRaceCatalog(env, 'guild')).events).toHaveLength(100);
    expect(reply.mock.calls.at(-1)![0]).toContain('100');
    await call('event-add', { ...race, name: 'Updated', url: 'https://example.org/race/0' });
    expect((await loadRaceCatalog(env, 'guild')).events[0].name).toBe('Updated');
    for (let i = 0; i < 11; i++) await call('source-add', { name: 'Calendar', url: `https://example.org/${i}` });
    expect((await loadRaceCatalog(env, 'guild')).sources).toHaveLength(10);
    expect(reply.mock.calls.at(-1)![0]).toContain('10');
    await call('source-add', { name: 'Updated', url: 'https://example.org/0' });
    expect((await loadRaceCatalog(env, 'guild')).sources[0].name).toBe('Updated');
    await call('sources');
    const text = reply.mock.calls.at(-1)![0];
    expect(text.length).toBeLessThanOrEqual(2000);
    expect((text.match(/admin-provided/g) ?? []).length + Number(text.match(/Omitted: (\d+)/)?.[1])).toBe(10);
  });
  it('registers flat bounded command options without changing existing commands or permissions', () => {
    const names = racesCommand.options.map((sub) => sub.name);
    expect(names).toEqual(['channel', 'preview', 'refresh', 'post', 'status', 'stop', 'add', 'event-add', 'remove', 'list', 'source-add', 'source-remove', 'sources', 'hide', 'show', 'series-list']);
    expect(names.length).toBeLessThanOrEqual(25);
    expect(racesCommand.default_member_permissions).toBe('32');
    expect(racesCommand.dm_permission).toBe(false);
    const add = racesCommand.options.find((sub) => sub.name === 'add')!;
    expect(add.options?.filter((option) => 'required' in option && option.required).map((option) => option.name)).toEqual(['name', 'url']);
    expect(add.options?.map((option) => option.name)).toEqual(['name', 'url']);
    const eventAdd = racesCommand.options.find((sub) => sub.name === 'event-add')!;
    expect(eventAdd.options?.filter((option) => 'required' in option && option.required).map((option) => option.name)).toEqual(['name', 'series', 'start', 'url']);
    expect(eventAdd.options?.map((option) => option.name)).toEqual(['name', 'series', 'start', 'url', 'end', 'category', 'watch-url']);
    const hide = racesCommand.options.find((sub) => sub.name === 'hide')!;
    expect(hide.options?.map((option) => option.name)).toEqual(['series']);
    const show = racesCommand.options.find((sub) => sub.name === 'show')!;
    expect(show.options?.map((option) => option.name)).toEqual(['series']);
  });
  it('lists escaped titles and stable removal IDs; removes only exact IDs with no historical edits', async () => {
    const { call, env, reply, stored } = setup();
    await call('event-add', { ...race, name: '**@everyone** <@123> [click](https://evil.org)' });
    await call('source-add', { name: '@here *Calendar*', url: 'https://example.org/calendar' });
    stored.set('monthly:post:guild:2028-02', { messageId: 'untouched' });
    const catalog = await loadRaceCatalog(env, 'guild');
    await call('list');
    const text = reply.mock.calls.at(-1)![0];
    expect(text).toContain(catalog.events[0].id);
    expect(text).toContain('user-confirmed');
    expect(text).not.toContain('@everyone'); expect(text).not.toContain('<@123>'); expect(text).not.toContain('**@');
    await call('sources');
    expect(reply.mock.calls.at(-1)![0]).toContain(catalog.sources[0].id);
    expect(reply.mock.calls.at(-1)![0]).not.toContain('@here');
    await call('remove', { id: 'not-an-id' });
    expect(reply.mock.calls.at(-1)![0]).toContain('not found');
    expect((await loadRaceCatalog(env, 'guild')).events).toHaveLength(1);
    await call('remove', { id: catalog.events[0].id });
    await call('source-remove', { id: catalog.sources[0].id });
    expect(await loadRaceCatalog(env, 'guild')).toEqual({ events: [], sources: [], hiddenSeries: [] });
    expect(stored.get('monthly:post:guild:2028-02')).toEqual({ messageId: 'untouched' });
    expect(reply.mock.calls.at(-1)![0]).toContain('/races post');
  });
  it('reports empty catalogs, ignores unrelated commands and rejects DMs without storage', async () => {
    const { call, reply, env } = setup();
    expect(await call('post')).toBe(false);
    expect(reply).not.toHaveBeenCalled();
    await call('list'); expect(reply.mock.calls.at(-1)![0]).toMatch(/0 events/);
    await call('sources'); expect(reply.mock.calls.at(-1)![0]).toMatch(/0 sources/);
    await call('event-add', race, ''); expect(reply.mock.calls.at(-1)![0]).toContain('server');
    expect(env.CONFIG.put).not.toHaveBeenCalled();
  });
  it('bounds lists to 2000 characters and reports exactly how many items are omitted', async () => {
    const { call, env, reply } = setup();
    for (let i = 0; i < 30; i++) await call('event-add', { ...race, name: `Race ${i} ${'*'.repeat(90)}`, url: `https://example.org/${i}` });
    await call('list');
    const text = reply.mock.calls.at(-1)![0];
    expect(text.length).toBeLessThanOrEqual(2000);
    const shown = (text.match(/user-confirmed/g) ?? []).length;
    const omitted = Number(text.match(/Omitted: (\d+)/)?.[1]);
    expect(omitted).toBeGreaterThan(0);
    expect(shown + omitted).toBe((await loadRaceCatalog(env, 'guild')).events.length);
  });
  it('registers admin-provided calendars as unverified research candidates without fetching', async () => {
    const { call, env, reply } = setup();
    const network = vi.fn(); vi.stubGlobal('fetch', network);
    expect(await call('source-add', { name: 'Calendar', url: 'https://example.org/calendar' })).toBe(true);
    const source = (await loadRaceCatalog(env, 'guild')).sources[0];
    expect(source).toEqual({ id: expect.any(String), name: 'Calendar', url: 'https://example.org/calendar' });
    await call('source-add', { name: 'Renamed', url: 'https://EXAMPLE.org/calendar#dates' });
    expect((await loadRaceCatalog(env, 'guild')).sources).toEqual([{ ...source, name: 'Renamed' }]);
    expect(reply.mock.calls[0][0]).toContain('admin-provided');
    expect(reply.mock.calls[0][0]).toContain('verify');
    expect(network).not.toHaveBeenCalled();
  });
  it('treats main add as an alias of source-add for the followed-series calendar', async () => {
    const { call, env } = setup();
    await call('add', { name: 'Formula 1', url: 'https://example.org/f1-calendar' });
    expect((await loadRaceCatalog(env, 'guild')).sources).toEqual([{ id: expect.any(String), name: 'Formula 1', url: 'https://example.org/f1-calendar' }]);
  });
  it('keeps event-add usable without API keys and notes missing search keys', async () => {
    const { call, env, reply } = setup({});
    expect(await call('event-add', race)).toBe(true);
    expect((await loadRaceCatalog(env, 'guild')).events).toHaveLength(1);
    expect(reply.mock.calls[0][0]).toMatch(/no auto(matic)?.?discovery/i);
    expect(reply.mock.calls[0][0]).toContain('npx wrangler secret put TAVILY_API_KEY');
  });
  it('does not mention missing-key setup on event-add once both keys are configured', async () => {
    const { call, reply } = setup();
    await call('event-add', race);
    expect(reply.mock.calls[0][0]).not.toContain('wrangler secret put');
  });
  it.each([
    'http://example.org', 'https:example.org', 'https:///example.org', ' https://example.org', 'https://example.org ',
    'https://user:secret@example.org', 'https://example.org:443', 'https://example.org:8443',
    'https://127.0.0.1', 'https://2130706433', 'https://0x7f000001', 'https://0177.0.0.1', 'https://10.0.0.1',
    'https://[::1]', 'https://[::ffff:127.0.0.1]', 'https://localhost', 'https://localHOST.', 'https://foo.localhost',
    'https://foo.local', 'https://foo.internal', 'https://intranet', 'https://%6cocalhost', 'https://%31%32%37.0.0.1',
    'https://example.org\\@localhost', 'https://example.org/%zz', 'https://example.org/' + 'x'.repeat(501),
  ])('rejects unsafe or malformed source URLs without echoing secrets: %s', async (url) => {
    const { call, env, reply } = setup();
    await call('source-add', { name: 'Calendar', url });
    expect((await loadRaceCatalog(env, 'guild')).sources).toHaveLength(0);
    expect(reply.mock.calls[0][0]).toContain('Invalid');
    expect(reply.mock.calls[0][0]).not.toContain(url);
  });
  it('updates the same canonical URL and start with stable IDs, supports major category and watch links', async () => {
    const { env, call } = setup();
    await call('event-add', race);
    const first = (await loadRaceCatalog(env, 'guild')).events[0];
    await call('event-add', { ...race, url: 'https://EXAMPLE.org:443/race#details', name: 'New name', end: '2028-03-02', category: 'major', 'watch-url': 'https://example.org/watch' });
    const events = (await loadRaceCatalog(env, 'guild')).events;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: (first as typeof first & { id: string }).id, name: 'New name', category: 'Major Series & Specials', endDate: '2028-03-02', watchUrl: 'https://example.org/watch' });
  });
  it.each([
    { start: '2027-02-29' }, { start: '2028-02-30' }, { start: '2028-13-01' }, { start: '2028-04-31' },
    { start: '2028-2-01' }, { start: '0000-01-01' }, { end: '2028-02-28' },
    { name: '' }, { name: 'x'.repeat(101) }, { series: 'x'.repeat(101) }, { category: 'other' },
    { url: 'not a url' }, { 'watch-url': 'javascript:alert(1)' },
  ])('rejects invalid dates, range, fields or links: %j', async (override) => {
    const { call, env, reply } = setup();
    await call('event-add', { ...race, ...override });
    expect((await loadRaceCatalog(env, 'guild')).events).toHaveLength(0);
    expect(reply.mock.calls[0][0]).toMatch(/invalid/i);
  });
  it('adds explicitly user-confirmed events in independent per-server storage without network calls', async () => {
    const { env, stored, call, reply } = setup();
    stored.set('monthly:guild:guild', { channelId: 'keep' });
    stored.set('weekly:guild:guild', { keep: true });
    const network = vi.fn(); vi.stubGlobal('fetch', network);
    expect(await call('event-add', race)).toBe(true);
    const catalog = await loadRaceCatalog(env, 'guild');
    expect(catalog.events).toEqual([expect.objectContaining({ name: 'Spa', series: race.series, startDate: race.start, endDate: race.start, sourceUrl: race.url, category: 'GT & Endurance', verification: 'user-confirmed', id: expect.any(String) })]);
    expect(await loadRaceCatalog(env, 'other')).toEqual({ events: [], sources: [], hiddenSeries: [] });
    expect([...stored.keys()]).toEqual(['monthly:guild:guild', 'weekly:guild:guild', 'monthly:catalog:guild']);
    expect(stored.get('monthly:guild:guild')).toEqual({ channelId: 'keep' });
    expect(network).not.toHaveBeenCalled();
    expect(reply.mock.calls[0][0]).toMatch(/user.confirmed/i);
    expect(reply.mock.calls[0][0]).toContain('/races post');
  });
  it('hides and shows series by normalized key without requiring API keys, idempotently', async () => {
    const { call, env, reply } = setup({});
    await call('hide', { series: 'Formula1' });
    expect((await loadRaceCatalog(env, 'guild')).hiddenSeries).toEqual(['F1']);
    expect(reply.mock.calls.at(-1)![0]).not.toContain('wrangler secret put');
    expect(reply.mock.calls.at(-1)![0]).toContain('/races post');
    await call('hide', { series: 'F1' });
    expect((await loadRaceCatalog(env, 'guild')).hiddenSeries).toEqual(['F1']);
    await call('show', { series: 'formula 1' });
    expect((await loadRaceCatalog(env, 'guild')).hiddenSeries).toEqual([]);
    await call('show', { series: 'F1' });
    expect((await loadRaceCatalog(env, 'guild')).hiddenSeries).toEqual([]);
  });
  it('caps hiddenSeries at 100 saved records', async () => {
    const { call, env, reply } = setup({});
    for (let i = 0; i < 101; i++) await call('hide', { series: `Custom Series ${i}` });
    expect((await loadRaceCatalog(env, 'guild')).hiddenSeries).toHaveLength(100);
    expect(reply.mock.calls.at(-1)![0]).toContain('100');
  });
  it('lists known and saved series with hidden state within size bounds', async () => {
    const { call, env, reply } = setup({});
    await call('event-add', { ...race, series: 'IMSA' });
    await call('hide', { series: 'WeatherTech' });
    await call('series-list');
    const text = reply.mock.calls.at(-1)![0];
    expect(text).toContain('IMSA');
    expect(text).toMatch(/IMSA.*hidden/is);
    expect(text.length).toBeLessThanOrEqual(2000);
    void env;
  });
  it('isolates hidden series preferences per guild without touching weekly/settings/history', async () => {
    const { call, env, stored } = setup({});
    stored.set('weekly:guild:guild', { keep: true });
    await call('hide', { series: 'WEC' });
    expect((await loadRaceCatalog(env, 'other')).hiddenSeries).toEqual([]);
    expect(stored.get('weekly:guild:guild')).toEqual({ keep: true });
  });
  it('stays backward compatible when hiddenSeries is absent from stored catalogs', async () => {
    const { env, stored, call } = setup({});
    stored.set('monthly:catalog:guild', { events: [], sources: [] });
    const catalog = await loadRaceCatalog(env, 'guild');
    expect(catalog.hiddenSeries).toEqual([]);
    await call('hide', { series: 'WEC' });
    expect((await loadRaceCatalog(env, 'guild')).hiddenSeries).toEqual(['WEC']);
  });
});
describe('normalizeSeriesKey', () => {
  it('maps canonical aliases to the exact canonical key regardless of casing or spacing', async () => {
    const { normalizeSeriesKey } = await import('./race-catalog.js');
    expect(normalizeSeriesKey('F1')).toBe('F1');
    expect(normalizeSeriesKey('Formula1')).toBe('F1');
    expect(normalizeSeriesKey('formula 1')).toBe('F1');
    expect(normalizeSeriesKey('IMSA')).toBe('IMSA');
    expect(normalizeSeriesKey('WeatherTech')).toBe('IMSA');
    expect(normalizeSeriesKey('WEC')).toBe('WEC');
    expect(normalizeSeriesKey('GTWCregional')).toBe('GTWCregional');
    expect(normalizeSeriesKey('gtwc regional')).toBe('GTWCregional');
    expect(normalizeSeriesKey('IGTC')).toBe('IGTC');
    expect(normalizeSeriesKey('NASCARCup')).toBe('NASCARCup');
    expect(normalizeSeriesKey('nascar cup')).toBe('NASCARCup');
    expect(normalizeSeriesKey('IndyCar')).toBe('IndyCar');
    expect(normalizeSeriesKey('24HSeries')).toBe('24HSeries');
    expect(normalizeSeriesKey('24h series')).toBe('24HSeries');
    expect(normalizeSeriesKey('Nurb24')).toBe('Nurb24');
    expect(normalizeSeriesKey('nurburgring 24')).toBe('Nurb24');
  });
  it('does not fuzzy-match unrelated or partial variants to a canonical key', async () => {
    const { normalizeSeriesKey } = await import('./race-catalog.js');
    expect(normalizeSeriesKey('F1 Academy')).toBe('F1 Academy');
    expect(normalizeSeriesKey('GTWC')).toBe('GTWC');
    expect(normalizeSeriesKey('My Custom Series')).toBe('My Custom Series');
  });
});
describe('filterVisibleRaceEvents', () => {
  it('removes events whose only affiliation is hidden', async () => {
    const { filterVisibleRaceEvents } = await import('./race-catalog.js');
    const events = [{ name: 'Daytona', series: 'IMSA', category: 'GT & Endurance', startDate: '2028-01-01', endDate: '2028-01-01', sourceUrl: 'https://example.org' }];
    expect(filterVisibleRaceEvents(events, ['IMSA'])).toEqual([]);
  });
  it('retains merged affiliations with remaining visible series when only some are hidden', async () => {
    const { filterVisibleRaceEvents } = await import('./race-catalog.js');
    const events = [{ name: 'Petit Le Mans', series: 'IMSA / WEC', category: 'GT & Endurance', startDate: '2028-01-01', endDate: '2028-01-01', sourceUrl: 'https://example.org' }];
    const visible = filterVisibleRaceEvents(events, ['IMSA']);
    expect(visible).toHaveLength(1);
    expect(visible[0].series).toBe('WEC');
  });
  it('removes merged-affiliation events only once every affiliation is hidden', async () => {
    const { filterVisibleRaceEvents } = await import('./race-catalog.js');
    const events = [{ name: 'Petit Le Mans', series: 'IMSA / WEC', category: 'GT & Endurance', startDate: '2028-01-01', endDate: '2028-01-01', sourceUrl: 'https://example.org' }];
    expect(filterVisibleRaceEvents(events, ['IMSA', 'WEC'])).toEqual([]);
  });
  it('keeps events untouched when no affiliation is hidden', async () => {
    const { filterVisibleRaceEvents } = await import('./race-catalog.js');
    const events = [{ name: 'Daytona', series: 'IMSA', category: 'GT & Endurance', startDate: '2028-01-01', endDate: '2028-01-01', sourceUrl: 'https://example.org' }];
    expect(filterVisibleRaceEvents(events, ['WEC'])).toEqual(events);
  });
});
