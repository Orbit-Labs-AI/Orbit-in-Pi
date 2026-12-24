import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { formatKey } from "../../../Pi/kit/src/keys.ts";
import { changelogSections } from "../../../Pi/kit/src/lifecycle/changelog.ts";
import { compareVersions } from "../../../Pi/kit/src/lifecycle/versions.ts";
import { violation } from "./tool.mjs";

const PAIRS = [
  ["README.md", "README.zh-CN.md"],
  ["CHANGELOG.md", "CHANGELOG.zh-CN.md"],
];
const RELEASE = /^## (Unreleased|\d+\.\d+\.\d+ [—-] \d{4}-\d{2}-\d{2})\s*$/;
const FENCE = /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1\s*$/gm;
const LINK = /\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)|(?:src|srcset|href)="([^"\s]+)/g;

/** The anchor GitHub gives a heading. */
export function slug(heading) {
  const plain = heading.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*_]/g, "");
  return plain
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

const withoutCode = (markdown) => markdown.replace(FENCE, "").replace(/`[^`\n]*`/g, "");

function anchorsOf(markdown) {
  const seen = new Map();
  const text = markdown.replace(FENCE, "");
  const headings = [...text.matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm)].map(([, heading]) => {
    const base = slug(heading);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count ? `${base}-${count}` : base;
  });
  return new Set([...headings, ...[...text.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => id)]);
}

/** Relative links and pictures of a Markdown file that lead nowhere. */
export function brokenLinks(file) {
  const markdown = readFileSync(file, "utf8");
  return [...withoutCode(markdown).matchAll(LINK)].flatMap(([, link, attribute]) => {
    const target = link ?? attribute;
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) return [];
    const [path, anchor] = decodeURI(target).split("#");
    const other = path ? resolve(dirname(file), path) : file;
    if (!existsSync(other)) return [`${target}: there is no such file.`];
    if (!anchor || !other.endsWith(".md")) return [];
    return anchorsOf(readFileSync(other, "utf8")).has(anchor) ? [] : [`${target}: there is no such heading.`];
  });
}

/** The levels of a document's headings: both languages have the same sections in the same order. */
const outline = (markdown) =>
  [...markdown.replace(FENCE, "").matchAll(/^(#{1,6})\s/gm)].map(([, level]) => level.length).join("");

export function docs(tool) {
  const out = [];
  const say = (rule, file, message) => out.push(violation(rule, file, message));
  for (const [english, chinese] of PAIRS) {
    const missing = [english, chinese].filter((file) => !tool.has(file));
    for (const file of missing) say("docs/bilingual", file, `${file} is missing.`);
    if (missing.length || !english.startsWith("README")) continue;
    const [en, zh] = [tool.read(english), tool.read(chinese)];
    const head = (text) => text.split("\n").slice(0, 15).join("\n");
    if (!head(en).includes(chinese) || !/\(\.?\/?README\.md\)/.test(head(zh)))
      say("docs/bilingual", english, "Each README links the other near its top.");
    if (outline(en) !== outline(zh)) say("docs/bilingual", chinese, "The two READMEs have different sections.");
  }
  const tops = PAIRS[1].map((file) => (tool.read(file) ?? "").split("\n").find((line) => line.startsWith("## ")));
  if (tops.some((heading) => heading && !RELEASE.test(heading)))
    say("docs/changelog", "CHANGELOG.md", 'The top section is "## Unreleased" or "## x.y.z — YYYY-MM-DD".');
  if (tops[0]?.replace("—", "-") !== tops[1]?.replace("—", "-"))
    say("docs/changelog", "CHANGELOG.zh-CN.md", "Both changelogs start with the same section.");
  for (const file of PAIRS[1]) {
    const versions = changelogSections(tool.read(file) ?? "").map(({ version }) => version);
    const at = versions.findIndex((version, index) => index && compareVersions(version, versions[index - 1]) >= 0);
    if (at > 0)
      say(
        "docs/changelog",
        file,
        `${versions[at]} stands below ${versions[at - 1]}, so Pi shows it as new at every start. After a version reset, list it as "### ${versions[at]}" under a heading without a number.`,
      );
  }
  for (const file of tool.files.filter(
    (name) => name.endsWith(".md") && !/^(?:CHANGELOG|test\/|vendor\/|skills\/)/.test(name),
  )) {
    for (const message of brokenLinks(tool.path(file))) say("docs/links", file, message);
  }
  return out;
}

/** Words such as `footer.enabled` or `/metrics pane` in the first column of a README's tables. */
function firstColumns(markdown, pattern) {
  const cells = [...markdown.matchAll(/^\|((?:\\.|[^|\\\n])*)\|/gm)].map(([, cell]) => cell);
  return cells.flatMap((cell) =>
    [...cell.matchAll(/`([^`]+)`/g)].map(([, code]) => code).filter((code) => pattern.test(code)),
  );
}

function defaultCells(markdown) {
  const rows = new Map();
  let column = -1;
  for (const line of markdown.replace(FENCE, "").split("\n")) {
    if (!line.startsWith("|")) {
      column = -1;
      continue;
    }
    const cells = line
      .split(/(?<!\\)\|/)
      .slice(1)
      .map((value) =>
        value
          .trim()
          .replace(/^\x60([^\x60]*)\x60$/, "$1")
          .replaceAll("\\|", "|"),
      );
    if (column < 0) column = cells.findIndex((value) => /^(?:default|默认值?)$/i.test(value));
    else if (cells[0]) rows.set(cells[0], cells[column]);
  }
  return rows;
}

function defaultText(setting) {
  const keys = setting.text.platformKeys;
  if (keys) return `${formatKey(keys.mac, "darwin")} · ${formatKey(keys.other, "linux")}`;
  return setting.fallback === "" ? "none" : setting.format(setting.fallback);
}

/**
 * A README names every setting and subcommand the code has, with the default it has, and none it lost. Tests call this
 * with the schema and the hub, so the documentation cannot fall behind them.
 */
export function referenceGaps(readme, { settings = {}, command, subcommands = [] }) {
  const markdown = readFileSync(readme, "utf8");
  const gaps = [];
  const compare = (what, documented, known) => {
    for (const name of known.filter((item) => !documented.includes(item)))
      gaps.push(`${what} ${name} is not documented.`);
    for (const name of new Set(documented.filter((item) => !known.includes(item))))
      gaps.push(`${what} ${name} is documented, but does not exist.`);
  };
  const keys = firstColumns(markdown, /^[a-z][\w-]*\.[\w.-]+$/i);
  compare("setting", keys, Object.keys(settings));
  const cells = defaultCells(markdown);
  for (const [key, setting] of Object.entries(settings)) {
    if (!keys.includes(key)) continue;
    const shown = defaultText(setting);
    const cell = cells.get(key);
    if (cell === shown || (typeof setting.fallback === "boolean" && cell === String(setting.fallback))) continue;
    gaps.push(`${key}: the table does not show its default, ${shown}.`);
  }
  if (command) {
    const documented = firstColumns(markdown, new RegExp(`^/${command}(?: |$)`))
      .map((code) => code.split(/\s+/)[1])
      .filter(Boolean);
    compare(`/${command}`, documented, subcommands);
  }
  return gaps;
}

export const readmes = (toolDir) => PAIRS[0].map((name) => join(toolDir, name));
