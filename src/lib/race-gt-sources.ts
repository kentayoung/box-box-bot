import type { RaceEvent, RaceSource } from './race-types';

const watchLabel = 'Official watch hub (availability/region varies)';
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function text(html: string): string {
  return html.replace(/<[^>]*>/g, ' ').replace(/&#(?:x([\da-f]+)|(\d+));/gi, (_, hex: string, dec: string) => String.fromCodePoint(parseInt(hex || dec, hex ? 16 : 10)))
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&[uU]uml;/g, 'ü').replace(/\s+/g, ' ').trim();
}

function required(value: string | undefined, label: string): string {
  if (!value) throw new Error(`Missing ${label}`);
  return value;
}

function date(day: string, month: string, year: string): string {
  const index = months.indexOf(month.toLowerCase().slice(0, 3));
  if (index < 0) throw new Error('Unknown month');
  return `${year}-${String(index + 1).padStart(2, '0')}-${day.padStart(2, '0')}`;
}

function classText(html: string, name: string): string {
  return text(required(html.match(new RegExp(`<[^>]+class="${name}"[^>]*>([\\s\\S]*?)<\\/[^>]+>`))?.[1], name));
}

function sroParser(series: string, watchUrl?: string): RaceSource['parse'] {
  return (html, sourceUrl, year) => {
    if (!new RegExp(`<h[12]\\b[^>]*>\\s*${year} Calendar\\b`).test(html)) throw new Error('Calendar season unavailable');
    const cards = html.split(/<li class="calendar__list-item(?:\s[^"]*)?">/).slice(1);
    const events: RaceEvent[] = [];
    for (const card of cards) {
      const name = classText(card, 'calendar__race-header');
      if (/prologue|test day/i.test(name)) continue;
      const parts = [...card.matchAll(/<span class="calendar__date-(?:number|month|year)">([^<]+)<\/span>/g)].map((match) => text(match[1]));
      if (parts.length !== 6 || parts[2] !== String(year) || parts[5] !== String(year)) throw new Error('Ambiguous event dates');
      const link = required(card.match(/href="([^"]*\/event\/[^"#]+)"/)?.[1], 'event link');
      events.push({ name: `${name} (event weekend)`, series, category: 'GT & Endurance', startDate: date(parts[0], parts[1], parts[2]), endDate: date(parts[3], parts[4], parts[5]), venue: name, sourceUrl: new URL(link, sourceUrl).href, ...(watchUrl ? { watchUrl, watchLabel } : {}) });
    }
    if (!events.length) throw new Error('No race cards found');
    return events;
  };
}

const parse24hSeries: RaceSource['parse'] = (html, sourceUrl, year) => {
  const events: RaceEvent[] = [];
  for (const match of html.matchAll(/<a\b[^>]*class="raceItem\b[^>]*>([\s\S]*?)<\/a>/g)) {
    const card = match[0];
    const cardYear = required(card.match(/data-year="(\d{4})"/)?.[1], '24H Series race year');
    if (cardYear !== String(year)) continue;
    const parts = [...card.matchAll(/<span class="day (?:smallTitle|tinyTitle)">([^<]+)<\/span>/g)].map((part) => text(part[1]));
    if (parts.length !== 6 || parts[2] !== String(year) || parts[5] !== String(year)) throw new Error('24H Series dates unavailable');
    const name = text(required(card.match(/<span class="mediumTitle">([^<]+)<\/span>/)?.[1], '24H Series race name'));
    const venue = classText(card, 'smallTitle');
    const link = required(card.match(/href="([^"]+)"/)?.[1], '24H Series race link');
    events.push({ name: `${name} (event weekend)`, venue, series: '24H Series', category: 'GT & Endurance', startDate: date(parts[0], parts[1], parts[2]), endDate: date(parts[3], parts[4], parts[5]), sourceUrl: new URL(link, sourceUrl).href, watchUrl: 'https://www.24hseries.com/where-to-watch-the-24h-series', watchLabel });
  }
  if (!events.length) throw new Error('No 24H Series race cards for requested year');
  return events;
};

const parseImsa: RaceSource['parse'] = (html, sourceUrl, year) => {
  const heading = text(html.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/)?.[1] ?? '');
  if (heading !== `Schedule ${year}`) throw new Error('IMSA season unavailable');
  const list = required(html.match(/<ul\b[^>]*data-series-index="0"[^>]*>([\s\S]*?)(?=<ul\b[^>]*data-series-index="1"|$)/)?.[1], 'WeatherTech list');
  const events: RaceEvent[] = [];
  for (const match of list.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/g)) {
    const card = match[1];
    const name = text(required(card.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/)?.[1], 'IMSA event name'));
    if (/roar before|test|prologue/i.test(name)) continue;
    const days = card.match(/aria-label="([A-Za-z]+) (\d{1,2}), (\d{4}) through ([A-Za-z]+) (\d{1,2}), (\d{4})"/);
    if (!days || days[3] !== String(year) || days[6] !== String(year)) throw new Error('IMSA dates unavailable');
    const links = [...card.matchAll(/href="([^"<>]+)"/g)].map((link) => link[1].replace(/&amp;/g, '&'));
    const schedule = required(links.find((link) => /\/events\/[^?]+\?tab=schedule&series=weathertech$/.test(link)), 'WeatherTech event link');
    const watch = links.find((link) => /\/events\/[^?]+\?tab=watch$/.test(link));
    events.push({ name: `${name} (event weekend)`, series: 'IMSA WeatherTech SportsCar Championship', category: 'GT & Endurance', startDate: date(days[2], days[1], days[3]), endDate: date(days[5], days[4], days[6]), sourceUrl: new URL(schedule, sourceUrl).href, ...(watch ? { watchUrl: new URL(watch, sourceUrl).href, watchLabel } : {}) });
  }
  if (!events.length) throw new Error('No WeatherTech races found');
  return events;
};

