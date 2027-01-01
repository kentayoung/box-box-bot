import { refreshRaceCalendar } from './race-calendar.js';
import type { RaceDigest, RaceEvent, WatchedRaceSource } from './race-types.js';
import { filterVisibleRaceEvents, handleRaceCatalog, loadRaceCatalog } from './race-catalog.js';
import type { DiscordInteraction } from '../types.js';

type Research = (month: string, options?: { sources: WatchedRaceSource[] }) => Promise<RaceDigest>;
class MonthlyDeliveryError extends Error {}
function defaultResearch(env: MonthlyEnv): Research {
  return async (month, options) => (await import('./race-research.js')).researchRaceMonth(month, {
    searchApiKey: env.TAVILY_API_KEY, geminiApiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL, sources: options?.sources, calendarStore: env.CONFIG,
  });
}

function mergeSavedEvents(digest: RaceDigest, saved: RaceEvent[]): RaceDigest {
  const events = [...digest.events];
  for (const event of saved) {
    if (event.startDate.slice(0, 7) > digest.month || event.endDate.slice(0, 7) < digest.month) continue;
    const duplicate = events.findIndex((entry) => entry.sourceUrl === event.sourceUrl && entry.startDate === event.startDate);
    if (duplicate >= 0) events[duplicate] = { ...event };
    else events.push({ ...event });
  }
  return { ...digest, events };
}

export async function handleRaces(interaction: DiscordInteraction, env: MonthlyEnv, reply: (message: string | RaceMessage) => Promise<void>, research?: Research, now = new Date()): Promise<void> {
  try {
    const guildId = interaction.guild_id;
    const sub = interaction.data?.options?.[0];
    if (!guildId || !sub) { await reply('Use /races in a server.'); return; }
    if (await handleRaceCatalog(interaction, env, reply)) return;
    const key = `${CONFIG_PREFIX}${guildId}`;
    const config = await env.CONFIG.get<MonthlyConfig>(key, 'json') ?? { enabled: false };
    if (sub.name === 'channel') {
      const channelId = sub.options?.find((option) => option.name === 'channel')?.value;
      if (!channelId) { await reply('Choose a channel with /races channel.'); return; }
      await env.CONFIG.put(key, JSON.stringify({ ...config, channelId: String(channelId), enabled: true, channelVersion: (config.channelVersion ?? 0) + (config.channelId !== String(channelId) ? 1 : 0) }));
      await reply(`Channel saved: <#${channelId}>. Monthly posting is on for the first at 10 AM America/Denver. Nothing posted yet; use /races post to publish now. Changing channels starts new monthly messages there; old channel history is not deleted.`);
      return;
    }
    if (sub.name === 'stop') {
      await env.CONFIG.put(key, JSON.stringify({ ...config, enabled: false }));
      await reply('Monthly posting is off. Channel settings and historical messages are preserved.');
      return;
    }
    if (sub.name === 'status') {
      await reply(`Monthly posting: ${config.enabled ? 'on' : 'off'}\nChannel: ${config.channelId ? `<#${config.channelId}>` : 'not set'}\nSchedule: first of each month, 10 AM America/Denver. Weekly settings are independent.`);
      return;
    }
    if (sub.name !== 'post' && sub.name !== 'preview' && sub.name !== 'refresh') { await reply('Unknown /races subcommand.'); return; }
    if (sub.name === 'post' && !config.channelId) { await reply('Set a channel with /races channel first.'); return; }
    const target = sub.options?.find((option) => option.name === 'month')?.value === 'next' ? 'next' : 'this';
    const month = raceMonth(now, target);
    if (sub.name === 'refresh') {
      const refreshed = await refreshRaceCalendar(month, env.CONFIG);
      await reply(`Refreshed ${month}. Saved normalized calendars only; nothing posted or edited. Read at ${refreshed.checkedAt}. Data age: ${refreshed.dataAge} Failed/empty sources retain last-good data. Use /races preview for per-source age and coverage gaps.`);
      return;
    }
    const catalog = await loadRaceCatalog(env, guildId);
    const loader = research ?? defaultResearch(env);
    const result = catalog.sources.length ? await loader(month, { sources: catalog.sources }) : await loader(month);
    const merged = mergeSavedEvents(result, catalog.events);
    const digest = { ...merged, events: filterVisibleRaceEvents(merged.events, catalog.hiddenSeries) };
    if (digest.month !== month) throw new Error('Research returned a different month');
    if (sub.name === 'preview') {
      await reply(renderRaceDigest(digest));
    } else {
      await postRaceDigest(env, guildId, digest);
      await reply(`Updated ${month} in <#${config.channelId}>. Checked ${digest.checkedAt}; coverage gaps: ${digest.gaps.length}.`);
    }
  } catch (error) {
    console.error('monthly races command failed:', error);
    if (error instanceof MonthlyDeliveryError) {
      await reply(error.message);
      return;
    }
    if (interaction.data?.options?.[0]?.name === 'refresh') {
      await reply("Couldn't finish saving the calendar refresh. Some source checks may have been saved. No public message was posted or edited. Retry /races refresh, then preview to inspect retained data and coverage gaps.");
      return;
    }
    await reply("Couldn't complete that right now. A post may be partially updated. Retry /races post for the same month to resume; check channel permissions if it keeps failing.");
  }
}

const CONFIG_PREFIX = 'monthly:guild:';
interface MonthlyConfig { channelId?: string; enabled: boolean; channelVersion?: number }

export async function postRaceDigest(env: MonthlyEnv, guildId: string, digest: RaceDigest): Promise<void> {
  const config = await env.CONFIG.get<MonthlyConfig>(`${CONFIG_PREFIX}${guildId}`, 'json');
  if (!config?.channelId) throw new Error('Set a channel with /races channel first');
  if (!env.MONTHLY_POSTS) throw new Error('MONTHLY_POSTS binding required; delivery disabled');
  const key = `${guildId}:${digest.month}`;
  const stub = env.MONTHLY_POSTS.get(env.MONTHLY_POSTS.idFromName(key));
  const response = await stub.fetch('https://monthly.internal/deliver', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ guildId, month: digest.month, channelId: config.channelId, channelVersion: config.channelVersion ?? 0, message: renderRaceDigest(digest, { includeCoverage: false }) }),
  });
  if (!response.ok) throw new MonthlyDeliveryError('Monthly delivery blocked. If a create was attempted without a saved message ID, an operator must inspect the destination channel and save the confirmed message ID in the delivery intent in Durable Object SQLite storage, or reset the intent only after confirming no message exists. Retrying alone will not recover an attempted create without a saved ID. Existing saved IDs can be retried for edits; check channel permissions.');
}

