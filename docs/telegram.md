# Telegram bot

Optional capture path + drip publishing every 15 minutes, entirely separate from the extension/SPA.
Send the bot a link and it saves the article the same way the web UI does. Instead of a once-daily
wall-of-text digest, ClipFeed publishes up to **two standalone posts per tick** — one from the
regular queue and one from the separate Hacker News queue — title, TL;DR, key points, and a link to
the full card — during a configurable daily window (see
[Drip publishing (cron)](#drip-publishing-cron) below); `/publish` forces the next queued article
out immediately instead of waiting for the next tick, and `/digest` still exists for an on-demand
plain-text summary of the last 24h if you want one. `/scrape` runs the daily scraping agent (see
[Daily scraping agent](scraping-agent.md) below) on demand instead of waiting for its own cron
hour(s). The bot only ever acts on messages from your own chat — every other chat gets a one-line
refusal and nothing else happens.

## How auth works here (read this before wiring it up)

The Telegram Bot API delivers updates to your Worker via an HTTP webhook, and Telegram has no way to
attach a Cloudflare Access identity to that request — so `POST /api/telegram/webhook` is
**intentionally public**, sitting outside `/api/admin/*` alongside the other public routes (see
[Protecting your instance](security.md) for the overall model). Its own auth is a shared secret
Telegram echoes back on every call, in the `X-Telegram-Bot-Api-Secret-Token` header, checked with a
constant-time comparison. On top of that, the bot only ever acts on messages from the one chat id
you configure — every other chat gets a one-line refusal and nothing else happens. The endpoint 404s
outright (doesn't even reveal it exists) unless all three secrets below are set.

## Configuration

Three secrets, active only when **all three** are set (see `.dev.vars.example` for where to get each
value):

- `TELEGRAM_BOT_TOKEN` — from [@BotFather](https://t.me/BotFather) (`/newbot`).
- `TELEGRAM_WEBHOOK_SECRET` — any random string; `deno task telegram:setup` can generate one for
  you.
- `TELEGRAM_OWNER_CHAT_ID` — your numeric chat id; see "Finding your chat id" below.

Plus `[vars]`, all optional:

- `PUBLIC_BASE_URL` (e.g. `https://example.com`) — used to build links in bot messages (each drip
  post's card link, the digest footer, the "saved" reply) and the `GET /a/:id` link-preview route's
  `og:url`. Left as `""` by default; bot messages simply omit the link when it's empty, and `/a/:id`
  serves the plain SPA shell instead of injecting Open Graph tags. **Set this before relying on the
  drip's card links** — they point at `PUBLIC_BASE_URL + "/a/<id>"`, which is meaningless while it's
  blank.
- `TELEGRAM_CHANNEL_ID` (default `""`) — when set, drip posts go to this channel instead of your own
  DM. See [Publishing to a channel](#publishing-to-a-channel) below.
- `TELEGRAM_CHANNEL_URL` (default `""`) — the public `https://t.me/<name>` link shown to visitors as
  a "Subscribe on Telegram" banner (sidebar on desktop, bottom of the filter sheet on mobile),
  exposed via `GET /api/config` as `telegram_channel_url`. This is distinct from
  `TELEGRAM_CHANNEL_ID` above: the id is what the bot POSTs to internally and is never itself a
  clickable link (it may be a numeric `-100...` id for private channels), while this is the
  human-facing join link for a public channel. Only a well-formed `https://t.me/<name>` URL renders
  the banner — leave it unset to omit the banner entirely.
- `PUBLISH_START_HOUR_UTC` / `PUBLISH_END_HOUR_UTC` (defaults `4` / `18`), `PUBLISH_ENABLED`
  (default `true`), `PUBLISH_MAX_PER_DAY` (default `20`, general queue), and
  `PUBLISH_SECURITY_MAX_PER_DAY` (default `15`, independent security queue; `0` disables it) — see
  [Drip publishing (cron)](#drip-publishing-cron) below.

## Setup

Get your chat id **before** registering the webhook — `getUpdates` (used to look it up) and a live
webhook can't both be active for the same bot, so doing this after step 5 below means untangling a
409 instead (see "Finding your chat id"):

1. Talk to [@BotFather](https://t.me/BotFather), `/newbot`, follow the prompts — it gives you a bot
   token shaped like `123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11`.
2. Message your new bot once (anything — even just `/start`), then find your chat id:
   ```
   deno task telegram:setup --get-chat-id
   ```
   Prints every chat id seen in recent messages — use the one for your own private chat as
   `TELEGRAM_OWNER_CHAT_ID` below. (See "Finding your chat id" if this fails with a 409.)
3. `deno task deploy` first, if you haven't already — the webhook needs a live URL to register
   against.
4. Set the three secrets:
   ```
   deno run -A npm:wrangler secret put TELEGRAM_BOT_TOKEN
   deno run -A npm:wrangler secret put TELEGRAM_WEBHOOK_SECRET
   deno run -A npm:wrangler secret put TELEGRAM_OWNER_CHAT_ID
   ```
   (Optionally also `deno run -A npm:wrangler secret put PUBLIC_BASE_URL`, or add it to
   `wrangler.toml`'s `[vars]` — it's not sensitive.)
5. Register the webhook with Telegram:
   ```
   deno task telegram:setup
   ```
   Prompts for the bot token, a webhook secret (press Enter to have it generate one — copy that
   value into step 4's `TELEGRAM_WEBHOOK_SECRET` if you do), and your deployed instance's public
   base URL; then calls Telegram's `setWebhook` and prints `getWebhookInfo` so you can confirm it
   took. (Deno's `prompt()` needs a real terminal — `--token=`/`--secret=`/`--base-url=` flags are
   also accepted for non-interactive use, but note those land in shell history, so prefer the
   prompts for a one-off run.)
6. Message your bot: `/start` for help, paste a link to save it, `/digest` for an on-demand summary,
   `/publish` to force the next queued article out right now, `/scrape` to run the daily scraping
   agent right now.

## Publishing to a channel

By default, drip posts land in your own DM — the same surface the old digest used, so the feature
works before you've set anything else up. To publish to a channel instead:

1. Create a Telegram channel (public or private).
2. Add your bot as an **admin** of the channel, with permission to post messages.
3. Set `TELEGRAM_CHANNEL_ID` to the channel's `@username` (public channels) or its numeric id, which
   looks like `-100XXXXXXXXXX` (private channels — forward a message from the channel to
   [@userinfobot](https://t.me/userinfobot) to get it). A `[vars]` entry in `wrangler.toml`, a
   [repository variable](../README.md#deploying-from-github-actions) or a secret works; it isn't
   sensitive.

Once set, both drip streams and `/publish` post there instead of your DM. Clear it back to `""` to
revert to DMs. Manual `/publish` advances the general queue.

**Finding your chat id:** message your bot at least once (anything — even just `/start`), then run:

```
deno task telegram:setup --get-chat-id
```

It calls `getUpdates` and prints every chat id seen in recent messages — use the one for your own
private chat. If this fails with **409**, a webhook is already registered for this bot — Telegram
refuses `getUpdates` while a webhook is active (this is why step 2 above runs before step 5). Either
message [@userinfobot](https://t.me/userinfobot) for your numeric id instead, or temporarily remove
the webhook:

```
deno task telegram:setup --delete-webhook   # asks for confirmation first; add --yes to skip it
deno task telegram:setup --get-chat-id
deno task telegram:setup                    # re-registers the webhook once you have the id
```

## Drip publishing (cron)

`wrangler.toml`'s `[triggers]` section runs a single cron **every 15 minutes**. The drip publish job
runs on every tick, gated by its own window. The scraping agent (see
[Daily scraping agent](scraping-agent.md) below), the security feed poll and the healing sweep run
only on the `:00` and `:30` ticks.

```
[triggers]
crons = ["*/15 * * * *"]
```

On every enabled tick (window or not — see below), ClipFeed first sweeps: any `ready`, non-archived,
still-unpublished article added **before the current UTC day** is marked as skipped-stale rather
than left to queue forever (Task 37 — see
[Today-only selection and stale articles](#today-only-selection-and-stale-articles) below). Then, if
the current UTC hour falls inside `[PUBLISH_START_HOUR_UTC, PUBLISH_END_HOUR_UTC)` and
`PUBLISH_ENABLED` isn't the literal `"false"`, ClipFeed advances **one of two independent queues**.
They take turns, so posts are spread evenly instead of arriving in pairs:

- the **general queue** goes at `:00` and `:30`. It picks the oldest `ready`, non-archived,
  not-yet-published article added **on the current UTC day** that belongs to neither the security
  queue nor the Hacker News feed (`hn` tag), up to `PUBLISH_MAX_PER_DAY` sends;
- the **security queue** goes at `:15` and `:45`. It picks the oldest such article found by the
  [security stream](#security-stream-the-hacker-news), up to `PUBLISH_SECURITY_MAX_PER_DAY` sends,
  with its own counter and no effect on the general cap.

If a queue is empty on its turn, nothing is sent and the other queue does not take the slot.
Articles from Hacker News (`news.ycombinator.com`) stay in their own feed on the site and are not
posted by the drip.

Keep the cron at 15 minutes: with `*/30` the security queue never gets a turn.

Both streams post the same standalone format (title in bold, the TL;DR, the key-point bullets, a
"Читать полностью →" link to its card via `PUBLIC_BASE_URL + "/a/<id>"` — a real path, not a hash
fragment; see [Link previews](#link-previews-get-aid) below — and a source line whose domain name
links to the original article). The second link does not change the preview: photo posts have none,
and text posts pin it to the ClipFeed card. With the stock config that is up to `25` general + `15`
security = `40` drip posts per UTC day, bounded independently by the caps and the 2–18 UTC window.
An article is marked published the moment it's posted (or skipped — see below) so it's never sent
twice, even across restarts or config changes.

## Security stream (The Hacker News)

The security queue carries fresh vulnerabilities, exploits, breaches, malware and threat research
from [The Hacker News](https://thehackernews.com) (source id `thehackernews`). This is a different
site from Hacker News (`news.ycombinator.com`, source id `hn`).

Every 30 minutes inside the publish window ClipFeed fetches that feed, applies the same dedup and
block rules as the scraping agent, and asks Clef Flash what each new article is about. Specific
vulnerabilities, attacks and technical findings are saved with the `security-alert` tag and go
through the normal pipeline. Digests, sponsored posts, guides, opinion, court cases and product news
are left out; the scraping agent can still pick those for the general feed.

An article is accepted when the combined probability of the finding categories reaches `0.55`
(`SECURITY_FINDING_THRESHOLD` in `packages/api/src/agent/security-feed.ts`). The value was set on 50
hand-labelled feed items from December 2026. Unwanted items scored at most 0.50 and wanted ones at
least 0.56, so treat it as a starting point and not as a measured error rate. If the feed or the
model is unavailable, nothing is saved and the next poll tries again.

Polling needs a configured Telegram bot, `PUBLISH_ENABLED`, and `PUBLISH_SECURITY_MAX_PER_DAY` above
`0`. News published overnight is picked up when the window opens. Saved articles count towards
`DAILY_SUMMARY_LIMIT`. Removing `thehackernews` from `packages/api/sources.json` turns the stream
off.

## Immediate publish for manually-added articles

Task 66: an article added through the SPA's "Add" modal (`added_via: "manual"`) posts to the
Telegram channel **immediately** once its pipeline run reaches `ready`, instead of waiting for the
next drip tick — the owner explicitly chose to save this one right now, so there's no reason to make
it wait in the same queue as agent-picked articles. The hook fires once, right after the image stage
(so a same-post photo upload is possible when an `og:image` was found — same
`sendPhoto`/`sendMessage` logic as the drip queue itself, see above), for both a fresh pipeline run
and a resummarize. It bypasses `PUBLISH_START_HOUR_UTC`/`PUBLISH_END_HOUR_UTC` (same precedent as
the owner-only `/publish` command) **and, unlike the `/publish` command, is also exempt from both
`PUBLISH_MAX_PER_DAY` and `PUBLISH_SECURITY_MAX_PER_DAY`** — the owner explicitly chose to save and
post this one article right now, so it's a separate, uncapped action rather than a slot drawn from
either drip queue's daily budget: it never gets blocked by an already-exhausted cap, and sending it
never counts against either cap for the rest of the day. It still respects the faithfulness-fail
skip — a likely-inaccurate summary still never gets posted, cap or no cap. Articles added via the
extension, the daily scraping agent, or Telegram's own URL-drop stay on the regular drip (and its
cap); only `manual` gets the immediate, uncapped post. If Telegram isn't configured,
`PUBLISH_ENABLED` is `"false"`, or the send itself fails, the article still ends up `ready` as
normal — a missing/misbehaving Telegram integration never blocks or fails an otherwise-successful
add.

## Today-only selection and stale articles

Task 37: the drip selects only articles added on the **current UTC calendar day** — not a rolling
window. Each stream's `PUBLISH_MAX_PER_DAY` / `PUBLISH_SECURITY_MAX_PER_DAY` posts/day cap (see
below) is enough for a full day's picks of that stream to fit inside "today", so freshness beats
completeness. An article that doesn't get posted before the day ends is **not** carried over and
published later — it stays visible in the feed like any other article, it just never goes out over
Telegram. To stop the job re-scanning a growing backlog of old candidates on every tick, any such
article is marked with a sentinel value in its existing `telegram_published_at` column (distinct
from a real publish timestamp, but every reader of that column only ever checks NULL vs. NOT NULL,
never parses it as a date — so reusing the column avoids a migration) the first tick after its day
has passed, logged as `publish_skipped_stale
{count}`. This sweep is idempotent: once marked, a row
can never be reconsidered, so there's no re-looping.

## Daily post cap

**`PUBLISH_MAX_PER_DAY`** ([vars] in `wrangler.toml`, default `25`) caps how many articles the
general drip queue actually sends per UTC day — a KV counter (`published:<YYYY-MM-DD>`, 48h TTL)
increments on every real general drip send and resets naturally at the next UTC day. This matters
because the scraping agent can produce more than one batch in a day (see
[Daily scraping agent](scraping-agent.md) below and Task 36's run-level idempotency); without the
cap, a second batch's worth of picks would otherwise all drip out on top of the first. Once the cap
is hit, both the cron job and manual `/publish` no-op for the general stream (logged as
`publish_cap_reached`) rather than posting further — `/publish` replies with "Дневной лимит
публикаций достигнут (N)" and, unlike `/scrape force`, has **no bypass**: the cap is a flood guard,
not an inconvenience.

**`PUBLISH_SECURITY_MAX_PER_DAY`** ([vars] in `wrangler.toml`, default `15`, `0` disables) is a
separate daily cap for the security queue. It uses its own KV counter
(`published-security:<YYYY-MM-DD>`, 48h TTL) and never counts against `PUBLISH_MAX_PER_DAY`. It
replaces `PUBLISH_HN_MAX_PER_DAY`, which is no longer read. Both caps apply only to real sends: a
faithfulness-`'fail'` skip (see below) never counts against either cap and is never blocked by it,
since it's never actually sent to Telegram. **Manually-added articles' immediate publish is exempt
from both caps entirely** — see
[Immediate publish for manually-added articles](#immediate-publish-for-manually-added-articles)
above; it's a separate, owner-initiated action, not a slot either drip queue budgets for.

## Link previews (`GET /a/:id`)

A hash fragment (`#article-<id>`, still accepted by the SPA for already-published posts) is never
sent to the server — link-preview crawlers (Telegram's included) only ever fetch a URL's raw HTML,
so a hash-only link can never get its own preview. Drip posts therefore link to `/a/<id>`, a real
path the Worker serves directly: it reads the SPA's own `index.html` from the static assets and
injects per-article `og:title`/`og:description`/`og:url`/`og:site_name`/`og:type`/`twitter:card`
meta tags into it (`Cache-Control: public, max-age=300`), then hands the same page to the browser,
which boots the SPA as normal and expands that card. An unknown id, a not-yet-`ready` article, or an
unset `PUBLIC_BASE_URL` all serve the plain, un-modified shell instead — never a 404.

An article whose faithfulness check came back `'fail'` (see
[Faithfulness check](architecture.md#faithfulness-check)) is **skipped silently** — never posted,
since broadcasting a likely-inaccurate summary is worse than staying quiet — but still marked as
handled, so the drip queue advances past it instead of retrying the same skip forever. Nothing in
the SPA or `/digest` is affected; this only changes what the bot broadcasts.

`PUBLISH_ENABLED` set to `"false"` turns the whole job off (no posts, cron or `/publish`, and no
stale sweep either); any other value, including leaving it unset, means "on" — same "only the
literal false disables it" convention as `FAITHFULNESS_CHECK`.
`PUBLISH_START_HOUR_UTC`/`PUBLISH_END_HOUR_UTC`, `PUBLISH_MAX_PER_DAY` and
`PUBLISH_SECURITY_MAX_PER_DAY` are all `[vars]` strings parsed defensively (an invalid or missing
value falls back to the documented default — `4`/`18`/`20`/`15` respectively — with a logged
warning) rather than disabling anything — the hour vars only bound the window and the caps only
bound the counts, neither is an on/off switch itself (`PUBLISH_SECURITY_MAX_PER_DAY=0` explicitly
disables only the security stream). Always **UTC**, regardless of your own timezone. The production
deploy runs after Release Please creates a GitHub release from a merged release PR. That workflow
and `deno task deploy` apply the triggers from `wrangler.toml` automatically. The webhook has a
separate registration step.

## Problem alerts to the owner

One hour after the first agent run of the day (`AGENT_HOUR_UTC`), the bot checks the last 24 hours
and writes to `TELEGRAM_OWNER_CHAT_ID`, never to the channel, if something is wrong:

- a scheduled agent run did not complete, or no run saved an article;
- a source failed to load in each of the last four runs;
- five or more articles failed with the same error;
- the daily summary limit was used up the day before.

It sends at most one message a day and nothing when all is well. There is no separate setting: the
check needs a configured bot and an active agent schedule. See `owner-alert.ts`.

## Privacy

Drip posts go to `TELEGRAM_CHANNEL_ID` if you've set one, otherwise to your own
`TELEGRAM_OWNER_CHAT_ID` — never anywhere else. The webhook (saving links, `/digest`, `/publish`,
`/scrape`) only ever acts on messages from your own chat. Saving via Telegram reuses the exact same
extract → summarize → persist pipeline as every other capture path (including the daily cost guard)
— nothing Telegram-specific is duplicated.
