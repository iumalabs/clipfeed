// Fills wrangler.toml with the values of one deployed instance, taken from the
// environment, so they don't have to be committed. Used by deploy.yml, which
// passes GitHub repository variables, and by `deno task deploy`.
//
// A value committed in wrangler.toml is kept when its variable is not set, so a
// fork can use either way.

import {
  INSTANCE_VARS,
  patchD1DatabaseId,
  patchKvNamespaceId,
  readD1DatabaseId,
  readKvNamespaceId,
  readVarValue,
  resetD1DatabaseId,
  resetKvNamespaceId,
  setVarValue,
} from "./setup.ts";

const WRANGLER_TOML_PATH = "wrangler.toml";
const D1_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const KV_ID = /^[0-9a-f]{32}$/;
// Values are written between double quotes, so nothing may end the string.
const SAFE_VALUE = /^[^"\\\p{Cc}]*$/u;

export interface InstanceConfigResult {
  toml: string;
  applied: string[];
  empty: string[];
  errors: string[];
}

export function applyInstanceConfig(
  toml: string,
  env: Record<string, string | undefined>,
): InstanceConfigResult {
  const applied: string[] = [];
  const errors: string[] = [];
  let next = toml;

  const d1 = env.D1_DATABASE_ID?.trim();
  if (d1) {
    next = patchD1DatabaseId(resetD1DatabaseId(next), d1);
    applied.push("D1_DATABASE_ID");
  }
  const kv = env.KV_NAMESPACE_ID?.trim();
  if (kv) {
    next = patchKvNamespaceId(resetKvNamespaceId(next), kv);
    applied.push("KV_NAMESPACE_ID");
  }
  if (!D1_ID.test(readD1DatabaseId(next) ?? "")) {
    errors.push("D1_DATABASE_ID is missing or is not a D1 database id");
  }
  if (!KV_ID.test(readKvNamespaceId(next) ?? "")) {
    errors.push("KV_NAMESPACE_ID is missing or is not a KV namespace id");
  }

  for (const key of INSTANCE_VARS) {
    const value = env[key]?.trim();
    if (!value) continue;
    if (!SAFE_VALUE.test(value)) {
      errors.push(`${key} contains a quote, a backslash or a control character`);
      continue;
    }
    next = setVarValue(next, key, value);
    if (readVarValue(next, key) === value) applied.push(key);
    else errors.push(`${key} has no line in wrangler.toml`);
  }

  const empty = INSTANCE_VARS.filter((key) => readVarValue(next, key) === "");
  return { toml: next, applied, empty, errors };
}

if (import.meta.main) {
  const toml = await Deno.readTextFile(WRANGLER_TOML_PATH);
  const result = applyInstanceConfig(toml, Deno.env.toObject());
  if (result.errors.length > 0) {
    for (const error of result.errors) console.error(`Instance config: ${error}`);
    console.error(
      "Run `deno task setup`, or set the variables described in README.md. Nothing was changed.",
    );
    Deno.exit(1);
  }
  if (result.toml !== toml) await Deno.writeTextFile(WRANGLER_TOML_PATH, result.toml);
  console.log(`Instance config from the environment: ${result.applied.join(", ") || "none"}`);
  if (result.empty.length > 0) console.log(`Deployed empty: ${result.empty.join(", ")}`);
}
