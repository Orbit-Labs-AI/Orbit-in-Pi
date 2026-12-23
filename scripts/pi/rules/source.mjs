import { lineOf, violation } from "./tool.mjs";

/** Lines of comments for each hundred lines of code. The code says what it does; a comment says why. */
const MAX_COMMENTS = 7;
const MAX_LINES = 500;
const HOST_VARIABLES = new Set(["PI_CODING_AGENT_DIR", "PI_OFFLINE", "PI_SESSION_ID", "PI_SESSION_FILE"]);

const authored = (tool) => tool.sources.filter((file) => !file.startsWith("vendor/"));

function eachMatch(tool, files, pattern, rule, judge) {
  return files.flatMap((file) => {
    const text = tool.read(file) ?? "";
    return [...text.matchAll(pattern)].flatMap((match) => {
      const line = lineOf(text, match.index);
      const message = judge(match[1], text.split("\n")[line - 1]);
      return message ? [violation(rule, file, message, line)] : [];
    });
  });
}

/** Variables, symbols, commands and settings carry the name of their tool, so that two never meet. */
export function names(tool) {
  if (!tool.isPlugin) return [];
  const aliases = new Set([tool.command, ...(tool.manifest.orbit?.commandAliases ?? [])]);
  const symbol = (name, line) => name.startsWith(`orbit.${tool.name}.`) || /LEGACY/.test(line);
  return [
    ...eachMatch(tool, authored(tool), /process\.env\.(PI_[A-Z0-9_]+)/g, "naming/env", (name) =>
      name.startsWith(tool.envPrefix) || HOST_VARIABLES.has(name)
        ? undefined
        : `${name}: variables of this tool start with ${tool.envPrefix}.`,
    ),
    ...eachMatch(
      tool,
      authored(tool),
      /(?:Symbol\.for|processState)\(\s*["'\x60]([^"'\x60]+)/g,
      "naming/symbols",
      (name, line) =>
        symbol(name, line) ? undefined : `"${name}": state of the process is named orbit.${tool.name}.<part>.`,
    ),
    ...eachMatch(tool, authored(tool), /registerCommand\(\s*["'\x60]([^"'\x60]+)/g, "naming/commands", (name) =>
      aliases.has(name)
        ? undefined
        : `/${name}: one /${tool.command} hub; list further commands in package.json orbit.commandAliases.`,
    ),
  ];
}

const BOUNDARY =
  "while any extension handles it, Pi rebuilds its message list after every turn and stops keeping the prompt cache warm (earendil-works/pi#10956). Use turn_start, session_before_compact or agent_end.";
export function promptCache(tool) {
  return authored(tool).flatMap((file) => {
    const text = tool.read(file);
    return tool.graph.read(tool.path(file)).calls.flatMap(({ method, first, start }) => {
      if (method !== "on" || !["context", "turn_end", "agent_before_settle"].includes(first)) return [];
      const reason =
        first === "context"
          ? "A changed message list breaks the prompt cache. Use before_agent_start or sendMessage."
          : BOUNDARY;
      return [violation("prompt-cache", file, `${first}: ${reason}`, lineOf(text, start))];
    });
  });
}

function commentLines(text) {
  let comments = 0;
  let code = 0;
  let inside = false;
  for (const line of text
    .split("\n")
    .map((raw) => raw.trim())
    .filter(Boolean)) {
    if (inside || line.startsWith("/*") || line.startsWith("//")) {
      comments++;
      inside = (inside || line.startsWith("/*")) && !line.includes("*/");
    } else code++;
  }
  return { comments, code };
}

/** Files one can read in one sitting, and comments only where the code cannot speak for itself. */
export function size(tool) {
  const out = [];
  let [comments, code] = [0, 0];
  for (const file of authored(tool)) {
    const text = tool.read(file) ?? "";
    const lines = text.split("\n").length;
    if (lines > MAX_LINES)
      out.push(
        violation("source/size", file, `${lines} lines; split it by what changes together (${MAX_LINES} at most).`),
      );
    const counted = commentLines(text);
    comments += counted.comments;
    code += counted.code;
  }
  const share = (100 * comments) / Math.max(1, code);
  if (share > MAX_COMMENTS)
    out.push(
      violation(
        "source/comments",
        ".",
        `${share.toFixed(1)} comment lines for 100 lines of code, ${MAX_COMMENTS} at most: delete those that repeat the code.`,
      ),
    );
  return out;
}
