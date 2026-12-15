// Checks every extension in extensions/ and writes index.json, the one file
// Mosby fetches to list what's here without downloading any extension's code.
//
//   node scripts/build-index.ts           write index.json
//   node scripts/build-index.ts --check   fail if an extension breaks a rule or index.json is stale (CI)
//
// Each entry's `hash` must match the hash Mosby computes for the same folder,
// since Mosby refuses an install whose downloaded files hash to anything else.
// So hashFolder() below must match Mosby's byte for byte: change one, change
// the other.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = path.resolve(import.meta.dirname, "..");
const EXT_DIR = path.join(ROOT, "extensions");
const INDEX = path.join(ROOT, "index.json");

// Mosby's own limits and rules, so nothing listed here
// is refused once installed.
const SUPPORTED_API = [1];
const EXT_ID_RE = /^[a-z0-9-]{1,40}$/;
const PART_ID_RE = /^[a-z0-9-]+$/;
const MAX_EXT_FILES = 1000;
const MAX_EXT_BYTES = 20 * 1024 * 1024;
const VERSION_RE = /^\d+\.\d+\.\d+$/;

interface FileEntry {
  path: string;
  size: number;
}
interface Entry {
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  apiVersion: number;
  source?: string;
  pages: { id: string; label: string; icon?: string }[];
  themes: { id: string; label: string; base: string }[];
  size: number;
  files: FileEntry[];
  hash: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown) => typeof v === "string" && v.trim() !== "";

// The folder's files, sorted as Mosby sorts them. The registry is stricter
// than Mosby: no symlinks (they could point anywhere once installed) and no
// hidden files (.DS_Store and the like would be shipped and hashed).
function listFiles(dir: string, errors: string[]): FileEntry[] {
  const files: FileEntry[] = [];
  const walk = (sub: string) => {
    for (const e of fs.readdirSync(sub ? path.join(dir, sub) : dir, { withFileTypes: true })) {
      const rel = sub ? `${sub}/${e.name}` : e.name;
      if (e.name.startsWith(".")) errors.push(`${rel} is hidden: take it out`);
      else if (e.isSymbolicLink()) errors.push(`${rel} is a symlink: ship the file itself`);
      else if (e.isDirectory()) walk(rel);
      else if (e.isFile()) files.push({ path: rel, size: fs.statSync(path.join(dir, rel)).size });
    }
  };
  walk("");
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return files;
}

// Mosby's folder hash, for a folder without symlinks: sha256 over the files
// sorted by path (with /), each as its path, a NUL, its size, a NUL and its bytes.
function hashFolder(dir: string, files: FileEntry[]): string {
  const h = crypto.createHash("sha256");
  for (const f of files) {
    const data = fs.readFileSync(path.join(dir, f.path));
    h.update(`${f.path}\0`);
    h.update(`${data.length}\0`);
    h.update(data);
  }
  return h.digest("hex");
}

// A path the manifest names: a file listed in the folder.
const named = (files: FileEntry[], rel: unknown) => typeof rel === "string" && files.some((f) => f.path === rel);

