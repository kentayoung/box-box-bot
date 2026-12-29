import { getDocumentProxy } from 'unpdf';

const SCHEDULE_PDF_URL = 'https://members-assets.iracing.com/public/schedulepdf/SeasonSchedule.pdf';
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const FIRST_TUESDAY_MS = 5 * DAY_MS;
const TITLE_COLUMN_MAX_X = 100;
const TRACK_COLUMN_MIN_X = 143;
const TRACK_COLUMN_MAX_X = 300;
const CONDITIONS_COLUMN_MIN_X = 340;
const CONDITIONS_COLUMN_MAX_X = 510;

const CATEGORY_ORDER = ['Sports Car', 'Endurance', 'Formula Car', 'Oval', 'Dirt Oval', 'Dirt Road', 'Unranked'];

const ENDURANCE_PATTERN = /endurance/i;
const WEEK_PATTERN = /^Week (\d+) \((\d{4}-\d{2}-\d{2})\)/;
const DIVIDER_PATTERN = /^[A-Z] Class Series \(([A-Z ]+)\)$/;
const DRIVERS_PATTERN = /Min (\d+) drivers?,? Max (\d+) drivers?/i;
const TEAM_PATTERN = /-->.*\bTeam racing\b/i;
const RACES_PATTERN = /^Races\b/;
const CARS_END_PATTERN = /-->|^Races\b/;
const WEEKLY_CARS_PATTERN = /^See race week for cars/;
const RACE_TIME_PATTERN = /^\(\d{4}-\d{2}-\d{2} /;
const TOC_LEADER_PATTERN = /\.\s\./;
const SERIES_TITLE_PATTERN = /\d{4}\s+(?:-\s*)?Season/;
const SEASON_LABEL_PATTERN = /\d{4}\s+(?:-\s*)?Season \d+/;
const SEASON_SEPARATOR_PATTERN = /\s*-?\s*\d{4}\s+(?:-\s*)?Season(?: \d+)?/g;
const NAME_SEPARATOR_PATTERN = /\s+-\s*|-\s+|-(?=(?:Asia|Europe|Americas?|Fixed|Open)\b)/;
const SPONSOR_PATTERN = /(?:^|\s+)by .+$/;

interface PdfItem {
  text: string;
  x: number;
  y: number;
}

interface SeriesWeek {
  week: number;
  start: number;
  track: string;
  cars: string;
  drivers?: { min: number; max: number };
}

export interface SeriesSchedule {
  name: string;
  category: string;
  weeklyCars: boolean;
  cars: string;
  races: string;
  team: boolean;
  weeks: SeriesWeek[];
}

export interface WeeklyEntry {
  name: string;
  category: string;
  series: string;
  week: number;
  start: number;
  track: string;
  cars: string;
  races: string;
  team?: boolean;
  minDrivers?: number;
}

export interface WeeklySchedule {
  season: string;
  week: number;
  start: number;
  entries: WeeklyEntry[];
}

function titleCase(value: string): string {
  return value.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

export function displayName(name: string): string {
  const parts = name
    .replace(SEASON_SEPARATOR_PATTERN, ' - ')
    .split(NAME_SEPARATOR_PATTERN)
    .map((part) => part.replace(SPONSOR_PATTERN, '').replace(/\bSeries Series\b/, 'Series').trim())
    .filter(Boolean);
  return [...new Set(parts)].join(' - ');
}

async function fetchPdfPages(): Promise<PdfItem[][]> {
  const response = await fetch(SCHEDULE_PDF_URL, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    throw new Error(`Schedule PDF fetch failed with status ${response.status}`);
  }

  const pdf = await getDocumentProxy(new Uint8Array(await response.arrayBuffer()));
  const pages: PdfItem[][] = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const { items } = await (await pdf.getPage(number)).getTextContent();
    pages.push(
      items.flatMap((item) =>
        'str' in item && item.str.trim() ? [{ text: item.str.trim(), x: item.transform[4] as number, y: item.transform[5] as number }] : [],
      ),
    );
  }
  return pages;
}

export function parseSchedule(pages: PdfItem[][]): SeriesSchedule[] {
  const all: SeriesSchedule[] = [];
  let category = 'Other';
  let current: SeriesSchedule | undefined;
  let collectingCars = false;
  let carLines: string[] = [];

  for (const page of pages) {
    const items = page.filter((item) => !TOC_LEADER_PATTERN.test(item.text)).sort((a, b) => b.y - a.y || a.x - b.x);

    for (const [index, item] of items.entries()) {
      const divider = item.text.match(DIVIDER_PATTERN);
      if (divider) {
        category = titleCase(divider[1]);
        continue;
      }

      if (item.x < TITLE_COLUMN_MAX_X && SERIES_TITLE_PATTERN.test(item.text) && !WEEK_PATTERN.test(item.text)) {
        current = { name: item.text, category, weeklyCars: false, cars: '', races: '', team: false, weeks: [] };
        all.push(current);
        collectingCars = true;
        carLines = [];
        continue;
      }

      if (current && item.x < TITLE_COLUMN_MAX_X && WEEKLY_CARS_PATTERN.test(item.text)) {
        current.weeklyCars = true;
        collectingCars = false;
        continue;
      }

      if (current && item.x < TITLE_COLUMN_MAX_X && TEAM_PATTERN.test(item.text)) current.team = true;

      if (current && item.x < TITLE_COLUMN_MAX_X && RACES_PATTERN.test(item.text)) {
        current.races = item.text;
        collectingCars = false;
        continue;
      }

      if (current && collectingCars && item.x < TITLE_COLUMN_MAX_X) {
        if (CARS_END_PATTERN.test(item.text) || WEEK_PATTERN.test(item.text)) {
          collectingCars = false;
        } else {
          carLines.push(item.text);
          current.cars = carLines.reduce((text, line) => (text.endsWith('-') ? text + line : `${text} ${line}`.trim()), '');
          continue;
        }
      }

      const week = item.text.match(WEEK_PATTERN);
      if (!week || !current) continue;

      const track: string[] = [];
      for (const next of items.slice(index + 1)) {
        if (RACE_TIME_PATTERN.test(next.text) || WEEK_PATTERN.test(next.text)) break;
        if (next.x >= TRACK_COLUMN_MIN_X && next.x < TRACK_COLUMN_MAX_X) track.push(next.text);
      }
      const [trackName, ...cars] = current.weeklyCars ? track : [track.join(' ')];

      const conditions: string[] = [];
      for (const next of items.slice(index + 1)) {
        if (WEEK_PATTERN.test(next.text) || (next.x < TITLE_COLUMN_MAX_X && SERIES_TITLE_PATTERN.test(next.text))) break;
        if (next.x >= CONDITIONS_COLUMN_MIN_X && next.x < CONDITIONS_COLUMN_MAX_X) conditions.push(next.text);
      }
      const limits = conditions.join(' ').match(DRIVERS_PATTERN);
      const drivers = limits ? { min: Number(limits[1]), max: Number(limits[2]) } : undefined;

      current.weeks.push({ week: Number(week[1]), start: Date.parse(`${week[2]}T00:00:00Z`), track: trackName ?? '', cars: cars.join(' '), drivers });
    }
  }

  return all.filter((series) => series.weeks.length > 0);
}

export function buildWeeklySchedule(all: SeriesSchedule[], names: string[], now: Date): WeeklySchedule | undefined {
  const entries: WeeklyEntry[] = [];
  const selected = new Set(names.map(displayName));
  const weekStart = Math.floor((now.getTime() - FIRST_TUESDAY_MS) / WEEK_MS) * WEEK_MS + FIRST_TUESDAY_MS;

  for (const series of all) {
    if (!selected.has(displayName(series.name))) continue;

    const current = series.weeks.find((entry) => entry.start >= weekStart && entry.start < weekStart + WEEK_MS);
    if (!current?.track) continue;

    const category = series.category === 'Sports Car' && ENDURANCE_PATTERN.test(series.name) ? 'Endurance' : series.category;
    const cars = current.cars || (category === 'Endurance' ? series.cars : '');
    const races = category === 'Endurance' ? series.races : '';
    const endurance = category === 'Endurance';
    const team = endurance ? (current.drivers ? current.drivers.max > 1 : series.team) : undefined;
    const minDrivers = endurance && team ? current.drivers?.min : undefined;
    entries.push({ name: series.name, category, series: displayName(series.name), ...current, cars, races, team, minDrivers });
  }

  if (entries.length === 0) return undefined;

  const rank = (category: string) => {
    const index = CATEGORY_ORDER.indexOf(category);
    return index === -1 ? CATEGORY_ORDER.length : index;
  };
  entries.sort((a, b) => rank(a.category) - rank(b.category));

  const season = entries.map((entry) => entry.name.match(SEASON_LABEL_PATTERN)?.[0].replace(/\s*-\s*/, ' ')).find(Boolean) ?? '';
  const base = entries.find((entry) => entry.start === weekStart) ?? entries[0];
  return { season, week: base.week, start: weekStart, entries };
}

export async function loadSchedule(): Promise<SeriesSchedule[]> {
  return parseSchedule(await fetchPdfPages());
}

export function formatWeekRange(start: number): string {
  const format = (time: number) => new Date(time).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${format(start)} – ${format(start + WEEK_MS - DAY_MS)}`;
}
