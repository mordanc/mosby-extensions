# Reviewing an extension

An extension runs inside Mosby with the user's rights, so it can do whatever its `ctx` allows. Being listed here is what tells users it was read. So nothing is merged until a maintainer has read every file it ships.

## Before merging

- CI passes: the rules hold and `index.json` is current.
- Every file in its folder is read, the built bundle included. A bundle that's minified or too big to read is refused: ask for a build that isn't minified.
- For a bundle with a `source` link, the bundle matches that code at the version named.
- It only uses `ctx`, and keeps to the rules in Mosby's extension docs:
  - no reaching into Mosby except through `ctx`;
  - nothing on the page outside its `el`;
  - nothing on `window` or other globals;
  - no copying Mosby's classes.
- It loads nothing from the web: no remote scripts, stylesheets, fonts or images, and no requests to other servers. Themes too, since CSS can load things.
- No `eval`, `new Function`, or code built from strings.
- What it does matches its `description`.

## An update

- Read the diff of the folder, not only the new version's summary. Mosby asks users to review it again, but most will trust the list.
- Its `version` went up.
