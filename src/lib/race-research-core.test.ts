import { describe, expect, it, vi } from 'vitest';
import { researchSources } from './race-research-core.js';
import type { RaceEvent, RaceSource } from './race-types.js';

const event: RaceEvent = {
  name: 'Example race', series: 'IMSA', category: 'GT & Endurance',
  startDate: '2027-01-30', endDate: '2027-01-31', sourceUrl: 'https://www.imsa.com/2027/schedule',
};
const source = (events = [event]): RaceSource => ({ id: 'imsa', label: 'IMSA', url: event.sourceUrl, parse: () => events });
const fetcher = () => vi.fn<typeof fetch>().mockImplementation(async () => new Response('<html>Schedule 2027</html>', { headers: { 'content-type': 'text/html' } }));

describe('official monthly research', () => {
  it('filters by overlapping month, validates dates, and reports invalid evidence as a gap', async () => {
    const events = [event,
      { ...event, name: 'Boundary event', startDate: '2026-12-31', endDate: '2027-01-01' },
      { ...event, name: 'Not in month', startDate: '2027-02-01', endDate: '2027-02-02' },
      { ...event, name: 'Invalid calendar date', startDate: '2027-02-30', endDate: '2027-03-01' },
      { ...event, name: 'Bad source', sourceUrl: 'https://evil.example/race' },
    ];
    const result = await researchSources('2027-01', [source(events)], { fetcher: fetcher() });
    expect(result.events.map((entry) => entry.name)).toEqual(['Example race', 'Boundary event']);
    expect(result.gaps.join(' ')).toContain('IMSA');
    expect(result.month).toBe('2027-01');
  });

  it('continues verified coverage when another source is blocked or unparseable', async () => {
    const request = fetcher().mockResolvedValueOnce(new Response(null, { status: 403 }));
    const result = await researchSources('2027-01', [{ ...source(), id: 'blocked', label: 'Blocked calendar' }, source()], { fetcher: request });
    expect(result.events).toHaveLength(1);
    expect(result.gaps.join(' ')).toContain('Blocked calendar');
    const empty = await researchSources('2027-01', [source([])], { fetcher: fetcher() });
    expect(empty.gaps.join(' ')).toContain('IMSA');
  });

  it('rejects untrusted fetches and redirect-to-home rather than claiming a verified calendar', async () => {
    const request = fetcher();
    const bad = await researchSources('2027-01', [{ ...source(), url: 'https://127.0.0.1/private' }], { fetcher: request });
    expect(request).not.toHaveBeenCalled();
    expect(bad.events).toEqual([]);
    const redirect = fetcher().mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://www.imsa.com/' } }));
    const result = await researchSources('2027-01', [source()], { fetcher: redirect });
    expect(result.events).toEqual([]);
    expect(result.gaps.join(' ')).toContain('IMSA');
  });

  it('deduplicates a special event across championships and preserves both affiliations', async () => {
    const spa = { ...event, name: '24 Hours of Spa', startDate: '2027-06-24', endDate: '2027-06-27', series: 'GT World Challenge Europe' };
    const same = { ...spa, name: 'CrowdStrike 24 Hours of Spa', series: 'Intercontinental GT Challenge' };
    const result = await researchSources('2027-06', [source([spa]), source([same])], { fetcher: fetcher() });
    expect(result.events).toHaveLength(1);
    expect(result.events[0].series).toContain('GT World Challenge Europe');
    expect(result.events[0].series).toContain('Intercontinental GT Challenge');
  });

  it('keeps a special event, flagged provisional, when official sources disagree on its exact dates', async () => {
    const spa = { ...event, name: '24 Hours of Spa', startDate: '2027-06-24', endDate: '2027-06-27', series: 'GT World Challenge Europe' };
    const same = { ...spa, name: 'CrowdStrike 24 Hours of Spa', startDate: '2027-06-23', endDate: '2027-06-27', series: 'Intercontinental GT Challenge' };
    const result = await researchSources('2027-06', [source([spa]), source([same])], { fetcher: fetcher() });
    expect(result.events).toHaveLength(1);
    expect(result.events[0].provisional).toBe(true);
    expect(result.events[0].series).toContain('GT World Challenge Europe');
    expect(result.events[0].series).toContain('Intercontinental GT Challenge');
    expect(result.gaps.join(' ')).toMatch(/24 Hours of Spa.*(disagree|conflicting|differ)/i);
  });

  it('keeps a verified race but omits an unavailable watch page', async () => {
    const watched = { ...event, watchUrl: 'https://www.imsa.com/tv/', watchLabel: 'Official broadcast guide' };
    const request = fetcher().mockImplementation(async (url) => String(url).includes('/tv/')
      ? new Response(null, { status: 404 })
      : new Response('<html>Schedule 2027</html>', { headers: { 'content-type': 'text/html' } }));
    const result = await researchSources('2027-01', [source([watched])], { fetcher: request });
    expect(result.events).toHaveLength(1);
    expect(result.events[0].watchUrl).toBeUndefined();
    expect(result.gaps.join(' ')).toContain('watch');
  });

  it('does not discard a date-verified race when its watch URL is untrusted', async () => {
    const result = await researchSources('2027-01', [source([{ ...event, watchUrl: 'https://evil.example/watch' }])], { fetcher: fetcher() });
    expect(result.events).toHaveLength(1);
    expect(result.events[0].watchUrl).toBeUndefined();
    expect(result.gaps.join(' ')).toContain('watch');
  });

  it('rejects invalid target months before fetching', async () => {
    const request = fetcher();
    await expect(researchSources('2027-13', [source()], { fetcher: request })).rejects.toThrow('month');
    expect(request).not.toHaveBeenCalled();
  });
});
