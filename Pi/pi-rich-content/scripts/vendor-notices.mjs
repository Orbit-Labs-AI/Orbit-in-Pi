#!/usr/bin/env node
// Run after changing a browser build. Only generation downloads packages; --check reads the installed maps and bundle.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { xlcalcBundle } from "./vendor-xlcalc.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (file) => readFileSync(join(root, "node_modules", file), "utf8");
const licenseFile = /^(?:licen[cs]e|notice|copying|third[._-]party(?:[._-]notices)?)(?:\.md|\.txt)?$/i;
const version = (name) => JSON.parse(read(name + "/package.json")).version;
const destination = (name, folder = root) => join(folder, "vendor", name, "THIRD_PARTY_NOTICES");
const section = (name, text) =>
  "=== " +
  name +
  " ===\n\n" +
  text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .trim() +
  "\n";
const mermaid = JSON.parse(read("mermaid/dist/mermaid.min.js.map"));
const pdf = ["build/pdf", "build/pdf.worker", "web/pdf_viewer"].map((path) =>
  JSON.parse(read("pdfjs-dist/" + path + ".mjs.map")),
);

// These paths have no version in the maps. Check against packages/parser/package.json and PDF.js's lock at generation.
const unversioned = {
  "mermaid@12.4.1": { "@mermaid-js/parser": "2.0.1" },
  "pdfjs-dist@6.5.438": { "@fluent/bundle": "0.19.1", "@fluent/dom": "0.10.2", "cached-iterable": "0.3.0" },
};

function mappedPackages(name, maps) {
  const id = name + "@" + version(name);
  const pinned = unversioned[id];
  assert.ok(pinned, "Review the unversioned sources in " + id);
  const packages = new Set();
  for (const path of maps.flatMap((map) => map.sources)) {
    if (path.startsWith("../../parser/")) packages.add("@mermaid-js/parser@" + pinned["@mermaid-js/parser"]);
    if (!path.includes("node_modules/")) continue;
    const pkg = path
      .split("node_modules/")
      .at(-1)
      .match(/^(?:@[^/]+\/)?[^/]+/)[0];
    const pnpm = path.match(/\.pnpm\/([^/]+)\/node_modules\//)?.[1];
    if (pnpm) {
      const spec = pnpm.split("_")[0].replace("+", "/");
      assert.ok(spec.startsWith(pkg + "@"), path);
      packages.add(spec);
    } else {
      assert.ok(pinned[pkg], "Missing version for " + path);
      packages.add(pkg + "@" + pinned[pkg]);
    }
  }
  return [...packages].sort();
}

const { metafile, outputFiles } = await xlcalcBundle();
const xlcalc = new Set(
  Object.keys(metafile.inputs)
    .filter((path) => path !== "<stdin>")
    .map((path) => {
      const dir = path.match(/^(?:node_modules\/(?:@[^/]+\/)?[^/]+\/)*node_modules\/(?:@[^/]+\/)?[^/]+/)[0];
      return dir.slice("node_modules/".length);
    }),
);
const bundles = {
  mermaid: mappedPackages("mermaid", [mermaid]),
  "pdfjs-dist": mappedPackages("pdfjs-dist", pdf),
  xlcalc: [...xlcalc].sort().map((name) => name + "@" + version(name)),
  katex: ["katex@" + version("katex")],
  "marked-footnote": ["marked-footnote@" + version("marked-footnote")],
  "viewer-tui": [],
};

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(url + ": " + response.status);
  return response.text();
}

