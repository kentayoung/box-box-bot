import { DiscordError, discordRequest } from './discord.js';
import type { RaceMessage } from './monthly-races.js';

export interface IntentRow {
  channelVersion: number;
  channelId: string;
  status: 'pending' | 'posted';
  attempted: boolean;
  messageId: string | null;
  /** @deprecated Retained for SQLite compatibility only; never sent or used for lookup. */
  footerMarker?: string;
  updatedAt: string;
}

export interface PostStorage {
  get(channelVersion: number): Promise<IntentRow | undefined>;
  put(row: IntentRow): Promise<void>;
}

export interface DeliveryDiscordClient {
  create(channelId: string, body: unknown): Promise<{ id: string }>;
  edit(channelId: string, messageId: string, body: unknown): Promise<void>;
}

export interface DeliverInput {
  channelId: string;
  channelVersion: number;
  message: RaceMessage;
}

export interface DeliverResult {
  status: 'posted' | 'failed';
  messageId?: string;
  error?: string;
}

const AMBIGUOUS_CREATE_ERROR = 'Monthly create was attempted but no message ID was durably saved; refusing another create. An operator must inspect the destination channel and save the confirmed message ID in the delivery intent in Durable Object SQLite storage, or reset the intent only after confirming no message exists. Retrying alone will not recover this post.';

export async function deliverMonthlyPost(storage: PostStorage, discord: DeliveryDiscordClient, input: DeliverInput): Promise<DeliverResult> {
  const now = new Date().toISOString();
  const body = input.message;
  let row = await storage.get(input.channelVersion);
  if (!row) {
    row = { channelVersion: input.channelVersion, channelId: input.channelId, status: 'pending', attempted: false, messageId: null, updatedAt: now };
  }

  if (row.status === 'posted' && row.messageId) {
    try {
      await discord.edit(input.channelId, row.messageId, body);
      return { status: 'posted', messageId: row.messageId };
    } catch (error) {
      if (error instanceof DiscordError && error.status === 404) {
        row = { ...row, status: 'pending', attempted: false, messageId: null, channelId: input.channelId, updatedAt: now };
        await storage.put(row);
        // Explicit deletion permits a fresh create intent.
      } else {
        return { status: 'failed', error: error instanceof Error ? error.message : String(error) };
      }
    }
  }

  if (!row.attempted) {
    row = { ...row, channelId: input.channelId, attempted: true, updatedAt: now };
    await storage.put(row); // persist intent BEFORE the Discord create attempt
    try {
      const created = await discord.create(input.channelId, body);
      row = { ...row, status: 'posted', messageId: created.id, updatedAt: new Date().toISOString() };
      await storage.put(row);
      return { status: 'posted', messageId: created.id };
    } catch {
      // The create may have landed even if its response or ID persistence failed.
      // Without a durable message ID, never retry the POST or guess via history.
      return { status: 'failed', error: AMBIGUOUS_CREATE_ERROR };
    }
  }

  return { status: 'failed', error: AMBIGUOUS_CREATE_ERROR };
}

interface MinimalSqlStorage {
  exec(query: string, ...bindings: unknown[]): Iterable<Record<string, unknown>>;
}

