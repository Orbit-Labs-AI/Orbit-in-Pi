import { createHash } from "node:crypto";
import { open, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { convertedDocument, pageDocument, problemDocument } from "../documents/document.ts";
import type { PageDocument } from "../documents/page-document.ts";
import { CONVERTED_ADDRESS, readerFile, sourceAddress } from "../documents/reader-files.ts";
import { mimeType } from "../files/mime.ts";
import { fileType } from "../files/types.ts";
import { errorMessage, formatBytes } from "../kit/text.ts";
import type { Params } from "./chrome.ts";
import type { PausedRequest } from "./page-events.ts";
import { allowedHost, contentPolicy } from "./policy.ts";

/** Chrome takes at most 100 MB in one message, and an answer grows by a third on its way. */
const MAX_WHOLE_BYTES = 64 * 1024 * 1024;
/** A film or a scan is read in parts of at most this size. */
const MAX_PART_BYTES = 4 * 1024 * 1024;

type Answer = { readonly method: string } & Params;

interface PageServerOptions {
  readonly online: boolean;
  problem(message: string): void;
  leave(address: string): void;
}

/** A percent-encoded name as people write it; a malformed one stays as it is. */
export function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function partOf(range: string, size: number): { from: number; to: number } | undefined {
  const [, first, last] = /^bytes=(\d*)-(\d*)$/.exec(range) ?? [];
  if (!first && !last) return undefined;
  const from = first ? Number(first) : Math.max(0, size - Number(last));
  const to = Math.min(first && last ? Number(last) : size - 1, size - 1, from + MAX_PART_BYTES - 1);
  return from <= to ? { from, to } : undefined;
}

/** A file next to the page, or below it; undefined for anything outside, hidden or missing. */
export async function fileBeside(file: string, pathname: string): Promise<string | undefined> {
  const path = decoded(pathname);
  if (/[\x00-\x1f\\]/.test(path)) return undefined;
  const root = await realpath(dirname(file));
  const target = await realpath(join(root, path)).catch(() => undefined);
  // Where the name leads decides, not the name: a link may point anywhere.
  const inside = target === undefined ? "" : relative(root, target);
  if (!target || !inside || isAbsolute(inside) || inside.split(sep).some((part) => part.startsWith(".")))
    return undefined;
  return (await stat(target)).isFile() ? target : undefined;
}

/**
 * Answers every request of one page: with the page made from its file, files beside it, the reader's own files, or a
 * refusal. Each page has an origin of its own, so pages never share storage.
 */
export class PageServer {
  readonly address: string;
  readonly #file: string;
  readonly #origin: string;
  readonly #options: PageServerOptions;
  #document: PageDocument = { html: "" };
  #conversion: Promise<PageDocument> | undefined;
  #informed = false;

  constructor(file: string, options: PageServerOptions) {
    this.#file = file;
    this.#options = options;
    this.#origin = `https://${createHash("sha256").update(file).digest("hex").slice(0, 24)}.artifact.localhost`;
    this.address = `${this.#origin}/${encodeURIComponent(basename(file))}`;
  }

  /** The page is one of the plugin's own, around a file it shows; its code can be trusted, whatever the file holds. */
  get trusted(): boolean {
    return this.#document.policy !== undefined;
  }

  get reader(): boolean {
    return this.#document.assets === "reader";
  }

  inform(): void {
    this.#informed = true;
  }

  /** Whether an address could have been made up from what the page read: it is in none of the text the page came with. */
  invented(address = ""): boolean {
    const { html } = this.#document;
    const written = address !== "" && (html.includes(address) || html.includes(address.replaceAll("&", "&amp;")));
    return !this.trusted && this.#informed && !written;
  }

  /** Never fails: a page waits for each answer before it counts as loaded, also when a file cannot be read. */
  async answer(paused: PausedRequest, mainFrame: string): Promise<Answer> {
    try {
      return await this.#answer(paused, mainFrame);
    } catch (error) {
      const reason = errorMessage(error);
      this.#options.problem(reason);
      return this.#send(500, "text/plain; charset=utf-8", Buffer.from(reason));
    }
  }

  async #answer({ resourceType, frameId, request = {} }: PausedRequest, mainFrame: string): Promise<Answer> {
    const { leave, problem } = this.#options;
    const address = String(request.url ?? "");
    const url = URL.parse(address);
    if (url?.origin === this.#origin)
      return this.#local(url.pathname, request.headers ?? {}, resourceType === "Document");
    if (resourceType === "Document" && frameId === mainFrame) {
      // The page stays: an address elsewhere opens in the user's browser when they want that, and goes nowhere otherwise.
      leave(address + String(request.urlFragment ?? ""));
      return { method: "Fetch.fulfillRequest", responseCode: 204 };
    }
    if (request.method === "GET" && allowedHost(address, this.#online)) return { method: "Fetch.continueRequest" };
    problem(`Refused: ${address} is not one of the hosts a page may use.`);
    return { method: "Fetch.failRequest", errorReason: "BlockedByClient" };
  }

  async #local(pathname: string, headers: Readonly<Record<string, unknown>>, navigation: boolean): Promise<Answer> {
    if (decoded(pathname) === `/${basename(this.#file)}`) {
      this.#conversion = undefined;
      return this.#page(this.#shown());
    }
    if (pathname === CONVERTED_ADDRESS && fileType(this.#file)?.reader === "word") {
      // The reader probes before switching to the static page. Only the navigation needs its bytes and policy.
      const made = (this.#conversion ??= convertedDocument(this.#file).catch((error) => {
        if (this.#conversion === made) this.#conversion = undefined;
        throw error;
      }));
      if (navigation) {
        this.#conversion = undefined;
        return this.#page(made);
      }
      await made;
      return this.#send(204, "text/plain", Buffer.alloc(0));
    }
    const file = await this.#asset(pathname);
    if (!file) return this.#send(404, "text/plain", Buffer.alloc(0));
    const range = Object.entries(headers).find(([name]) => name.toLowerCase() === "range")?.[1];
    return this.#fileAnswer(file, typeof range === "string" ? range : undefined);
  }

  /** A file that is gone or cannot be read says so in the page, where the user looks. */
  async #shown(): Promise<PageDocument> {
    try {
      return await pageDocument(this.#file);
    } catch (error) {
      const reason = errorMessage(error);
      this.#options.problem(reason);
      return problemDocument(this.#file, reason);
    }
  }

  async #page(made: Promise<PageDocument>): Promise<Answer> {
    this.#document = await made;
    return this.#send(200, "text/html; charset=utf-8", Buffer.from(this.#document.html));
  }

  get #online(): boolean {
    return this.#document.assets === "beside" && this.#options.online;
  }

  async #asset(pathname: string): Promise<string | undefined> {
    const { assets } = this.#document;
    if ((this.reader || assets === "media") && pathname === sourceAddress(this.#file)) return this.#file;
    if (this.reader) return readerFile(decoded(pathname));
    if (assets !== "beside") return undefined;
    const file = await fileBeside(this.#file, pathname);
    if (file) this.#informed = true;
    return file;
  }

  async #fileAnswer(file: string, range: string | undefined): Promise<Answer> {
    const handle = await open(file, "r");
    try {
      const { size } = await handle.stat();
      const part = range === undefined ? undefined : partOf(range, size);
      if (!part && size > MAX_WHOLE_BYTES)
        throw new Error(
          `${basename(file)} has ${formatBytes(size)}; at most ${formatBytes(MAX_WHOLE_BYTES)} can be shown.`,
        );
      const { from, to } = part ?? { from: 0, to: size - 1 };
      const body = Buffer.alloc(Math.max(0, to - from + 1));
      await handle.read(body, 0, body.length, from);
      return this.#send(part ? 206 : 200, mimeType(file), body, {
        "accept-ranges": "bytes",
        ...(part ? { "content-range": `bytes ${from}-${to}/${size}` } : {}),
      });
    } finally {
      await handle.close();
    }
  }

  #send(responseCode: number, type: string, body: Buffer, more: Readonly<Record<string, string>> = {}): Answer {
    const headers = {
      "content-type": type,
      "cache-control": "no-store",
      "content-security-policy": this.#document.policy ?? contentPolicy(this.#online),
      ...more,
    };
    return {
      method: "Fetch.fulfillRequest",
      responseCode,
      body: body.toString("base64"),
      responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
    };
  }
}
