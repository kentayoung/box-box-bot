export interface RaceEvent {
  name: string;
  series: string;
  category: 'GT & Endurance' | 'Major Series & Specials';
  startDate: string;
  endDate: string;
  venue?: string;
  sourceUrl: string;
  watchUrl?: string;
  watchLabel?: string;
  provisional?: boolean;
  verification?: 'official-calendar' | 'source-excerpt' | 'user-confirmed';
  evidence?: string;
}

export interface WatchedRaceSource {
  id: string;
  name: string;
  url: string;
}

export interface RaceSource {
  id: string;
  label: string;
  url: string;
  parse: (html: string, sourceUrl: string, year: number) => RaceEvent[];
}

export interface RaceDigest {
  month: string;
  checkedAt: string;
  dataAge?: string;
  events: RaceEvent[];
  gaps: string[];
}

// Explicit source identities, not a heuristic based on a racing-sounding brand.
// Shared between race-research-core.ts (fetch allowlist) and race-discovery.ts
// (live-search domain restriction) so the two never drift apart.
export const OFFICIAL_HOSTS: readonly string[] = [
  'gt-world-challenge-europe.com', 'gt-world-challenge-america.com', 'gt-world-challenge-asia.com',
  'gt-world-challenge-australia.com', 'intercontinentalgtchallenge.com', 'imsa.com', 'fiawec.com',
  'plus.fiawec.com', '24h-rennen.de', '24hseries.com', 'nascar.com', 'indycar.com', 'formula1.com',
];
