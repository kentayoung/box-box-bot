import snapshot2027 from './calendars/2027.json';
import { getGtSources } from './race-gt-sources.js';
import { getMajorSources } from './race-major-sources.js';
import { researchSources, mergeRaceEvents, validRaceEvent } from './race-research-core.js';
import type { RaceDigest, RaceEvent, RaceSource } from './race-types.js';

export type CalendarStore = Pick<KVNamespace, 'get' | 'put'>;
interface CalendarOverride {
  schemaVersion: 1;
  month: string;
  sourceUrl: string;
  checkedAt: string;
  verifiedAt: string | null;
  status: 'ok' | 'failed';
  gaps: string[];
  events: RaceEvent[];
}
const key = (month: string, id: string) => `races:calendar:v1:${month}:${id}`;

function validOverride(value: CalendarOverride | null | undefined, month: string, source: RaceSource): value is CalendarOverride {
  return value?.schemaVersion === 1 && value.month === month && value.sourceUrl === source.url &&
    (value.status === 'ok' || value.status === 'failed') &&
    typeof value.checkedAt === 'string' && Number.isFinite(Date.parse(value.checkedAt)) &&
    (value.verifiedAt === null || typeof value.verifiedAt === 'string' && Number.isFinite(Date.parse(value.verifiedAt))) &&
    Array.isArray(value.gaps) && value.gaps.every((gap) => typeof gap === 'string') &&
    Array.isArray(value.events) && value.events.length <= 200 && value.events.every((event) => validRaceEvent(event) && event.startDate.slice(0, 7) <= month && event.endDate.slice(0, 7) >= month);
}

async function readOverride(store: CalendarStore | undefined, month: string, source: RaceSource): Promise<{ value: CalendarOverride | undefined; invalid: boolean }> {
  let cached: CalendarOverride | null | undefined;
  try {
    cached = await store?.get<CalendarOverride>(key(month, source.id), 'json');
  } catch (error) {
    // KV's JSON decoder throws SyntaxError for corrupt bytes; outages must still propagate.
    if (!(error instanceof SyntaxError)) throw error;
    return { value: undefined, invalid: true };
  }
  const value = validOverride(cached, month, source) ? cached : undefined;
  return { value, invalid: cached != null && !value };
}

export function calendarSources(year: number): RaceSource[] {
  return [...getGtSources(year), ...getMajorSources(year)];
}

export async function loadRaceCalendar(month: string, store?: CalendarStore, now = new Date()): Promise<RaceDigest> {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month)) throw new Error('Invalid target month');
  const events: RaceEvent[] = [];
  const gaps: string[] = [];
  const dataDates: string[] = [];
  let neverVerified = 0;
  let failed = 0;
  for (const source of calendarSources(Number(month.slice(0, 4)))) {
    const baseline = Number(month.slice(0, 4)) === snapshot2027.year ? snapshot2027.sources.find((entry) => entry.id === source.id) : undefined;
    const { value: override, invalid } = await readOverride(store, month, source);
    if (invalid) gaps.push(`${source.label}: invalid cached calendar ignored; using snapshot.`);
    events.push(...structuredClone(override?.events ?? baseline?.events ?? []) as RaceEvent[]);
    const verifiedAt = override?.verifiedAt;
    const captured = baseline?.capturedOn;
    if (verifiedAt || captured) dataDates.push(verifiedAt ?? captured!);
    else neverVerified++;
    if (override?.status === 'failed') failed++;
    const age = verifiedAt ? `${verifiedAt} (${Math.max(0, Math.floor((now.getTime() - Date.parse(verifiedAt)) / 86_400_000))} days old)` : captured ? `${captured} capture (${Math.max(0, Math.floor((now.getTime() - Date.parse(captured)) / 86_400_000))} days old; exact verified time unknown)` : 'never verified';
    gaps.push(`${source.label}: data ${age}${override?.status === 'failed' ? `; refresh failed at ${override.checkedAt}, last-good retained` : !override ? '; snapshot only, use /races refresh' : ''}.`);
    if (override) gaps.push(...override.gaps);
    else if (baseline?.events.length === 0) gaps.push(`${source.label}: ${baseline.provenance.note}`);
  }
  const oldest = dataDates.sort()[0];
  const dataAge = `${oldest ? `oldest ${oldest} (${Math.max(0, Math.floor((now.getTime() - Date.parse(oldest)) / 86_400_000))} days old)` : 'no verified calendar data'}; ${neverVerified} never verified; ${failed} failed refreshes. Capture dates are not exact verification times. Read time is not a source recheck.`;
  return { month, checkedAt: now.toISOString(), dataAge, events: mergeRaceEvents(events.filter((event) => event.startDate.slice(0, 7) <= month && event.endDate.slice(0, 7) >= month), gaps), gaps };
}

/** Fetch official HTML transiently; persist only normalized, last-good JSON. No Discord calls. */
export async function refreshRaceCalendar(month: string, store: CalendarStore, options: { sources?: RaceSource[]; fetcher?: typeof fetch; now?: Date; deadline?: AbortSignal } = {}): Promise<RaceDigest> {
  // Validate the month before constructing any source URL or making requests.
  await loadRaceCalendar(month);
  const sources = options.sources ?? calendarSources(Number(month.slice(0, 4)));
  const now = options.now ?? new Date();
  const deadline = options.deadline ?? AbortSignal.timeout(18_000);
  for (let offset = 0; offset < sources.length; offset += 6) {
    await Promise.all(sources.slice(offset, offset + 6).map(async (source) => {
      const result = await researchSources(month, [source], { fetcher: options.fetcher, deadline });
      const { value: previous, invalid } = await readOverride(store, month, source);
      if (invalid) result.gaps.push(`${source.label}: invalid cached calendar ignored; using snapshot unless refresh succeeds.`);
      const success = result.events.length > 0 && !result.gaps.some((gap) => /invalid dates|Coverage could not be verified/.test(gap));
      const baseline = Number(month.slice(0, 4)) === snapshot2027.year ? snapshot2027.sources.find((entry) => entry.id === source.id) : undefined;
      const record: CalendarOverride = {
        schemaVersion: 1, month, sourceUrl: source.url, checkedAt: now.toISOString(),
        verifiedAt: success ? now.toISOString() : previous?.verifiedAt ?? null,
        status: success ? 'ok' : 'failed',
        events: success ? result.events.map((event) => ({ ...event, verification: 'official-calendar' })) : previous?.events ?? structuredClone((baseline?.events as RaceEvent[] | undefined ?? []).filter((event) => event.startDate.slice(0, 7) <= month && event.endDate.slice(0, 7) >= month)),
        gaps: success ? result.gaps : [...result.gaps, `${source.label}: no complete nonempty target-month refresh; last-good calendar retained.`],
      };
      await store.put(key(month, source.id), JSON.stringify(record));
    }));
  }
  return loadRaceCalendar(month, store, now);
}
