# GT/endurance JSON baseline provenance

External HTML is no longer checked in. Before deletion, the existing
`getGtSources(2027)` adapters parsed the genuine captured fixtures into
`../../calendars/2027.json`. That file is normalized event data, not markup.
The source metadata preserves original fixture names, SHA-256 hashes, URLs,
capture day and limitations. These names are provenance identifiers, not links
to files that still exist. Capture day is 2026-12-15; exact verification times
were not retained, so `verifiedAt` is null and `status` is `captured`.

| Source ID | Original capture | 2027 source records |
| --- | --- | ---: |
| gtwc-europe | europe.html | 10 |
| gtwc-america | america.html | 7 |
| gtwc-asia | asia.html | 6 |
| gtwc-australia | australia.html | 6 |
| igtc | igtc.html | 5 |
| imsa | imsa.html | 11 |
| wec | wec.html | 9 |
| 24hseries | 24hseries.html | 6 |

60 source records before cross-series deduplication, not 60 unique races.
Dates describe event weekends, not verified race start sessions. The complete
102-record GT+major normalized array has a test-pinned digest in
`race-calendar.test.ts`; source-capture hashes are retained separately in JSON.

## Original captures and scope

- SRO and WEC were captured directly on 2026-12-15. SRO excerpts included the
  featured card and European prologues; WEC included all nine rounds and the
  prologue. The existing adapters excluded testing/prologues.
- IMSA was excerpted from genuine research `http-2.html`, and 24H Series from
  `http-5.html`. The historical mapping was
  `/home/t8r/.hermes/cache/scratch/race-research/http-results.json`; scratch paths
  are not durable evidence and original request/response logs are not in repo.
  IMSA included all series lists to verify WeatherTech isolation and Roar
  exclusion. Its 11 normalized records retain the original race weekends.
- 24H Series covers only six explicitly dated 2027 homepage cards, not every
  Creventic event. Its final capture base was `https://www.24hseries.com/`;
  the callable source remains the alternative official non-www entry point.
- Standalone Nürburgring had blocked access and an unverified parser. It has no
  verified baseline; the IGTC championship weekend does not establish standalone
  calendar or qualifier completeness.

## Access and season limitations

The original host-side checks were not Cloudflare Worker egress verification.
SRO/WEC full responses parsed to these counts. IMSA's later fresh checks returned
403; 24H Series access was user-agent dependent. No proxy or invented calendar
fills failures. WEC's 2027 announcement is frozen; other years fail closed.
SRO calendars roll, Australia's known season filter is 2027-only, and IMSA's
candidate yearly route must confirm its season in the body.

Watch hubs are parsed citations, not guarantees of current event availability,
region or subscriptions. The JSON conversion did not freshly verify those links.
The callable refresh checks watch links and omits unavailable ones without
throwing away otherwise verified dates.

## Current test contract and actual smoke

Parser tests use compact **inline synthetic** markup, clearly labeled as such.
They preserve stale/empty/mixed-year negatives, support/test exclusion, missing
Watch behavior, partial WEC rejection and regional watch isolation. They no longer
prove compatibility with the removed real markup. JSON tests protect genuine
normalized records, schema, counts, dates, overlap, deduplication and immutability.

A real host-side `refreshRaceCalendar('2027-06', inMemoryStore)` smoke completed
2026-12-15T20:50:21.519Z in 3525 ms: all five SRO calendars, WEC and 24H Series
returned HTTP 200 (including redirects where applicable); IMSA and standalone
Nürburgring returned 403. Australia parsed a valid season but had no June events,
so its empty target-month result was marked failed/retained by design. This was
part of 22 total bounded official requests including major sources/watch guides.
No HTML was saved, and no Discord or live KV calls were made. Normalized smoke
output is scratch evidence, not baseline replacement:
`/home/t8r/.hermes/cache/scratch/race-json-live-smoke.json`.
