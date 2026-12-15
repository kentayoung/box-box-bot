import { describe, expect, it, vi } from 'vitest';
import { DiscordError } from './discord.js';
import { createSqlitePostStorage, deliverMonthlyPost, MonthlyRacePosts, type DeliveryDiscordClient, type PostStorage } from './monthly-delivery.js';
import type { RaceMessage } from './monthly-races.js';

const message = (): RaceMessage => ({ content: '', embeds: [{ title: 'Real-world races', description: 'fixture', color: 1 }], allowed_mentions: { parse: [] } });

function memoryStorage(): PostStorage {
  const rows = new Map<number, Parameters<PostStorage['put']>[0]>();
  return {
    async get(channelVersion) { return rows.get(channelVersion) ? structuredClone(rows.get(channelVersion)!) : undefined; },
    async put(row) { rows.set(row.channelVersion, structuredClone(row)); },
  };
}

function fakeDiscord(overrides: Partial<DeliveryDiscordClient> = {}): DeliveryDiscordClient {
  return {
    create: vi.fn().mockResolvedValue({ id: 'created-1' }),
    edit: vi.fn().mockResolvedValue(undefined),
    listRecent: vi.fn().mockResolvedValue([]),
    selfId: vi.fn().mockResolvedValue('bot-self'),
    ...overrides,
  };
}

const baseInput = { channelId: 'channel', channelVersion: 0, footerMarker: 'box-box-monthly:guild:2028-02:channel:v0', message: message() };

