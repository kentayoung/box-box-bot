import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoverRaceEvents } from './race-discovery.js';

const { generateContent } = vi.hoisted(() => ({ generateContent: vi.fn() }));
vi.mock('@google/genai', () => ({ GoogleGenAI: class { models = { generateContent }; } }));
afterEach(() => { vi.clearAllMocks(); vi.useRealTimers(); });

const keys = { searchApiKey: 'synthetic-search-key', geminiApiKey: 'synthetic-model-key', model: 'fixture-model' };
const quote = 'Synthetic Bathurst 12 Hour: 2027-02-11 to 2027-02-14.';
const candidate = { sourceIndex: 0, name: 'Synthetic Bathurst 12 Hour', series: 'IGTC', category: 'GT & Endurance', startDate: '2027-02-11', endDate: '2027-02-14', evidence: quote, sourceUrl: 'https://evil.example/forged', watchUrl: 'https://evil.example/watch' };
function providers(content = quote, url = 'https://www.intercontinentalgtchallenge.com/calendar', events: unknown[] = [candidate]) {
  const fetcher = vi.fn(async () => Response.json({ results: [{ url, title: 'Synthetic calendar', raw_content: content }], answer: 'NEVER USE THIS ANSWER' }));
  generateContent.mockResolvedValue({ text: JSON.stringify({ events }) });
  return fetcher;
}

