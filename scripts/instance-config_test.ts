import { assertEquals } from "@std/assert";
import { applyInstanceConfig } from "./instance-config.ts";
import {
  INSTANCE_VARS,
  readD1DatabaseId,
  readKvNamespaceId,
  readVarValue,
  resetInstanceConfig,
} from "./setup.ts";

const COMMITTED = await Deno.readTextFile(new URL("../wrangler.toml", import.meta.url));
const EMPTY = resetInstanceConfig(COMMITTED);
const D1 = "11111111-2222-3333-4444-555555555555";
const KV = "a".repeat(32);
const IDS = { D1_DATABASE_ID: D1, KV_NAMESPACE_ID: KV };

Deno.test("applyInstanceConfig: fills ids and vars from the environment", () => {
  const env = {
    ...IDS,
    PUBLIC_BASE_URL: "https://clips.example.com",
    TELEGRAM_CHANNEL_ID: "@example",
    TELEGRAM_CHANNEL_URL: "https://t.me/example",
  };
  const { toml, errors, empty } = applyInstanceConfig(EMPTY, env);

  assertEquals(errors, []);
  assertEquals(readD1DatabaseId(toml), D1);
  assertEquals(readKvNamespaceId(toml), KV);
  assertEquals(readVarValue(toml, "PUBLIC_BASE_URL"), "https://clips.example.com");
  assertEquals(readVarValue(toml, "TELEGRAM_CHANNEL_ID"), "@example");
  assertEquals(readVarValue(toml, "TELEGRAM_CHANNEL_URL"), "https://t.me/example");
  assertEquals(empty, ["REPO_URL", "TURNSTILE_SITE_KEY", "CONTACT_EMAIL"]);
  // Everything else stays as committed.
  assertEquals(resetInstanceConfig(toml), EMPTY);
});

Deno.test("applyInstanceConfig: every instance var has a line to fill", () => {
  const env = Object.fromEntries(INSTANCE_VARS.map((key) => [key, `value-of-${key}`]));
  const { toml, errors, empty } = applyInstanceConfig(EMPTY, { ...IDS, ...env });
  assertEquals(errors, []);
  assertEquals(empty, []);
  for (const key of INSTANCE_VARS) assertEquals(readVarValue(toml, key), `value-of-${key}`);
});

Deno.test("applyInstanceConfig: placeholder ids are an error", () => {
  assertEquals(applyInstanceConfig(EMPTY, {}).errors.length, 2);
  // GitHub passes an unset repository variable as an empty string.
  assertEquals(applyInstanceConfig(EMPTY, { D1_DATABASE_ID: "", KV_NAMESPACE_ID: KV }).errors, [
    "D1_DATABASE_ID is missing or is not a D1 database id",
  ]);
  assertEquals(applyInstanceConfig(EMPTY, { ...IDS, KV_NAMESPACE_ID: "CACHE" }).errors.length, 1);
});

Deno.test("applyInstanceConfig: committed values are kept when nothing is set", () => {
  const committed = applyInstanceConfig(EMPTY, { ...IDS, REPO_URL: "https://example.com/r" }).toml;
  const result = applyInstanceConfig(committed, { REPO_URL: "" });
  assertEquals(result.errors, []);
  assertEquals(result.toml, committed);
});

Deno.test("applyInstanceConfig: the environment wins over committed values", () => {
  const committed = applyInstanceConfig(EMPTY, { ...IDS, REPO_URL: "https://example.com/a" }).toml;
  const kv = "b".repeat(32);
  const { toml } = applyInstanceConfig(committed, {
    KV_NAMESPACE_ID: kv,
    REPO_URL: "https://example.com/b",
  });
  assertEquals(readD1DatabaseId(toml), D1);
  assertEquals(readKvNamespaceId(toml), kv);
  assertEquals(readVarValue(toml, "REPO_URL"), "https://example.com/b");
});

Deno.test("applyInstanceConfig: a value cannot break out of its string", () => {
  for (const REPO_URL of ['x"\nADMIN = "1', "a\\b", "a\nb"]) {
    const { toml, errors } = applyInstanceConfig(EMPTY, { ...IDS, REPO_URL });
    assertEquals(errors, ["REPO_URL contains a quote, a backslash or a control character"]);
    assertEquals(readVarValue(toml, "REPO_URL"), "");
  }
  // "$1" and "$&" have a meaning in String.replace.
  const { toml } = applyInstanceConfig(EMPTY, { ...IDS, REPO_URL: "https://example.com/$1$&" });
  assertEquals(readVarValue(toml, "REPO_URL"), "https://example.com/$1$&");
});
