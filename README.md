# ClipFeed

[![CI](https://github.com/iumalabs/clipfeed/actions/workflows/ci.yml/badge.svg)](https://github.com/iumalabs/clipfeed/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/iumalabs/clipfeed)](https://github.com/iumalabs/clipfeed/releases)
[![License: AGPL v3](https://img.shields.io/github/license/iumalabs/clipfeed)](LICENSE)
[![Open issues](https://img.shields.io/github/issues/iumalabs/clipfeed)](https://github.com/iumalabs/clipfeed/issues)
[![Last commit](https://img.shields.io/github/last-commit/iumalabs/clipfeed)](https://github.com/iumalabs/clipfeed/commits/main)

Personal AI-summarized article feed on Cloudflare Workers. Save articles from a Chrome extension,
Telegram, or the built-in daily scraping agent; the Worker fetches, extracts and summarizes them in
Russian, verifies each summary against the source, and serves a fast Preact SPA from a single
deployment.

![Feed](.github/screenshots/feed.png)

## How it works

1. **Capture.** Send a page from the Chrome extension, paste a link in the SPA or Telegram bot, or
   let the daily scraping agent pick stories from your configured sources.
2. **Pipeline.** A Cloudflare Queues consumer fetches the page (SSRF-safe, honoring `robots.txt`),
   extracts readable text, and asks GPT-6 Luna via AI Gateway for a Russian summary — falling back
   to Claude Haiku 5.5 on timeout, provider error, or failed validation. An independent Clef Flash
   judge then checks every summary claim against the source before it is published.
3. **Read.** The single-column SPA groups articles into Today / Yesterday / Earlier, renders TL;DRs,
   bullet takeaways and full summaries, and supports tag/source filters, keyword and semantic
   search, deep links, and a light/dark theme in Russian or English UI.
4. **Publish.** Optionally, the bot drip-publishes articles to a Telegram channel every 15 minutes,
   with link previews and `og:image` photos.

## Features

- **Trustworthy summaries.** Strict validation with informed retries, deterministic duplicate-bullet
  repair, asymmetric length bounds, and a faithfulness judge that catches unsupported claims — with
  one automatic remediation attempt and owner-only review badges.
- **Chrome extension capture.** Saves the current tab's rendered HTML client-side, bypassing
  anti-bot walls, published as one build with a user-configurable server URL.
- **Daily scraping agent.** RSS and Hacker News sources, interest-guided ranking, topic quotas,
  priority sources, manual and auto-learned domain blocks, title/story/semantic dedup, and
  self-healing retries with a daily LLM budget guard.
- **Semantic search.** `bge-m3` embeddings in Cloudflare Vectorize power meaning-based search and
  duplicate detection, with graceful fallback to stemmed keyword search.
- **Public-read / owner-write.** The feed and SPA are public; every mutation lives under
  `/api/admin/*` and requires a verified Cloudflare Access identity or service token (fails closed).
- **Telegram bot.** Save links by message, run `/digest`, `/publish` or `/scrape`, and publish
  standalone posts with link previews and article images.
- **Fork-friendly.** One Worker serves API and static assets; no hardcoded account IDs, domains, or
  Access settings; self-hosted fonts and Swagger UI; optional bindings degrade gracefully.
- **Hardened by default.** SSRF-safe fetching, `robots.txt` enforcement, 2 MB request body limits,
  input validation, constant-time secret checks, self-hosted OpenAPI docs, and gitleaks in CI.

<p align="center">
  <img src=".github/screenshots/article.png" width="49%" alt="Expanded article card with summary, TL;DR and key points" />
  <img src=".github/screenshots/search.png" width="49%" alt="Keyword search results with search mode toggle" />
</p>
<p align="center">
  <img src=".github/screenshots/add-modal.png" width="49%" alt="Add article dialog" />
  <img src=".github/screenshots/feed-dark.png" width="49%" alt="Article feed in dark theme" />
</p>

## Stack

Cloudflare Workers (Static Assets) · Hono · Preact · TypeScript · D1 · KV · R2 · Queues · Vectorize
· Deno tooling + esbuild. See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, tasks, testing and
project layout.

## Deploy your own (fork)

ClipFeed is designed to be forked and run under your own Cloudflare account — nothing in this repo
is tied to a specific account, domain, or Access team.

1. Fork the repo.
2. `deno run -A npm:wrangler login`, then `deno task setup` — creates (or reuses) your D1 database,
   KV namespace, the `clipfeed-jobs`/`clipfeed-dlq` queues (see
   [Queue-based pipeline execution](docs/architecture.md#queue-based-pipeline-execution)), the
   `clipfeed-embeddings` Vectorize index + its `added_at` metadata index (see
   [Semantic dedup & search](docs/semantic-search.md)), and the `clipfeed-images` R2 bucket (see
   [Article images](docs/architecture.md#article-images)), patches `wrangler.toml` with your real
   D1/KV ids, and applies migrations to the remote database. If the file already holds another
   instance's ids, setup replaces them and clears `PUBLIC_BASE_URL`, `REPO_URL`,
   `TELEGRAM_CHANNEL_ID`, `TELEGRAM_CHANNEL_URL`, `TURNSTILE_SITE_KEY` and `CONTACT_EMAIL`. It never
   commits that patch for you. Commit it yourself, or keep it out of git and use
   [repository variables](#deploying-from-github-actions). **Run this before merging a PR that
   touched `wrangler.toml`'s `[[r2_buckets]]`/`[[vectorize]]` entries** — those bindings fail deploy
   if the underlying resource doesn't exist yet.
3. In Cloudflare AI Gateway, create or select an authenticated Gateway, load
   [Unified Billing credits](https://developers.cloudflare.com/ai-gateway/features/unified-billing/),
   and set **Workers AI Billing → Unified billing**. Leave **Require provider credentials** off and
   the stored provider-key list empty. Set `CF_AI_GATEWAY_ID` in `[vars]` in `wrangler.toml`
   (defaults to the safe name `default` in your own account). The Worker authenticates via its AI
   binding; standalone evaluations use a Cloudflare API token with AI Gateway read and inference
   access. There is no provider credential to configure. For existing deployments, verify the new
   Worker before deleting an old provider key or BYOK configuration. Keep Cloudflare tokens.

   Clef Flash uses Standard Billing through the AI binding without a Gateway setting. `RANK_MODEL`
   defaults to `@cf/cloudflare/clef-flash`; set it to a chat model ID from the Cloudflare catalog to
   use a Gateway-backed ranking model instead. `PENDING_TIMEOUT_MIN` and `QUEUE_WAIT_TIMEOUT_MIN`
   bound in-flight and queued articles.
4. `deno task deploy`.
5. **`workers_dev = false`** in `wrangler.toml` means your Worker does **not** get a `*.workers.dev`
   URL by default after this deploy — attach a custom domain first (Workers & Pages → your Worker →
   Settings → Domains & Routes → Add Custom Domain, on a zone you control), or flip
   `workers_dev = true` locally (uncommitted, or your own commit) if you just want to try the app on
   the free `*.workers.dev` hostname before wiring up a real domain. Either way, once you have a
   reachable URL: reads are public by design — anyone can browse the feed, that's the point (see
   [Protecting your instance](docs/security.md) for the model). But every mutation requires a
   verified Cloudflare Access identity and **fails closed** until that's set up — meaning **you, the
   owner, can't add an article yet either.** Setting up Access (see
   [docs/security.md](docs/security.md)) is the last, required step, not an optional hardening pass.
6. Set these after attaching your domain, in `[vars]` in `wrangler.toml` or as
   [repository variables](#deploying-from-github-actions). They are empty until you fill them in:
   - **`PUBLIC_BASE_URL`** — set it to the exact custom domain from step 5 (e.g.
     `https://your-domain.com`, no trailing slash). Used to build links back to the app in Telegram
     messages (see [docs/telegram.md](docs/telegram.md)): the drip post's card link and the digest
     command's footer. **Leaving this empty doesn't break anything** — those links are simply
     omitted from the message text — but until it's set, a published Telegram post has no way back
     to the actual article card.
   - **`REPO_URL`** (e.g. `https://github.com/you/clipfeed`) — your fork's repo. Shows a GitHub icon
     link in the header and turns the footer's license text into a link to your `LICENSE` file. Both
     stay hidden until you set it.
   - **`CONTACT_EMAIL`** (optional, `[vars]`, empty by default) — adds an email contact to the
     public `GET /bot` transparency page's removal section (see
     [robots.txt & bot transparency](docs/architecture.md#robotstxt--bot-transparency)); the section
     is omitted entirely while this is unset.

   `deno task setup` (step 2) prints a reminder naming `PUBLIC_BASE_URL`/`REPO_URL` if either is
   still empty after provisioning.

   `ROBOTS_RESPECT` (`[vars]`, default `"true"`) needs no action from you — it's on out of the box;
   see [robots.txt & bot transparency](docs/architecture.md#robotstxt--bot-transparency) if you want
   to understand or disable it.

### Deploying from GitHub Actions

Merging a release PR deploys the release when the repository has the secrets `CLOUDFLARE_API_TOKEN`
and `CLOUDFLARE_ACCOUNT_ID`. Without them the deploy is skipped. The values of your instance can
stay out of git: set them under Settings → Secrets and variables → Actions → Variables, and the
workflow writes them into `wrangler.toml` before it deploys.

| Variable               | Value                                                                             |
| ---------------------- | --------------------------------------------------------------------------------- |
| `D1_DATABASE_ID`       | `database_id` that `deno task setup` wrote to `wrangler.toml`                     |
| `KV_NAMESPACE_ID`      | `id` of the `CACHE` namespace that `deno task setup` wrote                        |
| `PUBLIC_BASE_URL`      | Your domain, see step 6                                                           |
| `REPO_URL`             | Your fork, see step 6                                                             |
| `CONTACT_EMAIL`        | Optional, see step 6                                                              |
| `TELEGRAM_CHANNEL_ID`  | Optional, see [Publishing to a channel](docs/telegram.md#publishing-to-a-channel) |
| `TELEGRAM_CHANNEL_URL` | Optional, public `https://t.me/<name>` link for the subscribe banner              |
| `TURNSTILE_SITE_KEY`   | Optional, see [docs/security.md](docs/security.md)                                |

A variable that is set wins over `wrangler.toml`; one that is not set leaves the committed value.
The deploy stops before migrations if either id is missing. `deno task deploy` reads the same names
from your shell environment.

See `.dev.vars.example` for local-dev secrets and variable overrides, and [CLAUDE.md](CLAUDE.md) for
the forkability policy new changes must follow.

Note the daily scraping agent (see [docs/scraping-agent.md](docs/scraping-agent.md)) runs **on by
default** once deployed — it uses the committed `packages/api/sources.json` list, `INTEREST_TOPICS`
default, and the curated-variety config (`packages/api/curation.json`/`blocklist.json`, all
fork-editable, no `[vars]` needed for any of it — see
[Curated variety](docs/scraping-agent.md#curated-variety-topic-quotas-priority-sources-blocklist-auto-learned-blocks)),
and fires twice a day via the 30-minute cron (`AGENT_HOUR_UTC`/`AGENT_HOUR_UTC_2`, defaults
`5`/`17`). Clear either (or both) to `""` if you'd rather opt in later once Access/LLM mode are set
up the way you want.

Two more optional pieces, once the above is working: [Protecting your instance](docs/security.md)
(required before real use — reads are public by design, but writes need this) and
[Telegram bot](docs/telegram.md) (an optional capture path + drip publishing every 15 minutes, off
by default).

## Documentation

- [CONTRIBUTING.md](CONTRIBUTING.md) — prerequisites, tasks, project layout, testing, coverage, git
  hooks and pull request notes.
- [docs/architecture.md](docs/architecture.md) — model routing, Russian-first summaries, validation
  and length tuning, faithfulness check, article images, `robots.txt` transparency, database and
  queue-based pipeline.
- [docs/scraping-agent.md](docs/scraping-agent.md) — daily agent, sources, ranking, curated variety,
  self-healing failures, bullet repair and schedule.
- [docs/evaluation-runner.md](docs/evaluation-runner.md) — the reusable versioned evaluation runner
  used by ClipFeed and sibling services (summary/SlangBot suites, baseline comparison, offline
  rescoring).
- [docs/semantic-search.md](docs/semantic-search.md) — embeddings, semantic dedup and search.
- [docs/telegram.md](docs/telegram.md) — Telegram bot auth, setup, channel publishing and drip
  schedule.
- [docs/security.md](docs/security.md) — public-read / owner-write model, Cloudflare Access setup
  and dormant Turnstile support.
- [docs/chrome-extension.md](docs/chrome-extension.md) — extension build, development load and store
  publishing.
- [docs/repair-articles.md](docs/repair-articles.md) — re-extracting stored articles after an
  extractor fix.
- [docs/api.md](docs/api.md) — interactive Swagger UI and hand-maintained OpenAPI spec.

## License

[GNU Affero General Public License v3.0](LICENSE)
