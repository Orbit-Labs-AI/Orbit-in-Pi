import { plainLine } from "../kit/text.ts";
import { decodeReferences } from "../markdown/html.ts";

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (character) => ESCAPES[character] ?? "");

interface DocumentParts {
  readonly title: string;
  readonly style?: string;
  readonly head?: string;
  readonly body: string;
  readonly attributes?: string;
}

export const htmlDocument = ({ title, style = "", head = "", body, attributes = "" }: DocumentParts): string =>
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
${head}${style ? `<style>\n${style}\n</style>\n` : ""}</head>
<body${attributes ? ` ${attributes}` : ""}>
${body}
</body>
</html>
`;

interface Tag {
  readonly name: string;
  readonly from: number;
  readonly to: number;
}

/** What stands in these is text to a browser, whatever it looks like. */
const TEXT_ELEMENTS = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes"]);
/** A title or heading is looked for its end this far. */
const MAX_HEADING = 2000;
const MAX_TITLE = 80;

/** Where the tag that starts here ends; the quoted values in it may hold anything. */
function tagEnd(html: string, from: number): number {
  const next = /[>"']/g;
  next.lastIndex = from;
  for (let found = next.exec(html); found; found = next.exec(html)) {
    if (found[0] === ">") return next.lastIndex;
    const close = html.indexOf(found[0], next.lastIndex);
    if (close < 0) break;
    next.lastIndex = close + 1;
  }
  return -1;
}

/** Where the content that starts here ends: at the end tag, or with the text. */
function contentEnd(html: string, name: string, from = 0): number {
  const end = new RegExp(`</${name}(?![^\\s/>])`, "gi");
  end.lastIndex = from;
  return end.exec(html)?.index ?? html.length;
}

/** The start tags of a page as a browser sees them: none in a comment, a script or the value of an attribute. */
function* startTags(html: string): Generator<Tag> {
  for (let at = html.indexOf("<"); at >= 0; at = html.indexOf("<", at)) {
    if (html.startsWith("<!--", at)) {
      at = html.indexOf("-->", at + 2);
      if (at < 0) return;
      continue;
    }
    const name = /^<(!doctype|[a-z][^\s/>]*)/i.exec(html.slice(at, at + 40))?.[1]?.toLowerCase();
    if (name === undefined) {
      at++;
      continue;
    }
    const to = tagEnd(html, at);
    // A tag nobody closed takes everything behind it.
    if (to < 0) return;
    yield { name, from: at, to };
    at = TEXT_ELEMENTS.has(name) ? contentEnd(html, name, to) : to;
  }
}

/** What a page calls itself: its title, else its first heading; empty when it says neither. */
export function pageTitle(html: string): string {
  const tags = [...startTags(html)];
  // The parts of a drawing have titles too.
  const drawing = tags.find((tag) => tag.name === "svg")?.from ?? html.length;
  const said = (tag: Tag | undefined): string => {
    if (!tag) return "";
    const part = html.slice(tag.to, tag.to + MAX_HEADING);
    const text = decodeReferences(part.slice(0, contentEnd(part, tag.name)).replace(/<[^>]*>/g, " "));
    return Array.from(plainLine(text).replace(/\s+/g, " ").trim()).slice(0, MAX_TITLE).join("");
  };
  const title = tags.find((tag) => tag.name === "title" && tag.from < drawing);
  return said(title) || said(tags.find((tag) => /^h[1-6]$/.test(tag.name)));
}

const FRAGMENT_STYLE = `:root { color-scheme: light dark; font: 16px/1.55 system-ui, sans-serif; }
body { max-width: 1100px; margin: 0 auto; padding: 24px; }`;

/** Makes a page of a fragment. A whole document keeps its markup and only gains the character set a file needs. */
export function completeDocument(html: string, title: string): string {
  const tags = [...startTags(html)];
  const [head, root, doctype] = ["head", "html", "!doctype"].map((name) => tags.find((tag) => tag.name === name));
  if (!head && !root && !doctype && !tags.some((tag) => tag.name === "body"))
    return htmlDocument({ title, style: FRAGMENT_STYLE, body: html.trim() });
  if (tags.some((tag) => tag.name === "meta" && /charset/i.test(html.slice(tag.from, tag.to)))) return html;
  const at = (head ?? root ?? doctype)?.to ?? 0;
  return `${html.slice(0, at)}<meta charset="utf-8">${html.slice(at)}`;
}

export function intoHead(html: string, added: string): string {
  const at = [...startTags(html)].find((tag) => tag.name === "head")?.to ?? 0;
  return html.slice(0, at) + added + html.slice(at);
}