describe('deliverMonthlyPost', () => {
  it('creates once for a fresh intent', async () => {
    const storage = memoryStorage();
    const discord = fakeDiscord();
    const result = await deliverMonthlyPost(storage, discord, baseInput);
    expect(result).toEqual({ status: 'posted', messageId: 'created-1' });
    expect(discord.create).toHaveBeenCalledTimes(1);
  });

  it('persists the intent before attempting the Discord create', async () => {
    const storage = memoryStorage();
    let sawAttemptedBeforeCreate = false;
    const discord = fakeDiscord({
      create: vi.fn().mockImplementation(async () => {
        const row = await storage.get(0);
        sawAttemptedBeforeCreate = row?.attempted === true && row.messageId === null;
        return { id: 'created-1' };
      }),
    });
    await deliverMonthlyPost(storage, discord, baseInput);
    expect(sawAttemptedBeforeCreate).toBe(true);
  });

  it('edits the existing message on a later delivery for the same intent', async () => {
    const storage = memoryStorage();
    const discord = fakeDiscord();
    await deliverMonthlyPost(storage, discord, baseInput);
    await deliverMonthlyPost(storage, discord, baseInput);
    expect(discord.create).toHaveBeenCalledTimes(1);
    expect(discord.edit).toHaveBeenCalledTimes(1);
    expect(discord.edit).toHaveBeenCalledWith('channel', 'created-1', expect.anything());
  });

  it('fails closed on a lost POST response (write failure after POST) without retaining a second create, then reconciles via marker on retry', async () => {
    const storage = memoryStorage();
    // Simulate: Discord actually created the message, but our response handling/storage write failed.
    const discord = fakeDiscord({ create: vi.fn().mockRejectedValue(new Error('network timeout after send')) });
    const first = await deliverMonthlyPost(storage, discord, baseInput);
    expect(first.status).toBe('failed');
    expect(discord.create).toHaveBeenCalledTimes(1);

    // New instance / restart: storage is durable, still shows attempted=true, messageId=null.
    const row = await storage.get(0);
    expect(row).toMatchObject({ attempted: true, messageId: null, status: 'pending' });

    // Retry past any nonce window: must reconcile by listing channel history, not POST again.
    const reconcileDiscord = fakeDiscord({
      create: vi.fn(),
      listRecent: vi.fn().mockResolvedValue([
        { id: 'found-1', author: { id: 'bot-self' }, embeds: [{ footer: { text: baseInput.footerMarker } }] },
      ]),
    });
    const second = await deliverMonthlyPost(storage, reconcileDiscord, baseInput);
    expect(second).toEqual({ status: 'posted', messageId: 'found-1' });
    expect(reconcileDiscord.create).not.toHaveBeenCalled();
    expect(reconcileDiscord.edit).toHaveBeenCalledWith('channel', 'found-1', expect.anything());
  });

  it('fails closed with no send when an ambiguous intent cannot be reconciled (marker not found)', async () => {
    const storage = memoryStorage();
    await storage.put({ channelVersion: 0, channelId: 'channel', status: 'pending', attempted: true, messageId: null, footerMarker: baseInput.footerMarker, updatedAt: new Date().toISOString() });
    const discord = fakeDiscord({ listRecent: vi.fn().mockResolvedValue([]) });
    const result = await deliverMonthlyPost(storage, discord, baseInput);
    expect(result.status).toBe('failed');
    expect(result.error).toMatch(/operator reconciliation/i);
    expect(discord.create).not.toHaveBeenCalled();
  });

  it('bounds reconciliation history reads to a limited number of pages', async () => {
    const storage = memoryStorage();
    await storage.put({ channelVersion: 0, channelId: 'channel', status: 'pending', attempted: true, messageId: null, footerMarker: baseInput.footerMarker, updatedAt: new Date().toISOString() });
    const fullPage = Array.from({ length: 100 }, (_, i) => ({ id: `msg-${i}`, author: { id: 'someone-else' }, embeds: [] }));
    const listRecent = vi.fn().mockResolvedValue(fullPage);
    const discord = fakeDiscord({ listRecent });
    await deliverMonthlyPost(storage, discord, baseInput);
    expect(listRecent).toHaveBeenCalledTimes(3);
    expect(discord.create).not.toHaveBeenCalled();
  });

  it('returns a bounded error for 403/500 Discord failures without throwing raw errors to callers', async () => {
    const storage = memoryStorage();
    const discord = fakeDiscord({ create: vi.fn().mockRejectedValue(new DiscordError(403, 'forbidden')) });
    const result = await deliverMonthlyPost(storage, discord, baseInput);
    expect(result.status).toBe('failed');
    expect(typeof result.error).toBe('string');
  });

  it('treats a 404 on an existing posted message as an explicit deletion and allows one fresh replacement post', async () => {
    const storage = memoryStorage();
    const discord = fakeDiscord();
    await deliverMonthlyPost(storage, discord, baseInput); // posted: created-1
    const discordAfterDelete = fakeDiscord({
      edit: vi.fn().mockRejectedValue(new DiscordError(404, 'unknown message')),
      create: vi.fn().mockResolvedValue({ id: 'replacement-1' }),
    });
    const result = await deliverMonthlyPost(storage, discordAfterDelete, baseInput);
    expect(result).toEqual({ status: 'posted', messageId: 'replacement-1' });
    expect(discordAfterDelete.create).toHaveBeenCalledTimes(1);
  });

  it('starts a new intent on an explicit channel change while leaving old-channel history alone', async () => {
    const storage = memoryStorage();
    const discord = fakeDiscord();
    await deliverMonthlyPost(storage, discord, { ...baseInput, channelId: 'old-channel', channelVersion: 0, footerMarker: 'box-box-monthly:guild:2028-02:old-channel:v0' });
    const newChannelDiscord = fakeDiscord({ create: vi.fn().mockResolvedValue({ id: 'new-channel-post' }) });
    const result = await deliverMonthlyPost(storage, newChannelDiscord, { ...baseInput, channelId: 'new-channel', channelVersion: 1, footerMarker: 'box-box-monthly:guild:2028-02:new-channel:v1' });
    expect(result).toEqual({ status: 'posted', messageId: 'new-channel-post' });
    const oldRow = await storage.get(0);
    expect(oldRow).toMatchObject({ channelId: 'old-channel', messageId: 'created-1' });
  });

  it('keeps separate months as fully independent intents', async () => {
    const februaryStorage = memoryStorage();
    const marchStorage = memoryStorage();
    const discord = fakeDiscord();
    await deliverMonthlyPost(februaryStorage, discord, baseInput);
    await deliverMonthlyPost(marchStorage, discord, { ...baseInput, footerMarker: 'box-box-monthly:guild:2028-03:channel:v0' });
    expect(await februaryStorage.get(0)).toMatchObject({ messageId: 'created-1' });
    expect(await marchStorage.get(0)).toMatchObject({ messageId: 'created-1' });
  });

  it('rejects a digest that would leave no room for the reconciliation footer marker', async () => {
    const storage = memoryStorage();
    const discord = fakeDiscord();
    const huge = { ...message(), embeds: [{ title: 't', description: 'x'.repeat(5990), color: 1 }] };
    await expect(deliverMonthlyPost(storage, discord, { ...baseInput, message: huge })).rejects.toThrow(/budget/i);
    expect(discord.create).not.toHaveBeenCalled();
  });
});