export interface RaceMessage {
  content: string;
  embeds: { title: string; description: string; color: number }[];
  allowed_mentions: { parse: string[] };
}

function displayText(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/\u2014/g, ',').replace(/([\\`*_~\[\]<>|])/g, '\\$1');
}

function linkUrl(value: string): string {
  return value.replace(/[()\s<>]/g, (character) => encodeURIComponent(character));
}

function eventDates(start: string, end: string): string {
  const format = (value: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));
  const year = start.slice(0, 4);
  if (start === end) return `${format(start)}, ${year}`;
  if (year !== end.slice(0, 4)) return `${format(start)}, ${year} – ${format(end)}, ${end.slice(0, 4)}`;
  if (start.slice(0, 7) === end.slice(0, 7)) return `${format(start)}–${Number(end.slice(8))}, ${year}`;
  return `${format(start)} – ${format(end)}, ${year}`;
}

function boundedLines(lines: string[], limit: number): string {
  const shown: string[] = [];
  let length = 0;
  for (const line of lines) {
    if (length + line.length + 100 > limit) break;
    shown.push(line);
    length += line.length + 1;
  }
  if (shown.length < lines.length) shown.push(`… ${lines.length - shown.length} additional items omitted from this single-message summary.`);
  return shown.join('\n');
}

export function renderRaceDigest(digest: RaceDigest, { includeCoverage = true }: { includeCoverage?: boolean } = {}): RaceMessage {
  const monthLabel = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${digest.month}-01T00:00:00Z`));
  const title = `Real-world races · ${monthLabel}`;
  const coverageTitle = 'Checked sources & coverage';
  const calendars = [...new Set(digest.events.map((event) => event.sourceUrl))];
  const gapLines = digest.gaps.map((gap) => `- ${displayText(gap)}`);
  const calendarLines = calendars.map((url, index) => `[Calendar ${index + 1}](${linkUrl(url)})`);
  const coverage = `Checked: ${digest.checkedAt}\n${digest.dataAge ? `Data age: ${digest.dataAge}\n` : ''}Dates are event dates/weekends, not race start times. User-confirmed dates are not independently verified.\n\n**Coverage gaps**\n${gapLines.length ? boundedLines(gapLines, 1700) : 'None reported; coverage is not exhaustive.'}\n\n**Official calendars / saved sources**\n${calendarLines.length ? boundedLines(calendarLines, 800) : 'No calendar links verified; see coverage gaps above.'}`;
  const budget = Math.min(4096, 6000 - title.length - (includeCoverage ? coverageTitle.length + coverage.length : 0));
  const ordered = [...digest.events].sort((a, b) => Number(b.category === 'GT & Endurance') - Number(a.category === 'GT & Endurance') || a.startDate.localeCompare(b.startDate) || a.name.localeCompare(b.name));
  let description = '';
  let shown = 0;
  let category = '';
  for (const event of ordered) {
    const dates = eventDates(event.startDate, event.endDate);
    const sourceLabel = event.verification === 'user-confirmed' ? 'Saved source' : event.verification === 'source-excerpt' ? 'Retrieved source' : 'Official source';
    const verification = event.verification === 'user-confirmed' ? ' · User-confirmed' : event.verification === 'source-excerpt' ? ' · Source excerpt checked' : '';
    const block = `${category !== event.category ? `__**${event.category}**__\n` : ''}**${displayText(event.name)}** · ${displayText(event.series)}\n${dates}${event.venue ? ` · ${displayText(event.venue)}` : ''}${event.provisional ? ' · Provisional' : ''}${verification}\n[${sourceLabel}](${linkUrl(event.sourceUrl)})${event.watchUrl ? ` · [${displayText(event.watchLabel ?? 'Watch information')}](${linkUrl(event.watchUrl)})` : ''}`;
    // Reserve room for a truthful omission count; never split an event from its citation.
    if (description.length + block.length + 120 > budget) break;
    description += `${description ? '\n\n' : ''}${block}`;
    category = event.category;
    shown++;
  }
  if (!digest.events.length) description = 'No verified events found for this month. This does not mean no races are scheduled.';
  if (shown < digest.events.length) description += `\n\nOmitted: ${digest.events.length - shown} events. See official calendars for additional coverage.`;
  if (description.length > budget) throw new Error('Coverage leaves insufficient room for the digest');
  return { content: '', embeds: [{ title, description, color: 0x1f6feb }, ...(includeCoverage ? [{ title: coverageTitle, description: coverage, color: 0x1f6feb }] : [])], allowed_mentions: { parse: [] } };
}

