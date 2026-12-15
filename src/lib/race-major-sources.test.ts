import { describe, expect, it } from 'vitest';
import { getMajorSources } from './race-major-sources.js';

// Entirely INLINE SYNTHETIC markup. These units no longer test captured-site HTML.
const f1 = '<h1>2027 FIA Formula One World Championship</h1><a href="/en/racing/2027/synthetic">Round 1 Synthetic FORMULA 1 SYNTHETIC GRAND PRIX 2027 12 - 14 Mar</a>';
const indycar = '<p>FOX SPORTS 2027 NTT INDYCAR SERIES RACE COVERAGE SCHEDULE</p><table><tr><td>Sunday, March 7</td><td>Synthetic circuit</td><td>FOX</td><td>Noon</td></tr></table>';
const cupRow = (name: string, day = 'Sun., Feb. 21') => `<tr><td>${day}</td><td>${name}</td><td>Prime Video</td></tr>`;
const nascar = `<h1>2027 NASCAR schedule: synthetic</h1><h2>NASCAR Cup Series</h2><table>${cupRow('Synthetic Cup (Synthetic track)')}${cupRow('Duel qualifying')}${cupRow('Synthetic Clash', '*Sat., Feb. 13')}</table><h2>Support Series</h2><table>${cupRow('Support race')}</table>`;
const fixtures: Record<string, string> = { f1, indycar, 'nascar-cup': nascar };
const source = (id: string, year = 2027) => getMajorSources(year).find((entry) => entry.id === id)!;

describe('major parser units, explicitly synthetic markup', () => {
  it.each(Object.keys(fixtures))('rejects stale, blocked and unrelated %s pages', (id) => {
    const entry = source(id);
    expect(entry.parse(fixtures[id], entry.url, 2028)).toEqual([]);
    expect(entry.parse(fixtures[id], entry.url, 2026)).toEqual([]);
    expect(entry.parse('<h1>Access denied</h1><p>Cloudflare challenge</p>', entry.url, 2027)).toEqual([]);
  });
  it.each([
    ['f1', '12 - 14 Mar', '12 - 14 Marzipan'],
    ['indycar', 'Sunday, March 7', 'Sunday, Marzipan 7'],
    ['nascar-cup', 'Feb. 21', 'Februaryish. 21'],
  ])('rejects invented month names for %s', (id, before, after) => {
    const entry = source(id);
    const original = entry.parse(fixtures[id], entry.url, 2027);
    expect(original.length).toBeGreaterThan(0);
    expect(() => entry.parse(fixtures[id].replaceAll(before, after), entry.url, 2027)).toThrow(/dates/i);
  });
  it.each([
    ['12 - 14 Mar', '30 - 31 Feb'],
    ['12 - 14 Mar', '14 - 12 Mar'],
  ])('fails closed on impossible/reversed F1 dates: %s', (before, after) => {
    const entry = source('f1');
    expect(() => entry.parse(f1.replace(before, after), entry.url, 2027)).toThrow(/dates/i);
  });
  it.each([
    ['GRAND PRIX 2027', 'GRAND PRIX 2026'],
    ['SYNTHETIC GRAND PRIX', 'PRE-SEASON TESTING'],
  ])('rejects impossible/reversed dates, conflicting card years and testing: %s', (before, after) => {
    const entry = source('f1');
    expect(entry.parse(f1.replace(before, after), entry.url, 2027)).toEqual([]);
  });
  it.each([
    ['indycar', 'Sunday, March 7', 'Sunday, March 32'],
    ['indycar', 'Sunday, March 7', 'Date TBD'],
    ['indycar', '<td>Noon</td>', ''],
    ['nascar-cup', 'Sun., Feb. 21', 'Sun., Feb. 30'],
    ['nascar-cup', 'Sun., Feb. 21', 'Date TBD'],
    ['nascar-cup', 'Synthetic Cup (Synthetic track)', ''],
  ])('fails closed on malformed genuine %s race rows (%s)', (id, before, after) => {
    const entry = source(id);
    expect(() => entry.parse(fixtures[id].replace(before, after), entry.url, 2027)).toThrow(/race row|dates/i);
  });
  it.each(['indycar', 'nascar-cup'])('ignores %s headers and excluded non-race sessions before validating dates', (id) => {
    const entry = source(id);
    const html = fixtures[id].replace('<table>', '<table><tr><th>Date</th><th>Race</th><th>TV</th><th>Time</th></tr><tr><td>TBD</td><td>Practice testing</td></tr>');
    expect(entry.parse(html, entry.url, 2027)).toHaveLength(id === 'indycar' ? 1 : 2);
  });
  it('reads literal F1 detail links and cross-month dates', () => {
    const entry = source('f1');
    expect(entry.parse(f1.replace('12 - 14 Mar', '30 Apr - 02 May'), entry.url, 2027)[0]).toMatchObject({ startDate: '2027-04-30', endDate: '2027-05-02', sourceUrl: 'https://www.formula1.com/en/racing/2027/synthetic' });
  });
  it('reads only the authoritative IndyCar table and emits dates, not inferred start times', () => {
    const entry = source('indycar');
    expect(entry.parse('<table><tr><td>Sunday, March 7</td><td>Navigation</td></tr></table>' + indycar, entry.url, 2027)).toMatchObject([{ startDate: '2027-03-07', endDate: '2027-03-07', venue: 'Synthetic circuit', sourceUrl: entry.url }]);
  });
  it('isolates NASCAR Cup races, excludes qualifying and preserves exhibition/playoff markers', () => {
    const entry = source('nascar-cup');
    const events = entry.parse(nascar, entry.url, 2027);
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.startDate)).toEqual(['2027-02-21', '2027-02-13']);
    expect(events[0]).toMatchObject({ venue: 'Synthetic track', sourceUrl: entry.url, watchUrl: 'https://nascar.com/tv-schedule' });
    expect(events[0].watchLabel).toMatch(/Prime Video.*region.*subscription.*unknown/i);
  });
});
