import { loadRaceCalendar, type CalendarStore } from './race-calendar.js';
import { discoverRaceEvents } from './race-discovery.js';
import type { RaceDigest, WatchedRaceSource } from './race-types.js';

export interface RaceResearchOptions {
  calendarStore?: CalendarStore;
  searchApiKey?: string;
  geminiApiKey?: string;
  model?: string;
  sources?: WatchedRaceSource[];
}

export async function researchRaceMonth(month: string, options: RaceResearchOptions = {}): Promise<RaceDigest> {
  const [base, discovered] = await Promise.all([
    loadRaceCalendar(month, options.calendarStore),
    discoverRaceEvents(month, options),
  ]);
  const events = [...base.events];
  for (const event of discovered.events) {
    const name = event.name.toLowerCase().replace(/\(event weekend\)/g, '').replace(/[^a-z0-9]/g, '');
    const affiliations = event.series.toLowerCase().split(' / ').map((series) => series.trim());
    const duplicate = events.some((entry) => entry.startDate === event.startDate && entry.endDate === event.endDate &&
      entry.name.toLowerCase().replace(/\(event weekend\)/g, '').replace(/[^a-z0-9]/g, '') === name &&
      entry.series.toLowerCase().split(' / ').some((series) => affiliations.includes(series.trim())));
    if (!duplicate) events.push(event);
  }
  return { ...base, events, gaps: [...new Set([...base.gaps, ...discovered.gaps])] };
}
