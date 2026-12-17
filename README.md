# Mosby extensions

The official list of vetted Mosby extensions. Each is a folder of built files that Mosby can install into a project, or for every project, from Settings › Extensions.

What an extension is, its manifest and its `ctx` are covered in Mosby's extension docs. This repo only holds and lists them.

## Layout

- `extensions/<id>/`: one extension, exactly as it's installed. Its `manifest.json`, its built entry file and anything else it ships, and nothing more.
- `index.json`: every extension, written by `scripts/build-index.ts`. It's the one file Mosby fetches to list what's here, so the list needs none of the extensions' code.
- `tests/<id>/`: an extension's tests and the files they use, such as a sample plan. Kept out of `extensions/`, so they aren't installed.
- `scripts/build-index.ts`: checks each extension and writes `index.json`.
- `.github/workflows/check.yml`: CI fails if an extension breaks a rule or `index.json` is stale.

## index.json

```json
{
  "format": 1,
  "extensions": [
    {
      "id": "hello-world",
      "name": "Hello world",
      "description": "The smallest extension: one page that says hello.",
      "author": "Mosby",
      "version": "1.0.0",
      "apiVersion": 1,
      "pages": [{ "id": "main", "label": "Hello world", "icon": "sparkles" }],
      "themes": [],
      "size": 1234,
      "files": [{ "path": "index.js", "size": 1000 }, { "path": "manifest.json", "size": 234 }],
      "hash": "…"
    }
  ]
}
```

- `format` is the index's own version. A Mosby that doesn't know it lists nothing.
- `apiVersion` is the `ctx` version the extension needs. Mosby shows only those it supports.
- `files` is what Install downloads, from `extensions/<id>/`.
- `hash` is a hash of the folder's files, computed the same way Mosby computes it. Mosby refuses an install whose downloaded files hash to anything else, so a file changed between reading the index and downloading never runs.
  - The hash only proves the files are the ones listed here. Mosby still shows its Review dialog before turning an extension on.
- An installed extension whose hash isn't the index's has an update.
- `source`, when there, links to the code it's built from.

## Adding or updating an extension

1. Put the built extension in `extensions/<id>/`, the folder named after its `id`. Ship only what runs: no `node_modules`, no sources, no hidden files, no symlinks. Mosby takes up to 1,000 files and 20 MB.
2. Its `manifest.json` has Mosby's fields plus the registry's:
   - `description`: a sentence for the list.
   - `author`: who wrote it.
   - `version`: `major.minor.patch`. Raise it on every change.
   - `source` (optional, but expected for a bundle): an `https://` link to the code and build it came from.
3. Run `node scripts/build-index.ts` (Node 24) and commit `index.json` with it.
4. Open a pull request. A maintainer reads it before it's merged: see [CONTRIBUTING.md](CONTRIBUTING.md).
