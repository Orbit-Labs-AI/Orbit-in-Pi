// Generated from shared/literals.mjs; run npm run sync:shared. Do not edit.
// Claude Code cannot import files outside its plugin, so this scanner must run without host APIs.
export const LITERAL_RULES_VERSION = "literal-whitelist-v10";
const HAN = /\p{Script=Han}/u;
const LATIN = /\p{Script=Latin}/u;
const GLUED = /\p{Script=Han}\p{Script=Latin}|\p{Script=Latin}\p{Script=Han}/u;
const URL_CHAR = /[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]/u;
const PATH_CHAR = /[A-Za-z0-9\-._~+@%=,:\\/]/u;
const EXTENSION_END = /\.[A-Za-z][A-Za-z0-9]{0,9}$/u;
const PATH_PREFIX = /^(?:~[\\/]|\.{1,2}[\\/]|\/|[A-Za-z]:[\\/]|\\\\)/u;
// Mixed case may mean the next sentence, as in 环境.Thanks, not a file extension.
const STRICT_FILE_END = /\.(?:[a-z][a-z0-9]{0,9}|[A-Z][A-Z0-9]{0,9})(?::\d+(?::\d+)?)?$/u;
// Scheme names are short; the bound keeps these tests linear on long tokens.
const SCHEME_START = /^(?:[a-z][a-z\d+.-]{0,31}:\/\/|www\.)/iu;
const SCHEME_INSIDE = /[a-z][a-z\d+.-]{0,31}:\/\/|www\./iu;

