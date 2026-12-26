import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  buildLists, key, parseWidget, plausible, refresh, renderBlocks, renderInto, sameLists, shortTitle, validSnapshot, widgetUrl,
} from "../lib.mjs";

const here = (p) => new URL(p, import.meta.url);
const widget = readFileSync(here("./widget-read.js.txt"), "utf8");
const config = JSON.parse(readFileSync(here("../config.json"), "utf8"));
const B = (title, author = "Someone") => ({ title, author });

test("a widget answer is read as text: shelf, titles, authors", () => {
  const { shelf, books } = parseWidget(widget);
  assert.equal(shelf, "read");
  assert.deepEqual(books, [
    B("The Idiot", "Fyodor Dostoevsky"),
    B("Kindle User's Guide", "Amazon"),
    B("Fire & Blood", "George R.R. Martin"),
    B("The Titan’s Curse", "Rick Riordan"),
    B("Beowulf", "Unknown"),
  ]);
});

test("an empty shelf parses to no books, and anything else throws", () => {
  const empty = widget.replace(/      <div class=\\"gr_custom_each_container[\s\S]*?(?=  <br style)/, "");
  assert.deepEqual(parseWidget(empty), { shelf: "read", books: [] });
  assert.throws(() => parseWidget("<html><title>Sign in</title></html>"), /not a Goodreads widget/);
  assert.throws(() => parseWidget(""), /not a Goodreads widget/);
});

test("markup inside a title cannot reach the page", () => {
  const evil = widget.replace("The Idiot<\\/a>", "<img src=x onerror=alert(1)>The <b>Idiot<\\/b> &lt;script&gt;<\\/a>");
  const title = parseWidget(evil).books[0].title;
  assert.equal(title, "The Idiot <script>");
  const html = renderBlocks({ current: [B(title, 'A "B" <i>')], favourites: [], read: [], toRead: [] }).preview;
  assert.ok(html.includes("<cite>The Idiot &lt;script&gt;</cite>"));
  assert.ok(html.includes("A &quot;B&quot; &lt;i&gt;"));
  assert.ok(!/<script|<img|<i>/.test(html));
});

test("every request gets its own widget id and asks for one shelf", () => {
  const a = new URL(widgetUrl("64349649", "read", 11)), b = new URL(widgetUrl("64349649", "to-read", 12));
  assert.equal(a.pathname, "/review/custom_widget/64349649.Books");
  assert.equal(a.searchParams.get("shelf"), "read");
  assert.equal(b.searchParams.get("shelf"), "to-read");
  assert.notEqual(a.searchParams.get("widget_id"), b.searchParams.get("widget_id"));
});

test("titles compare without case, accents, quote style or a leading article", () => {
  assert.equal(key("The Titan’s Curse"), key("the titan's curse"));
  assert.equal(key("Natsume Sōseki"), key("natsume soseki"));
  assert.notEqual(key("The Lord of the Rings"), key("The Fellowship of the Ring"));
});

test("only long titles lose their subtitle", () => {
  assert.equal(shortTitle("The Song of the Cell: An Exploration of Medicine and the New Human"), "The Song of the Cell");
  assert.equal(shortTitle("Flatland: A Romance of Many Dimensions"), "Flatland: A Romance of Many Dimensions");
  assert.equal(shortTitle("Chapterhouse: Dune"), "Chapterhouse: Dune");
  assert.equal(shortTitle("The Hobbit, or There and Back Again", config.rename), "The Hobbit");
});

test("the lists: hidden books stay off, favourites and extras are kept, nothing is listed twice", () => {
  const shelves = {
    current: [B("Dune Messiah", "Frank Herbert")],
    read: [B("Dune", "Frank Herbert"), B("The Idiot", "Fyodor Dostoevsky"), B("Kindle User's Guide", "Amazon"),
      B("The Titan’s Curse", "Rick Riordan"), B("Kokoro", "Natsume Soseki"), B("Twilight", "Stephenie Meyer")],
    toRead: [B("Beowulf", "Unknown"), B("Dune Messiah", "Frank Herbert"), B("I Am a Cat", "Natsume Sōseki")],
  };
  const d = buildLists(shelves, config);
  assert.deepEqual(d.current, [B("Dune Messiah", "Frank Herbert")]);
  assert.deepEqual(d.favourites.map((b) => b.title), ["The Brothers Karamazov", "The Idiot", "1984"]);
  const read = d.read.map((b) => b.title);
  assert.deepEqual(read.slice(0, 2), ["Dune", "Kokoro"]); // The Idiot is a favourite; the hidden ones are gone
  assert.ok(read.includes("Norwegian Wood")); // kept by hand: not on Goodreads
  assert.equal(read.filter((t) => t === "Kokoro").length, 1); // on Goodreads now, so the hand-kept copy drops out
  assert.deepEqual(d.toRead, [B("Beowulf", ""), B("I Am a Cat", "Natsume Sōseki"), B("A Song of Ice and Fire", "George R.R. Martin")]);
  for (const hidden of config.hide) {
    assert.ok(![...d.current, ...d.read, ...d.toRead].some((b) => key(b.title) === key(hidden)), hidden);
  }
});

test("a shelf that suddenly empties is not believed, an empty 'currently reading' is", () => {
  const prev = { current: [B("a")], favourites: [], read: [B("a"), B("b"), B("c"), B("d")], toRead: [B("e"), B("f"), B("g"), B("h")] };
  assert.ok(plausible({ ...prev, current: [] }, prev));
  assert.ok(plausible({ ...prev, read: [...prev.read, B("i")] }, prev));
  assert.ok(!plausible({ ...prev, read: [] }, prev));
  assert.ok(!plausible({ ...prev, toRead: [B("e")] }, prev));
  assert.ok(!plausible({ current: [], favourites: [], read: [], toRead: [] }, null));
});

test("saved copies are checked before they are used", () => {
  const ok = { updated: "2026-12-26T00:00:00.000Z", current: [], favourites: [], read: [B("a")], toRead: [] };
  assert.ok(validSnapshot(ok));
  assert.ok(!validSnapshot({ ...ok, updated: "yesterday" }));
  assert.ok(!validSnapshot({ ...ok, read: [{ title: "a" }] }));
  assert.ok(!validSnapshot({ ...ok, toRead: undefined }));
  assert.ok(!validSnapshot(null));
  assert.ok(sameLists(ok, { ...ok, updated: "2027-01-01T00:00:00.000Z" }));
  assert.ok(!sameLists(ok, { ...ok, read: [] }));
});

// a stand-in for the network: the widget for every shelf, and optionally a copy on the live site
function net({ shelves = {}, live, fail = false } = {}) {
  const asked = [];
  const get = async (url) => {
    asked.push(url);
    const u = new URL(url);
    if (u.hostname !== "www.goodreads.com") { if (live) return JSON.stringify(live); throw new Error("HTTP 404"); }
    if (fail) throw new Error("HTTP 403");
    const shelf = u.searchParams.get("shelf");
    const one = (b) => `      <div class=\\"gr_custom_each_container_1\\">\\n <div class=\\"gr_custom_title_1\\">\\n <a href=\\"#\\">${b.title}<\\/a>\\n<\\/div>\\n` +
      `<div class=\\"gr_custom_author_1\\">\\n by <a href=\\"#\\">${b.author}<\\/a>\\n<\\/div>\\n<\\/div>\\n`;
    return `  var widget_code = '<h2><a href=\\"https://www.goodreads.com/review/list/1-x?shelf=${shelves.wrong ?? shelf}&amp;utm_medium=api\\">Books<\\/a><\\/h2>\\n` +
      (shelves[shelf] ?? []).map(one).join("") + `'\n  var widget_div = 1\n`;
  };
  return { get, asked };
}
const GR = { "currently-reading": [B("Dune Messiah", "Frank Herbert")], read: [B("Dune", "Frank Herbert")], "to-read": [B("Hamlet", "William Shakespeare")] };
const now = new Date("2027-01-02T03:04:05.000Z");

test("a refresh reads Goodreads, and says to publish when the live site shows something else", async () => {
  const { get, asked } = net({ shelves: GR });
  const first = await refresh({ config, saved: null, get, now });
  assert.equal(first.source, "goodreads");
  assert.equal(first.publish, true);
  assert.equal(first.data.updated, now.toISOString());
  assert.deepEqual(first.data.current, [B("Dune Messiah", "Frank Herbert")]);
  const ids = asked.filter((u) => u.includes("goodreads")).map((u) => new URL(u).searchParams.get("widget_id"));
  assert.equal(new Set(ids).size, 3);

  // an hour later nothing has changed: same lists, same date, nothing to publish
  const later = await refresh({ config, saved: null, get: net({ shelves: GR, live: first.data }).get, now: new Date(now.getTime() + 3600e3) });
  assert.equal(later.publish, false);
  assert.equal(later.data.updated, first.data.updated);

  // then a new book is started
  const next = await refresh({ config, saved: null, now: new Date(now.getTime() + 7200e3),
    get: net({ shelves: { ...GR, "currently-reading": [B("Children of Dune", "Frank Herbert")] }, live: first.data }).get });
  assert.equal(next.publish, true);
  assert.deepEqual(next.data.current.map((b) => b.title), ["Children of Dune"]);
  assert.ok(next.data.read.some((b) => b.title === "Dune"));
});

test("when Goodreads fails the newest older copy is kept: the live site's, else the repo's", async () => {
  const old = { updated: "2026-12-01T00:00:00.000Z", current: [B("Old")], favourites: [], read: [B("r")], toRead: [] };
  const newer = { ...old, updated: "2026-12-20T00:00:00.000Z", current: [B("Newer")] };

  let r = await refresh({ config, saved: old, get: net({ fail: true, live: newer }).get, now });
  assert.deepEqual([r.source, r.publish, r.data.current[0].title], ["live", false, "Newer"]);
  assert.match(r.warning, /403/);

  r = await refresh({ config, saved: old, get: net({ fail: true }).get, now });
  assert.deepEqual([r.source, r.publish, r.data.current[0].title], ["saved", true, "Old"]);

  // the repo's copy is newer than the site's (a push that changed it): it wins and is published
  r = await refresh({ config, saved: newer, get: net({ fail: true, live: old }).get, now });
  assert.deepEqual([r.source, r.publish, r.data.current[0].title], ["saved", true, "Newer"]);

  await assert.rejects(refresh({ config, saved: null, get: net({ fail: true }).get, now }), /no book lists/);
});

test("a wrong or emptied answer from Goodreads is treated as a failure", async () => {
  const kept = { updated: "2026-12-20T00:00:00.000Z", current: [B("Kept")], favourites: [], read: [B("a"), B("b"), B("c"), B("d")], toRead: [] };
  // the answer is for another shelf (what a reused widget id returns)
  let r = await refresh({ config, saved: kept, get: net({ shelves: { ...GR, wrong: "currently-reading" } }).get, now });
  assert.equal(r.source, "saved");
  assert.match(r.warning, /asked for the read shelf/);
  // the read shelf comes back empty
  r = await refresh({ config: { ...config, extra: {} }, saved: kept, get: net({ shelves: { ...GR, read: [] } }).get, now });
  assert.equal(r.source, "saved");
  assert.match(r.warning, /implausible/);
  assert.equal(r.data.current[0].title, "Kept");
});

test("the page: numbering runs through the four lists, counts match, and re-rendering changes nothing", () => {
  const d = { updated: "2026-12-26T00:00:00.000Z", current: [B("One")], favourites: [B("Two"), B("Three")], read: [B("Four")], toRead: [B("Five"), B("Six")] };
  const page = "<main>\n  <!-- books:preview -->\nold\n  <!-- /books:preview -->\n<aside>\n    <!-- books:counts -->\n    <!-- /books:counts -->\n</aside>\n<!-- books:lists -->x<!-- /books:lists -->\n</main>\n";
  const out = renderInto(page, d);
  assert.deepEqual([...out.matchAll(/\[(\d+)\]/g)].map((m) => +m[1]), [1, 2, 3, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...out.matchAll(/<b>(\d+)<\/b>/g)].map((m) => +m[1]), [1, 2, 1, 2]);
  assert.ok(!out.includes("old"));
  assert.ok(out.includes("  <!-- /books:preview -->\n<aside>"));
  assert.equal(renderInto(out, d), out);
  assert.match(renderInto(page, { ...d, current: [] }), /Between books at the moment/);
  assert.throws(() => renderInto("<main></main>", d), /no <!-- books:preview -->/);
});

test("the committed page shows exactly the committed lists", () => {
  const saved = JSON.parse(readFileSync(here("../../../app/public/books.json"), "utf8"));
  const page = readFileSync(here("../../../app/index.html"), "utf8");
  assert.ok(validSnapshot(saved));
  assert.equal(renderInto(page, saved), page, "run `node tools/books/sync.mjs --render` and commit app/index.html");
});
