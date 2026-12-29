import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { LANGUAGE_INSTRUCTION, submittedPrompt } from "../shared/core.mjs";
import { inputSpans } from "../shared/literals.mjs";
import { CHIP, hasChip } from "../src/kit/prompt.ts";

const PATH_BEFORE = /[\s\p{Script=Han}@"'“‘（(【[《「『，。；：！？、]/u;
const PATH_AFTER = /(?=[\s"'”’）)】\]》」』，。；：！？、]|$)|(?<=\.[A-Za-z0-9]{1,10})(?![A-Za-z0-9.])/gu;
const MAX_PATH_ENDS = 24;
/** Some 15 ms. In a longer paste the scanner's own rules have to do. */
const MAX_LOOKUPS = 5000;
const QUOTES = { '"': '"', "'": "'", "“": "”", "‘": "’" };

function lookup(cwd) {
  let left = cwd ? MAX_LOOKUPS : 0;
  return (name) => {
    if (left-- <= 0) return false;
    const path = name.replace(/\\(.)/gu, "$1");
    return existsSync(path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : resolve(cwd, path));
  };
}

// A name can hold blanks and Chinese, as macOS gives them to a screenshot. Only the disk knows where such a path ends.
function pathEnd(text, at, exists) {
  if (at > 0 && !PATH_BEFORE.test(text[at - 1])) return 0;
  const line = text.slice(at, at + 512).split("\n", 1)[0];
  const start = line.split(QUOTES[text[at - 1]] ?? /\s/u, 1)[0];
  if (!start.includes("/") || /^\/\/|:\/\//u.test(start) || !/\p{Script=Han}/u.test(line)) return 0;
  if (!exists(dirname(start))) return 0;
  const ends = Array.from(line.matchAll(PATH_AFTER), ({ index }) => index).slice(0, MAX_PATH_ENDS);
  const end = ends.findLast((end) => /[\p{L}\p{N}]/u.test(line.slice(0, end)) && exists(line.slice(0, end)));
  return end ? at + end : 0;
}

const chip = new RegExp(CHIP.source, "y");
// The chip of a quotation goes on a line before the comment. Any other follows the word order of its sentence.
const literalsOf = (quotations, exists) => (text, at) => {
  chip.lastIndex = at;
  if (text[at] !== "[" || !chip.test(text)) return { end: pathEnd(text, at, exists) };
  const line = quotations.includes(at) && text[chip.lastIndex] === " ";
  return { end: chip.lastIndex + (line ? 1 : 0), line };
};

// $1, ${2:-default} and ${@:2} tell a template's arguments apart. With $ARGUMENTS alone they are one text.
function hasSlots({ sourceInfo }) {
  try {
    return /\$(?:\d|\{(?:\d|@:\d))/u.test(readFileSync(sourceInfo.path, "utf8"));
  } catch {
    return true;
  }
}

/**
 * What of a prompt goes to the translator; undefined when none of it is Chinese prose. Pi expands skills and templates
 * after the input hooks, so their names stay out. A template slot can gain spaces in English: its boundaries go along as
 * ordered markers, and Pi gets the result quoted.
 */
export function wordsOf(pi, { typed, quotations }, ctx) {
  const start = /^\/(\S+)(\s+|$)/u.exec(typed);
  const command =
    start &&
    pi
      .getCommands?.()
      .find(
        ({ source, name }) =>
          name === start[1] && (source === "prompt" || (source === "skill" && (!start[2] || start[2].startsWith(" ")))),
      );
  const prefix = command ? start[0] : "";
  const body = typed.slice(prefix.length);
  const template = command?.source === "prompt";
  const slots = template && !hasChip(body) && hasSlots(command);
  const args = slots ? (body.match(/"(?:\\.|[^"\\])*"\S*|'(?:\\.|[^'\\])*'\S*|\S+/gu) ?? []) : [body].filter(Boolean);
  const literalAt = literalsOf(
    quotations.map((at) => at - prefix.length),
    lookup(ctx.cwd),
  );
  const spans = [];
  let translate = false;
  for (const arg of args) {
    if (spans.length) spans.push({ text: "\n", literal: true, block: true });
    const parts = inputSpans(arg, { literalAt });
    if (parts) {
      translate = true;
      for (const part of parts) spans.push(part);
    } else spans.push({ text: arg, literal: true, block: true });
  }
  if (translate) return { prefix, words: args.join("\n"), spans, template, slots: args.length };
}

function templateValues(text, slots) {
  const args = slots > 1 ? text.split("\n") : [text];
  if (args.length !== slots) throw new Error("Translation changed the number of template arguments");
  return args.map((word) =>
    word
      .trim()
      .replace(/^(["'])((?:\\[^]|(?!\1)[^\\])*)\1$/u, (_all, quote, value) => value.replaceAll("\\" + quote, quote)),
  );
}

/** The prompt Pi gets for the English words, and how to know it again once Pi has expanded a skill or a template. */
export function submission(prompt, input, english, config, parseSkillBlock) {
  const { prefix, template, slots } = input;
  const translated = prefix + english;
  const shown = submittedPrompt(translated, config);
  const body = prompt.restore(english, config.appendLanguageInstruction ? LANGUAGE_INSTRUCTION : undefined);
  if (!prefix) return { translated, submitted: shown, sent: body };
  if (!template) {
    const expanded = (text) => {
      const skill = parseSkillBlock?.(text);
      return skill && "/skill:" + skill.name === prefix.trim() && skill.userMessage === body.trim();
    };
    return { translated, submitted: shown, sent: prefix + body, expanded };
  }
  const values = templateValues(english, slots);
  // A backslash at the end would take the closing quote along.
  const quoted = () =>
    prefix + values.map((word) => '"' + word.replaceAll('"', '\\"').replace(/\\$/u, "\\ ") + '"').join(" ");
  if (config.appendLanguageInstruction) values[slots - 1] += "\n\n" + LANGUAGE_INSTRUCTION;
  const submitted = quoted();
  if (body !== shown.slice(prefix.length)) values[0] = body;
  const sent = quoted();
  const expanded = (text) => values.every((word) => text.includes(word));
  return { translated, submitted, sent, expanded };
}
