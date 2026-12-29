import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { clickTarget } from "../files/open.ts";
import { plainLine } from "../kit/text.ts";

export type LinkTarget =
  | { kind: "web"; url: string }
  /** `href` is the path as Pi's own resolver finds it; `url` is what a click opens, if somebody looked and it exists. */
  | { kind: "path"; href: string; url: string | undefined }
  | { kind: "refused" };
export type LinkResolver = (href: string) => string | undefined;

/** An address the terminal would obey, or show the wrong way round, leads nowhere. */
const isPlain = (href: string): boolean => plainLine(href) === href;
const MAX_HREF = 4096;
const PATH = /^(?:~\/|\.{0,2}\/)?(?:[\p{L}\p{N}_@.+-]+\/)*[\p{L}\p{N}_@.+-]+\/?(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)?$/u;
const LINE_SUFFIX = /(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/;

export function fileLink(href: string, cwd: string): string | undefined {
  const path = href.replace(LINE_SUFFIX, "");
  if (!path) return undefined;
  const absolute = resolvePath(cwd, path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(2)) : path);
  return existsSync(absolute) ? pathToFileURL(absolute).href : undefined;
}

function decoded(href: string): string | undefined {
  if (!href.includes("%")) return undefined;
  try {
    const text = decodeURIComponent(href);
    return text === href || !isPlain(text) ? undefined : text;
  } catch {
    return undefined;
  }
}

/** Hyperlink targets are ASCII: `https://例え.jp/説明` is percent-encoded, every other address stays as it was written. */
function asciiUrl(href: string): string {
  if (/^[\x21-\x7e]*$/.test(href)) return href;
  try {
    return new URL(href).href;
  } catch {
    return encodeURI(href);
  }
}

/** A `file:` URL on this machine; one naming a host would make a click reach for another machine. */
function localFileUrl(href: string): boolean {
  try {
    const url = new URL(href);
    return !url.hostname && fileURLToPath(url).length > 0;
  } catch {
    return false;
  }
}

/** Where a link leads. Without `resolve` nobody looks for the file of a path. */
export function linkTarget(href: string, resolve?: LinkResolver): LinkTarget {
  if (!href || !isPlain(href)) return { kind: "refused" };
  if (/^(?:https?|mailto):/i.test(href)) return { kind: "web", url: asciiUrl(href) };
  if (/^file:/i.test(href)) return localFileUrl(href) ? { kind: "web", url: asciiUrl(href) } : { kind: "refused" };
  // `main.ts:12` is a path with a line, `javascript:…` is not.
  if (/^[a-z][a-z\d+.-]*:/i.test(href) && !LINE_SUFFIX.test(href)) return { kind: "refused" };
  if (href.length > MAX_HREF || /^(?:#|[\\/]{2})/.test(href)) return { kind: "path", href, url: undefined };
  const url = resolve?.(href);
  const plain = url === undefined ? decoded(href) : undefined;
  const plainUrl = plain === undefined ? undefined : resolve?.(plain);
  return plain !== undefined && plainUrl !== undefined
    ? { kind: "path", href: plain, url: plainUrl }
    : { kind: "path", href, url };
}

export function codePath(
  text: string,
  resolve: LinkResolver | undefined,
  open: (path: string) => string | undefined = clickTarget,
): string | undefined {
  if (text.length > 512 || !PATH.test(text)) return undefined;
  const path = text.replace(LINE_SUFFIX, "");
  if (!/[/.]/.test(path) || /^[.\d]+$/.test(path)) return undefined;
  const url = resolve?.(text);
  return url === undefined ? undefined : open(fileURLToPath(url));
}
