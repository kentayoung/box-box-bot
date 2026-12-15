import type { RaceEvent, RaceSource } from './race-types.js';

const F1_WATCH = 'https://www.formula1.com/en/information/f1-broadcast-information.45y3LNsT1D6VoK0ZmX8ciJ';
const MONTHS = [
  ['jan', 'january'], ['feb', 'february'], ['mar', 'march'], ['apr', 'april'],
  ['may'], ['jun', 'june'], ['jul', 'july'], ['aug', 'august'],
  ['sep', 'sept', 'september'], ['oct', 'october'], ['nov', 'november'], ['dec', 'december'],
];

function text(html: string): string {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(x[\da-f]+|\d+);/gi, (_, code: string) => {
      const value = code[0]?.toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code);
      return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : '';
    })
    .replace(/&(?:amp|quot|apos|nbsp|rsquo|lsquo|ndash|mdash);/g, (entity) => ({
      '&amp;': '&', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ',
      '&rsquo;': '’', '&lsquo;': '‘', '&ndash;': '–', '&mdash;': '—',
    })[entity] ?? entity)
    .replace(/\s+/g, ' ').trim();
}

function date(year: number, month: string, day: string): string | undefined {
  const monthIndex = MONTHS.findIndex((names) => names.includes(month.toLowerCase()));
  if (monthIndex < 0 || !Number.isInteger(year) || year < 1000 || year > 9999) return;
  const iso = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${day.padStart(2, '0')}`;
  const timestamp = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== iso) return;
  return iso;
}

function parseF1(html: string, sourceUrl: string, year: number): RaceEvent[] {
  const heading = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? '';
  if (!text(heading).startsWith(`${year} FIA Formula One World Championship`)) return [];
  const events: RaceEvent[] = [];
  for (const anchor of html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = anchor[1]!;
    if (!href.startsWith(`/en/racing/${year}/`)) continue;
    const card = text(anchor[2]!);
    if (!/^Round\b/.test(card) || /\b(?:test(?:ing)?|practice|qualifying)\b/i.test(card)) continue;
    const match = card.match(/^Round \d+ (.+?) (FORMULA 1 .+? \d{4}) (\d{1,2})(?: ([A-Za-z]+))? - (\d{1,2}) ([A-Za-z]+)$/);
    if (!match) throw new Error('Malformed F1 race card');
    if (!match[2]!.endsWith(` ${year}`)) continue;
    const startDate = date(year, match[4] ?? match[6]!, match[3]!);
    const endDate = date(year, match[6]!, match[5]!);
    if (!startDate || !endDate || endDate < startDate) throw new Error('Invalid F1 race card dates');
    events.push({
      name: match[2]!, series: 'Formula 1', category: 'Major Series & Specials',
      startDate, endDate, venue: match[1]!, sourceUrl: new URL(href, sourceUrl).href,
      watchUrl: F1_WATCH, watchLabel: 'Official broadcast guide; region/subscription requirements unknown',
    });
  }
  return events;
}

function tableRows(table: string): string[][] {
  return Array.from(table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi))
    .filter((row) => /<td\b/i.test(row[1]!))
    .map((row) => Array.from(row[1]!.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi), (cell) => text(cell[1]!)))
    .filter((row) => row.some(Boolean) && !/^date$/i.test(row[0] ?? ''));
}

function parseIndyCar(html: string, sourceUrl: string, year: number): RaceEvent[] {
  const marker = Array.from(html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)).find((p) =>
    text(p[1]!).replace(/[’']/g, '').toUpperCase() === `FOX SPORTS ${year} NTT INDYCAR SERIES RACE COVERAGE SCHEDULE`);
  if (!marker) return [];
  const table = html.slice(marker.index! + marker[0].length).match(/<table\b[^>]*>[\s\S]*?<\/table>/i)?.[0];
  if (!table) return [];
  const events: RaceEvent[] = [];
  for (const row of tableRows(table)) {
    if (/\b(?:test(?:ing)?|practice|qualifying)\b/i.test(row[1] ?? '')) continue;
    const match = row[0]?.match(/^(?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), ([A-Za-z]+)\.? (\d{1,2})$/);
    if (!match || !row[1] || row.length !== 4) throw new Error('Malformed IndyCar race row');
    const day = date(year, match[1]!, match[2]!);
    if (!day) throw new Error('Invalid IndyCar race row dates');
    events.push({
      name: `NTT INDYCAR SERIES: ${row[1]}`, series: 'NTT INDYCAR SERIES', category: 'Major Series & Specials',
      startDate: day, endDate: day, venue: row[1], sourceUrl,
      watchUrl: 'https://www.indycar.com/how-to-follow',
      watchLabel: 'Official viewing guide; region/subscription requirements unknown',
    });
  }
  return events;
}

function parseNascar(html: string, sourceUrl: string, year: number): RaceEvent[] {
  const heading = text(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? '');
  if (!heading.startsWith(`${year} NASCAR schedule:`)) return [];
  const marker = Array.from(html.matchAll(/<h[2-4]\b[^>]*>([\s\S]*?)<\/h[2-4]>/gi))
    .find((entry) => text(entry[1]!) === 'NASCAR Cup Series');
  if (!marker) return [];
  const section = html.slice(marker.index! + marker[0].length).split(/<h[2-4]\b/i)[0]!;
  const table = section.match(/<table\b[^>]*>[\s\S]*?<\/table>/i)?.[0];
  if (!table) return [];
  const events: RaceEvent[] = [];
  for (const row of tableRows(table)) {
    if (/\b(?:duel|qualifying|practice|test(?:ing)?)\b/i.test(row[1] ?? '')) continue;
    const match = row[0]?.match(/^\*?(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\.,\s+([A-Za-z]+)\.? (\d{1,2})$/);
    if (!match || !row[1]) throw new Error('Malformed NASCAR Cup race row');
    const day = date(year, match[1]!, match[2]!);
    if (!day) throw new Error('Invalid NASCAR Cup race row dates');
    const venue = row[1].match(/\(([^)]+)\)$/)?.[1] ?? row[1];
    events.push({
      name: row[1], series: 'NASCAR Cup Series', category: 'Major Series & Specials',
      startDate: day, endDate: day, venue, sourceUrl,
      watchUrl: 'https://nascar.com/tv-schedule',
      watchLabel: `${row[2] ? `${row[2]}; ` : ''}official TV guide; region/subscription requirements unknown`,
    });
  }
  return events;
}

export function getMajorSources(year: number): RaceSource[] {
  return [
    { id: 'f1', label: 'Formula 1 official calendar', url: `https://www.formula1.com/en/racing/${year}`, parse: parseF1 },
    // Only the verified 2027 article is pinned. Other years fail its explicit season check.
    { id: 'indycar', label: 'IndyCar official race calendar / broadcast schedule', url: 'https://indycar.com/news/2026/12/12-15-nics-broadcast-times', parse: parseIndyCar },
    // Keep this official source even when fetch is blocked: the caller must report a coverage gap.
    { id: 'nascar-cup', label: 'NASCAR Cup official schedule (access may be blocked)', url: 'https://nascar.com/news-media/2026/08/26/2027-nascar-schedule-confirmed-dates-tracks-for-all-three-national-series', parse: parseNascar },
  ];
}
