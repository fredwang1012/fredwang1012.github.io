// The Books section of the page, filled from the public Goodreads shelves. Pure helpers, tested by
// `node --test "tools/books/test/*.test.mjs"`. The fetching and file writing are in sync.mjs.
//
// Goodreads has no API and its shelf feeds are gone; what still answers without a sign-in is the address its
// "add my books to your site" widget loads: a small script that carries the shelf as an HTML string. It is read
// here as text and never run.

const WIDGET = "https://www.goodreads.com/review/custom_widget/";

// Goodreads keeps one answer per widget_id, whatever shelf is asked for next: the same id on a second shelf
// returns the first shelf again. So every request gets an id of its own.
export function widgetUrl(user, shelf, widgetId) {
  const q = new URLSearchParams({
    num_books: "200", order: "d", shelf, show_author: "1", show_cover: "0", show_rating: "0", show_review: "0",
    show_tags: "0", show_title: "1", sort: shelf === "to-read" ? "date_added" : "date_read", widget_id: String(widgetId),
  });
  return `${WIDGET}${user}.Books?${q}`;
}

function unescapeJs(s) {
  return s.replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (_, c) => {
    if (c[0] === "u" || c[0] === "x") return String.fromCharCode(parseInt(c.slice(1), 16));
    return { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0" }[c] ?? c;
  });
}

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] !== "#") return NAMED[e] ?? m;
    const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
}

const text = (s) => decodeEntities(s.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();

// The widget script -> { shelf, books: [{ title, author }] }. Throws when the answer is not a widget.
export function parseWidget(js) {
  const m = /var widget_code = '((?:[^'\\]|\\[\s\S])*)'/.exec(js);
  if (!m) throw new Error("not a Goodreads widget answer");
  const html = unescapeJs(m[1]);
  const shelf = /\/review\/list\/[^"?]*\?(?:[^"]*?&amp;)?shelf=([^&"]+)/.exec(html)?.[1];
  const books = [];
  for (const part of html.split(/<div class="gr_custom_each_container_\d+">/).slice(1)) {
    const title = /<div class="gr_custom_title_\d+">\s*<a\b[^>]*>([\s\S]*?)<\/a>/.exec(part)?.[1];
    const author = /<div class="gr_custom_author_\d+">\s*by\s*<a\b[^>]*>([\s\S]*?)<\/a>/.exec(part)?.[1];
    if (title && text(title)) books.push({ title: text(title), author: author ? text(author) : "" });
  }
  return { shelf: shelf ? decodeURIComponent(shelf) : "", books };
}

// one spelling for comparing: case, accents, quote marks, punctuation and a leading article do not count
export function key(s) {
  return s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[’‘'`]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/^(the|a|an) /, "");
}

// A long title loses its subtitle: "The Song of the Cell: An Exploration of ..." -> "The Song of the Cell".
export function shortTitle(title, rename = {}) {
  if (rename[title]) return rename[title];
  if (title.length <= 48) return title;
  const cut = title.indexOf(": ");
  return cut > 0 ? title.slice(0, cut) : title;
}

const NO_AUTHOR = new Set(["unknown", "anonymous"]);
function tidy(book, rename) {
  const author = NO_AUTHOR.has(book.author.toLowerCase()) ? "" : book.author;
  return { title: shortTitle(book.title, rename), author };
}

// The three shelves and the hand-kept lists in config.json -> what the page shows.
//   hide        titles never shown (the Kindle manual, anything the owner keeps off the page)
//   favourites  hand-picked; listed on their own, so left out of "read"
//   extra       books that are not on Goodreads; dropped by themselves once they are shelved there
// A book is listed once, in the first of: currently reading, favourites, read, to read.
export function buildLists(shelves, config) {
  const hidden = new Set((config.hide ?? []).map(key));
  const seen = new Set();
  const take = (books) => {
    const out = [];
    for (const raw of books) {
      if (hidden.has(key(raw.title))) continue;
      const b = tidy(raw, config.rename);
      const k = key(b.title);
      if (hidden.has(k) || seen.has(k)) continue;
      seen.add(k);
      out.push(b);
    }
    return out;
  };
  const current = take(shelves.current);
  const favourites = take(config.favourites ?? []);
  const read = take([...shelves.read, ...(config.extra?.read ?? [])]);
  const toRead = take([...shelves.toRead, ...(config.extra?.toRead ?? [])]);
  return { current, favourites, read, toRead };
}

export const sameLists = (a, b) =>
  !!a && !!b && ["current", "favourites", "read", "toRead"].every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

// A saved copy is usable when it has the four lists, each a list of { title, author } strings.
export function validSnapshot(d) {
  return !!d && typeof d.updated === "string" && !Number.isNaN(Date.parse(d.updated)) &&
    ["current", "favourites", "read", "toRead"].every((k) => Array.isArray(d[k]) &&
      d[k].every((b) => b && typeof b.title === "string" && b.title && typeof b.author === "string"));
}

// A shelf that answers empty when it held books an hour ago is far more likely a bad answer than a cleared shelf.
// "Currently reading" may be empty: that is what being between books looks like.
export function plausible(next, previous) {
  if (!previous) return next.read.length > 0;
  for (const k of ["read", "toRead"]) {
    if (previous[k].length >= 4 && next[k].length < previous[k].length / 2) return false;
  }
  return true;
}

// ---------- one refresh ----------

// Ask Goodreads for the three shelves. `get(url)` resolves to the answer's text or throws.
export async function readShelves(config, get, seed) {
  const shelves = {};
  let i = 0;
  for (const [name, shelf] of Object.entries(config.shelves)) {
    const parsed = parseWidget(await get(widgetUrl(config.goodreadsUser, shelf, seed + i++)));
    if (parsed.shelf !== shelf) throw new Error(`asked for the ${shelf} shelf, got "${parsed.shelf}"`);
    shelves[name] = parsed.books;
  }
  return shelves;
}

// Decide what the page shows after this run.
//   saved   the copy in the repo (app/public/books.json), or null
//   returns { data, source, publish, warning }
//     source   "goodreads" when the shelves were read now, else which older copy is kept: "live" or "saved"
//     publish  true when the lists differ from the ones on the live site
// When Goodreads does not answer, or answers with something implausible, the newest older copy is kept, so a bad
// hour at Goodreads never empties the page.
export async function refresh({ config, saved, get, now = new Date() }) {
  let live = null;
  try {
    const d = JSON.parse(await get(`${config.liveCopy}?t=${now.getTime()}`));
    if (validSnapshot(d)) live = d;
  } catch { /* first publish, or the site is unreachable: go on without it */ }
  const kept = [live, validSnapshot(saved) ? saved : null].filter(Boolean)
    .sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated))[0] ?? null;

  let data = kept, source = kept && kept === live ? "live" : "saved", warning = "";
  try {
    const lists = buildLists(await readShelves(config, get, now.getTime() % 1e9), config);
    if (!plausible(lists, kept)) throw new Error(`implausible shelves (read ${lists.read.length}, to read ${lists.toRead.length})`);
    // `updated` is when the lists last changed, not when they were last checked
    data = sameLists(lists, kept) ? kept : { updated: now.toISOString(), ...lists };
    source = "goodreads";
  } catch (e) {
    warning = String(e?.cause?.code ?? e?.message ?? e).replace(/\s+/g, " ");
  }
  if (!data) throw new Error(`no book lists: Goodreads did not answer (${warning}) and there is no saved copy`);
  return { data, source, publish: !sameLists(data, live), warning };
}

