import { dirname } from "node:path";
import { type CloudflareAccess, sampleD1 } from "./model-eval/dataset.ts";

function options(args: string[], supported: string[]): Map<string, string> {
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const value = args[i + 1];
    if (!supported.includes(key) || !value || value.startsWith("--") || values.has(key)) {
      throw new Error(`Invalid option: ${key}.`);
    }
    values.set(key, value);
  }
  return values;
}

function env(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`Set ${name} in your environment.`);
  return value;
}

function access(): CloudflareAccess {
  return { account: env("CLOUDFLARE_ACCOUNT_ID"), token: env("CLOUDFLARE_API_TOKEN") };
}

async function writePrivate(path: string, content: string): Promise<void> {
  await Deno.mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await Deno.writeTextFile(path, content, { createNew: true, mode: 0o600 });
}

async function main(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  if (command === "sample") {
    const flags = options(rest, ["--out", "--size"]);
    const size = Number(flags.get("--size") ?? "5");
    if (!Number.isInteger(size) || size < 1 || size > 40) {
      throw new Error("Choose a sample size between 1 and 40.");
    }
    const path = flags.get("--out") ?? ".clipfeed-eval/dataset.json";
    const dataset = await sampleD1(access(), env("CLIPFEED_D1_ID"), size);
    await writePrivate(path, JSON.stringify(dataset, null, 2) + "\n");
    console.log(`Sample saved to ${path}`);
    return;
  }
  if (command === undefined || command === "--help") {
    console.log("deno task eval:models sample [--size 5] [--out .clipfeed-eval/dataset.json]");
    return;
  }
  throw new Error("Unknown command. Use --help for usage.");
}

if (import.meta.main) {
  try {
    await main(Deno.args);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Model evaluation failed.");
    Deno.exitCode = 1;
  }
}
