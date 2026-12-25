#!/usr/bin/env node
/**
 * BOUNDARY
 * Inputs: the path of a finished `.next` build folder (default `.next`), and optionally a second one to compare with.
 *   node tests/perf/bundle.mjs [buildDir] [--compare otherBuildDir] [--chunks /jobs] [--previews] [--json]
 * Outputs: the kilobytes of JavaScript (gzip) a browser downloads the first time it opens each page, largest first. Printed only.
 * Must not change: this only reads a build. It never builds, opens a browser or uses the network, and nothing in the app imports it.
 *
 * What is counted for a page: the script files the server names in the page it sends (the same list as the <script> tags of a page built
 * ahead of time, such as /mfa), each file once. Next's own build table leaves the layouts out, so its "First Load JS" is lower than what is
 * really downloaded. "own" is what the page adds to its layouts, which is the most that a move from another page of the app downloads.
 * Files asked for later (import()) are not counted; the end of the report lists the largest of those. Polyfills are left out: current
 * browsers skip them.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";

const args = process.argv.slice(2);
const valueOf = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const taken = [valueOf("--compare"), valueOf("--chunks")];
const buildDir = args.find((arg) => !arg.startsWith("--") && !taken.includes(arg)) ?? ".next";

/**
 * The server names a shared component's files by the first entry that holds it, which can be another part of the app: a component of the
 * root layout that the dashboard's layout also uses brings the dashboard layout's files to /login. So the page's own manifest is read, and
 * for each component that one of the page's entries holds, every file named there is counted.
 */
function namedByServer(dir, entry, chunks, text) {
  const file = join(dir, "server", "app", `${entry}_client-reference-manifest.js`);
  if (!existsSync(file)) return [];
  const scope = {};
  scope.globalThis = scope;
  runInNewContext(readFileSync(file, "utf8"), scope);
  const holds = (id) => [...chunks].some((chunk) => new RegExp(`[{,]"?${id}"?:(?:function)?\\(?[\\w$,]*\\)?(?:=>|\\{)`).test(text(chunk)));
  const found = [];
  for (const { id, chunks: pairs } of Object.values(scope.__RSC_MANIFEST?.[entry]?.clientModules ?? {})) {
    const files = pairs.filter((part) => /\.js$/.test(part)).map(decodeURIComponent);
    if (files.some((name) => !chunks.has(name)) && holds(id)) found.push(...files);
  }
  return found;
}

/** The address a build entry answers: route groups such as (dashboard) are not part of it. */
const address = (entry) => entry.replace(/\/page$/, "").replace(/\/\([^/]+\)/g, "") || "/";

export function readBuild(dir) {
  const file = join(dir, "app-build-manifest.json");
  if (!existsSync(file)) throw new Error(`no app-build-manifest.json in ${dir}: build first`);
  const entries = JSON.parse(readFileSync(file, "utf8")).pages;
  const sizes = new Map();
  const size = (chunk) => {
    if (!sizes.has(chunk)) sizes.set(chunk, gzipSync(readFileSync(join(dir, chunk))).length);
    return sizes.get(chunk);
  };
  const texts = new Map();
  const text = (chunk) => {
    if (!texts.has(chunk)) texts.set(chunk, readFileSync(join(dir, chunk), "utf8"));
    return texts.get(chunk);
  };
  const js = (entry) => (entries[entry] ?? []).filter((chunk) => chunk.endsWith(".js"));
  const total = (chunks) => [...chunks].reduce((sum, chunk) => sum + size(chunk), 0);
  const pages = new Map();
  for (const entry of Object.keys(entries).filter((name) => name.endsWith("/page"))) {
    const above = new Set(js("/global-error"));
    const parts = entry.split("/").slice(1, -1);
    for (let depth = 0; depth <= parts.length; depth += 1) {
      const folder = depth === 0 ? "" : `/${parts.slice(0, depth).join("/")}`;
      for (const kind of ["layout", "error", "loading", "not-found", "template"]) for (const chunk of js(`${folder}/${kind}`)) above.add(chunk);
    }
    for (const chunk of namedByServer(dir, entry, above, text)) above.add(chunk);
    const chunks = new Set([...above, ...js(entry)]);
    for (const chunk of namedByServer(dir, entry, chunks, text)) chunks.add(chunk);
    pages.set(address(entry), { chunks, first: total(chunks), own: total(chunks) - total(above) });
  }
  return { dir, pages, size };
}

const kb = (bytes) => (bytes / 1024).toFixed(1);
const isPreview = (page) => /\/(?:[a-z]+-)?preview(?:-live)?$/.test(page);

function lateFiles(dir, size, pages) {
  const firstFiles = new Set([...pages.values()].flatMap(({ chunks }) => [...chunks]));
  const root = join(dir, "static", "chunks");
  return readdirSync(root).filter((name) => name.endsWith(".js") && statSync(join(root, name)).isFile())
    .map((name) => `static/chunks/${name}`).filter((chunk) => !firstFiles.has(chunk) && !/\/(?:main|framework|polyfills|webpack)-/.test(chunk))
    .map((chunk) => [chunk, size(chunk)]).sort((a, b) => b[1] - a[1]);
}

function main() {
  const build = readBuild(buildDir);
  const rows = [...build.pages].filter(([page]) => args.includes("--previews") || !isPreview(page)).sort((a, b) => b[1].first - a[1].first);
  if (args.includes("--json")) {
    console.log(JSON.stringify(Object.fromEntries(rows.map(([page, { first, own }]) => [page, { first, own }])), null, 2));
    return;
  }
  const only = valueOf("--chunks");
  if (only) {
    const page = build.pages.get(only);
    if (!page) throw new Error(`no page ${only} in ${buildDir}`);
    for (const chunk of [...page.chunks].sort((a, b) => build.size(b) - build.size(a))) {
      const users = [...build.pages.values()].filter(({ chunks }) => chunks.has(chunk)).length;
      console.log(`${kb(build.size(chunk)).padStart(8)} KB  on ${String(users).padStart(3)} pages  ${chunk}`);
    }
    return;
  }
  const other = valueOf("--compare") ? readBuild(valueOf("--compare")) : null;
  console.log(`First download per page, KB of JavaScript (gzip), ${buildDir}${other ? ` compared with ${other.dir}` : ""}`);
  console.log(`${"page".padEnd(44)}${"first".padStart(9)}${"own".padStart(9)}${other ? `${"other".padStart(9)}${"change".padStart(9)}` : ""}`);
  for (const [page, { first, own }] of rows) {
    const was = other?.pages.get(page)?.first;
    const compared = other ? `${(was === undefined ? "new" : kb(was)).padStart(9)}${(was === undefined ? "" : kb(first - was)).padStart(9)}` : "";
    console.log(`${page.padEnd(44)}${kb(first).padStart(9)}${kb(own).padStart(9)}${compared}`);
  }
  console.log("\nLargest files that no page downloads up front (asked for by import()):");
  for (const [chunk, bytes] of lateFiles(buildDir, build.size, build.pages).slice(0, 12)) console.log(`${kb(bytes).padStart(8)} KB  ${chunk}`);
}

try {
  main();
} catch (error) {
  console.error(`[bundle] ${error instanceof Error ? error.message : error}`);
  process.exit(2);
}
