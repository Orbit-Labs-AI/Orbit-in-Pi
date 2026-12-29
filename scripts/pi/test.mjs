#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isMain, print, runMain } from "./cli.mjs";
import {
  affected,
  allTools,
  changedFiles,
  failedBefore,
  LANES,
  laneFiles,
  matching,
  rememberFailed,
} from "./test-selection.mjs";

const USAGE = `Usage: npm test -- [area…] [options]

  area             test files whose path holds the word, such as viewer or settings, in every lane
  --lane <names>   unit, integration, e2e, package or all; unit and integration when nothing else narrows the run
  --changed        only what your changes since origin/main reach; --base <ref> compares with another commit
  --failed         only the files that failed the last time
  --grep <re>      only tests whose name matches
  --tool <folder>  another tool, several with commas, or all
  --concurrency <n>, --list`;

const OPTIONS = {
  tool: { type: "string", default: "." },
  lane: { type: "string" },
  changed: { type: "boolean", default: false },
  base: { type: "string" },
  failed: { type: "boolean", default: false },
  grep: { type: "string" },
  concurrency: { type: "string" },
  list: { type: "boolean", default: false },
  help: { type: "boolean", default: false },
};

/** Test files of these lanes start a Pi or a Chrome each. */
const HEAVY = { e2e: 4 };
const SLOWEST = 5;

export function parseLanes(text) {
  const names =
    text === "all"
      ? LANES
      : text
          .split(",")
          .map((name) => name.trim())
          .filter(Boolean);
  const unknown = names.filter((name) => !LANES.includes(name));
  if (unknown.length || !names.length)
    throw new Error(`Unknown lane ${unknown.join(", ") || text}; lanes are ${LANES.join(", ")} or all.`);
  return LANES.filter((lane) => names.includes(lane));
}

export function parseOptions(argv) {
  const { values, positionals: words } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  const narrowed = words.length > 0 || values.changed || values.failed;
  const concurrency = values.concurrency === undefined ? undefined : Number(values.concurrency);
  if (concurrency !== undefined && !(Number.isInteger(concurrency) && concurrency > 0))
    throw new Error("--concurrency needs a positive whole number.");
  return {
    ...values,
    words,
    concurrency,
    lanes: values.lane ? parseLanes(values.lane) : narrowed ? LANES : ["unit", "integration"],
  };
}

/** The files to run in each lane; every option narrows what the others left. */
export function select(toolDir, options) {
  const changed = options.changed ? changedFiles(toolDir, options.base).files : undefined;
  const failed = options.failed ? new Set(failedBefore(toolDir)) : undefined;
  return Object.fromEntries(
    options.lanes.map((lane) => {
      let files = matching(toolDir, laneFiles(toolDir, lane), options.words);
      if (failed) files = files.filter((file) => failed.has(file));
      if (changed) files = affected(toolDir, lane, files, changed);
      return [lane, files];
    }),
  );
}

function nodeArguments(lane, options, report) {
  const module = (name) => new URL(`./${name}`, import.meta.url).href;
  const concurrency = options.concurrency ?? HEAVY[lane];
  return [
    `--import=${module("register.mjs")}`,
    `--import=${module("isolate.mjs")}`,
    "--test",
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    `--test-reporter=${module("test-reporter.mjs")}`,
    `--test-reporter-destination=${report}`,
    ...(concurrency ? [`--test-concurrency=${concurrency}`] : []),
    ...(options.grep ? [`--test-name-pattern=${options.grep}`] : []),
  ];
}

function runLane(toolDir, lane, files, options) {
  const folder = mkdtempSync(join(tmpdir(), "orbit-lane-"));
  const report = join(folder, "report.jsonl");
  const env = { ...process.env, PI_TEST_LANE: lane, NODE_DISABLE_COMPILE_CACHE: "1" };
  // A lane is a run of its own, also when a test starts it.
  for (const name of ["NODE_TEST_CONTEXT", "PI_TEST_AGENT_DIR", "PI_TEST_AGENT_SCOPE", "PI_CODING_AGENT_DIR"])
    delete env[name];
  const started = performance.now();
  try {
    const { status } = spawnSync(process.execPath, [...nodeArguments(lane, options, report), ...files], {
      cwd: toolDir,
      stdio: "inherit",
      env,
    });
    const results = existsSync(report)
      ? readFileSync(report, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];
    const entries = results.filter((row) => files.includes(row.file));
    if (status !== 0 && !entries.some((entry) => entry.failed)) {
      for (const file of files) results.push({ file, failed: true, tests: [] });
    }
    return { lane, files: files.length, ok: status === 0, seconds: (performance.now() - started) / 1000, results };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function table(rows) {
  const line = (name, files, result, seconds) =>
    `${name.padEnd(12)}  ${String(files).padStart(5)}  ${result.padEnd(6)}  ${seconds.toFixed(1)}s`;
  const total = (field) => rows.reduce((sum, row) => sum + row[field], 0);
  const result = (row) => (row.files ? (row.ok ? "pass" : "FAIL") : "none");
  return [
    "",
    "lane          files  result  time",
    ...rows.map((row) => line(row.lane, row.files, result(row), row.seconds)),
    line("total", total("files"), rows.every((row) => row.ok) ? "pass" : "FAIL", total("seconds")),
  ];
}

/** The tests that cost the most, so that a slow one is noticed when it is written. */
function slowest(rows) {
  const tests = rows.flatMap((row) => row.results).flatMap(({ tests }) => tests);
  const slow = tests
    .filter(({ ms }) => ms > 1000)
    .sort((a, b) => b.ms - a.ms)
    .slice(0, SLOWEST);
  return slow.length
    ? ["", "slowest", ...slow.map(({ name, ms }) => `${(ms / 1000).toFixed(1).padStart(5)}s  ${name}`)]
    : [];
}

function runTool(toolDir, options) {
  const selected = select(toolDir, options);
  if (options.list) {
    for (const lane of options.lanes) for (const file of selected[lane]) print(`${lane}\t${relative(toolDir, file)}`);
    return true;
  }
  const entries = Object.values(selected).flat();
  if (!entries.length) {
    print("No tests selected.");
    return Boolean(options.changed || options.failed || options.words.length);
  }
  const rows = options.lanes.map((lane) =>
    selected[lane].length
      ? runLane(toolDir, lane, selected[lane], options)
      : { lane, files: 0, ok: true, seconds: 0, results: [] },
  );
  rememberFailed(
    toolDir,
    rows
      .flatMap((row) => row.results)
      .filter(({ failed, file }) => failed && entries.includes(file))
      .map(({ file }) => file),
  );
  if (
    !options.grep &&
    !options.changed &&
    !options.failed &&
    !options.words.length &&
    !rows.some((row) => row.results.some((entry) => entry.ran))
  ) {
    print("No tests ran.");
    return false;
  }
  print([...table(rows), ...slowest(rows)].join("\n"));
  return rows.every((row) => row.ok);
}

export function main(argv) {
  const options = parseOptions(argv);
  if (options.help) {
    print(USAGE);
    return 0;
  }
  const tools = options.tool === "all" ? allTools() : options.tool.split(",").map((tool) => resolve(tool));
  const missing = tools.find((tool) => !existsSync(join(tool, "package.json")));
  if (missing) throw new Error(`${missing} is not a tool folder (no package.json).`);
  const results = tools.map((tool) => {
    if (tools.length > 1) print(`\n== ${basename(tool)}`);
    return runTool(tool, options);
  });
  return results.every(Boolean) ? 0 : 1;
}

if (isMain(import.meta.url)) await runMain(main);
