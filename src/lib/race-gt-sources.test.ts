import { describe, expect, it } from 'vitest';
import { getGtSources } from './race-gt-sources.js';
import { refreshRaceCalendar } from './race-calendar.js';

// INLINE SYNTHETIC markup: parser contracts only, not captured-site compatibility.
const sroCard = (name = 'Synthetic circuit', year = 2027) => `<li class="calendar__list-item featured"><h3 class="calendar__race-header">${name}</h3><a href="/event/1/synthetic">Event</a>${[2, 'Apr', year, 4, 'Apr', year].map((value, index) => `<span class="calendar__date-${['number', 'month', 'year'][index % 3]}">${value}</span>`).join('')}</li>`;
const sro = `<h1>2027 Calendar</h1>${sroCard('Prologue')}${sroCard()}`;
const imsaCard = (name = 'Synthetic race', watch = true) => `<article><h3>${name}</h3><span aria-label="January 27, 2027 through January 31, 2027"></span><a href="/events/synthetic?tab=schedule&amp;series=weathertech">Schedule</a>${watch ? '<a href="/events/synthetic?tab=watch">Watch</a>' : ''}</article>`;
const imsa = `<h2>Schedule 2027</h2><ul data-series-index="0">${imsaCard('Roar Before')}${imsaCard()}</ul><ul data-series-index="1">${imsaCard('Support series')}</ul>`;
const h24 = `<a href="/races/synthetic" class="raceItem" data-year="2027"><span class="mediumTitle">Synthetic 24H</span><span class="smallTitle">Synthetic venue</span>${[8, 'Jan', 2027, 10, 'Jan', 2027].map((v) => `<span class="day smallTitle">${v}</span>`).join('')}</a>`;
const wec = `<h1>FIA WEC reveals nine-round 2027 calendar</h1><table><tr><td>Prologue</td><td>Test</td><td>1-2 March</td></tr>${Array.from({ length: 9 }, (_, i) => `<tr><td>Round ${i + 1}</td><td>Synthetic WEC ${i}</td><td>9-13 June</td></tr>`).join('')}</table>`;
const fixtures: Record<string, string> = { 'gtwc-europe': sro, 'gtwc-america': sro, 'gtwc-asia': sro, 'gtwc-australia': sro, igtc: sro, imsa, wec, '24hseries': h24 };
const source = (id: string, year = 2027) => getGtSources(year).find((entry) => entry.id === id)!;

describe('GT parser units, explicitly synthetic markup', () => {
  it.each(Object.keys(fixtures))('parses only race records and rejects stale/empty %s layouts', (id) => {
    const entry = source(id);
    const events = entry.parse(fixtures[id], entry.url, 2027);
    expect(events).toHaveLength(id === 'wec' ? 9 : 1);
    expect(events.every((event) => !/prologue|roar|support/i.test(event.name))).toBe(true);
    expect(() => entry.parse(fixtures[id], entry.url, 2028)).toThrow();
    expect(() => entry.parse('<h1>Unavailable</h1>', entry.url, 2027)).toThrow();
  });
  it('rejects mixed header/card years and ambiguous dates', () => {
    const entry = source('igtc');
    expect(() => entry.parse(`<h1>2027 Calendar</h1>${sroCard('Synthetic', 2026)}`, entry.url, 2027)).toThrow(/Ambiguous/);
    expect(() => entry.parse(sro.replaceAll('<span class="calendar__date-number">4</span>', ''), entry.url, 2027)).toThrow(/Ambiguous/);
  });
  it('retains date-verified IMSA races when Watch links are absent', () => {
    const entry = source('imsa');
    const events = entry.parse(`<h2>Schedule 2027</h2><ul data-series-index="0">${imsaCard('Synthetic', false)}</ul>`, entry.url, 2027);
    expect(events[0]).toMatchObject({ startDate: '2027-01-27', endDate: '2027-01-31' });
    expect(events[0].watchUrl).toBeUndefined();
    expect(source('imsa').parse(imsa, entry.url, 2027)[0].watchUrl).toBe('https://www.imsa.com/events/synthetic?tab=watch');
  });
  it('does not reuse Europe-only watch hubs for other regions', () => {
    for (const id of ['gtwc-america', 'gtwc-asia', 'gtwc-australia']) expect(source(id).parse(sro, source(id).url, 2027)[0].watchUrl).toBeUndefined();
    expect(source('gtwc-europe').parse(sro, source('gtwc-europe').url, 2027)[0].watchUrl).toContain('watch-live');
  });
  it('selects explicitly dated 24H cards by year and resolves source links', () => {
    const entry = source('24hseries');
    expect(entry.url).toBe('https://24hseries.com/');
    const events = entry.parse(h24.replaceAll('2027', '2026') + h24, 'https://www.24hseries.com/', 2027);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ startDate: '2027-01-08', endDate: '2027-01-10', sourceUrl: 'https://www.24hseries.com/races/synthetic' });
  });
  it.each(['', 'data-year="unknown"'])('does not silently drop a 24H race card with malformed season metadata (%s)', (attribute) => {
    const entry = source('24hseries');
    expect(() => entry.parse(h24 + h24.replace('data-year="2027"', attribute), entry.url, 2027)).toThrow(/year/i);
  });
  it.each(Object.keys(fixtures))('retains last-good %s data when one genuine GT record has invalid dates', async (id) => {
    const entry = source(id);
    const initial = entry.parse(fixtures[id], entry.url, 2027);
    const month = initial[0].startDate.slice(0, 7);
    const records = new Map<string, string>();
    const store = {
      get: async (key: string) => JSON.parse(records.get(key) ?? 'null'),
      put: async (key: string, value: string) => { records.set(key, value); },
    } as unknown as KVNamespace;
    let html = fixtures[id];
    const fetcher = async () => new Response(html, { headers: { 'content-type': 'text/html' } });
    await refreshRaceCalendar(month, store, { sources: [entry], fetcher, now: new Date('2026-12-16T12:00:00Z') });
    const key = `races:calendar:v1:${month}:${id}`;
    const before = JSON.parse(records.get(key)!);
    // Append a malformed card to valid ones (WEC instead corrupts one of its nine rows).
    html = id === 'wec' ? html.replace('9-13 June', '9-32 June') : html + (id === 'imsa' ? imsaCard().replace('January 31', 'January 32') : id === '24hseries' ? h24.replace('>10<', '>32<') : sroCard().replace('>4<', '>32<'));
    // IMSA's authoritative list ends at the support-series list, so place the bad card inside it.
    if (id === 'imsa') html = fixtures[id].replace('</ul>', imsaCard().replace('January 31', 'January 32') + '</ul>');
    const result = await refreshRaceCalendar(month, store, { sources: [entry], fetcher, now: new Date('2026-12-20T12:00:00Z') });
    expect(JSON.parse(records.get(key)!)).toMatchObject({ status: 'failed', events: before.events, verifiedAt: before.verifiedAt });
    expect(result.gaps.join(' ')).toContain('last-good retained');
  });
  it('rejects incomplete WEC articles and does not relabel a pinned season', () => {
    const entry = source('wec');
    expect(() => entry.parse(wec.replace('Round 9', 'Not a round'), entry.url, 2027)).toThrow(/Incomplete/);
    expect(source('wec', 2028).url).not.toContain('13598');
  });
  it('keeps standalone Nürburgring visibly unverified', () => {
    const entry = source('nurburgring24');
    expect(() => entry.parse('', entry.url, 2027)).toThrow(/not verified/);
  });
});