// Unquoted Han can be prose glued to a path. Require a clear boundary before excluding it from translation.
function literalLike(token) {
  if (GLUED.test(token) || /[：、]/u.test(token)) return false;
  if (token.startsWith("@") && !/[\\/]/u.test(token)) return !HAN.test(token) || /^@\p{Script=Han}{1,4}$/u.test(token);
  if (SCHEME_START.test(token) || PATH_PREFIX.test(token) || token.startsWith("@")) {
    return (
      !HAN.test(token) ||
      !HAN.test(token.split(/[\\/]/u).at(-1)) ||
      STRICT_FILE_END.test(token) ||
      /[\\/]$/u.test(token)
    );
  }
  if (SCHEME_INSIDE.test(token) || token.includes("@")) return false;
  if (STRICT_FILE_END.test(token)) return true;
  const segments = token.split(/[\\/=_#]/u);
  return (
    segments.length > 1 &&
    segments.some((part) => /^[A-Za-z0-9.~+@%-]+$/u.test(part)) &&
    segments.every((part) => /^[A-Za-z0-9.~+@%-]*$/u.test(part) || /^[\p{Script=Han}\p{N}-]+$/u.test(part)) &&
    /[_=]/u.test(token)
  );
}

// In display text, the ASCII part of a URL or path is not English prose.
const LINK_RUN = new RegExp(
  [
    String.raw`[a-z][a-z\d+.-]{0,31}:\/\/[^\s<>"'\p{Script=Han}（）【】，。；：！？、“”‘’]*`,
    String.raw`\bwww\.[^\s<>"'\p{Script=Han}（）【】，。；：！？、“”‘’]*`,
    String.raw`[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,63}`,
    String.raw`(?<![A-Za-z0-9_])[@#][A-Za-z0-9_][A-Za-z0-9_.\/-]*`,
    String.raw`(?<![\p{L}\p{N}_])(?:~|\.{1,2})?[\\/][A-Za-z0-9_.@%+~-]+(?:[\\/][A-Za-z0-9_.@%+~-]*)*`,
    String.raw`(?<=\p{Script=Han})[\\/][A-Za-z0-9_.@%+~-]+(?:[\\/][A-Za-z0-9_.@%+~-]*)+`,
    String.raw`(?<![\p{L}\p{N}_])[A-Za-z]:[\\/][A-Za-z0-9_.@%+~\\/-]*`,
    String.raw`[A-Za-z0-9_.@%+~-]+(?:[\\/][A-Za-z0-9_.@%+~-]+)*\.[A-Za-z][A-Za-z0-9]{0,9}(?::\d+(?::\d+)?)?`,
  ].join("|"),
  "giu",
);

// Do not exempt arbitrary capitalized words: Thanks, Done and uppercase instructions are prose.
function identifierWord(word) {
  return (
    /^[.'’_-]*(?:Markdown|Mermaid|Downloads|Tokens?|OK)[.'’_-]*$/u.test(word) ||
    /^-{1,2}\p{Script=Latin}/u.test(word) ||
    /^\.\p{Script=Latin}/u.test(word) ||
    /[\d=]/u.test(word) ||
    /[\p{L}\p{N}]_[\p{L}\p{N}]/u.test(word) ||
    /\p{Script=Latin}\.\p{Script=Latin}/u.test(word) ||
    /\p{Ll}\p{Lu}/u.test(word) ||
    /^[.'’_-]*(?:API|CLI|CPU|CSS|CSV|DNS|DOM|GPU|GUI|HTML|HTTP|HTTPS|ID|IO|IP|JSON|JWT|LLM|MCP|OS|PDF|PNG|PR|RAM|RPC|SDK|SQL|SSH|SSL|SVG|TCP|TLS|TUI|UI|URI|URL|USB|UTF|UX|XML|YAML)s?[.'’_-]*$/u.test(
      word,
    )
  );
}

const englishWords = (text) => text.match(/\p{Script=Latin}{2,}(?:['’]\p{Script=Latin}+)*/gu) || [];
const readsAsEnglish = (rest) => englishWords(rest).length > 0;

// Display masking may be more permissive because it never changes the submitted prompt.
function outputLiterals(text, contextual) {
  const spans = [];
  for (const match of text.matchAll(/\S+/gu)) {
    if (match[0].length > 512) continue;
    // Keep the whole multilingual path, not just its ASCII tail.
    for (const resource of match[0].matchAll(
      /(?:[A-Za-z]:[\\/]|(?:~|\.{1,2})[\\/]|[\\/]{1,2}|[A-Za-z0-9_.~-]+[\\/])[\p{L}\p{N}\p{M}_.~+@%\\/-]+\.(?:[a-z][a-z0-9]{0,9}|[A-Z][A-Z0-9]{0,9})(?::\d+(?::\d+)?)?(?![A-Za-z0-9])/gu,
    )) {
      spans.push({ start: match.index + resource.index, end: match.index + resource.index + resource[0].length });
    }
    for (const resource of match[0].matchAll(LINK_RUN)) {
      if (/^\\[^\\/.]+$/u.test(resource[0])) continue; // A lone regex escape is not a Windows path.
      spans.push({ start: match.index + resource.index, end: match.index + resource.index + resource[0].length });
    }
  }
  if (contextual) {
    for (const match of text.matchAll(/[\p{Script=Latin}\p{N}_.'’=-]+/gu)) {
      const word = match[0],
        start = match.index,
        end = start + word.length;
      const named =
        /^[A-Z][a-z]{1,30}$/u.test(word) &&
        /\p{Script=Han}[ \t]*$/u.test(text.slice(Math.max(0, start - 128), start)) &&
        /^[ \t]*\p{Script=Han}/u.test(text.slice(end, end + 128));
      if (LATIN.test(word) && (identifierWord(word) || named)) spans.push({ start, end });
    }
  }
  const parts = [];
  let at = 0;
  for (const { start, end } of spans.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (start < at) continue;
    if (start > at) parts.push({ text: text.slice(at, start), literal: false });
    parts.push({ text: text.slice(start, end), literal: true, block: false });
    at = end;
  }
  if (at < text.length) parts.push({ text: text.slice(at), literal: false });
  return parts;
}
function asciiRun(text, start, allowed) {
  let end = start;
  while (end < text.length && allowed.test(text[end])) end++;
  for (;;) {
    const last = text[end - 1];
    if (/[.,;:!?'"]/u.test(last)) {
      end--;
      continue;
    }
    const open = { ")": "(", "]": "[" }[last];
    if (open && text.slice(start, end).split(last).length > text.slice(start, end).split(open).length) {
      end--;
      continue;
    }
    return end;
  }
}

// A letter after the ASCII run may still belong to the resource.
function clearRightEdge(text, start, end) {
  return end >= text.length || !/[\p{L}\p{N}]/u.test(text[end]) || EXTENSION_END.test(text.slice(start, end));
}

function urlEnd(text, start) {
  if (start > 0 && /[A-Za-z0-9_.+-]/u.test(text[start - 1])) return 0;
  const scheme = /^(?:[a-z][a-z\d+.-]*:\/\/|www\.|mailto:)/iu.exec(text.slice(start, start + 40));
  if (!scheme) return 0;
  const end = asciiRun(text, start, URL_CHAR);
  return end > start + scheme[0].length && clearRightEdge(text, start, end) ? end : 0;
}

function emailEnd(text, start) {
  if (start > 0 && /[A-Za-z0-9._%+-]/u.test(text[start - 1])) return 0;
  const email = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![A-Za-z0-9-])/u.exec(
    text.slice(start, start + 320),
  );
  return email ? start + email[0].length : 0;
}

// A single separator after Han can join two words rather than start a path.
function pathEnd(text, start) {
  if (start > 0 && /[A-Za-z0-9_.~\-+@%:\\/<]/u.test(text[start - 1])) return 0; // not mid-word, not </tag>
  const prefix =
    /^(?:~[\\/]|\.{1,2}[\\/]|\/(?=[A-Za-z0-9_.~-])|[A-Za-z]:[\\/]|\\\\(?=[A-Za-z0-9])|@(?=[A-Za-z0-9_.~-]+\/))/u.exec(
      text.slice(start, start + 256),
    );
  if (!prefix) return 0;
  const end = asciiRun(text, start, PATH_CHAR);
  if (
    end <= start + prefix[0].length ||
    !clearRightEdge(text, start, end) ||
    !/[A-Za-z0-9]/u.test(text.slice(start, end))
  )
    return 0;
  if (prefix[0] === "/" && start > 0 && HAN.test(text[start - 1]) && !/[\\/]/u.test(text.slice(start + 1, end)))
    return 0;
  return end;
}

// Never start a new unquoted literal inside an existing word.
const TOKEN_LEFT = /[\s(（【[{“‘「『《"'，。；：！？、,;:!?]/u;
const TOKEN_RIGHT = /[\s)）】\]}>”’」』》"'，。；：！？、,;:!?]/u;
const BARE_RUN = /^[\p{L}\p{N}\p{M}._~+@%#=:\\/()（）【】[\]-]+/u;
// Treat common instruction prefixes as prose even when they touch a filename.
const INSTRUCTION_LEAD =
  /^(?:请|麻烦|打开|查看|检查|阅读|修改|删除|更新|复制|移动|重命名|运行|访问|参考|比较|保留)(?=\p{Script=Han})/u;

function boundedLiteral(token) {
  if (!/[\p{L}\p{N}]/u.test(token) || /[：、]|\]\(/u.test(token)) return false;
  if (!/^[\p{L}\p{N}\p{M}._~+@%#=:\\/()（）【】[\]-]+$/u.test(token)) return false;
  // A word between paths may be an instruction, as in ./old.ts改为new.ts.
  if (/\.[A-Za-z][A-Za-z0-9]{0,9}\p{Script=Han}/u.test(token)) return false;
  if (STRICT_FILE_END.test(token) && (PATH_PREFIX.test(token) || SCHEME_START.test(token))) return true;
  if (GLUED.test(token)) return false;
  if (!PATH_PREFIX.test(token) && !SCHEME_START.test(token) && INSTRUCTION_LEAD.test(token)) return false;
  // Do not mask part of a quoted assignment or a formula.
  if (token.includes("=")) {
    if (!/^-{0,2}[A-Za-z_][A-Za-z\d_.-]*=[\p{L}\p{N}_.+%~@\\/-]+$/u.test(token)) return false;
    const value = token.slice(token.indexOf("=") + 1);
    return !HAN.test(value) || !/[\\/]/u.test(value) || STRICT_FILE_END.test(value) || /[\\/]$/u.test(value);
  }
  // Outer underscores may be Markdown emphasis, not identifier punctuation.
  if (!PATH_PREFIX.test(token) && !STRICT_FILE_END.test(token) && /^_|_$/u.test(token)) return false;
  if (literalLike(token)) return true;
  // A single slash can join alternatives, as in and/or.
  if (/^[\p{L}\p{N}\p{M}_.~-]+(?:[\\/][\p{L}\p{N}\p{M}_.~-]+)+[\\/]$/u.test(token)) return true;
  // Bare labels must still translate when used on their own.
  return (
    /^(?:[\p{L}\p{N}]+_)+[\p{L}\p{N}]+$/u.test(token) ||
    /^--?[A-Za-z][A-Za-z\d-]*$/u.test(token) ||
    /^\.[A-Za-z][A-Za-z\d_.-]*$/u.test(token) ||
    /^(?:[a-z]+|[A-Z][a-z]+)(?:[A-Z][a-z\d]*)+$/u.test(token) ||
    /^v\d+(?:\.\d+)*(?:-[A-Za-z\d.-]+)?$/u.test(token)
  );
}

function tokenLiteralEnd(text, start) {
  if (start > 0 && !TOKEN_LEFT.test(text[start - 1])) return 0;
  if (!/[\p{L}\p{N}.~@#_\\/-]/u.test(String.fromCodePoint(text.codePointAt(start)))) return 0;
  const run = BARE_RUN.exec(text.slice(start, start + 513))?.[0];
  if (!run || run.length > 512) return 0;
  let end = start + run.length;
  while (end > start) {
    const last = text[end - 1];
    if (/[.,;:!?]/u.test(last)) {
      end--;
      continue;
    }
    const open = { ")": "(", "]": "[", "）": "（", "】": "【" }[last];
    const span = text.slice(start, end);
    if (open && span.split(last).length > span.split(open).length) {
      end--;
      continue;
    }
    break;
  }
  if (end < text.length && text[end] !== "." && !TOKEN_RIGHT.test(text[end])) return 0;
  const token = text.slice(start, end);
  return boundedLiteral(token) ? end : 0;
}

function quotedPath(inner) {
  if (!inner || inner.includes("\n") || inner.trim() !== inner || /[，。；！？、]/u.test(inner)) return false;
  if (PATH_PREFIX.test(inner)) return true;
  if (INSTRUCTION_LEAD.test(inner) || /^(?:please|read|open|check|inspect|rename|copy|move|see)\s/iu.test(inner))
    return false;
  return STRICT_FILE_END.test(inner) && /^[\p{L}\p{N}\p{M} ._~+@%\\/()（）【】[\]-]+$/u.test(inner);
}

function pairedEnd(text, start, open, close, markdown = false) {
  let depth = 0,
    quote,
    angle = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = undefined;
      continue;
    }
    if (angle) {
      if (ch === ">") angle = false;
      continue;
    }
    if (markdown && ch === "<") {
      angle = true;
      continue;
    }
    // In link destinations Alice's is a filename, not an opening title quote.
    if ((ch === '"' || ch === "'") && (!markdown || i === start + 1 || /\s/u.test(text[i - 1]))) {
      quote = ch;
      continue;
    }
    if (ch === open) depth++;
    if (ch === close) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return 0;
}

const CLOSING_FENCE = /^(?: {0,3}> ?)* {0,3}(`+|~+)[ \t\r]*$/u;
// Unicode case-insensitive matching also treats ſ as s.
const END_TAGS = { pre: /<\/pre\s*>/iu, code: /<\/code\s*>/iu, script: /<\/script\s*>/iu, style: /<\/style\s*>/iu };

function lineLiteralEnd(text, start) {
  const lineEnd = text.indexOf("\n", start);
  const end = lineEnd < 0 ? text.length : lineEnd;
  const line = text.slice(start, end);
  const fence = /^(?: {0,3}> ?)* {0,3}(`{3,}|~{3,})/u.exec(line);
  // A line like ```code``` is an inline span, not an unclosed fence.
  if (fence && (fence[1][0] !== "`" || !line.slice(fence[0].length).includes("`"))) {
    const closes = (row) => {
      const run = CLOSING_FENCE.exec(row)?.[1];
      return run !== undefined && run[0] === fence[1][0] && run.length >= fence[1].length;
    };
    let next = lineEnd < 0 ? text.length : lineEnd + 1;
    while (next < text.length) {
      const newline = text.indexOf("\n", next);
      const stop = newline < 0 ? text.length : newline;
      if (closes(text.slice(next, stop))) return stop;
      next = stop + 1;
    }
    return text.length; // Unclosed fences remain opaque, never translate code.
  }
  // Keep reference labels in sync with their definitions, but let titles translate.
  const definition = /^ {0,3}\[(?!\^)[^\]\r\n]+\]:[ \t]*(?:<[^>\r\n]*>|[^\s"'(]+)/u.exec(line);
  return definition ? start + definition[0].length : 0;
}

// Reuse matches until the scan passes them; rescanning a distant closing delimiter would be quadratic.
function searchAhead(text) {
  const found = new Map();
  return (mark, from) => {
    let at = found.get(mark);
    if (at === undefined || (at >= 0 && at < from)) found.set(mark, (at = text.indexOf(mark, from)));
    return at;
  };
}

function inlineLiteralEnd(text, start, references, ahead) {
  const rest = text.slice(start, start + 4),
    ch = text[start];
  const sameLine = (end) => {
    const line = ahead("\n", start);
    return line < 0 || line >= end;
  };
  if (ch === "`") {
    const run = /^`+/u.exec(text.slice(start))[0];
    let next = start + run.length;
    while ((next = text.indexOf(run, next)) >= 0) {
      if (text[next - 1] !== "`" && text[next + run.length] !== "`") return next + run.length;
      next += run.length;
    }
    return 0;
  }
  if (rest.startsWith("[[")) {
    const end = ahead("]]", start + 2);
    if (end >= 0 && sameLine(end)) return end + 2;
  }
  if (ch === "(" && text[start - 1] === "]") return ahead(")", start) < 0 ? 0 : pairedEnd(text, start, "(", ")", true);
  if (ch === "[") {
    const match = /^\[([^\]\r\n]*)\]/u.exec(text.slice(start, start + 512));
    if (
      match &&
      (text[start - 1] === "]" ||
        match[1].startsWith("^") ||
        (references.has(match[1].trim().toLowerCase()) && text[start + match[0].length] !== "("))
    )
      return start + match[0].length;
  }
  if (ch === "<") {
    const block = /^<(pre|code|script|style)(?=[\s/>])[^<>]*>/iu.exec(text.slice(start, start + 2048));
    if (block && !/\/\s*>$/u.test(block[0])) {
      const close = END_TAGS[block[1].toLowerCase().replaceAll("ſ", "s")].exec(text.slice(start + block[0].length));
      return close ? start + block[0].length + close.index + close[0].length : text.length;
    }
  }
  if (ch === "$" && text[start - 1] !== "\\") {
    if (rest.startsWith("$$")) {
      const end = ahead("$$", start + 2);
      if (end > start + 2) return end + 2;
    } else if (!/[\s\d$]/u.test(text[start + 1] || " ")) {
      // Exclude currency pairs such as $5 and $10.
      const end = ahead("$", start + 1);
      if (end > start + 1 && !/[\s\\]/u.test(text[end - 1]) && !/\d/u.test(text[end + 1] || "") && sameLine(end))
        return end + 1;
    }
  }
  if (rest.startsWith("\\(") || rest.startsWith("\\[")) {
    const end = ahead(rest[1] === "(" ? "\\)" : "\\]", start + 2);
    if (end >= 0) return end + 2;
  }
  const closingQuote = { '"': '"', "'": "'", "“": "”", "‘": "’", "「": "」", "『": "』", "《": "》" }[ch];
  if (closingQuote && (start === 0 || !/[A-Za-z0-9_]/u.test(text[start - 1]))) {
    const close = ahead(closingQuote, start + 1);
    if (close > start + 1 && sameLine(close)) {
      const inner = text.slice(start + 1, close);
      if (quotedPath(inner)) return close + 1;
    }
  }
  return urlEnd(text, start) || emailEnd(text, start) || tokenLiteralEnd(text, start) || pathEnd(text, start);
}

const asciiWord = (code) =>
  (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57) || code === 95;
const commonHan = (code) => code >= 0x4e00 && code <= 0x9fff;
const insideWord = (before, code) =>
  asciiWord(code) ? asciiWord(before) : commonHan(code) && (commonHan(before) || asciiWord(before));

/** `literalAt` lets the host name literals of its own: where one ends, and whether it is a `line` that keeps its place. */
export function splitLiterals(text, { output = false, contextual, task = false, literalAt } = {}) {
  let parts = [];
  const references = new Set([...text.matchAll(/^ {0,3}\[([^\]\r\n]+)\]:/gmu)].map((m) => m[1].trim().toLowerCase()));
  const ahead = searchAhead(text);
  let plain = 0;
  for (let i = 0; i < text.length;) {
    if (i > 0 && insideWord(text.charCodeAt(i - 1), text.charCodeAt(i))) {
      i++;
      continue;
    }
    const lineStart = i === 0 || text[i - 1] === "\n";
    const blockEnd = lineStart ? lineLiteralEnd(text, i) : 0;
    const own = blockEnd ? undefined : literalAt?.(text, i);
    const end = blockEnd || own?.end || inlineLiteralEnd(text, i, references, ahead);
    if (end > i) {
      if (plain < i) parts.push({ text: text.slice(plain, i), literal: false });
      const value = text.slice(i, end);
      parts.push({
        text: value,
        literal: true,
        block: own?.line === true || (blockEnd > i && /^(?: {0,3}> ?)* {0,3}(?:`{3,}|~{3,})/u.test(value)),
        ...(own?.line && { line: true }),
      });
      plain = i = end;
    } else i++;
  }
  if (plain < text.length) parts.push({ text: text.slice(plain), literal: false });
  if (task)
    parts = parts.flatMap((part) => {
      if (part.literal) return [part];
      return part.text
        .split(/(\{previous\})/u)
        .filter(Boolean)
        .map((text) => (text === "{previous}" ? { text, literal: true, block: false } : { text, literal: false }));
    });
  if (!output) return parts;
  contextual ??= parts.some((part) => !part.literal && HAN.test(part.text));
  return parts.flatMap((part) => (part.literal ? [part] : outputLiterals(part.text, contextual)));
}

export function proseText(text, options) {
  return splitLiterals(text, options)
    .filter((part) => !part.literal)
    .map((part) => part.text)
    .join(" ");
}

// Only split prose; cutting inside a literal would expose part of it to the model.
export function outputSegments(text, { task = false, spans } = {}) {
  const literals = spans ?? splitLiterals(text, { output: true, task });
  const cuts = new Set([0, text.length]);
  let offset = 0,
    residual = "";
  for (const part of literals) {
    residual += part.literal ? " ".repeat(part.text.length) : part.text;
    if (!part.literal) {
      for (const match of part.text.matchAll(/\r?\n|(?<=[.!?。！？])[ \t]*(?=[\p{Script=Han}A-Za-z])/gu)) {
        cuts.add(offset + match.index + match[0].length);
      }
    }
    offset += part.text.length;
  }
  const bounds = [...cuts].sort((a, b) => a - b),
    units = [];
  for (let i = 1; i < bounds.length; i++) {
    const start = bounds[i - 1],
      end = bounds[i],
      prose = residual.slice(start, end);
    units.push({ text: text.slice(start, end), prose, translate: readsAsEnglish(prose) });
  }
  // Only a short introduction can be skipped, never a conclusion or a task instruction.
  const firstHan = units.findIndex((unit) => HAN.test(unit.prose));
  if (!task && firstHan > 0) {
    const intro = units.slice(0, firstHan),
      body = units.slice(firstHan);
    const count = intro.reduce((sum, unit) => sum + englishWords(unit.prose).length, 0);
    if (
      count > 0 &&
      count <= 12 &&
      body.reduce((sum, unit) => sum + (unit.prose.match(/\p{Script=Han}/gu)?.length || 0), 0) >= 80 &&
      body.every((unit) => !unit.translate)
    ) {
      for (const unit of intro) unit.translate = false;
    }
  }
  let previous = units.find((unit) => unit.translate || HAN.test(unit.prose))?.translate ?? false;
  for (const unit of units) {
    if (!HAN.test(unit.prose) && !readsAsEnglish(unit.prose)) unit.translate = previous;
    else previous = unit.translate;
  }
  const segments = [];
  for (const { text: source, translate } of units) {
    if (segments.at(-1)?.translate === translate) segments.at(-1).text += source;
    else segments.push({ text: source, translate });
  }
  return segments;
}

export function inputSpans(text, options) {
  if (!HAN.test(text)) return;
  const spans = splitLiterals(text, options);
  return spans.some((part) => !part.literal && HAN.test(part.text)) ? spans : undefined;
}

// Keep the literal boundaries used by the language check: masking needs exactly the same ones.
export function analyzeOutput(text, { task = false } = {}) {
  if (!LATIN.test(text)) return;
  const spans = splitLiterals(text, { output: true, task });
  const segments = outputSegments(text, { task, spans });
  if (segments.some((part) => part.translate)) return { spans, segments };
}

export function needsTranslation(text, { output = false, task = false } = {}) {
  return Boolean(output ? analyzeOutput(text, { task }) : inputSpans(text));
}