describe('live race discovery (synthetic provider fixtures only)', () => {
  it('searches live official passages and publishes only literal evidence with the returned source URL', async () => {
    const fetcher = providers();
    const result = await discoverRaceEvents('2027-02', keys, { fetcher });
    expect(result.events).toEqual([{ name: candidate.name, series: 'IGTC', category: 'GT & Endurance', startDate: candidate.startDate, endDate: candidate.endDate, sourceUrl: 'https://www.intercontinentalgtchallenge.com/calendar', evidence: quote, verification: 'source-excerpt' }]);
    expect(fetcher.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(fetcher.mock.calls.length).toBeLessThanOrEqual(3);
    for (const call of fetcher.mock.calls as unknown as [string, RequestInit][]) {
      expect(call[0]).toBe('https://api.tavily.com/search');
      expect(call[1].method).toBe('POST');
      expect(call[1].headers).toMatchObject({ Authorization: 'Bearer synthetic-search-key' });
      const body = JSON.parse(call[1].body as string);
      expect(body).toMatchObject({ search_depth: 'basic', max_age_hours: 0, include_answer: false });
      expect(body.max_results).toBeLessThanOrEqual(20);
      expect(body.include_domains).toContain('intercontinentalgtchallenge.com');
      expect(body).not.toHaveProperty('start_date');
      expect(body).not.toHaveProperty('end_date');
      expect(body.query).toContain('2027');
      expect(body.query).toContain('February');
    }
    expect(generateContent).toHaveBeenCalledOnce();
    const request = generateContent.mock.calls[0][0];
    expect(request.model).toBe('fixture-model');
    expect(request.contents).not.toContain('NEVER USE THIS ANSWER');
    expect(request.config).not.toHaveProperty('tools');
    expect(request.config.maxOutputTokens).toBeLessThanOrEqual(6000);
    expect(request.config.httpOptions.timeout).toBeLessThanOrEqual(8000);
  });
  it.each([
    { evidence: 'Fabricated quotation 2027-02-11 2027-02-14 Synthetic Bathurst 12 Hour' },
    { evidence: quote.replace('2027', '2026') },
    { name: 'Different Race' }, { startDate: '2027-02-12' }, { endDate: '2027-02-30' },
    { startDate: '2027-03-01', endDate: '2027-03-02', evidence: 'Synthetic Bathurst 12 Hour: 2027-03-01 to 2027-03-02.' },
    { category: 'unknown' }, { sourceIndex: -1 }, { sourceIndex: 0.1 }, { series: '' }, { name: 42 },
    { evidence: 'Synthetic Bathurst 12 Hour 11/02/2027 to 14/02/2027' },
  ])('rejects unsupported evidence or malformed model record %j', async (change) => {
    const fetcher = providers(`${quote}\nSynthetic Bathurst 12 Hour: 2027-03-01 to 2027-03-02.\nSynthetic Bathurst 12 Hour 11/02/2027 to 14/02/2027`, undefined, [{ ...candidate, ...change }]);
    const result = await discoverRaceEvents('2027-02', keys, { fetcher });
    expect(result.events).toEqual([]);
    expect(result.gaps.join(' ')).toMatch(/omitted|unsupported|invalid/i);
  });
  it.each(['https://evil.example/calendar', 'https://imsa.com.evil.example/calendar', 'https://foo.imsa.com/calendar', 'http://imsa.com/calendar', 'https://user:pass@imsa.com/calendar', 'https://imsa.com:8443/calendar', 'https://127.0.0.1/calendar', 'https://[::1]/calendar'])('rejects unapproved result URL %s before extraction', async (url) => {
    const result = await discoverRaceEvents('2027-02', keys, { fetcher: providers(quote, url) });
    expect(result.events).toEqual([]);
    expect(result.gaps.join(' ')).toMatch(/untrusted|unapproved/i);
    expect(generateContent).not.toHaveBeenCalled();
  });
  it('searches registered full calendar routes but does not promote unrelated pages or claim official validation', async () => {
    const url = 'https://club.example/events/endurance?season=2027';
    const fetcher = providers(quote, url);
    const result = await discoverRaceEvents('2027-02', { ...keys, sources: [{ id: 'club', name: 'Synthetic Club', url }] }, { fetcher });
    expect(result.events).toHaveLength(1);
    expect(result.events[0].sourceUrl).toBe(url);
    expect(result.gaps.join(' ')).toMatch(/admin-approved.*not independently/i);
    const calls = fetcher.mock.calls as unknown as [string, RequestInit][];
    expect(calls).toHaveLength(3);
    const body = JSON.parse(calls[2][1].body as string);
    expect(body.query).toContain(url);
    expect(body.query).toContain('Synthetic Club');
    expect(body.include_domains).toContain('club.example');
    fetcher.mockImplementation(async () => Response.json({ results: [{ url: 'https://club.example/unrelated', content: quote }] }));
    expect((await discoverRaceEvents('2027-02', { ...keys, sources: [{ id: 'club', name: 'Synthetic Club', url }] }, { fetcher })).events).toEqual([]);
  });
  it.each(['https://localhost/calendar', 'https://printer.local/calendar', 'https://10.0.0.1/calendar', 'https://2130706433/calendar', 'https://[::ffff:127.0.0.1]/calendar', 'https://club.example:8443/calendar', 'https://u:p@club.example/calendar'])('does not approve unsafe registered source %s', async (url) => {
    const fetcher = providers(quote, url);
    const result = await discoverRaceEvents('2027-02', { ...keys, sources: [{ id: 'unsafe', name: 'Unsafe', url }] }, { fetcher });
    expect(result.events).toEqual([]);
    expect(result.gaps.join(' ')).toMatch(/unsafe|invalid|untrusted/i);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it.each([
    ['Synthetic Bathurst 12 Hour: 11–14 February 2027.', '2027-02-11', '2027-02-14'],
    ['Synthetic Bathurst 12 Hour: February 11-14, 2027.', '2027-02-11', '2027-02-14'],
    ['Synthetic Bathurst 12 Hour: 11 FEB 2027 – 14 FEB 2027.', '2027-02-11', '2027-02-14'],
    ['Synthetic Bathurst 12 Hour: 27. – 30.05.2027.', '2027-05-27', '2027-05-30'],
    ['Synthetic Bathurst 12 Hour: 09-10 January 2027.', '2027-01-09', '2027-01-10'],
    ['Synthetic Bathurst 12 Hour: 31 January – 2 February 2027.', '2027-01-31', '2027-02-02'],
    ['Synthetic Bathurst 12 Hour: February 11, 2027.', '2027-02-11', '2027-02-11'],
  ])('supports conservative literal date formats %s', async (evidence, startDate, endDate) => {
    const result = await discoverRaceEvents(endDate.slice(0, 7), keys, { fetcher: providers(evidence, undefined, [{ ...candidate, evidence, startDate, endDate }]) });
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({ startDate, endDate, evidence });
  });
  it.each(['Synthetic Bathurst 12 Hour: 2027-02-110 to 2027-02-140.', 'Synthetic Bathurst 12 Hour: 2027-02-11. Other race 2027-02-14.', 'Synthetic Bathurst 12 Hour: February 11–14 2026. Copyright 2027'])('does not conflate unrelated or partial date tokens %s', async (evidence) => {
    const result = await discoverRaceEvents('2027-02', keys, { fetcher: providers(evidence, undefined, [{ ...candidate, evidence }]) });
    expect(result.events).toEqual([]);
  });
  it('keeps partial search success and sanitizes provider failures', async () => {
    const fetcher = providers();
    fetcher.mockRejectedValueOnce(new Error('sensitive provider response synthetic-search-key'));
    const result = await discoverRaceEvents('2027-02', keys, { fetcher });
    expect(result.events).toHaveLength(1);
    expect(result.gaps.join(' ')).toMatch(/search.*unavailable/i);
    expect(JSON.stringify(result)).not.toContain('synthetic-search-key');
  });
  it.each(['unauthorized', 'oversized', 'malformed', 'empty'])('handles %s search responses as unknown coverage without extraction', async (kind) => {
    const fetcher = vi.fn(async () => kind === 'unauthorized' ? new Response('secret key error', { status: 401 }) : kind === 'oversized' ? new Response('x'.repeat(600_001)) : kind === 'malformed' ? Response.json({ results: 'bad' }) : Response.json({ results: [] }));
    const result = await discoverRaceEvents('2027-02', keys, { fetcher });
    expect(result.events).toEqual([]);
    expect(result.gaps.join(' ')).toMatch(/search|coverage/i);
    expect(result.gaps.join(' ')).not.toContain('secret');
    expect(generateContent).not.toHaveBeenCalled();
  });
  it.each(['not JSON', '{"events":null}', '{"events":"bad"}', '{"events":[]}', 'x'.repeat(70_001)])('handles bounded invalid or empty extraction response %#', async (text) => {
    const fetcher = providers();
    generateContent.mockResolvedValue({ text });
    const result = await discoverRaceEvents('2027-02', keys, { fetcher });
    expect(result.events).toEqual([]);
    expect(result.gaps.join(' ')).toMatch(/extract|verified|coverage/i);
  });
  it('contains extraction rejection without leaking provider details', async () => {
    const fetcher = providers();
    generateContent.mockRejectedValue(new Error('sensitive synthetic-model-key'));
    const result = await discoverRaceEvents('2027-02', keys, { fetcher });
    expect(result.events).toEqual([]);
    expect(result.gaps.join(' ')).toMatch(/extract.*unavailable/i);
    expect(result.gaps.join(' ')).not.toContain('synthetic-model-key');
  });
  it('bounds search and extraction wall time even when dependencies ignore abort signals', async () => {
    vi.useFakeTimers();
    const fetcher = providers();
    fetcher.mockImplementationOnce(() => new Promise(() => {}));
    generateContent.mockImplementation(() => new Promise(() => {}));
    const pending = discoverRaceEvents('2027-02', keys, { fetcher });
    await vi.advanceTimersByTimeAsync(13_100);
    const result = await pending;
    expect(result.events).toEqual([]);
    expect(result.gaps.join(' ')).toMatch(/search.*unavailable/i);
    expect(result.gaps.join(' ')).toMatch(/extract.*unavailable/i);
  });
  it.each(['2027-00', '2027-13', '2027-2', 'garbage'])('rejects invalid target %s before spending credits', async (month) => {
    const fetcher = providers();
    await expect(discoverRaceEvents(month, keys, { fetcher })).rejects.toThrow(/Invalid target month/);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('bounds followed-source queries without truncating calendar URLs and reports deferred calendars', async () => {
    const sources = Array.from({ length: 25 }, (_, i) => ({ id: String(i), name: `Synthetic club ${i}`, url: `https://club${i}.example/events/${'x'.repeat(80)}?year=2027` }));
    const fetcher = providers();
    const result = await discoverRaceEvents('2027-02', { ...keys, sources }, { fetcher });
    expect(fetcher).toHaveBeenCalledTimes(3);
    const calls = fetcher.mock.calls as unknown as [string, RequestInit][];
    const body = JSON.parse(calls[2][1].body as string);
    expect(body.query.length).toBeLessThanOrEqual(400);
    expect(body.query).toContain(sources[0].url);
    expect(result.gaps.join(' ')).toMatch(/deferred.*budget/i);
  });
  it('caps supplied passages and reports truncation instead of accepting unsupported trailing content', async () => {
    const fetcher = providers('x'.repeat(8500) + quote);
    const result = await discoverRaceEvents('2027-02', keys, { fetcher });
    expect(result.events).toEqual([]);
    expect(result.gaps.join(' ')).toMatch(/truncat|limit/i);
    expect(generateContent.mock.calls[0][0].contents.length).toBeLessThan(10000);
  });
  it('deduplicates and sorts extracted events deterministically', async () => {
    const earlier = { ...candidate, name: 'Synthetic Earlier', startDate: '2027-02-01', endDate: '2027-02-01', evidence: 'Synthetic Earlier: 2027-02-01.' };
    const result = await discoverRaceEvents('2027-02', keys, { fetcher: providers(`${quote}\n${earlier.evidence}`, undefined, [candidate, candidate, earlier]) });
    expect(result.events.map((event) => event.name)).toEqual(['Synthetic Earlier', candidate.name]);
    expect(result.gaps.join(' ')).toMatch(/not exhaustive|partial|limited/i);
  });
  it('caps total extraction input and disables SDK retries', async () => {
    const fetcher = providers();
    fetcher.mockImplementation(async () => Response.json({ results: Array.from({ length: 20 }, (_, i) => ({ url: `https://imsa.com/calendar/${i}`, content: quote + 'x'.repeat(7900) })) }));
    await discoverRaceEvents('2027-02', keys, { fetcher });
    const request = generateContent.mock.calls[0][0];
    expect(request.contents.length).toBeLessThan(85_000);
    expect(request.config.httpOptions.retryOptions).toEqual({ attempts: 1 });
  });
  it('reports missing credentials without spending a search request', async () => {
    const fetcher = vi.fn();
    const result = await discoverRaceEvents('2027-02', {}, { fetcher });
    expect(result.events).toEqual([]);
    expect(result.gaps.join(' ')).toMatch(/TAVILY_API_KEY/);
    expect(result.gaps.join(' ')).toMatch(/GEMINI_API_KEY/);
    expect(fetcher).not.toHaveBeenCalled();
    expect(generateContent).not.toHaveBeenCalled();
  });
});