export async function syncMonthlyGuilds(env: MonthlyEnv, scheduledAt: Date, research?: Research): Promise<void> {
  const month = raceMonth(scheduledAt);
  const loader = research ?? defaultResearch(env);
  const digests = new Map<string, RaceDigest>();
  let cursor: string | undefined;
  do {
    const page = await env.CONFIG.list({ prefix: CONFIG_PREFIX, ...(cursor ? { cursor } : {}) });
    for (const { name } of page.keys) {
      const config = await env.CONFIG.get<MonthlyConfig>(name, 'json');
      if (!config?.enabled || !config.channelId) continue;
      const guildId = name.slice(CONFIG_PREFIX.length);
      try {
        const catalog = await loadRaceCatalog(env, guildId);
        const cacheKey = JSON.stringify(catalog.sources);
        let result = digests.get(cacheKey);
        if (!result) {
          result = catalog.sources.length ? await loader(month, { sources: catalog.sources }) : await loader(month);
          digests.set(cacheKey, result);
        }
        if (result.month !== month) throw new Error('Research returned a different month');
        const merged = mergeSavedEvents(result, catalog.events);
        await postRaceDigest(env, guildId, { ...merged, events: filterVisibleRaceEvents(merged.events, catalog.hiddenSeries) });
      } catch (error) { console.error(`monthly races failed for guild ${guildId}:`, error); }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
}

export interface MonthlyEnv {
  CONFIG: KVNamespace;
  MONTHLY_POSTS?: DurableObjectNamespace;
  DISCORD_TOKEN: string;
  TAVILY_API_KEY?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

export function raceMonth(now: Date, target: 'this' | 'next' = 'this'): string {
  const parts = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: '2-digit', timeZone: 'America/Denver' }).formatToParts(now);
  const year = Number(parts.find((part) => part.type === 'year')!.value);
  const month = Number(parts.find((part) => part.type === 'month')!.value);
  const shifted = new Date(Date.UTC(year, month - 1 + (target === 'next' ? 1 : 0), 1));
  return shifted.toISOString().slice(0, 7);
}
