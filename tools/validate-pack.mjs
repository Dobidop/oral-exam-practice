#!/usr/bin/env node
// Validate one or more course packs. Uses the same checks as the app, so a
// pack that passes here will load in the browser.
//
//   node tools/validate-pack.mjs packs/972G03/pack.json [more/pack.json …]
//   node tools/validate-pack.mjs        (every packs/*/pack.json)
//
// Exit code 1 if any pack has errors. Warnings are printed but do not fail.

import { readFileSync, existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { assemblePack, validatePack } from "../js/pack.js";

let paths = process.argv.slice(2);
if (!paths.length) {
  const root = new URL("../packs/", import.meta.url);
  paths = readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(new URL(`${d.name}/pack.json`, root)))
    .map((d) => `packs/${d.name}/pack.json`);
}

let failed = false;
for (const path of paths) {
  const read = (p) => JSON.parse(readFileSync(p, "utf8"));
  let packJson;
  try { packJson = read(path); }
  catch (e) { console.error(`✗ ${path}: ${e.message}`); failed = true; continue; }

  const files = {};
  const parseErrors = [];
  for (const name of Object.values(packJson.files ?? {})) {
    const p = join(dirname(path), name);
    if (!existsSync(p)) continue;
    try { files[name] = read(p); } catch (e) { parseErrors.push(`${name}: ${e.message}`); }
  }
  const { pack, missing } = assemblePack(packJson, files);
  const { errors, warnings } = missing.length || parseErrors.length
    ? { errors: [...parseErrors, ...missing.map((m) => `filen saknas: ${m}`)], warnings: [] }
    : validatePack(pack);

  if (errors.length) failed = true;
  console.log(`${errors.length ? "✗" : "✓"} ${path}` + (errors.length ? "" : `  (${pack.questions.length} frågor, ${pack.sets.length} set, ${(pack.terms ?? []).length} begrepp)`));
  errors.forEach((e) => console.log(`   fel: ${e}`));
  warnings.forEach((w) => console.log(`   obs: ${w}`));
}
process.exit(failed ? 1 : 0);
