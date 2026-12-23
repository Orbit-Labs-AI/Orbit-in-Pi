import { homedir } from "node:os";
import { join } from "node:path";
import { Lexer, type Token, type Tokens } from "marked";
import { shortName } from "../files/names.ts";
import { shellWords } from "../files/shell-words.ts";
import { namedType } from "../files/types.ts";

// Shared by the rendered input, dock, viewer and consent snapshots.
export const MAX_DRAFT = 16_384;
export const MAX_FILES = 4;
export const MAX_HREF = 8192;
const MAY_HOLD_IMAGE = /!\[|\.(?:png|jpe?g|gif|webp)(?![a-z\d])/i;
const control = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;
const escapeMarkdown = (text: string) => text.replace(/[\\`*_[\]<>!]/g, "\\$&");

function fileUrlReference(value: string): boolean {
  if (!/^file:\/\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.hostname && !url.search && !url.hash && namedType(url.pathname)?.kind === "image";
  } catch {
    return false;
  }
}

/** Shell and slash commands are not Markdown prompts. An absolute image path holds a further slash and stays one. */
export const isPromptDraft = (text: string): boolean => !/^\s*(?:\/[\w-]+(?:\s|$)|!(?!\[))/.test(text);

/** Local references only, as written: no shell execution, environment substitution or URL fetch. */
function localReference(value: string): string | undefined {
  if (!value || value.length > MAX_HREF || control.test(value) || /^[\\/]{2}/.test(value)) return undefined;
  const allowed = /^[a-z][a-z\d+.-]*:/i.test(value)
    ? fileUrlReference(value)
    : namedType(value)?.kind === "image" && !/[<>|]/.test(value);
  if (!allowed) return undefined;
  return value.startsWith("~/") ? join(homedir(), value.slice(2)) : value;
}

/** Recognize complete shell-quoted/escaped drop paths, never evaluate them. */
function pathLine(line: string): string[] | undefined {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("`") || trimmed.startsWith("![")) return;
  const paths = (shellWords(trimmed) ?? []).map(localReference);
  if (paths.length && paths.every((path) => path !== undefined)) return paths;
  // Native clipboard file paths can contain unquoted spaces. Require an
  // explicit path prefix, not a prose sentence ending with an image name.
  if (/^(?:@?(?:\/|\.\.?\/|~\/)|file:\/\/\/)/i.test(trimmed) && !/["'\\]/.test(trimmed)) {
    const path = localReference(trimmed);
    if (path) return [path];
  }
}

export function imageName(href: string): string {
  try {
    const path = /^file:/i.test(href) ? decodeURIComponent(new URL(href).pathname) : href;
    return shortName(path, 160) || "Image";
  } catch {
    return "Image";
  }
}

function hasCode(tokens?: Token[]): boolean {
  return Boolean(tokens?.some((token) => token.type === "codespan" || ("tokens" in token && hasCode(token.tokens))));
}

class SourceLines {
  readonly #source: string;
  #offset = 0;
  #line = 0;

  constructor(source: string) {
    this.#source = source;
  }

  locate(raw: string): number | undefined {
    const offset = this.#source.indexOf(raw, this.#offset);
    if (offset < 0) return undefined;
    this.#line += this.#source.slice(this.#offset, offset).split("\n").length - 1;
    const line = this.#line;
    this.#offset = offset + raw.length;
    this.#line += raw.split("\n").length - 1;
    return line;
  }
}

class DraftLabels {
  readonly images: string[] = [];
  readonly #report: ((line: number, paths: string[]) => void) | undefined;

  constructor(report?: (line: number, paths: string[]) => void) {
    this.#report = report;
  }

  label(href: string): string {
    const path = localReference(href);
    if (path && !this.images.includes(path) && this.images.length < MAX_FILES) this.images.push(path);
    return `**Image · ${escapeMarkdown(path ? imageName(path) : "external reference")}**`;
  }

  inline(raw: string, tokens?: Token[]): string {
    if (!tokens) return raw;
    let cursor = 0,
      output = "";
    for (const token of tokens) {
      const offset = raw.indexOf(token.raw, cursor);
      if (offset < 0) continue;
      output += raw.slice(cursor, offset) + this.#inlineToken(token);
      cursor = offset + token.raw.length;
    }
    return output + raw.slice(cursor);
  }

  #inlineToken(token: Token): string {
    if (token.type === "image") return this.label(token.href);
    if (token.type === "codespan" || token.type === "html") return token.raw;
    return this.inline(token.raw, "tokens" in token ? token.tokens : undefined);
  }

  block(token: Token, line: number | undefined): string {
    if (token.type === "code" || token.type === "html" || /\$|\\[([]/.test(token.raw)) return token.raw;
    // Keep code spans intact, even when a multiline span crosses a path line.
    if (token.type === "paragraph" && !hasCode(token.tokens)) {
      const labeled = this.#pathParagraph(token.raw, line);
      if (labeled !== undefined) return labeled;
    }
    if (token.type === "list")
      return this.inline(
        token.raw,
        token.items.flatMap((item: Tokens.ListItem) => item.tokens),
      );
    return this.inline(token.raw, "tokens" in token ? token.tokens : undefined);
  }

  #pathParagraph(raw: string, line: number | undefined): string | undefined {
    const lines = raw.split("\n");
    const paths = lines.map((text) => pathLine(text));
    if (!paths.some(Boolean)) return undefined;
    return lines
      .map((text, index) => {
        const found = paths[index];
        if (!found) return this.inline(text, Lexer.lexInline(text));
        const result = found.map((path) => this.label(path)).join("\n\n");
        if (line !== undefined && found.every((path) => this.images.includes(path)))
          this.#report?.(line + index, found);
        return result;
      })
      .join("\n");
  }
}

/** The resulting Markdown is a view, never a replacement for editor text. */
export function parseDraft(
  source: string,
  onImageLine?: (line: number, paths: string[]) => void,
): { markdown: string; images: string[]; limited: boolean } {
  if (source.length > MAX_DRAFT) return { markdown: "", images: [], limited: true };
  if (!MAY_HOLD_IMAGE.test(source)) return { markdown: source, images: [], limited: false };
  const labels = new DraftLabels(onImageLine);
  const lines = onImageLine ? new SourceLines(source) : undefined;
  const markdown = Lexer.lex(source)
    .map((token) => labels.block(token, lines?.locate(token.raw)))
    .join("");
  return { markdown, images: labels.images, limited: false };
}
