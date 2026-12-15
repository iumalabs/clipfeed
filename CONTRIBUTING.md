# Contributing

ClipFeed is built with Deno (task runner, formatter, linter, test runner) and bundles with esbuild
invoked from Deno.

## Prerequisites

- [Deno](https://deno.com/) 2.x
- A Cloudflare account and `wrangler` auth (`deno run -A npm:wrangler login`) for `deploy` and any
  `--remote` commands

## Tasks

```
deno task dev     # build, then run wrangler dev with local D1/KV
deno task build   # esbuild-bundle the API and the Preact SPA into dist/
deno task setup   # one-time: create/reuse your D1 + KV resources, apply migrations
deno task deploy  # build, then wrangler deploy
deno task test    # run the test suite (fast — no browser)
deno task e2e     # run the Playwright E2E suite against a real local worker (see Testing below)
deno task fmt     # format
deno task lint    # lint
```

## Project layout

```
packages/api/src/index.ts       Hono app (JSON API + static asset fallback)
packages/web/src/main.tsx       Preact SPA entry (-> dist/web/{app.js,app.css})
packages/web/index.html         SPA HTML template (copied to dist/web/index.html)
packages/extension/             Chrome extension (Manifest V3, see docs/chrome-extension.md)
packages/shared/src/types.ts    Types shared between API, SPA, and extension
migrations/                     D1 schema migrations
```

## Testing

Two layers, both required to run cleanly before opening a PR:

- **`deno task test`** — fast, in-process unit and integration tests (no browser, no real network).
  This includes contract tests (`packages/api/src/wire-shape-contract_test.ts`) that assert a real
  response from every list/detail/search route contains every field the SPA's wire shapes
  (`ArticleListItem`, `PublicArticle`, `SummaryJson`, `SearchResultItem`) declare — the field lists
  themselves (`packages/shared/src/wire-shape-keys.ts`) are checked against their source interfaces
  at compile time, so a column silently dropped from a SQL `SELECT`/projection function fails here
  immediately instead of surfacing later as a quietly-broken SPA feature.
- **`deno task e2e`** — a small Playwright suite (`e2e/`) covering browser-integration regressions
  unit tests structurally can't see: feed pagination + the poll's merge-without-truncation
  guarantee, EN-translate viewport gating, owner-vs-visitor visibility, keyword/semantic search,
  deep-link + logo reset, true all-time tag/source facet counts, owner archive/unarchive/delete, the
  unknown-path 404 view, and the faithfulness badge's actionable per-claim detail. Deliberately does
  **not** exercise retry/resummarize/create-new-article — those enqueue a real
  fetch→extract→summarize pipeline run, which for this suite's fake `e2e-*.example.com` fixture
  domains means a real, slow, doomed-to-fail network call (see `e2e/tests/owner-actions.spec.ts`'s
  doc comment). It boots a real local `wrangler dev` against an isolated D1 (`.wrangler-e2e/`,
  entirely separate from `deno task dev`'s own `.wrangler/` state), seeds deterministic fixtures
  directly via SQL (never through the real pipeline, so no Workers AI call — even local
  `wrangler dev` calls the real Cloudflare account for AI/Vectorize, which this suite avoids
  entirely), runs the suite, then tears everything down. Playwright runs under **Node** (`e2e/` is a
  small sidecar with its own `package.json`), not Deno's npm compat — Playwright's
  browser-automation internals are Node-first and heavily process/worker-thread-dependent, and
  keeping it isolated means it can never disrupt the existing `deno task` commands. First run needs
  `npx --prefix e2e playwright install --with-deps
  chromium` once to fetch the browser.

  Owner-mode E2E flows use a **local-only test bypass** (`E2E_TEST_MODE`, see
  `packages/api/src/auth/access-middleware.ts`) since real Cloudflare Access can't run against a
  local worker — it's gated behind two independent conditions (an env var the harness alone sets,
  plus a request header the harness alone sends) and is provably inert otherwise (see
  `access-middleware_test.ts`'s dedicated inertness suite). **Never set `E2E_TEST_MODE` on a real
  deployment** — wrangler.toml's committed `[vars]` never sets it, and the harness only ever enables
  it via a CLI flag on its own throwaway `wrangler dev` invocation.

  CI runs this suite too, but as an **advisory** (non-blocking) job — see
  `.github/workflows/ci.yml`'s comment for the reasoning (browser E2E carries more infra-flake risk
  than the fast test job, and the drift class it exists to catch is already caught deterministically
  by the contract tests above, which do block).

**Coverage gate:** `deno task coverage` runs `deno task test` under `deno test --coverage` and
prints the per-file line/branch/function report; `deno task coverage:check` does the same and fails
if any of the three drops below **85%** (`deno coverage`'s own `--threshold` flag) — a blocking step
in CI's `check` job. The bar is deliberately a realistic floor, not literal 100%: it's meant to
catch a real regression (a big new untested module, an accidentally-skipped test file), not to force
every last edge case and CLI-glue branch to be unit-tested. Excludes `_test.ts` files themselves,
`testing/` (fakes/test-only infra), `packages/web/vendor/` (self-hosted Swagger UI, never exercised
by `deno test`), and `scripts/` (dev/deploy tooling that mostly wraps real `wrangler` subprocess
calls — not meaningfully unit-testable without a live Cloudflare account, and not part of the
deployed app). This measures `deno test`'s own coverage only — it says nothing about the Playwright
suite above, which covers browser-integration behavior no unit test can see in the first place.

### Git hooks

Activated automatically — `deno task dev` and `deno task setup` both run `scripts/ensure-hooks.ts`
first, which sets `core.hooksPath` to `scripts/git-hooks` the first time either task runs in a clone
(`git config
core.hooksPath scripts/git-hooks`). This is idempotent and never clobbers a
`core.hooksPath` you've already pointed elsewhere on purpose — it only acts when the setting is
unset. Run `deno task hooks:install` directly if you need to (re-)activate it without going through
`dev`/`setup` (e.g. right after switching `core.hooksPath` back). Once active, `git commit` runs
`scripts/git-hooks/pre-commit`, which blocks the commit on the first failing step:
`deno fmt --check`, `deno lint`, `deno task test`, then `deno task
e2e`. Set `SKIP_E2E_HOOK=1` in
the environment for one commit to skip only the (slower) e2e step; there's no flag to skip the rest,
since fmt/lint/unit-tests are fast enough that skipping them isn't worth the risk of pushing
something CI will just reject anyway.

## API documentation

See [docs/api.md](docs/api.md) for the hand-maintained OpenAPI spec and Swagger UI notes.

## Pull requests

- Every PR must correspond to an issue (existing or newly created). Name branches
  `CL-<issue-number>-<short-task-name>` (e.g. `CL-120-list-health`).
- Keep changes focused; follow the forkability and security policies in [CLAUDE.md](CLAUDE.md).
- CI must be green before merge (`deno fmt --check`, `deno lint`, `deno task test`, coverage gate,
  `deno task build`, gitleaks; Playwright E2E is advisory).
- Never commit secrets or owner-specific deployment values; `.dev.vars.example` documents required
  variables without values.