// ---------- the page ----------

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");

function items(books, from) {
  return books.map((b, i) =>
    `<li><span class="ref">[${from + i}]</span><span><cite>${esc(b.title)}</cite>` +
    (b.author ? ` <span class="au">${esc(b.author)}</span>` : "") + `</span></li>`).join("\n");
}

const list = (books, from, cls = "refs", empty = "") =>
  books.length ? `<ol class="${cls}">\n${items(books, from)}\n</ol>` : empty;
const BETWEEN = `<p class="lead-in">Between books at the moment.</p>`;

// The four blocks of app/index.html that sit between <!-- books:NAME --> and <!-- /books:NAME -->.
export function renderBlocks(d) {
  const n1 = 1, n2 = n1 + d.current.length, n3 = n2 + d.favourites.length, n4 = n3 + d.read.length;
  const count = (n, label) => `          <div class="num"><b>${n}</b><span>${label}</span></div>`;
  const section = (id, title, body) =>
    `    <section class="section" aria-labelledby="${id}">\n      <div class="row"><h2 class="kicker" id="${id}">${title}</h2>` +
    `<div class="c-main">${body}</div><div></div></div>\n    </section>`;
  return {
    preview: [
      `          <p class="sub-label first">Currently reading</p>`,
      `          ${list(d.current, n1, "refs", BETWEEN)}`,
      `          <p class="sub-label">Favourites</p>`,
      `          ${list(d.favourites, n2)}`,
    ].join("\n"),
    counts: [
      count(d.current.length, "currently reading"), count(d.favourites.length, "favourites"),
      count(d.read.length, "read"), count(d.toRead.length, "to read"),
    ].join("\n"),
    lists: [
      section("bv-1", "B.1 Currently reading", list(d.current, n1, "refs", BETWEEN)),
      section("bv-2", "B.2 Favourites", list(d.favourites, n2)),
      section("bv-3", "B.3 Read", list(d.read, n3, "refs cols")),
      section("bv-4", "B.4 To read", list(d.toRead, n4, "refs cols")),
    ].join("\n"),
  };
}

// Put the blocks into the page. Throws when a marker pair is missing, so a page edit cannot silently drop a list.
export function renderInto(html, d) {
  const blocks = renderBlocks(d);
  for (const [name, body] of Object.entries(blocks)) {
    const re = new RegExp(`([ \\t]*)<!-- books:${name} -->[\\s\\S]*?<!-- /books:${name} -->`);
    if (!re.test(html)) throw new Error(`app/index.html has no <!-- books:${name} --> block`);
    html = html.replace(re, (_, pad) => `${pad}<!-- books:${name} -->\n${body}\n${pad}<!-- /books:${name} -->`);
  }
  return html;
}