const wec2027Url = 'https://fiawec.com/en/news/fia-wec-reveals-nine-round-2027-calendar-as-series-expands/13598';

const parseWec: RaceSource['parse'] = (html, sourceUrl, year) => {
  // This announcement is a frozen season authority, not a rolling calendar.
  if (year !== 2027 || !/FIA WEC reveals nine-round 2027 calendar/.test(text(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? ''))) throw new Error('WEC season article unavailable');
  const events: RaceEvent[] = [];
  for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((cell) => text(cell[1]));
    if (!/^Round \d+$/.test(cells[0] ?? '')) continue;
    const days = required(cells[2], 'WEC dates').match(/^(\d{1,2})-(\d{1,2}) ([A-Za-z]+)$/);
    if (!days || !cells[1]) throw new Error('WEC calendar layout changed');
    events.push({ name: `${cells[1]} (event weekend)`, series: 'FIA World Endurance Championship', category: 'GT & Endurance', startDate: date(days[1], days[3], String(year)), endDate: date(days[2], days[3], String(year)), sourceUrl, watchUrl: 'https://plus.fiawec.com/en', watchLabel });
  }
  if (events.length !== 9) throw new Error('Incomplete WEC calendar');
  return events;
};

export function getGtSources(year: number): RaceSource[] {
  const sources: RaceSource[] = [
    ['gtwc-europe', 'GT World Challenge Europe', 'https://www.gt-world-challenge-europe.com'],
    ['gtwc-america', 'GT World Challenge America', 'https://www.gt-world-challenge-america.com'],
    ['gtwc-asia', 'GT World Challenge Asia', 'https://www.gt-world-challenge-asia.com'],
    ['gtwc-australia', 'GT World Challenge Australia', 'https://www.gt-world-challenge-australia.com'],
    ['igtc', 'Intercontinental GT Challenge', 'https://www.intercontinentalgtchallenge.com'],
  ].map(([id, label, origin]) => ({ id, label, url: `${origin}/calendar${id === 'gtwc-australia' && year === 2027 ? '?filter_season_id=7' : ''}`, parse: sroParser(label, id === 'igtc' || id === 'gtwc-europe' ? `${origin}/watch-live` : undefined) }));
  sources.push({ id: 'imsa', label: 'IMSA WeatherTech SportsCar Championship', url: `https://www.imsa.com/${year}/schedule`, parse: parseImsa });
  sources.push({ id: 'wec', label: 'FIA World Endurance Championship', url: year === 2027 ? wec2027Url : 'https://fiawec.com/en/', parse: parseWec });
  sources.push({ id: '24hseries', label: '24H Series (published homepage calendar)', url: 'https://24hseries.com/', parse: parse24hSeries });
  sources.push({ id: 'nurburgring24', label: 'Nürburgring 24h (standalone calendar)', url: 'https://www.24h-rennen.de/termine/', parse: () => { throw new Error('Standalone Nürburgring calendar parser not verified; championship round may appear via IGTC'); } });
  return sources;
}
