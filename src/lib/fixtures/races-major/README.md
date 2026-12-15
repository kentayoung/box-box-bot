# Major-series JSON baseline provenance

External HTML fixtures have been removed. Before deletion, the existing
`getMajorSources(2027)` adapters parsed the two genuine positive fixtures into
`../../calendars/2027.json`: 24 F1 rounds and 18 IndyCar race days. URLs,
original fixture names/SHA-256 hashes and capture day remain in source metadata.
The exact capture/verification timestamps were not retained; JSON uses
`capturedOn: "2026-12-15"`, `verifiedAt: null`, `status: "captured"` rather than
inventing a precise verification time. JSON is now the runtime baseline.

## Genuine capture history

- `f1-2027.html` was a trimmed excerpt of research `http-8.html`, HTTP 200 from
  https://www.formula1.com/en/racing/2027. It retained the real heading and all
  25 calendar anchors, including the separate pre-season testing card. The
  adapter emitted 24 rounds, not testing. Detail URLs came from literal anchors.
- `indycar-broadcast-2027.html` was a direct urllib HTTP 200 response from
  https://indycar.com/news/2026/12/12-15-nics-broadcast-times, redirected to www,
  on 2026-12-15. It retained the real 2027 broadcast table and marker. The
  adapter emitted 18 race days, including the Indy 500 and both Milwaukee days.
- The deleted `nascar-blocked.html` was an actual HTTP 403 negative capture,
  not schedule evidence. The deleted `nascar-table-synthetic.html` was
  deliberately synthetic structure with transcribed row examples. **Neither
  produces any baseline NASCAR records.** NASCAR remains explicitly unverified.

F1 dates are weekends; IndyCar dates are race days. Broadcast times were not
inferred to be green-flag times. Watch guides are citations with unknown
region/subscription applicability, not event-specific stream promises. The JSON
conversion parsed those URLs but did not independently recheck them. Pinned
2027 article authorities do not automatically roll forward to another year.

## Replacement tests

All parser markup is now compact, **inline synthetic** code, explicitly labeled.
The units retain stale season, unrelated/challenge layout, invented month,
impossible/reversed date, conflicting card-year, testing/qualifying exclusion,
Cup-vs-support isolation, exhibition/playoff marker and authoritative-table
coverage. They no longer test captured real HTML compatibility. Separate JSON
schema/date/count and complete normalized-array digest tests protect genuine
bootstrap data (102 GT+major source records before deduplication). Synthetic
NASCAR data never becomes a verified runtime fallback.

## Actual callable-fetcher smoke

A real host-side `refreshRaceCalendar('2027-06', inMemoryStore)` completed
2026-12-15T20:50:21.519Z in 3525 ms, alongside the GT sources:

| Major source | Final HTTP | Normalized June result |
| --- | ---: | ---: |
| Formula 1 official calendar | 200 | 2 events, refreshed |
| IndyCar 2027 broadcast article | 200 | 3 events, refreshed |
| NASCAR 2027 official article | 403 | no verified data, failed/retained |

The complete smoke made 22 bounded official HTTP requests including redirects
and watch guides; eight source/month refreshes succeeded and four retained data
(IMSA 403, Nürburgring 403, NASCAR 403, Australia empty June). The deduplicated
June digest contained 12 events, including last-good baseline IMSA dates and the
provisional Spa cross-source date disagreement. This is host networking, not
Cloudflare Worker egress or authenticated provider verification. Only normalized
JSON was retained in scratch evidence:
`/home/t8r/.hermes/cache/scratch/race-json-live-smoke.json`.
No Discord, deployment, live KV, commits or pushes were used.