export function createSqlitePostStorage(sql: MinimalSqlStorage): PostStorage {
  // Keep the legacy NOT NULL column so existing stores need no migration/reset.
  sql.exec(`CREATE TABLE IF NOT EXISTS intents (
    channel_version INTEGER PRIMARY KEY,
    channel_id TEXT NOT NULL,
    status TEXT NOT NULL,
    attempted INTEGER NOT NULL DEFAULT 0,
    message_id TEXT,
    footer_marker TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  return {
    async get(channelVersion) {
      const rows = [...sql.exec('SELECT channel_version, channel_id, status, attempted, message_id, footer_marker, updated_at FROM intents WHERE channel_version = ?', channelVersion)];
      const row = rows[0];
      if (!row) return undefined;
      return {
        channelVersion: Number(row.channel_version),
        channelId: String(row.channel_id),
        status: row.status as 'pending' | 'posted',
        attempted: Boolean(row.attempted),
        messageId: row.message_id === null || row.message_id === undefined ? null : String(row.message_id),
        footerMarker: String(row.footer_marker),
        updatedAt: String(row.updated_at),
      };
    },
    async put(row) {
      sql.exec(
        `INSERT INTO intents (channel_version, channel_id, status, attempted, message_id, footer_marker, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(channel_version) DO UPDATE SET
           channel_id = excluded.channel_id,
           status = excluded.status,
           attempted = excluded.attempted,
           message_id = excluded.message_id,
           footer_marker = excluded.footer_marker,
           updated_at = excluded.updated_at`,
        row.channelVersion,
        row.channelId,
        row.status,
        row.attempted ? 1 : 0,
        row.messageId,
        row.footerMarker ?? '',
        row.updatedAt,
      );
    },
  };
}

export function createDiscordDeliveryClient(token: string): DeliveryDiscordClient {
  return {
    async create(channelId, body) {
      return discordRequest<{ id: string }>(token, `/channels/${channelId}/messages`, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    },
    async edit(channelId, messageId, body) {
      await discordRequest(token, `/channels/${channelId}/messages/${messageId}`, { method: 'PATCH', body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    },
  };
}

interface DurableState {
  storage: { sql: MinimalSqlStorage };
  blockConcurrencyWhile(callback: () => Promise<void>): Promise<void>;
}

interface DeliveryEnv {
  DISCORD_TOKEN: string;
}

interface DeliverRequestBody {
  guildId?: unknown;
  month?: unknown;
  channelId?: unknown;
  channelVersion?: unknown;
  message?: RaceMessage;
}

function isValidBody(body: DeliverRequestBody): body is { guildId: string; month: string; channelId: string; channelVersion: number; message: RaceMessage } {
  return typeof body.guildId === 'string' && body.guildId.length > 0
    && typeof body.month === 'string' && /^\d{4}-\d{2}$/.test(body.month)
    && typeof body.channelId === 'string' && body.channelId.length > 0
    && typeof body.channelVersion === 'number' && Number.isInteger(body.channelVersion)
    && !!body.message && Array.isArray(body.message.embeds);
}

/**
 * One MonthlyRacePosts Durable Object instance exists per guild+target-month
 * (callers key the instance with idFromName(`${guildId}:${month}`)). All
 * fetch() calls against a single instance are serialized through an internal
 * queue so concurrent delivery requests for the same guild/month can never
 * race into two Discord creates.
 */
export class MonthlyRacePosts {
  private readonly storage: PostStorage;
  private readonly discord: DeliveryDiscordClient;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly ctx: DurableState, env: DeliveryEnv) {
    this.discord = createDiscordDeliveryClient(env.DISCORD_TOKEN);
    let storage!: PostStorage;
    // blockConcurrencyWhile ensures schema setup finishes before any fetch is handled.
    void this.ctx.blockConcurrencyWhile(async () => {
      storage = createSqlitePostStorage(this.ctx.storage.sql);
    });
    this.storage = {
      get: (channelVersion) => storage.get(channelVersion),
      put: (row) => storage.put(row),
    };
  }

  async fetch(input: string | Request, init?: RequestInit): Promise<Response> {
    const request = typeof input === 'string' ? new Request(input, init) : input;
    // Serialize all delivery requests against this instance: only one runs at a time.
    const result = this.queue.then(() => this.handle(request));
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async handle(request: Request): Promise<Response> {
    let body: DeliverRequestBody;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: 'invalid JSON body' }, { status: 400 });
    }
    if (!isValidBody(body)) {
      return Response.json({ error: 'request must include guildId, month (YYYY-MM), channelId, channelVersion and a rendered message with embeds' }, { status: 400 });
    }
    const result = await deliverMonthlyPost(this.storage, this.discord, {
      channelId: body.channelId,
      channelVersion: body.channelVersion,
      message: body.message,
    });
    if (result.status === 'failed') return Response.json({ error: result.error }, { status: 502 });
    return Response.json({ messageId: result.messageId });
  }
}
