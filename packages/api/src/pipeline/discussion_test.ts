import { assert, assertEquals } from "@std/assert";
import { findDiscussion, MIN_DISCUSSION_COMMENTS } from "./discussion.ts";

const PAGE = "https://example.com/post";

function fakeSite(
  { hits, children = [], kids }: { hits: unknown[]; children?: unknown[]; kids?: number[] },
) {
  return (url: string) => {
    if (url.includes("/search?")) return Promise.resolve(JSON.stringify({ hits }));
    if (url.includes("/items/")) return Promise.resolve(JSON.stringify({ id: 1, children }));
    return kids ? Promise.resolve(JSON.stringify({ kids })) : Promise.reject(new Error("down"));
  };
}

const story = (over = {}) => ({
  objectID: "1",
  title: "Story",
  url: "http://www.example.com/post/",
  num_comments: MIN_DISCUSSION_COMMENTS,
  ...over,
});

Deno.test("findDiscussion: ranked comments with replies, as plain text without names", async () => {
  const children = [
    { id: 11, author: "alice", text: "Second", children: [] },
    {
      id: 10,
      author: "bob",
      text: "It&#x27;s <i>fast</i><p>Really",
      children: [{ id: 12, author: "carol", text: "No", children: [] }],
    },
    { id: 13, author: null, text: null, children: [] },
  ];
  const found = await findDiscussion(PAGE, fakeSite({ hits: [story()], children, kids: [10, 11] }));
  assertEquals(found, {
    url: "https://news.ycombinator.com/item?id=1",
    title: "Story",
    text: "Comment: It's fast\nReally\nReply: No\n\nComment: Second",
  });
});

Deno.test("findDiscussion: keeps the given order when the ranking cannot be read", async () => {
  const children = [{ id: 1, text: "A" }, { id: 2, text: "B" }];
  const found = await findDiscussion(PAGE, fakeSite({ hits: [story()], children }));
  assertEquals(found?.text, "Comment: A\n\nComment: B");
});

Deno.test("findDiscussion: one long thread does not push out the others", async () => {
  const children = [{ id: 1, text: "x".repeat(20_000) }, { id: 2, text: "Other view" }];
  const found = await findDiscussion(PAGE, fakeSite({ hits: [story()], children }));
  assert(found?.text.endsWith("Comment: Other view"));
});

Deno.test("findDiscussion: null for another page, a small discussion or a failed search", async () => {
  const children = [{ id: 1, text: "A" }];
  const find = (hits: unknown[]) => findDiscussion(PAGE, fakeSite({ hits, children }));
  assertEquals(await find([]), null);
  assertEquals(await find([story({ url: "https://example.com/post-2" })]), null);
  assertEquals(await find([story({ num_comments: MIN_DISCUSSION_COMMENTS - 1 })]), null);
  assertEquals(await find([story({ objectID: "1/../x" })]), null);
  assertEquals(await findDiscussion(PAGE, () => Promise.reject(new Error("down"))), null);
});
