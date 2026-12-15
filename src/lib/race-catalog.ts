import type { DiscordInteraction } from '../types.js';
import type { RaceEvent, WatchedRaceSource } from './race-types.js';

type Env = { CONFIG: KVNamespace; TAVILY_API_KEY?: string; GEMINI_API_KEY?: string };
function setupInstructions(env: Env): string {
  const missing = (['TAVILY_API_KEY', 'GEMINI_API_KEY'] as const).filter((name) => !env[name]?.trim());
  if (!missing.length) return '';
  return `Set missing secrets securely from the project directory: ${missing.map((name) => `\`npx wrangler secret put ${name}\``).join('; ')}. Tavily search setup: https://docs.tavily.com/documentation/quickstart. Never send API keys in Discord or chat.`;
}
interface Catalog { events: (RaceEvent & { id: string })[]; sources: WatchedRaceSource[]; hiddenSeries: string[] }
const validTitle = (value: string) => value.trim().length > 0 && value.length <= 100 && !/[\u0000-\u001f\u007f]/.test(value);
function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function publicUrl(value: string, noPorts = false): string | undefined {
  if (value.length > 500 || !/^https:\/\//i.test(value) || /[\s\\<>`]/.test(value) || /%(?![0-9a-f]{2})/i.test(value)) return;
  const authority = value.slice(8).split(/[/?#]/, 1)[0];
  if (!authority || /[%@]/.test(authority) || (noPorts && authority.includes(':'))) return;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.username || url.password || url.port || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/i.test(host) || /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid|onion)$/.test(host)) return;
    url.hash = '';
    return url.href;
  } catch { return; }
}
const safeTitle = (value: string) => value.replace(/@/g, '@\u200b').replace(/[<>]/g, '').replace(/([\\`*_{}[\]()#+.!|>~-])/g, '\\$1');
const key = (guildId: string) => `monthly:catalog:${guildId}`;
const refresh = 'Historical messages are unchanged. Use /races post for the target month to refresh it.';

const SERIES_ALIASES: Record<string, string> = {
  f1: 'F1', formula1: 'F1',
  imsa: 'IMSA', weathertech: 'IMSA',
  wec: 'WEC',
  gtwcregional: 'GTWCregional',
  igtc: 'IGTC',
  nascarcup: 'NASCARCup',
  indycar: 'IndyCar',
  '24hseries': '24HSeries',
  nurb24: 'Nurb24', nurburgring24: 'Nurb24',
};
export function normalizeSeriesKey(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  const compact = trimmed.toLowerCase().replace(/[^a-z0-9]/g, '');
  return SERIES_ALIASES[compact] ?? trimmed;
}
export function filterVisibleRaceEvents<T extends { series: string }>(events: T[], hiddenSeries: string[]): T[] {
  const hidden = new Set(hiddenSeries.map((entry) => normalizeSeriesKey(entry)));
  const result: T[] = [];
  for (const event of events) {
    const affiliations = event.series.split(' / ');
    const visible = affiliations.filter((affiliation) => !hidden.has(normalizeSeriesKey(affiliation)));
    if (visible.length === 0) continue;
    result.push(visible.length === affiliations.length ? event : { ...event, series: visible.join(' / ') });
  }
  return result;
}

export async function loadRaceCatalog(env: Env, guildId: string): Promise<Catalog> {
  const stored = await env.CONFIG.get<Partial<Catalog>>(key(guildId), 'json');
  return { events: stored?.events ?? [], sources: stored?.sources ?? [], hiddenSeries: stored?.hiddenSeries ?? [] };
}
export async function handleRaceCatalog(interaction: DiscordInteraction, env: Env, reply: (message: string) => Promise<void>): Promise<boolean> {
  const sub = interaction.data?.options?.[0];
  const names = ['add', 'event-add', 'remove', 'list', 'source-add', 'source-remove', 'sources', 'hide', 'show', 'series-list'];
  if (!sub || !names.includes(sub.name)) return false;
  const guildId = interaction.guild_id;
  if (!guildId) { await reply('Use /races in a server.'); return true; }
  const value = (name: string) => String(sub.options?.find((option) => option.name === name)?.value ?? '');
  const catalog = await loadRaceCatalog(env, guildId);
  if (sub.name === 'list' || sub.name === 'sources') {
    const isEvents = sub.name === 'list';
    const rows = isEvents
      ? catalog.events.map((event) => `${event.id} | ${safeTitle(event.name)} | ${event.startDate}–${event.endDate} | user-confirmed`)
      : catalog.sources.map((source) => `${source.id} | ${safeTitle(source.name)} | admin-provided (unverified)`);
    let message = `${rows.length} ${isEvents ? 'events' : 'sources'}. Remove using /races ${isEvents ? 'remove' : 'source-remove'} id.\n`;
    let shown = 0;
    for (const row of rows) {
      if (message.length + row.length + 40 > 2000) break;
      message += `${row}\n`; shown++;
    }
    await reply(`${message}Omitted: ${rows.length - shown}.`);
    return true;
  }
  if (sub.name === 'series-list') {
    const known = new Set<string>(Object.values(SERIES_ALIASES));
    for (const event of catalog.events) for (const affiliation of event.series.split(' / ')) known.add(normalizeSeriesKey(affiliation));
    for (const hidden of catalog.hiddenSeries) known.add(hidden);
    const hiddenSet = new Set(catalog.hiddenSeries);
    const rows = [...known].sort().map((series) => `${safeTitle(series)} | ${hiddenSet.has(series) ? 'hidden' : 'visible'}`);
    let message = `${rows.length} known series.\n`;
    let shown = 0;
    for (const row of rows) {
      if (message.length + row.length + 40 > 2000) break;
      message += `${row}\n`; shown++;
    }
    await reply(`${message}Omitted: ${rows.length - shown}.`);
    return true;
  }
  if (sub.name === 'hide' || sub.name === 'show') {
    const seriesKey = normalizeSeriesKey(value('series'));
    if (!seriesKey) { await reply('Invalid series: provide a non-empty series name.'); return true; }
    if (sub.name === 'show') {
      catalog.hiddenSeries = catalog.hiddenSeries.filter((entry) => entry !== seriesKey);
      await env.CONFIG.put(key(guildId), JSON.stringify(catalog));
      await reply(`Showing "${safeTitle(seriesKey)}" again. ${refresh}`);
      return true;
    }
    if (!catalog.hiddenSeries.includes(seriesKey)) {
      if (catalog.hiddenSeries.length >= 100) { await reply('Hidden series limit: 100. Show a series first with /races show.'); return true; }
      catalog.hiddenSeries.push(seriesKey);
      await env.CONFIG.put(key(guildId), JSON.stringify(catalog));
    }
    await reply(`Hiding "${safeTitle(seriesKey)}". ${refresh}`);
    return true;
  }
  if (sub.name === 'remove' || sub.name === 'source-remove') {
    const list = sub.name === 'remove' ? catalog.events : catalog.sources;
    const index = list.findIndex((entry) => entry.id === value('id'));
    if (index < 0) { await reply(`ID not found. Use /races ${sub.name === 'remove' ? 'list' : 'sources'} to see saved IDs.`); return true; }
    list.splice(index, 1);
    await env.CONFIG.put(key(guildId), JSON.stringify(catalog));
    await reply(`Removed catalog entry. ${refresh}`);
    return true;
  }
  if (sub.name === 'add' || sub.name === 'source-add') {
    const instructions = setupInstructions(env);
    if (instructions) { await reply(`Series not saved. Automatic discovery requires both provider keys. ${instructions}`); return true; }
    const url = publicUrl(value('url'), true);
    if (!validTitle(value('name')) || !url) { await reply('Invalid source: use a 1–100 character name and a public HTTPS URL without credentials, ports, IP addresses or local hosts.'); return true; }
    const existing = catalog.sources.find((source) => source.url === url);
    if (!existing && catalog.sources.length >= 10) { await reply('Source limit: 10. Remove a source first with /races source-remove.'); return true; }
    if (existing) existing.name = value('name');
    else catalog.sources.push({ id: crypto.randomUUID(), name: value('name'), url });
    await env.CONFIG.put(key(guildId), JSON.stringify(catalog));
    await reply(`Saved admin-provided source, not officially verified. Research must verify its content before using dates. ${refresh}`);
    return true;
  }
  // event-add: manual, user-confirmed single event; usable without API keys.
  const startDate = value('start');
  const endDate = value('end') || startDate;
  const sourceUrl = publicUrl(value('url'));
  const watchUrl = value('watch-url') ? publicUrl(value('watch-url')) : undefined;
  const category = value('category') || 'GT';
  if (!validTitle(value('name')) || !validTitle(value('series')) || !validDate(startDate) || !validDate(endDate) || endDate < startDate || !sourceUrl || (value('watch-url') && !watchUrl) || !['GT', 'major'].includes(category)) {
    await reply('Invalid event. Use names/series of 1–100 characters, real YYYY-MM-DD dates (end on or after start), category GT or major, and public HTTPS links.'); return true;
  }
  const existing = catalog.events.find((event) => event.sourceUrl === sourceUrl && event.startDate === startDate);
  if (!existing && catalog.events.length >= 100) { await reply('Event limit: 100. Remove an event first with /races remove.'); return true; }
  const event = { id: existing?.id ?? crypto.randomUUID(), name: value('name'), series: value('series'), startDate, endDate, sourceUrl, ...(watchUrl ? { watchUrl } : {}), category: category === 'major' ? 'Major Series & Specials' as const : 'GT & Endurance' as const, verification: 'user-confirmed' as const };
  if (existing) catalog.events[catalog.events.indexOf(existing)] = event;
  else catalog.events.push(event);
  await env.CONFIG.put(key(guildId), JSON.stringify(catalog));
  const instructions = setupInstructions(env);
  await reply(`Saved user-confirmed event.${instructions ? ` No search key configured, so this event has no automatic discovery. ${instructions}` : ''} ${refresh}`);
  return true;
}
