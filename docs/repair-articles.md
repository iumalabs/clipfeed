# Repairing stored articles

A better extractor only helps new saves. `deno task repair:articles` finds stored articles whose
text an older extractor cut short or mixed with other page content, replaces the text and queues the
normal `resummarize` job for them. It is a manual maintenance tool; nothing runs it automatically.

## Requirements

- The Cloudflare `cf` CLI, signed in to the account that runs your instance.
- `CLIPFEED_D1_ID` set to your D1 database id.
- The extractor fix deployed. If a job fails, the self-healing sweep fetches the page again with the
  deployed extractor.

## Steps

1. **Plan.** Fetches every published article of the given sources with all its pages, one request
   per second per source, and compares it with the stored text. It respects `robots.txt` and changes
   nothing.

   ```bash
   deno task repair:articles plan --source arstechnica.com --source simonwillison.net
   ```

   An article is `incomplete` when the stored text lacks at least 20% of the live one, and
   `foreign-text` when at least 20% of the stored text is not in the live article. Review
   `.clipfeed-eval/repair/plan.json` before going on.

2. **Apply a batch.** Changes production data.

   ```bash
   deno task repair:articles apply --count 30 --reserve 10
   ```

   Each article uses at least one call of `DAILY_SUMMARY_LIMIT` (read from `wrangler.toml`).
   `--reserve` (default 50) is the part of the limit to leave for the rest of the UTC day; lower it
   only after the day's last agent run. Repeat the command, on the next day if needed, until
   `status` shows nothing left to start.

3. **Check.** `deno task repair:articles status` shows how many are done, waiting and failed.

4. **Restore failures.** `deno task repair:articles restore` puts back the old text and summary of
   the articles whose new summary failed. The self-healing sweep retries most failures by itself, so
   wait an hour or two first.

## What it does not do

- It never posts to Telegram: only articles that were already published there are eligible.
- An article stays visible with its old summary until the new one is ready.
- A new summary clears the English translation, as every resummarize does. It can be requested
  again.

The output directory holds full article texts and the backup needed by `restore`. It is ignored by
git; keep it private, and do not delete it before the repair is finished.
