import { LANES } from "../test-selection.mjs";
import { lineOf, violation } from "./tool.mjs";

const TITLE = /\b(?:test|it|describe|suite)\s*\(\s*(["'\x60])((?:(?!\1)[^\\]|\\.)*)\1/g;
const AUDIT_TITLE = /^(?:[A-Z]{1,2}\d+[a-z]?\b|#\d|(?:regression|issue|bug|ticket)\s*#)/i;
const SKIP = /\bskip\s*:|\.skip\s*\(|\btodo\s*:|\.todo\s*\(/;
/** A skip is for a platform or a user that cannot run the test, never for a missing program. */
const GATE = /process\.(?:platform|getuid)|TERMINAL_PLATFORM/;

/** Where tests live, that they run, and that their names say what holds. */
export function tests(tool) {
  const files = tool.files.filter((file) => file.startsWith("test/"));
  const misplaced = files.flatMap((file) => {
    const [, folder, name] = file.split("/");
    if (name === undefined || ![...LANES, "support"].includes(folder))
      return [violation("tests/layout", file, `Tests live in test/<${LANES.join("|")}>/, fixtures in test/support/.`)];
    return folder === "support" && /\.test\./.test(file)
      ? [violation("tests/layout", file, "test/support/ holds fixtures, not tests.")]
      : [];
  });
  const inTests = files
    .filter((file) => /\.test\.(?:m?js|m?ts)$/.test(file))
    .flatMap((file) => {
      const text = tool.read(file) ?? "";
      const skips = text
        .split("\n")
        .flatMap((line, index) =>
          SKIP.test(line) && !GATE.test(line)
            ? [violation("tests/no-skip", file, "A test that cannot run fails; only a platform may skip.", index + 1)]
            : [],
        );
      const titles = [...text.matchAll(TITLE)]
        .filter(([, , title]) => AUDIT_TITLE.test(title))
        .map(({ 2: title, index }) =>
          violation(
            "tests/titles",
            file,
            `Say what holds instead of a ticket number: "${title.slice(0, 60)}".`,
            lineOf(text, index),
          ),
        );
      return [...skips, ...titles];
    });
  const exercises = files.some((file) => {
    if (!LANES.includes(file.split("/")[1]) || !file.includes(".test.")) return false;
    const { calls } = tool.graph.read(tool.path(file));
    const checks = calls.filter(
      ({ method, receiver, exercises }) => exercises && (receiver === "assert" || method === "assert"),
    );
    return calls.some(
      (test) =>
        ["test", "it"].includes(test.method) &&
        checks.some((check) => check.start > test.start && check.end <= test.end),
    );
  });
  if (!exercises)
    inTests.push(violation("tests/behavior", "test", "Exercise behavior with an assertion inside a lane test."));
  return [...misplaced, ...inTests];
}
