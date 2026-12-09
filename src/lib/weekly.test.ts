import { describe, expect, it, vi } from 'vitest';
import seasonPages from './fixtures/2027s1-pages.json';
import { buildWeeklySchedule, parseSchedule, type WeeklyEntry, type WeeklySchedule } from './schedule.js';
import { formatCars, formatRaceTimes, formatThisWeek, syncGuild, type WeeklyEnv } from './weekly.js';

describe('2027 rollover', () => {
  const all = parseSchedule(seasonPages);
  const tracked = ['Global Mazda MX-5 Cup by Fanatec - 2026 Season 4'];

  it('does not show the new season before Tuesday UTC in the schedule builder', () => {
    expect(buildWeeklySchedule(all, tracked, new Date('2026-12-14T23:59:59Z'))).toBeUndefined();
    const schedule = buildWeeklySchedule(all, tracked, new Date('2026-12-15T00:00:00Z'));
    expect(schedule?.week).toBe(1);
    expect(schedule?.start).toBe(utc('2026-12-15'));
    expect(schedule?.entries).toHaveLength(1);
    const embed = formatThisWeek(schedule!);
    expect(embed.title).toBe('2027 Season 1 Week 1');
    expect(embed.description).toContain('**Global Mazda MX-5 Cup**:');
    expect(embed.description).not.toContain('go-racing');
  });

  it('preserves the one-day posting lookahead without making early Discord or KV writes', async () => {
    const put = vi.fn().mockResolvedValue(undefined);
    const env = { CONFIG: { put }, DISCORD_TOKEN: 'local-test-only' } as unknown as WeeklyEnv;
    const config = { series: tracked, thisWeekChannelId: 'local-channel' };
    const request = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'local-message' })));
    vi.stubGlobal('fetch', request);
    try {
      expect(await syncGuild(env, 'local-guild', config, all, new Date('2026-12-13T23:59:59Z'))).toBeUndefined();
      expect(request).not.toHaveBeenCalled();
      expect(put).not.toHaveBeenCalled();
      const schedule = await syncGuild(env, 'local-guild', config, all, new Date('2026-12-14T17:00:00Z'));
      expect(schedule?.start).toBe(utc('2026-12-15'));
      expect(request).toHaveBeenCalledTimes(1);
      const payload = JSON.parse(request.mock.calls[0][1].body);
      expect(payload.embeds[0].title).toBe('2027 Season 1 Week 1');
      expect(payload.embeds[0].description).not.toContain('go-racing');
      expect(put).toHaveBeenCalledWith('guild:local-guild', expect.any(String));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

const utc = (date: string) => Date.parse(`${date}T00:00:00Z`);

describe('formatCars', () => {
  it('shortens to the shared class', () => {
    expect(formatCars('Mercedes-AMG GT3 2020, Ferrari 296 GT3')).toBe('GT3');
  });

  it('groups a multiclass list by class', () => {
    expect(formatCars('Porsche 963 GTP, Ferrari 499P, Dallara P217, Ford Mustang GT3, BMW M4 GT3 EVO')).toBe('GTP, LMH, P217, GT3');
  });

  it('keeps full names for cars with no known class', () => {
    expect(formatCars('BMW M2 Racing (G87), Toyota GR86, Renault Clio')).toBe('BMW M2 Racing (G87), Toyota GR86, Renault Clio');
  });

  it('keeps unclassified cars next to the classes', () => {
    expect(formatCars('Mercedes-AMG GT3 2020, Ferrari 296 GT3, Porsche 911 Cup (992.2), BMW M4 GT4')).toBe('GT3, Porsche 911 Cup (992.2), GT4');
  });

  it('keeps full names when grouping would not shorten the list', () => {
    expect(formatCars('Porsche 963 GTP, Ferrari 296 GT3')).toBe('Porsche 963 GTP, Ferrari 296 GT3');
  });

  it('returns a single car as is', () => {
    expect(formatCars('Lotus 79')).toBe('Lotus 79');
  });

  it('truncates a long list of unrelated cars', () => {
    const cars = Array.from({ length: 10 }, (_, index) => `${'a'.repeat(index + 20)} ${'b'.repeat(index + 20)}`).join(', ');
    expect(formatCars(cars)).toMatch(/ \+\d+ more$/);
  });
});

describe('formatRaceTimes', () => {
  it('converts GMT to Mountain standard time', () => {
    expect(formatRaceTimes('Races every other Saturday at 7, 18 GMT and Sunday at 14 GMT', utc('2026-11-07'))).toBe('Sat 12am, 11am · Sun 7am MT');
  });

  it('uses daylight time for events before the clocks change', () => {
    expect(formatRaceTimes('Races every other Saturday at 7, 18 GMT and Sunday at 14 GMT', utc('2026-09-26'))).toBe('Sat 1am, 12pm · Sun 8am MT');
  });

  it('puts early GMT hours on the previous Mountain day', () => {
    expect(formatRaceTimes('Races on Saturday at 7 & 17:00 GMT & Sunday at 0 & 13 GMT', utc('2026-11-07'))).toBe('Sat 12am, 10am, 5pm · Sun 6am MT');
  });

  it('handles events that start on a Friday', () => {
    expect(formatRaceTimes('Races Friday at 19 GMT, Saturday at 7 GMT, Sunday at 18 GMT', utc('2026-09-25'))).toBe('Fri 1pm · Sat 1am · Sun 12pm MT');
  });

  it('handles plural days and "and"', () => {
    expect(formatRaceTimes('Races Saturdays 9 and 19 GMT and Sundays 17 GMT', utc('2026-11-07'))).toBe('Sat 2am, 12pm · Sun 10am MT');
  });

  it('keeps minutes', () => {
    expect(formatRaceTimes('Races Saturday at 7:30 GMT', utc('2026-11-07'))).toBe('Sat 12:30am MT');
  });

  it('returns nothing when there are no days', () => {
    expect(formatRaceTimes('Races on every hour on the hour', utc('2026-11-07'))).toBe('');
  });
});

function entry(series: string, category: string, extra: Partial<WeeklyEntry> = {}): WeeklyEntry {
  return { name: series, category, series, week: 8, start: utc('2026-11-03'), track: 'Lime Rock Park', cars: '', races: '', ...extra };
}

describe('formatThisWeek', () => {
  const schedule = (entries: WeeklyEntry[]): WeeklySchedule => ({ season: '2026 Season 4', week: 8, start: utc('2026-11-03'), entries });

  it('prints the header and one heading per category', () => {
    const embed = formatThisWeek(schedule([entry('Mazda', 'Sports Car'), entry('BMW', 'Sports Car'), entry('Tour', 'Endurance')]));
    expect(embed.title).toBe('2026 Season 4 Week 8');
    expect(embed.description.startsWith('Nov 3 – Nov 9')).toBe(true);
    expect(embed.description.match(/__\*\*Sports Car\*\*__/g)).toHaveLength(1);
    expect(embed.description).toContain('__**Endurance**__');
  });

  it('lists series alphabetically within each category', () => {
    const text = formatThisWeek(schedule([
      entry('Mazda', 'Sports Car'),
      entry('BMW', 'Sports Car'),
      entry('Tour', 'Endurance'),
      entry('Aston Martin', 'Endurance'),
    ])).description;
    expect(text.indexOf('**BMW**')).toBeLessThan(text.indexOf('**Mazda**'));
    expect(text.indexOf('**Aston Martin**')).toBeLessThan(text.indexOf('**Tour**'));
  });

  it('shows cars in bold italic and race times as subtext', () => {
    const text = formatThisWeek(
      schedule([entry('Tour', 'Endurance', { start: utc('2026-11-07'), cars: 'Mercedes-AMG GT3 2020, Ferrari 296 GT3', races: 'Races Saturday at 7 GMT' })]),
    ).description;
    expect(text).toContain('**Tour**: Lime Rock Park · ***GT3***\nSat 12am MT');
  });

  it('labels endurance entries as team or solo', () => {
    const text = formatThisWeek(
      schedule([
        entry('Tour', 'Endurance', { team: true, races: 'Races Saturday at 7 GMT', start: utc('2026-11-07') }),
        entry('Challenge', 'Endurance', { team: false }),
        entry('Optional', 'Endurance', { team: true, minDrivers: 1 }),
        entry('Required', 'Endurance', { team: true, minDrivers: 2 }),
        entry('Mazda', 'Sports Car'),
      ]),
    ).description;
    expect(text).toContain('\nTeam · Sat 12am MT');
    expect(text).toContain('**Optional**: Lime Rock Park\nTeam (1+)');
    expect(text).toContain('**Required**: Lime Rock Park\nTeam (2+)');
    expect(text).toContain('**Challenge**: Lime Rock Park\nSolo');
    expect(text).toMatch(/\*\*Mazda\*\*: Lime Rock Park$/);
  });

  it('links series that have a known season id', () => {
    const text = formatThisWeek(
      schedule([entry('Toyota GR86 Cup', 'Sports Car', { name: 'Toyota GR86 Cup by SIMAGIC - 2026 Season 4' }), entry('Mazda', 'Sports Car')]),
    ).description;
    expect(text).toContain('**[Toyota GR86 Cup](https://members-ng.iracing.com/web/racing/official/series-list/6446/go-racing)**: Lime Rock Park');
    expect(text).toContain('**Mazda**: Lime Rock Park');
  });

  it('stays under the Discord embed description limit', () => {
    const many = Array.from({ length: 160 }, (_, index) => entry(`Series number ${index}`, 'Sports Car', { track: 'A fairly long track name here' }));
    expect(formatThisWeek(schedule(many)).description.length).toBeLessThanOrEqual(4096);
  });
});