function readExtension(id: string, errors: string[]): Entry | null {
  const dir = path.join(EXT_DIR, id);
  const err = (msg: string) => errors.push(`${id}: ${msg}`);
  if (!EXT_ID_RE.test(id)) err("its folder's name isn't an id: lowercase letters, digits and -, up to 40");

  const fileErrors: string[] = [];
  const files = listFiles(dir, fileErrors);
  fileErrors.forEach(err);
  const size = files.reduce((n, f) => n + f.size, 0);
  if (files.length > MAX_EXT_FILES || size > MAX_EXT_BYTES)
    err(`it's ${files.length} files and ${size} bytes: Mosby takes up to ${MAX_EXT_FILES} and ${MAX_EXT_BYTES}`);

  let m: unknown;
  try {
    m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  } catch (e) {
    err(`its manifest.json can't be read: ${(e as Error).message}`);
    return null;
  }
  if (!isObject(m)) {
    err("its manifest.json isn't a JSON object");
    return null;
  }

  // Mosby's rules.
  if (m.id !== id) err(`its manifest's id, ${String(m.id)}, isn't its folder's name`);
  if (!text(m.name)) err("its manifest has no name");
  if (typeof m.apiVersion !== "number" || !SUPPORTED_API.includes(m.apiVersion))
    err(`its apiVersion, ${String(m.apiVersion)}, isn't one Mosby supports: ${SUPPORTED_API.join(", ")}`);
  const pages = Array.isArray(m.pages) ? m.pages : [];
  const themes = Array.isArray(m.themes) ? m.themes : [];
  if (m.pages !== undefined && !Array.isArray(m.pages)) err("pages must be a list");
  if (m.themes !== undefined && !Array.isArray(m.themes)) err("themes must be a list");
  if (!pages.length && !themes.length) err("it has no pages or themes");
  for (const [what, list] of [
    ["pages", pages],
    ["themes", themes],
  ] as const) {
    const seen = new Set<string>();
    list.forEach((o: unknown, i: number) => {
      const at = `${what}[${i}]`;
      if (!isObject(o)) return err(`${at} isn't an object`);
      if (typeof o.id !== "string" || !PART_ID_RE.test(o.id)) err(`${at}'s id must be lowercase letters, digits and -`);
      else if (seen.has(o.id)) err(`${at}'s id, ${o.id}, is used twice`);
      else seen.add(o.id);
      if (!text(o.label)) err(`${at} has no label`);
      if (what === "themes") {
        if (o.base !== "dark" && o.base !== "light") err(`${at}'s base must be dark or light`);
        if (!named(files, o.css)) err(`${at}'s css, ${String(o.css)}, isn't a file in its folder`);
      }
    });
  }
  if ((pages.length || m.entry !== undefined) && !named(files, m.entry))
    err(`its entry, ${String(m.entry)}, isn't a file in its folder`);

  // The registry's own: what the browser shows before anything is downloaded.
  if (!text(m.description)) err("its manifest has no description");
  if (!text(m.author)) err("its manifest has no author");
  if (typeof m.version !== "string" || !VERSION_RE.test(m.version))
    err("its manifest's version must be major.minor.patch, like 1.0.0");
  if (m.source !== undefined && (typeof m.source !== "string" || !/^https:\/\//.test(m.source)))
    err("its manifest's source must be an https:// link to the code it's built from");

  const pick = <K extends string>(o: Record<string, unknown>, keys: K[]) =>
    Object.fromEntries(keys.filter((k) => typeof o[k] === "string").map((k) => [k, o[k]])) as Record<K, string>;
  return {
    id,
    name: String(m.name),
    description: String(m.description),
    author: String(m.author),
    version: String(m.version),
    apiVersion: m.apiVersion as number,
    ...(typeof m.source === "string" ? { source: m.source } : {}),
    pages: pages.filter(isObject).map((o) => pick(o, ["id", "label", "icon"])),
    themes: themes.filter(isObject).map((o) => pick(o, ["id", "label", "base"])),
    size,
    files,
    hash: hashFolder(dir, files),
  };
}

const check = process.argv.includes("--check");
const errors: string[] = [];
const ids = fs
  .readdirSync(EXT_DIR, { withFileTypes: true })
  .filter((e) => {
    if (e.isDirectory()) return true;
    errors.push(`extensions/${e.name} isn't a folder: each extension is a folder of its own`);
    return false;
  })
  .map((e) => e.name)
  .sort();
const extensions = ids.map((id) => readExtension(id, errors)).filter((e): e is Entry => !!e);
const json = JSON.stringify({ format: 1, extensions }, null, 2) + "\n";

if (errors.length) {
  console.error(errors.map((e) => `✗ ${e}`).join("\n"));
  process.exit(1);
}
if (check) {
  const current = fs.existsSync(INDEX) ? fs.readFileSync(INDEX, "utf8") : "";
  if (current !== json) {
    console.error("✗ index.json is stale: run node scripts/build-index.ts and commit it");
    process.exit(1);
  }
  console.log(`✓ ${extensions.length} extension(s), index.json up to date`);
} else {
  fs.writeFileSync(INDEX, json);
  console.log(`wrote index.json: ${extensions.length} extension(s)`);
}
