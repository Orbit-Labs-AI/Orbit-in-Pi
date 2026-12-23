#!/usr/bin/env node
// Makes vendor/xlcalc: xlcalc ships hundreds of modules, and a worker in a browser loads one file. Run it after the
// version of xlcalc changed; with --check it only says whether the file is the one it would make.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (file) => readFileSync(`${root}${file}`, "utf8");
const library = "node_modules/xlcalc";
const { version } = JSON.parse(read(`${library}/package.json`));

const bessel = read(`${library}/dist/functions/engineering/bessel.js`).match(/^\/\*\*[^]*?\*\//)?.[0];
if (!bessel?.includes("SheetJS") || !bessel.includes("Changed:")) throw new Error("Review the Bessel change notice.");

export async function xlcalcBundle() {
  return build({
    absWorkingDir: root,
    metafile: true,
    stdin: {
      contents: `
      export { compute, errorText } from "xlcalc";
      export { readXlsx } from "xlcalc/xlsx";
      export { openZip, readZipRecords, writeZip } from "@oxset/ooxml/zip";
    `,
      resolveDir: root,
    },
    banner: {
      js: `/*! xlcalc ${version}, MIT; see LICENSE and THIRD_PARTY_NOTICES. Made by scripts/vendor-xlcalc.mjs.\n${bessel.slice(4).replace("THIRD_PARTY.md", "THIRD_PARTY_NOTICES")}`,
    },
    bundle: true,
    format: "esm",
    legalComments: "inline",
    minify: true,
    target: "es2024",
    write: false,
  });
}

if (import.meta.main) {
  const { outputFiles } = await xlcalcBundle();
  const made = {
    "vendor/xlcalc/xlcalc.mjs": outputFiles[0].text,
    "vendor/xlcalc/LICENSE": read(`${library}/LICENSE`),
  };

  if (process.argv.includes("--check")) {
    const stale = Object.keys(made).filter((file) => read(file) !== made[file]);
    if (stale.length) {
      console.error(`Not what xlcalc ${version} gives: ${stale.join(", ")}. Run node scripts/vendor-xlcalc.mjs.`);
      process.exitCode = 1;
    }
  } else {
    mkdirSync(`${root}vendor/xlcalc`, { recursive: true });
    for (const [file, text] of Object.entries(made)) writeFileSync(`${root}${file}`, text);
  }
}
