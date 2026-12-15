import { describe, expect, it, vi } from 'vitest';
import { researchRaceMonth } from './race-research.js';
import { researchSources } from './race-research-core.js';
import { discoverRaceEvents } from './race-discovery.js';
import type { RaceEvent } from './race-types.js';
vi.mock('./race-research-core.js', async (importOriginal) => ({ ...await importOriginal<typeof import('./race-research-core.js')>(), researchSources: vi.fn() }));
vi.mock('./race-discovery.js', () => ({ discoverRaceEvents: vi.fn() }));

const event: RaceEvent = { name: 'Special race', series: 'IMSA', category: 'GT & Endurance', startDate: '2027-01-30', endDate: '2027-01-31', sourceUrl: 'https://www.imsa.com/event' };

describe('monthly research composition', () => {
  it('keeps followed-calendar discovery isolated between guild source lists and out of shared JSON storage', async () => {
    const store = { get: vi.fn(async () => null), put: vi.fn() };
    vi.mocked(discoverRaceEvents).mockImplementation(async (_month, options) => ({ events: [{ ...event, name: options.sources?.[0]?.name ?? 'No guild source' }], gaps: [] }));
    const first = await researchRaceMonth('2027-01', { calendarStore: store as never, sources: [{ id: 'one', name: 'Guild one race', url: 'https://one.example/calendar' }] });
    const second = await researchRaceMonth('2027-01', { calendarStore: store as never, sources: [{ id: 'two', name: 'Guild two race', url: 'https://two.example/calendar' }] });
    expect(first.events.some((entry) => entry.name === 'Guild one race')).toBe(true);
    expect(first.events.some((entry) => entry.name === 'Guild two race')).toBe(false);
    expect(second.events.some((entry) => entry.name === 'Guild two race')).toBe(true);
    expect(second.events.some((entry) => entry.name === 'Guild one race')).toBe(false);
    expect(store.put).not.toHaveBeenCalled();
  });
  it('uses normalized baseline without fetching official HTML during a preview', async () => {
    vi.mocked(researchSources).mockReset().mockResolvedValue({ month: '2027-01', checkedAt: 'now', events: [], gaps: [] });
    vi.mocked(discoverRaceEvents).mockResolvedValue({ events: [], gaps: [] });
    const result = await researchRaceMonth('2027-01');
    expect(researchSources).not.toHaveBeenCalled();
    expect(result.events.some((entry) => /KYALAMI/.test(entry.name))).toBe(true);
    expect(result.gaps.join(' ')).toContain('2026-12-15');
  });
  it('preserves different races sharing the same calendar URL and overlapping dates', async () => {
    vi.mocked(discoverRaceEvents).mockResolvedValue({ events: [
      event, event,
      { ...event, name: 'Different overlapping race', series: 'Another series' },
    ], gaps: [] });
    const result = await researchRaceMonth('2027-01');
    expect(result.events.map((entry) => entry.name)).toEqual(expect.arrayContaining(['Special race', 'Different overlapping race']));
    expect(result.events.filter((entry) => entry.name === 'Special race')).toHaveLength(1);
  });

  it('runs discovery at request time, includes added sources and retains static coverage', async () => {
    vi.mocked(discoverRaceEvents).mockResolvedValue({ events: [event, { ...event, name: 'Another special', sourceUrl: 'https://www.24hseries.com/race' }], gaps: ['Discovery gap'] });
    const config = { searchApiKey: 'test-search-key', geminiApiKey: 'test-extractor-key', model: 'fixture', sources: [{ id: 'added', name: 'Added series', url: 'https://example.org/calendar' }] };
    const result = await researchRaceMonth('2027-01', config);
    expect(discoverRaceEvents).toHaveBeenCalledWith('2027-01', config);
    expect(result.events).toHaveLength(4);
    expect(result.events.some((entry) => /Rolex/.test(entry.name))).toBe(true);
    expect(result.gaps).toContain('Discovery gap');
    expect(result.gaps.join(' ')).toContain('2026-12-15');
  });
});
