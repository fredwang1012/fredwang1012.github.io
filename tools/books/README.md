# Books from Goodreads

The Books section of the page (§4 and Appendix B) is filled from the public Goodreads shelves, so shelving a book
there is all it takes to update the site.

## How it works

- `sync.mjs` reads three shelves (currently reading, read, to read) through the address Goodreads' own "add my books
  to your site" widget loads. No sign-in, no key. The answer is read as text and never run.
- It writes the lists to `app/public/books.json` and into `app/index.html`, between the `<!-- books:... -->` markers.
- The deploy workflow runs it before every build and once an hour. The hourly run publishes only when the lists
  differ from the ones on the live site.
- When Goodreads does not answer, or a shelf comes back implausibly empty, the lists on the live site are kept, and
  failing that the copy saved in the repo. The run shows a warning and the site stays as it was.

## What is still by hand (`config.json`)

- `favourites`: Goodreads has no such shelf. They are listed on their own and left out of "read".
- `hide`: titles that are on the shelves and stay off the page.
- `extra`: books that are not on Goodreads. One drops out by itself once it is shelved there.
- `rename`: a shorter title for a book. Titles over 48 characters lose their subtitle without being listed here.

A book appears once, in the first of: currently reading, favourites, read, to read. "Read" is asked for by date
finished, newest first; where a book has no finish date on Goodreads, its place is whatever Goodreads returns.

## Run it

    node tools/books/sync.mjs --dry-run    # read the shelves and report, write nothing
    node tools/books/sync.mjs              # also write books.json and the page
    node tools/books/sync.mjs --render     # no network: rebuild the page from books.json (after editing config.json
                                           # run the line above instead, so the lists are rebuilt)
    node --test "tools/books/test/*.test.mjs"

## Limits

- Goodreads keeps one answer per `widget_id`: asking for a second shelf with the same id returns the first shelf
  again. Each request therefore uses a new id, and the answer's own shelf name is checked.
- The widget carries no reading progress and no dates.
- GitHub pauses scheduled workflows in a repository with no activity for 60 days, and emails first. Re-enable it under
  Actions if that happens; a push to main also publishes fresh lists.
