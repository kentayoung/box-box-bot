import type { RaceDigest, RaceEvent, RaceSource } from './race-types.js';
import { OFFICIAL_HOSTS } from './race-types.js';

const OFFICIAL_HOSTS_SET = new Set<string>(OFFICIAL_HOSTS);
const MAX_BYTES = 2_000_000;

function officialUrl(value: string): URL {
  const url = new URL(value);
  const host = url.hostname.replace(/^www\./, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !OFFICIAL_HOSTS_SET.has(host)) {
    throw new Error('untrusted official source URL');
  }
  return url;
}

async function fetchPage(value: string, fetcher: typeof fetch, deadline: AbortSignal): Promise<{ html: string; url: string }> {
  const original = officialUrl(value);
  let url = original;
  const signal = AbortSignal.any([AbortSignal.timeout(6_000), deadline]);
  for (let redirects = 0; redirects <= 3; redirects++) {
    signal.throwIfAborted();
    const response = await fetcher(url.href, { redirect: 'manual', signal, headers: { Accept: 'text/html', 'User-Agent': 'BoxBoxBot/0.1 (official racing calendar digest)' } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error('redirect without destination');
      url = officialUrl(new URL(location, url).href);
      if (original.pathname.replace(/\/$/, '') && /^\/(?:en\/?)?$/.test(url.pathname)) throw new Error('calendar redirected to homepage');
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status}`);
    }
    if (!response.headers.get('content-type')?.includes('text/html')) {
      await response.body?.cancel();
      throw new Error('source was not HTML');
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('empty source body');
    const decoder = new TextDecoder();
    let length = 0;
    let html = '';
    try {
      while (true) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        length += chunk.byteLength;
        if (length > MAX_BYTES) throw new Error('source exceeds size limit');
        html += decoder.decode(chunk, { stream: true });
      }
      html += decoder.decode();
    } finally {
      await reader.cancel();
    }
    return { html, url: url.href };
  }
  throw new Error('too many redirects');
}

function validDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

export function validRaceEvent(value: unknown): value is RaceEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as RaceEvent;
  try {
    officialUrl(event.sourceUrl);
    return typeof event.name === 'string' && event.name.trim().length > 0 &&
      typeof event.series === 'string' && event.series.trim().length > 0 &&
      (event.category === 'GT & Endurance' || event.category === 'Major Series & Specials') &&
      typeof event.startDate === 'string' && typeof event.endDate === 'string' &&
      validDate(event.startDate) && validDate(event.endDate) && event.startDate <= event.endDate &&
      [event.venue, event.watchUrl, event.watchLabel, event.evidence].every((entry) => entry === undefined || typeof entry === 'string');
  } catch { return false; }
}

function eventKey(event: RaceEvent): string {
  const name = event.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const special = /24.*spa|spa.*24/.test(name) ? 'spa24' : /24.*nurburgring|nurburgring.*24/.test(name) ? 'nurburgring24' : /le mans/.test(name) ? 'lemans' : '';
  return special ? `${event.startDate.slice(0, 4)}:${special}` : `${event.startDate}:${event.endDate}:${name.replace(/[^a-z0-9]/g, '')}`;
}

export function mergeRaceEvents(events: RaceEvent[], gaps: string[]): RaceEvent[] {
  const unique = new Map<string, RaceEvent>();
  for (const original of events) {
    const event = { ...original };
    const key = eventKey(event);
    const previous = unique.get(key);
    if (!previous) unique.set(key, event);
    else if (previous.startDate !== event.startDate || previous.endDate !== event.endDate) {
      previous.provisional = true;
      const affiliations = new Set([...previous.series.split(' / '), ...event.series.split(' / ')]);
      previous.series = [...affiliations].join(' / ');
      if (!previous.watchUrl && event.watchUrl) {
        previous.watchUrl = event.watchUrl;
        previous.watchLabel = event.watchLabel;
      }
      gaps.push(`${event.name}: official sources disagree on exact dates (${previous.startDate}..${previous.endDate} vs ${event.startDate}..${event.endDate}); showing ${previous.startDate}..${previous.endDate} as provisional pending confirmation.`);
    } else {
      const affiliations = new Set([...previous.series.split(' / '), ...event.series.split(' / ')]);
      previous.series = [...affiliations].join(' / ');
      if (!previous.watchUrl && event.watchUrl) {
        previous.watchUrl = event.watchUrl;
        previous.watchLabel = event.watchLabel;
      }
    }
  }
  return [...unique.values()];
}

export async function researchSources(month: string, sources: RaceSource[], options: { fetcher?: typeof fetch; deadline?: AbortSignal } = {}): Promise<RaceDigest> {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month)) throw new Error('Invalid target month');
  const fetcher = options.fetcher ?? fetch;
  const deadline = options.deadline ?? AbortSignal.timeout(18_000);
  const year = Number(month.slice(0, 4));
  const lastDate = new Date(Date.UTC(year, Number(month.slice(5)), 0)).toISOString().slice(0, 10);
  const results: { events: RaceEvent[]; gaps: string[] }[] = [];
  for (let offset = 0; offset < sources.length; offset += 6) {
    results.push(...await Promise.all(sources.slice(offset, offset + 6).map(async (source) => {
      const events: RaceEvent[] = [];
      const gaps: string[] = [];
      try {
        const page = await fetchPage(source.url, fetcher, deadline);
        const parsed = source.parse(page.html, page.url, year);
        if (parsed.length === 0) throw new Error('no event records verified; calendar layout or season may have changed');
        if (parsed.length > 200) throw new Error('unexpected calendar size');
        for (const event of parsed) {
          try {
            officialUrl(event.sourceUrl);
            if (!validRaceEvent(event)) throw new Error('invalid event record');
            const verified = { ...event };
            if (verified.watchUrl) {
              try { officialUrl(verified.watchUrl); }
              catch {
                delete verified.watchUrl;
                delete verified.watchLabel;
                gaps.push(`${source.label}: untrusted watch link omitted.`);
              }
            }
            if (event.startDate <= lastDate && event.endDate >= `${month}-01`) events.push(verified);
          } catch {
            gaps.push(`${source.label}: an event had invalid dates or an untrusted source link and was omitted.`);
          }
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'source unavailable';
        gaps.push(`${source.label}: ${reason}. Coverage could not be verified.`);
      }
      return { events, gaps };
    })));
  }
  const gaps = results.flatMap((result) => result.gaps);
  const unique = new Map(mergeRaceEvents(results.flatMap((result) => result.events), gaps).map((event) => [eventKey(event), event]));
  const watchUrls = [...new Set([...unique.values()].flatMap((event) => event.watchUrl ? [event.watchUrl] : []))];
  const unavailable = new Set<string>();
  for (let offset = 0; offset < watchUrls.length; offset += 6) {
    await Promise.all(watchUrls.slice(offset, offset + 6).map(async (url) => {
      try {
        await fetchPage(url, fetcher, deadline);
      } catch {
        unavailable.add(url);
      }
    }));
  }
  for (const event of unique.values()) {
    if (event.watchUrl && unavailable.has(event.watchUrl)) {
      delete event.watchUrl;
      delete event.watchLabel;
      gaps.push(`${event.series}: official watch page unavailable; watch link omitted.`);
    }
  }
  return { month, checkedAt: new Date().toISOString(), events: [...unique.values()], gaps: [...new Set(gaps)] };
}
