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

function fakeDiscord(overrides: Partial<DeliveryDiscordClient> & { listRecent?: ReturnType<typeof vi.fn> } = {}) {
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

  it('fails closed on a lost POST response without history lookup or a second create on retry', async () => {
    const storage = memoryStorage();
    // Simulate: Discord actually created the message, but our response handling/storage write failed.
    const discord = fakeDiscord({ create: vi.fn().mockRejectedValue(new Error('network timeout after send')) });
    const first = await deliverMonthlyPost(storage, discord, baseInput);
    expect(first.status).toBe('failed');
    expect(discord.create).toHaveBeenCalledTimes(1);

    // New instance / restart: storage is durable, still shows attempted=true, messageId=null.
    const row = await storage.get(0);
    expect(row).toMatchObject({ attempted: true, messageId: null, status: 'pending' });

    // Even a legacy marker in history must not be used for automatic recovery.
    const reconcileDiscord = fakeDiscord({
      create: vi.fn(),
      listRecent: vi.fn().mockResolvedValue([
        { id: 'found-1', author: { id: 'bot-self' }, embeds: [{ footer: { text: baseInput.footerMarker } }] },
      ]),
    });
    const second = await deliverMonthlyPost(storage, reconcileDiscord, baseInput);
    expect(second.status).toBe('failed');
    expect(second.error).toMatch(/operator.*message ID.*storage/i);
    expect(reconcileDiscord.create).not.toHaveBeenCalled();
    expect(reconcileDiscord.edit).not.toHaveBeenCalled();
    expect(reconcileDiscord.listRecent).not.toHaveBeenCalled();
    expect(reconcileDiscord.selfId).not.toHaveBeenCalled();
  });

  it('fails closed with actionable storage-repair instructions for an ambiguous legacy intent', async () => {
    const storage = memoryStorage();
    await storage.put({ channelVersion: 0, channelId: 'channel', status: 'pending', attempted: true, messageId: null, footerMarker: baseInput.footerMarker, updatedAt: new Date().toISOString() });
    const discord = fakeDiscord({ listRecent: vi.fn().mockResolvedValue([]) });
    const result = await deliverMonthlyPost(storage, discord, baseInput);
    expect(result.status).toBe('failed');
    expect(result.error).toMatch(/operator.*message ID.*storage/i);
    expect(discord.create).not.toHaveBeenCalled();
  });

  it('does not fetch history or bot identity for an ambiguous intent', async () => {
    const storage = memoryStorage();
    await storage.put({ channelVersion: 0, channelId: 'channel', status: 'pending', attempted: true, messageId: null, footerMarker: baseInput.footerMarker, updatedAt: new Date().toISOString() });
    const fullPage = Array.from({ length: 100 }, (_, i) => ({ id: `msg-${i}`, author: { id: 'someone-else' }, embeds: [] }));
    const listRecent = vi.fn().mockResolvedValue(fullPage);
    const discord = fakeDiscord({ listRecent });
    await deliverMonthlyPost(storage, discord, baseInput);
    expect(listRecent).not.toHaveBeenCalled();
    expect(discord.selfId).not.toHaveBeenCalled();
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
    await deliverMonthlyPost(storage, discord, { ...baseInput, channelId: 'old-channel', channelVersion: 0 });
    const newChannelDiscord = fakeDiscord({ create: vi.fn().mockResolvedValue({ id: 'new-channel-post' }) });
    const result = await deliverMonthlyPost(storage, newChannelDiscord, { ...baseInput, channelId: 'new-channel', channelVersion: 1 });
    expect(result).toEqual({ status: 'posted', messageId: 'new-channel-post' });
    const oldRow = await storage.get(0);
    expect(oldRow).toMatchObject({ channelId: 'old-channel', messageId: 'created-1' });
  });

  it('keeps separate months as fully independent intents', async () => {
    const februaryStorage = memoryStorage();
    const marchStorage = memoryStorage();
    const discord = fakeDiscord();
    await deliverMonthlyPost(februaryStorage, discord, baseInput);
    await deliverMonthlyPost(marchStorage, discord, baseInput);
    expect(await februaryStorage.get(0)).toMatchObject({ messageId: 'created-1' });
    expect(await marchStorage.get(0)).toMatchObject({ messageId: 'created-1' });
  });

  it('delivers without reserving any reconciliation footer characters', async () => {
    const storage = memoryStorage();
    const discord = fakeDiscord();
    const huge = { ...message(), embeds: [{ title: 't', description: 'x'.repeat(3999), color: 1 }, { title: 't', description: 'x'.repeat(1999), color: 1 }] };
    expect(await deliverMonthlyPost(storage, discord, { ...baseInput, message: huge })).toEqual({ status: 'posted', messageId: 'created-1' });
    expect(discord.create).toHaveBeenCalledWith('channel', huge);
  });
});