describe('createSqlitePostStorage', () => {
  it('round-trips an intent row through exec-based SQL calls', async () => {
    const rows = new Map<number, Record<string, unknown>>();
    const sql = {
      exec: vi.fn((query: string, ...args: unknown[]) => {
        if (query.startsWith('CREATE')) return [];
        if (query.startsWith('SELECT')) {
          const row = rows.get(args[0] as number);
          return row ? [row] : [];
        }
        const [channelVersion, channelId, status, attempted, messageId, footerMarker, updatedAt] = args;
        rows.set(channelVersion as number, { channel_version: channelVersion, channel_id: channelId, status, attempted, message_id: messageId, footer_marker: footerMarker, updated_at: updatedAt });
        return [];
      }),
    };
    const storage = createSqlitePostStorage(sql);
    expect(await storage.get(0)).toBeUndefined();
    await storage.put({ channelVersion: 0, channelId: 'channel', status: 'posted', attempted: true, messageId: 'msg', footerMarker: 'marker', updatedAt: 'now' });
    expect(await storage.get(0)).toEqual({ channelVersion: 0, channelId: 'channel', status: 'posted', attempted: true, messageId: 'msg', footerMarker: 'marker', updatedAt: 'now' });
  });
});

describe('MonthlyRacePosts durable object', () => {
  function fakeCtx() {
    const rows = new Map<number, Record<string, unknown>>();
    const sql = {
      exec: vi.fn((query: string, ...args: unknown[]) => {
        if (query.startsWith('CREATE')) return [];
        if (query.startsWith('SELECT')) {
          const row = rows.get(args[0] as number);
          return row ? [row] : [];
        }
        const [channelVersion, channelId, status, attempted, messageId, footerMarker, updatedAt] = args;
        rows.set(channelVersion as number, { channel_version: channelVersion, channel_id: channelId, status, attempted, message_id: messageId, footer_marker: footerMarker, updated_at: updatedAt });
        return [];
      }),
    };
    return { storage: { sql }, blockConcurrencyWhile: async (cb: () => Promise<void>) => { await cb(); } };
  }

  function deliverRequest(body: unknown): Request {
    return new Request('https://monthly.internal/deliver', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  }

  it('accepts the two-argument fetch(url, init) form used by real DurableObjectStub callers', async () => {
    const instance = new MonthlyRacePosts(fakeCtx(), { DISCORD_TOKEN: 'fixture' });
    const request = vi.fn().mockResolvedValue(Response.json({ id: 'created-1' }));
    vi.stubGlobal('fetch', request);
    try {
      const response = await instance.fetch('https://monthly.internal/deliver', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ guildId: 'guild', month: '2028-02', channelId: 'channel', channelVersion: 0, message: message() }),
      });
      expect(response.status).toBe(200);
      expect(await response.clone().json()).toEqual({ messageId: 'created-1' });
    } finally { vi.unstubAllGlobals(); }
  });

  it('rejects malformed request shapes with a bounded 400', async () => {
    const instance = new MonthlyRacePosts(fakeCtx(), { DISCORD_TOKEN: 'fixture' });
    const response = await instance.fetch(deliverRequest({ guildId: 'guild' }));
    expect(response.status).toBe(400);
  });

  it('never includes the Discord token in the response body it returns to callers', async () => {
    const instance = new MonthlyRacePosts(fakeCtx(), { DISCORD_TOKEN: 'super-secret-token' });
    const request = vi.fn().mockResolvedValue(Response.json({ id: 'created-1' }));
    vi.stubGlobal('fetch', request);
    try {
      const response = await instance.fetch(deliverRequest({ guildId: 'guild', month: '2028-02', channelId: 'channel', channelVersion: 0, message: message() }));
      expect(response.status).toBe(200);
      const responseBody = JSON.stringify(await response.clone().json());
      expect(responseBody).not.toContain('super-secret-token');
      // The token legitimately travels outbound as the Discord Authorization header;
      // it must never appear anywhere else (URL, logged body) in the outgoing request.
      for (const [url, init] of request.mock.calls) {
        expect(url).not.toContain('super-secret-token');
        expect(init.body ? String(init.body) : '').not.toContain('super-secret-token');
      }
    } finally { vi.unstubAllGlobals(); }
  });

  it('serializes concurrent fetch calls for the same instance into one public create', async () => {
    const instance = new MonthlyRacePosts(fakeCtx(), { DISCORD_TOKEN: 'fixture' });
    let inFlight = 0;
    let maxInFlight = 0;
    const request = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      if (init.method === 'POST') {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
        return Response.json({ id: 'created-1' });
      }
      return Response.json({ id: 'created-1' });
    });
    vi.stubGlobal('fetch', request);
    try {
      const body = { guildId: 'guild', month: '2028-02', channelId: 'channel', channelVersion: 0, message: message() };
      const [a, b, c] = await Promise.all([
        instance.fetch(deliverRequest(body)),
        instance.fetch(deliverRequest(body)),
        instance.fetch(deliverRequest(body)),
      ]);
      expect(maxInFlight).toBeLessThanOrEqual(1);
      const posts = request.mock.calls.filter(([, init]) => init.method === 'POST');
      expect(posts).toHaveLength(1);
      for (const response of [a, b, c]) expect(response.status).toBe(200);
    } finally { vi.unstubAllGlobals(); }
  });
});