// Read license files from the actual npm releases, not semver-compatible packages npm installed beside Mermaid.
function npmLicenses(specs) {
  const cwd = mkdtempSync(join(tmpdir(), "rich-notices-"));
  try {
    const run = (command, args) => execFileSync(command, args, { cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
    const packed = JSON.parse(run("npm", ["pack", "--prefer-offline", "--json", "--ignore-scripts", ...specs]));
    const licenses = new Map();
    for (const { name, version, files, filename } of Object.values(packed)) {
      const id = name + "@" + version;
      const extract = (file) => run("tar", ["-xOf", filename, "package/" + file]);
      const terms = files
        .map((file) => file.path)
        .filter((path) => licenseFile.test(path))
        .map(extract);
      if (name === "fastdom") terms.push(extract("README.md").split("## License\n")[1]);
      assert.ok(terms.join("").trim().length > 500, "Missing license for " + id);
      licenses.set(id, terms.join("\n").trim());
    }
    return licenses;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

function mermaidNotices(licenses, babel, jquery) {
  const source = (name) => mermaid.sourcesContent[mermaid.sources.findIndex((path) => path.includes("/" + name + "/"))];
  const elk = source("elkjs").match(/\/\*\*+\n \* Copyright[^]*?\*\//g);
  const jama = source("layout-base@2.0.1").match(/\/\* Below singular value decomposition[^]*?\*\/\s*\/\*[^]*?\*\//)[0];
  const credits = read("mermaid/dist/mermaid.min.js").match(/\/\*! Bundled license information:[^]*?\*\//)[0];
  const groups = new Map();
  for (const spec of bundles.mermaid) {
    let text = licenses.get(spec);
    assert.ok(text, "Missing package: " + spec);
    if (spec.startsWith("elkjs@")) {
      const v = spec.slice(6);
      text = [
        "We distribute elkjs under EPL-2.0. The corresponding source is available from:",
        "https://github.com/kieler/elkjs/tree/" + v,
        "https://www.npmjs.com/package/elkjs/v/" + v + " (including unminified JavaScript)",
        "https://registry.npmjs.org/elkjs/-/elkjs-" + v + ".tgz",
        "The Eclipse Layout Kernel used to build it: https://github.com/eclipse/elk/tree/v" + v,
        ...elk,
        text,
      ].join("\n\n");
    }
    if (spec.startsWith("layout-base@2.")) text += "\n\n" + jama;
    if (spec.startsWith("dompurify@")) text += "\n\nregenerator-runtime\n\n" + babel;
    if (spec.startsWith("cytoscape@"))
      text += "\n\nPromises/A+, Bezier and Runge-Kutta helpers and jQuery events (MIT):\n\n" + jquery;
    if (!groups.has(text)) groups.set(text, []);
    groups.get(text).push(spec);
  }
  return [
    section("mermaid@" + version("mermaid"), read("mermaid/LICENSE") + "\n" + read("mermaid/THIRD_PARTY_NOTICES")),
    section("Notices in mermaid.min.js", credits),
    ...Array.from(groups, ([text, names]) => section(names.join(", "), text)),
  ].join("\n");
}

function pdfNotices(lock, decoder, brotli, mpl) {
  for (const spec of bundles["pdfjs-dist"]) {
    const meta = lock.packages["node_modules/" + spec.slice(0, spec.lastIndexOf("@"))];
    assert.ok(spec.endsWith("@" + meta.version) && meta.license === "Apache-2.0", spec);
  }
  const copyrights = new Set();
  for (const { sources, sourcesContent } of pdf) {
    for (const [index, path] of sources.entries()) {
      const source = sourcesContent[index] ?? "";

      const external = path.match(/\/external\/([^/]+)\//)?.[1];
      if (external === "brotli") assert.equal(source.trim(), decoder.trim(), "Review the Brotli decoder version");
      else {
        if (external) read("pdfjs-dist/wasm/LICENSE_" + external.toUpperCase());
        for (const match of source.matchAll(/^\/\* (Copyright \d{4}.*)/gm)) copyrights.add(match[1]);
      }
    }
  }
  const images = readdirSync(join(root, "node_modules/pdfjs-dist/web/images")).filter(
    (file) => file.endsWith(".svg") && read("pdfjs-dist/web/images/" + file).includes("Mozilla Public"),
  );
  const licenses = ["cmaps", "iccs", "standard_fonts", "wasm"].flatMap((dir) =>
    readdirSync(join(root, "node_modules/pdfjs-dist", dir))
      .filter((file) => file.startsWith("LICENSE"))
      .map((file) => dir + "/" + file),
  );
  return [
    section(
      ["pdfjs-dist@" + version("pdfjs-dist"), ...bundles["pdfjs-dist"]].join(", "),
      [...copyrights].sort().join("\n") +
        "\n\nMozilla's Fluent and cached-iterable packages and PDF.js (including the XPDF flate port and Opera's MurmurHash) use Apache-2.0.\n" +
        read("pdfjs-dist/LICENSE"),
    ),
    section("Brotli 1.2.0 (external/brotli/decode.js)", decoder.match(/^\/\*[^]*?\*\//)[0] + "\n\n" + brotli),
    section("Mozilla Public License: web/images", images.sort().join("\n") + "\n\n" + mpl),
    section(
      "Other assets",
      "The accompanying license files for the maps, profiles, fonts and decoders are:\n" +
        licenses.sort().join("\n") +
        "\n\nLiberation Sans 1.07.4 source: https://deb.debian.org/debian/pool/main/f/fonts-liberation/fonts-liberation_1.07.4.orig.tar.gz",
    ),
  ].join("\n");
}

function snappyNotice() {
  const notice = read("hyparquet/src/snappy.js").match(/^\/\*\*[^]*?\*\//)?.[0];
  assert.ok(notice?.includes("Zhipeng Jia"), "Review the Snappy port in hyparquet");
  return section("hyparquet@" + version("hyparquet"), notice + "\n\n" + read("hyparquet/LICENSE"));
}

function chemistryNotice() {
  const notice = read("katex/dist/contrib/mhchem.mjs").match(/\/\*{10,}[^]*?Martin Hensel[^]*?\*\//)?.[0];
  assert.ok(notice?.includes("Apache License"), "Review the KaTeX chemistry port");
  return section("KaTeX mhchem (adapted from MathJax)", notice + "\n\n" + read("pdfjs-dist/LICENSE"));
}

function katexNotices(ofl) {
  const credits = new Set();
  for (const file of readdirSync(join(root, "node_modules/katex/dist/fonts")).filter((file) => file.endsWith(".ttf"))) {
    const names = readFileSync(join(root, "node_modules/katex/dist/fonts", file))
      .toString("latin1")
      .replaceAll("\0", "");
    const notice = names.match(
      /Copyright \(c\) [\d-]+, Design Science[^\n]+\nCopyright [^\n]+,\nwith Reserved Font Name KaTeX_\w+\./,
    );
    assert.ok(notice, "Review the font notice in " + file);
    credits.add(notice[0]);
  }
  return (
    section(bundles.katex[0], read("katex/LICENSE")) +
    "\n" +
    section("KaTeX fonts", [...credits].sort().join("\n\n") + "\n\n" + ofl) +
    "\n" +
    chemistryNotice()
  );
}

async function generate() {
  const github = "https://raw.githubusercontent.com/";
  const [parser, lock, decoder, brotli, mpl, babel, jquery, fonts, footnote, tui] = await Promise.all(
    [
      github + "mermaid-js/mermaid/mermaid%40" + version("mermaid") + "/packages/parser/package.json",
      github + "mozilla/pdf.js/v" + version("pdfjs-dist") + "/package-lock.json",
      github + "google/brotli/v1.2.0/js/decode.js",
      github + "google/brotli/v1.2.0/LICENSE",
      "https://www.mozilla.org/media/MPL/2.0/index.815ca599c9df.txt",
      github + "babel/babel/v7.28.4/packages/babel-helpers/LICENSE",
      github + "jquery/jquery/3.7.1/LICENSE.txt",
      github + "liberationfonts/liberation-fonts/2.1.5/LICENSE",
      // This npm package omits the license. Use the gitHead of the release, not the default branch.
      github + "bent10/marked-extensions/faab750f00af4788397948286fb8f7fe0c929a7e/license",
      github + "earendil-works/pi/v" + version("viewer-tui") + "/LICENSE",
    ].map(download),
  );
  assert.ok(bundles.mermaid.includes("@mermaid-js/parser@" + JSON.parse(parser).version));
  const ofl = fonts.match(/SIL OPEN FONT LICENSE Version 1\.1[^]*/)[0];
  const made = {
    mermaid: mermaidNotices(npmLicenses(bundles.mermaid), babel, jquery),
    "pdfjs-dist": pdfNotices(JSON.parse(lock), decoder, brotli, mpl),
    xlcalc: [...xlcalc]
      .sort()
      .map((name) =>
        section(
          name + "@" + version(name),
          read(name + "/LICENSE") + (name === "xlcalc" ? "\n" + read(name + "/THIRD_PARTY.md") + "\n" + ofl : ""),
        ),
      )
      .join("\n"),
    katex: katexNotices(ofl),
    hyparquet: snappyNotice(),
    "marked-footnote": section("marked-footnote@1.4.0", footnote),
    "viewer-tui": section(
      "viewer-tui@" + version("viewer-tui"),
      `@earendil-works/pi-tui, https://github.com/earendil-works/pi/tree/v${version("viewer-tui")}/packages/tui\n\n${tui}`,
    ),
  };
  for (const [name, text] of Object.entries(made)) {
    mkdirSync(join(root, "vendor", name), { recursive: true });
    writeFileSync(destination(name), text);
  }
}

export function checkNotices(folder = root) {
  const { vendor, bundle } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).orbit;
  for (const [name, files] of Object.entries({ ...vendor, ...bundle })) {
    const notices = readdirSync(join(root, "node_modules", name)).filter((file) => licenseFile.test(file));
    assert.ok(notices.length || bundles[name], "Missing license for " + name);
    for (const file of notices) {
      if (file === "THIRD_PARTY_NOTICES" && bundles[name]) continue;
      assert.ok(files.includes(file), "Missing from vendored files: " + name + "/" + file);
      if (folder !== root)
        assert.equal(readFileSync(join(folder, "vendor", name, file), "utf8"), read(name + "/" + file));
    }
  }
  assert.equal(readFileSync(destination("hyparquet", folder), "utf8"), snappyNotice());
  for (const [name, specs] of Object.entries(bundles)) {
    const text = readFileSync(destination(name, folder), "utf8");
    if (name === "katex") assert.ok(text.includes(chemistryNotice()), "Refresh the KaTeX chemistry notice");
    const parts = text.split(/^=== (.+) ===$/m);
    const notices = new Map();
    for (let index = 1; index < parts.length; index += 2)
      for (const id of parts[index].split(", ")) notices.set(id, parts[index + 1].trim());
    for (const spec of new Set([name + "@" + version(name), ...specs])) {
      const terms = notices.get(spec) ?? "";
      assert.ok(
        terms.length > 500 && /license|permission|redistribution/i.test(terms),
        name + ": no license for " + spec,
      );
    }
  }
  assert.ok(readFileSync(join(folder, "vendor/xlcalc/xlcalc.mjs")).equals(outputFiles[0].contents), "Rebuild xlcalc");
}

if (import.meta.main) {
  if (!process.argv.includes("--check")) await generate();
  checkNotices();
}
