import {
  buildConfiguredCandidatePool,
  type CandidatePoolEnv,
} from "../../packages/api/src/agent/agent-pool.ts";
import {
  loadRankingRecentTitles,
  parseAgentDailyPicks,
} from "../../packages/api/src/agent/ranking.ts";
import { fetchAllCandidates } from "../../packages/api/src/agent/sources.ts";
import { isRobotsRespectEnabled } from "../../packages/api/src/pipeline/robots.ts";
import { createRankerDataset } from "./ranker-dataset.ts";

type CaptureEnv = CandidatePoolEnv & Pick<Env, "INTEREST_TOPICS" | "AGENT_DAILY_PICKS">;

// Entry point for local Wrangler dev only. Bind it to loopback and save the response privately.
export default {
  async fetch(request: Request, env: CaptureEnv): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.hostname !== "127.0.0.1" || url.pathname !== "/capture") {
      return new Response(null, { status: 404 });
    }
    if (!env.INTEREST_TOPICS?.trim() || !env.DB || !env.CACHE || (env.VECTORS && !env.AI)) {
      return new Response("Set the production ranking interest and filter bindings.", {
        status: 503,
      });
    }
    // Use production reads; discard robots-cache writes made by the pool builder.
    const cache: CandidatePoolEnv["CACHE"] = {
      get: env.CACHE.get.bind(env.CACHE),
      list: env.CACHE.list.bind(env.CACHE),
      put: async () => {},
    };
    const { candidates, failed } = await fetchAllCandidates();
    const now = new Date();
    const { pool } = await buildConfiguredCandidatePool({ ...env, CACHE: cache }, candidates, now);
    const recentTitles = await loadRankingRecentTitles(env.DB, now);
    const limitations = [
      "Captured before ranking with the production agent pool builder and the configured bindings.",
      "Semantic and robots checks are best-effort, as in the daily agent.",
    ];
    if (!env.VECTORS) limitations.push("No Vectorize binding: semantic deduplication was skipped.");
    if (!isRobotsRespectEnabled(env.ROBOTS_RESPECT)) {
      limitations.push("Robots filtering was disabled by configuration.");
    }
    if (failed.length) {
      limitations.push(`Sources unavailable: ${failed.map(({ id }) => id).join(", ")}.`);
    }
    const dataset = await createRankerDataset(pool, now, {
      interests: env.INTEREST_TOPICS,
      pickCount: parseAgentDailyPicks(env.AGENT_DAILY_PICKS),
      inputStage: "production-filtered-pool",
      recentTitles,
      limitations,
    });
    return Response.json(dataset, { headers: { "Cache-Control": "no-store" } });
  },
};