describe('createSqlitePostStorage', () => {
  it('loads a legacy footer_marker row and edits only its saved ID with footer-free replacement embeds', async () => {
    const legacy = { channel_version: 0, channel_id: 'channel', status: 'posted', attempted: 1, message_id: 'legacy-id', footer_marker: baseInput.footerMarker, updated_at: 'old' };
    const sql = { exec: vi.fn((query: string) => query.startsWith('SELECT') ? [legacy] : []) };
    const storage = createSqlitePostStorage(sql);
    const discord = fakeDiscord();
    expect(await deliverMonthlyPost(storage, discord, baseInput)).toEqual({ status: 'posted', messageId: 'legacy-id' });
    expect(discord.edit).toHaveBeenCalledWith('channel', 'legacy-id', message());
    expect(discord.create).not.toHaveBeenCalled();
    expect(discord.listRecent).not.toHaveBeenCalled();
    expect(sql.exec.mock.calls.every(([query]) => !/DROP|DELETE|UPDATE|INSERT/.test(query))).toBe(true);
    expect(legacy.footer_marker).toBe(baseInput.footerMarker);
  });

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

  it('never creates again after a SQL message-ID save failure, including after object restart', async () => {
    const ctx = fakeCtx();
    const exec = ctx.storage.sql.exec.getMockImplementation()!;
    ctx.storage.sql.exec.mockImplementation((query, ...args) => {
      if (query.startsWith('INSERT') && args[4]) throw new Error('SQL write failed');
      return exec(query, ...args);
    });
    const request = vi.fn().mockImplementation(async () => Response.json({ id: 'landed-but-not-saved' }));
    vi.stubGlobal('fetch', request);
    try {
      const body = { guildId: 'guild', month: '2028-02', channelId: 'channel', channelVersion: 0, message: message() };
      const instance = new MonthlyRacePosts(ctx, { DISCORD_TOKEN: 'fixture' });
      const first = await instance.fetch(deliverRequest(body));
      expect(first.status).toBe(502);
      expect(await first.json()).toMatchObject({ error: expect.stringMatching(/operator.*message ID.*storage/i) });
      expect((await instance.fetch(deliverRequest(body))).status).toBe(502);
      const restarted = new MonthlyRacePosts(ctx, { DISCORD_TOKEN: 'fixture' });
      expect((await restarted.fetch(deliverRequest(body))).status).toBe(502);
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0][1].method).toBe('POST');
    } finally { vi.unstubAllGlobals(); }
  });

  it('sends nothing when SQL fails before the attempted intent is persisted', async () => {
    const ctx = fakeCtx();
    const exec = ctx.storage.sql.exec.getMockImplementation()!;
    ctx.storage.sql.exec.mockImplementation((query, ...args) => {
      if (query.startsWith('INSERT')) throw new Error('SQL unavailable');
      return exec(query, ...args);
    });
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    try {
      const instance = new MonthlyRacePosts(ctx, { DISCORD_TOKEN: 'fixture' });
      const body = { guildId: 'guild', month: '2028-02', channelId: 'channel', channelVersion: 0, message: message() };
      await expect(instance.fetch(deliverRequest(body))).rejects.toThrow('SQL unavailable');
      await expect(instance.fetch(deliverRequest(body))).rejects.toThrow('SQL unavailable');
      expect(request).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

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
