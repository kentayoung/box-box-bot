# Box Box Bot

A Discord bot with five commands:

- **`/box-box`** — talks shit and hypes you up before your iRacing race. Tell
  it your name, track, series/car, mood, and any extra context, and Gemini
  generates a short pep talk — your best friend giving you shit, then getting
  you fired up. Optionally pass `cust_id` and it'll roast your real career
  stats instead of staying generic.
- **`/stats`** — looks up a driver's career stats (iRating, safety rating,
  starts/wins/win%, per category) by iRacing customer ID.
- **`/track-insights`** — key practical insights for a track (and optionally
  a car), plus links to search YouTube for setup guides and onboard laps.
  Links are constructed search queries, not specific videos — AI models
  reliably hallucinate broken/wrong video URLs, so this sidesteps that
  entirely by always linking to a real search results page instead.
- **`/weekly`** — posts this week's tracks for the series you pick (see
  [Weekly posts](#weekly-posts)).

- **`/races`** — researches official calendars and publishes a monthly real-world
  race digest (see [Monthly real-world races](#monthly-real-world-races)).

The first three commands are stateless. `/weekly` and `/races` store independent
per-server settings in Workers KV.

## A note on data sources

iRacing's own Data API currently has new OAuth client ID registration paused
for third-party apps, so this bot doesn't use it. `/stats` and `/box-box`'s
`cust_id` option instead call an **unofficial, undocumented** third-party API
(`iracing6-backend.herokuapp.com`, reverse-engineered from a community stats
site's JS bundle — see `src/lib/iracing-stats.ts`). It's not an iRacing
service, has no published terms, and could change shape, rate-limit us, or
disappear without notice. Both commands degrade gracefully if it's down:
`/stats` shows an error, `/box-box` just skips personalization and still
generates a generic pep talk.

It runs on **Cloudflare Workers** using Discord's HTTP interactions model:
Discord POSTs each slash command directly to the Worker (no persistent
gateway connection needed), which verifies the request, kicks off the Gemini
call, and edits its reply in once the pep talk is ready. Cloudflare's Workers
Free plan covers this comfortably at zero cost.

## Weekly posts

`/weekly` (Manage Server only) keeps this week's iRacing tracks posted in a
channel:

- `/weekly add series:<pick>` adds a series. `series` is an autocomplete
  dropdown of real iRacing series.
- `/weekly remove`, `/weekly list` and `/weekly stop` manage what's tracked.
- `/weekly channel channel:<channel>` sets where the post goes.
- `/weekly refresh` updates the post right now.

The dropdowns read a cached series list in KV, refreshed by the weekly cron
and by `/weekly add`. The very first autocomplete after deploy may come back
empty while it fills the cache.

The channel gets one message per week: season, week number and date range,
then the tracked series grouped under their category (Sports Car, Endurance, Formula
Car, Oval and so on; sports car series with "Endurance" in the name get their
own Endurance category), one line per series with the track. Series that run different
cars each week also show the cars, shortened to a class like GT3 when every car
shares one. The message is edited in place during the week and a new message is
posted when the week rolls over.

A Cron Trigger posts the coming week's tracks every Monday at 10:00 AM Mountain
time. Cron runs in UTC, so it fires at both 16:00 and 17:00 UTC and the Worker
only acts on the run that lands at 10 AM in `America/Denver`, which keeps the
time right across daylight saving. iRacing's week rolls over Tuesday 00:00 UTC,
so Monday morning's post shows the week that starts that evening, and
`/weekly refresh` switches to that week from Sunday 6 PM Mountain on. If the new
season's PDF isn't published yet the post is left alone until the next
Monday. Runs are idempotent. Per-server settings live in a
Workers KV namespace bound as `CONFIG` (wrangler creates it on first deploy).
The bot needs **View Channel** and **Send Messages** in the channel.

Data comes from iRacing's public rolling
[season schedule PDF](https://members-assets.iracing.com/public/schedulepdf/SeasonSchedule.pdf),
parsed in the Worker with `unpdf` (no iRacing login needed). iRacing updates that
file when tracks change mid-season and replaces it for each new season. Stored
series selections match on the displayed name, which leaves out the season label
and sponsor, so they carry over when a sponsor changes. Fixed, Open and regional
variants stay separate; series with any other name change need to be selected again.
Unknown new-season IDs are left unlinked rather than reusing a previous season's
racing link.

Season 1 starts Tuesday, December 15, 2026 at 00:00 UTC. Publishing the PDF
early does not move tracks forward: the Tuesday week matching and existing
one-day posting lookahead still apply. The source also includes 2026 winter
series, which retain their own dates. The PDF has no machine-readable format,
so parsing depends on its current layout. If iRacing redesigns it, the post
could come out empty or wrong until `parseSchedule` is adjusted.

Test the cron locally with `npx wrangler dev --test-scheduled` and hit
`/__scheduled`. The run is skipped unless it is currently 10 AM Mountain, so
temporarily remove the hour check in `src/worker.ts` to force it.

## Monthly real-world races

`/races` requires **Manage Server** and is unavailable in DMs. Configure each
server explicitly; there is no global destination channel. Select your own
channel in Discord with `/races channel channel:<your-channel>`. This only saves
the channel and enables scheduling: **it does not publish immediately**. No live
settings are written by installing this feature.

- `/races preview month:this` privately previews the month that has started.
  `month:next` previews next month. The preview is ephemeral and never sends
  a message to the configured channel.
- `/races refresh month:this` fetches the built-in official calendars now and saves
  normalized JSON only. `month:next` refreshes next month. No API keys or channel
  configuration are required; the reply is private and this command never posts
  or edits the public digest. Follow with preview, then post when desired.
- `/races post month:this` publishes now, or edits that month's existing digest.
  `month:next` explicitly publishes next month. The month option defaults to
  `this`; manual next-month operations do not suppress the following cron.
- `/races status` shows the destination and schedule state.
- `/races add name:<series> url:<calendar>` follows an official calendar for
  live research (`/races source-add` is an identical alias). This requires
  Worker secrets `TAVILY_API_KEY` and `GEMINI_API_KEY` to be set first; without
  them the reply explains how to set them (see
  [Live discovery setup](#live-discovery-setup)) and nothing is saved, so a
  followed calendar is never silently stored without the ability to research
  it. Use the calendar's exact canonical public HTTPS URL; it is saved as an
  admin-approved source, not automatically declared official, and research
  still needs evidence from it. The bounded per-run search query may defer
  some calendars, reported as a gap.
- `/races sources` lists saved calendars; `/races source-remove id:<id>` stops
  following one.
- `/races event-add name:<event> series:<series> start:YYYY-MM-DD url:<event-source>`
  is the secondary, manual fallback: add one event yourself with dates you
  confirm, no API keys required. Optional `end`, `category` and `watch-url`
  fields cover multi-day races and viewing information. Supplying dates is
  your confirmation; they are labeled User-confirmed, not machine-verified.
  Adding the same source URL and start date updates the saved event.
- `/races list` shows saved event IDs; `/races remove id:<id>` removes one.
- `/races hide series:<name>` removes a series from future digests without
  deleting its saved source or events; `/races show series:<name>` reverses
  it. Both work without API keys and recognize built-in series under common
  names (for example `F1`, `IMSA`, `WEC`, `IndyCar`, `NASCAR Cup`, regional GT
  World Challenge tours, IGTC and 24H Series) as well as your own saved
  series, matched on the exact normalized name — no fuzzy matching. A race
  merged from multiple affiliated championships (for example a round counted
  in both GT World Challenge Europe and the Intercontinental GT Challenge) is
  hidden only when every one of its affiliations is hidden.
- `/races series-list` lists known and saved series with their hidden/visible
  state.
- Catalog and visibility changes do not post or edit history immediately. Run
  `/races post` for the target month to apply them; preview remains private.
- `/races stop` disables scheduling but preserves the channel and all historical
  messages. Selecting a channel again re-enables scheduling. Explicit manual
  posts remain available while scheduling is stopped.

On the **first of every month at 10 AM America/Denver**, the bot builds the
digest for the month just started, not next month. The monthly trigger `0 16,17 1 * *` fires at
both UTC candidates; only the 10 AM Mountain invocation acts. The trigger's
`scheduledTime` determines the hour and target month, including DST and year
rollovers. Exact cron-expression routing keeps monthly and weekly jobs separate.

Built-in schedules load normalized checked-in JSON plus last-good JSON overrides
from `CONFIG`. Preview, post and monthly cron do **not** fetch official HTML; use
`/races refresh` to recheck those calendars explicitly. On-request web discovery
still uses Tavily search and the existing Gemini model to extract candidate events
from returned source passages. That discovery runs on preview/post and cron,
not during the built-in calendar refresh. Search results are restricted to known official domains and explicitly
saved per-server sources. Extracted entries must pass source, date and literal
excerpt checks. This is not a guarantee of exhaustive coverage or independent
fact-checking of every source.

### JSON calendars and reusable fetcher

`src/lib/calendars/2027.json` stores actual normalized records such as
`{name, series, category, startDate, endDate, sourceUrl, ...}`, not HTML strings.
It contains 102 source records before deduplication: 60 GT/endurance, 24 F1,
and 18 IndyCar. They were parsed with the existing adapters from genuine
2026-12-15 captures before removing all checked-in external HTML. Source metadata
includes the capture day, original fixture digest and provenance. The original
exact verification times were not retained, so `verifiedAt` is null rather than
an invented midnight timestamp. NASCAR and standalone Nürburgring have no verified
baseline records. The synthetic NASCAR parser examples are never runtime data.
See the provenance notes under `src/lib/fixtures/races-gt/` and `races-major/`.

The exported `refreshRaceCalendar(month, store, options?)` in
`src/lib/race-calendar.ts` is callable independently of Discord:

```ts
import { refreshRaceCalendar, loadRaceCalendar } from './src/lib/race-calendar.js';

// Worker: env.CONFIG is the existing KV binding. No Discord token/providers used.
const refreshed = await refreshRaceCalendar('2027-01', env.CONFIG);
const nextRead = await loadRaceCalendar('2027-01', env.CONFIG);
```

A store needs only KV-compatible `get(key, 'json')` and `put(key, json)` methods.
For a local read-only-network smoke, use an in-memory store instead of a live KV
binding; `options.fetcher`, `options.sources`, `options.now` and `options.deadline`
allow bounded testing or an explicit source subset. Call the real registries
(`calendarSources(year)`) for real source checks, not synthetic parser data.
The fetcher returns a normalized `RaceDigest`; it never calls Discord. The
user-facing at-any-time entry point is `/races refresh [month:this|next]`.

Refresh uses the existing HTTPS official-host allowlist, redirect checks, 2 MB
body cap, six-source batches and 6-second request timeout, with a shared
18-second fetch deadline. HTML is transient parse input, never stored in KV or
the repo. A complete, valid, **nonempty target-month** result replaces only that
source/month's data. Empty, failed or partially invalid results retain last-good
records (or the checked-in baseline), keep the original verified timestamp and
record a separate failed check time/reason. This deliberately also retains data
when a valid season has zero target-month events: emptiness is not evidence of a
cancellation. Explicit cancellation/removal reconciliation is not implemented.
Missing watch pages remove watch links without invalidating verified dates.

Private previews distinguish read time from data age and show oldest data,
never-verified sources, failed refresh count and bounded per-source coverage
notes. No automatic freshness guarantee is implied. The 2027 WEC/IndyCar/NASCAR
articles are pinned; next-year discovery is not automatic. KV is eventually
consistent, so another location can briefly read older data after a refresh;
concurrent refreshes are last-write-wins (delivery serialization is separate).
Provider discovery remains live and ephemeral; `/races add` still requires both
Tavily and Gemini keys, unchanged. No new dependencies or secrets are needed for
built-in refresh. Refresh does not change hidden-series, saved events, channels
or historical messages.

Parser unit tests now use explicitly synthetic **inline** markup, with stale-year,
invalid-date/month, conflicting-season, testing/support-series and blocked-page
negatives. They no longer test captured real HTML compatibility. Separate JSON
schema/date/count/digest tests protect the normalized genuine baseline; the live
fetch smoke checks current markup only when actually run.

### Live discovery setup

Live discovery (`/races add`/`source-add`, and on-request search generally)
requires Worker secrets `TAVILY_API_KEY` and `GEMINI_API_KEY`.
The Gemini key is already used by other commands; Tavily is an additional service
and its search credits, along with Gemini inference, may incur provider charges.
No search key or billing setup is created by this change. Set it securely with
`npx wrangler secret put TAVILY_API_KEY` after reviewing provider quotas; never
commit or paste keys into chat. Without credentials, `/races add`/`source-add`
is blocked with setup instructions in the reply and nothing is saved; existing
built-in calendars and manually added events (`/races event-add`) keep working,
and the digest explicitly marks live discovery unavailable rather than omitting
the gap silently.

GT3, IMSA, WEC and other endurance events appear before major NASCAR, IndyCar, F1
and special events, chronologically within each group. Dates are event dates or
weekends, **not exact race start times**. Each event has an adjacent source
citation; available verified watch-information links are included. User-supplied
events are labeled User-confirmed, not independently verified. Checked time and
source/coverage gaps remain visible in private previews, including when no events are found.
Preview and public titles use the full English month and year, for example
`Real-world races · January 2027`; storage and delivery keys remain `YYYY-MM`.
Public posts omit the "Checked sources & coverage" embed but retain per-race
source/watch links, provisional or user-confirmed labels, and the omitted count.
Unavailable, changed or unparseable pages are not filled in with invented races.

Each server gets **one public Discord message per target month**, delivered by
a dedicated `MonthlyRacePosts` Durable Object (one instance per guild+month).
Manual and cron reruns edit that message, including a next-month post when that month
arrives. Public messages use one race-list embed; private previews add a second
coverage embed. Each description is at most 4096 characters, with 6000 total
embed characters. Priority events are selected to fit; a visible
**Omitted** count and official-calendar links cover additional events rather than
sending overflow messages. Private previews reserve space for checked time and
source gaps. Large preview gap lists and source lists are visibly summarized with omitted-item counts,
never split into extra messages. Monthly delivery needs **View Channel**,
**Send Messages** and **Embed Links** in the chosen channel. It does not read
channel history or require **Read Message History**.

Monthly settings use `monthly:guild:<guildId>`; the Durable Object binding
`MONTHLY_POSTS` tracks each guild+month's message delivery intent in its own
SQLite storage, independently of weekly settings. Cron walks all KV config pages
and shares research results across guilds with matching saved source lists.
Built-in calendar overrides use `races:calendar:v1:<YYYY-MM>:<sourceId>`, never a
guild config key; followed calendars and discovered events are not written to
this shared cache. Followed-source discovery remains scoped to each guild catalog.
Saved events, sources and hidden series use `monthly:catalog:<guildId>` and
survive post refreshes. Individual events are filtered by overlap with the
target month, then by hidden series, before rendering.
Built-in WEC/IndyCar/NASCAR article sources are currently season-specific to 2027,
and other calendar URLs/templates can change. A future season needs new verified
source discovery or adapter updates; old-year events are rejected rather than
relabeled. IMSA and NASCAR may block direct requests; those failures remain gaps.

### Delivery reliability

Posting goes through a `MonthlyRacePosts` Durable Object, one instance per
guild+month (`idFromName('<guildId>:<month>')`), so concurrent or repeated
delivery attempts for the same guild/month are serialized and can never race
into two Discord creates. Before creating a message, the object persists its
attempted intent to SQLite storage, then durably saves Discord's returned message
ID. Later deliveries edit only that saved ID. No reconciliation footer is sent
and no history scan is performed. Editing an existing message replaces its embeds,
removing any old marker footer on the next successful update.

If a create response is lost or saving the returned ID fails, the attempted intent
remains blocked: retries refuse another create rather than risk a duplicate.
The operator must inspect the destination channel, then repair the existing
guild+month Durable Object's SQLite intent for the relevant `channel_version`:
save the confirmed `message_id` with `status = 'posted'` and `attempted = 1`, or
reset that specific intent only after confirming no message was created. There
is no built-in recovery command; this requires storage intervention. Do not wipe
the object's storage or change channels as a recovery shortcut. Retrying alone
cannot recover an attempted create without a saved ID. Existing rows, including
the legacy `footer_marker` column, remain readable without migration or reset;
the marker value is no longer used. New rows store an empty legacy marker.

A `404` on an existing saved message (deleted) permits one fresh replacement.
Changing channels starts a new versioned delivery intent for the new destination
without touching the old channel's messages. This is fail-closed best-effort
delivery, not a mathematical exactly-once guarantee: uncertain creates or a
Durable Object outage can leave a month's post pending. `MONTHLY_POSTS`
must be configured (see `wrangler.toml`); if the binding is absent, posting fails
closed with no Discord request rather than falling back to an unserialized path.

Offline orchestration smoke (fixture research, mocked KV/Discord; no live writes):

```bash
npx vitest run src/lib/monthly-races.test.ts src/lib/monthly-delivery.test.ts src/lib/race-catalog.test.ts
npm run typecheck
npm run lint
```

Actual Discord posting, permissions and deployed cron delivery require credentials
and a separately authorized deployment; offline tests are not that live smoke.

## 1. Discord Developer Portal Setup

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and create a **New Application**.
2. **General Information** tab → copy the **Application ID** → this is `DISCORD_CLIENT_ID` — and copy the **Public Key** → this is `DISCORD_PUBLIC_KEY`.
3. **Bot** tab → Reset Token → copy it → this is `DISCORD_TOKEN` (used to register commands, and as a Worker secret for the weekly posts). Leave all privileged intents off.
4. **OAuth2 → URL Generator** → check the `bot` and `applications.commands` scopes (no bot permissions are required) → open the generated URL to invite the bot to your server.
5. In Discord, enable Developer Mode (User Settings → Advanced), then right-click your server and **Copy Server ID** → this is `DISCORD_GUILD_ID` (used only for fast dev command registration).
6. Leave **Interactions Endpoint URL** blank for now — you'll set it after the first deploy (Discord verifies it's live before saving it).

## 2. Local Development

Two separate env files, because two different runtimes are involved:

- **`.env`** — used only by the Node-based `deploy-commands` script (`DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_GUILD_ID`).
- **`.dev.vars`** — used by `wrangler dev` to emulate the Worker's secrets locally (`DISCORD_PUBLIC_KEY`, `GEMINI_API_KEY`, optionally `TAVILY_API_KEY` for `/races` live discovery).

```bash
npm install
cp .env.example .env           # fill in DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_GUILD_ID
cp .dev.vars.example .dev.vars # fill in DISCORD_PUBLIC_KEY, GEMINI_API_KEY
npm run deploy-commands        # registers all commands to your dev guild (near-instant)
npm run dev                    # starts a local Worker dev server (wrangler dev)
```

`wrangler dev` gives you a local URL, but Discord needs a publicly reachable
HTTPS endpoint to send interactions to — use `wrangler dev --remote` (routes
through Cloudflare, no local tunnel needed) or deploy to a real Worker (see
below) and test against that instead.

If `wrangler dev` fails to start with a `compatibility date` error, the
installed `wrangler`'s bundled local runtime is older than the
`compatibility_date` in `wrangler.toml`. Newer `wrangler` versions
(≥4.9x) require Node 22+; this project intentionally stays on an older
`wrangler`/`@cloudflare/workers-types` pair compatible with Node 20, with
`compatibility_date` pinned to a date that version supports. Only bump
either if you've also upgraded Node.

## Tests

```bash
npm test   # vitest, runs the schedule parsing and weekly post formatting tests
```

Tests live next to the code as `src/lib/*.test.ts` and run in CI alongside lint
and typecheck. They cover PDF parsing, week matching, endurance grouping,
Mountain time conversion and posting with local service stubs, so nothing hits Discord,
KV or iRacing. The offline `src/lib/fixtures/2027s1-pages.json` fixture contains
unmodified nonempty `unpdf` text items (`text`, `x`, `y`) from PDF pages 31, 32,
48, 85, 107-111 and 160 of the original 2027 Season 1 PDF. It covers winter dates, the
alternate season title, wrapped tracks and a five-page series. Source PDF
SHA-256: `e61b92786726680c249900a3de084dad1c2d44f1feac76412d5bbe16533fd18f`.
The loader URL and HTTP error test stubs fetch; posting tests stub Discord
requests and KV writes without contacting either service.

## 3. Environment Variables / Secrets

| Var | Used by | Notes |
|---|---|---|
| `DISCORD_TOKEN` | `deploy-commands` (Node) | bot token, only for registering commands |
| `DISCORD_CLIENT_ID` | `deploy-commands` (Node) | application ID |
| `DISCORD_GUILD_ID` | `deploy-commands` (Node) | optional, dev-only; guild-scoped registration when set, global when unset |
| `DISCORD_PUBLIC_KEY` | Worker | verifies incoming interaction requests are really from Discord |
| `DISCORD_TOKEN` | Worker | same bot token, used to post the weekly schedule |
| `GEMINI_API_KEY` | Worker | free tier via [Google AI Studio](https://aistudio.google.com/apikey) |
| `GEMINI_MODEL` | Worker | set in `wrangler.toml` `[vars]`, defaults to `gemini-3.1-flash-lite` — a lite model was chosen deliberately for its much higher free-tier request quota than newer flagship Flash models. Google has repeatedly retired free-tier model IDs out from under existing code (this is the third default we've had to change) — if pep talks start 404ing, check [Google AI Studio](https://aistudio.google.com/) for a current model ID |
| `TAVILY_API_KEY` | Worker | optional; enables `/races` live calendar discovery (search). Without it, `/races add`/`source-add` is blocked with setup instructions, and `/races event-add` plus built-in calendars still work. Get a key and review quotas at [Tavily](https://docs.tavily.com/documentation/quickstart); search credits and Gemini inference may incur provider charges |

## 4. Deployment (Cloudflare Workers)

```bash
npx wrangler login                        # one-time, opens a browser
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put TAVILY_API_KEY    # optional, enables /races live discovery
npm run deploy                            # wrangler deploy
```

`wrangler deploy` also provisions the `MONTHLY_POSTS` Durable Object namespace
and its SQLite storage migration automatically from `wrangler.toml`; no manual
Durable Object setup is required.

After the first deploy, copy the Worker's URL (printed by `wrangler deploy` —
of the form `https://<worker-name>.<your-account-subdomain>.workers.dev`,
e.g. `https://box-box-bot.iracing-discord-bot.workers.dev`) into the Discord
app's **General Information → Interactions Endpoint URL** and save — Discord
will immediately PING it to verify it's live. If verification fails, check
that the Worker's secrets are actually set (`npx wrangler secret list` should
show `DISCORD_PUBLIC_KEY` and `GEMINI_API_KEY`) — a missing secret makes every
request fail signature verification, which Discord reports as "could not be
verified."

Inviting the bot to another server doesn't automatically get it the
commands — that requires a **global** command registration (guild-scoped
registration via `DISCORD_GUILD_ID` only reaches that one dev server).
To register globally, temporarily unset `DISCORD_GUILD_ID` and rerun
`npm run deploy-commands`; propagation to newly-invited servers can take up
to ~1 hour. The GitHub Actions deploy workflow below always registers
globally.

`.github/workflows/deploy.yml` deploys automatically on push to `main` via
[`cloudflare/wrangler-action`](https://github.com/cloudflare/wrangler-action),
which also syncs the `DISCORD_PUBLIC_KEY`/`GEMINI_API_KEY` Worker secrets on
every deploy. It needs these repo secrets: `CLOUDFLARE_API_TOKEN`,
`DISCORD_PUBLIC_KEY`, `GEMINI_API_KEY`, `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`.
It also re-registers global slash commands on every deploy (propagation can
take up to ~1 hour, unlike guild-scoped dev commands). `TAVILY_API_KEY` is
optional and intentionally not synced by this workflow: set it once with
`npx wrangler secret put TAVILY_API_KEY` after a deploy if you want live
discovery. Add it to the workflow's `secrets:`/`env:` blocks too only if you
also add a corresponding non-empty repo secret — syncing an unset repo secret
would overwrite an existing Worker secret with an empty value on every deploy.

## Adding Another Command

Add a new file in `src/commands/` exporting a plain command schema object
(see `src/commands/box-box.ts`), add it to the `commands` array in
`src/deploy-commands.ts`, and route to it in `src/worker.ts`'s interaction
handler.
