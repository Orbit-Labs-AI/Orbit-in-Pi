import { basename } from "node:path";
import { plainLine } from "../kit/text.ts";
import type { ConsoleValue, ExceptionDetails, LogEntry } from "./page-events.ts";
import { decoded } from "./page-server.ts";

const MAX_PROBLEMS = 8;
const MAX_LENGTH = 300;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

export const oneLine = (value: string, limit = MAX_LENGTH): string =>
  plainLine(value).replace(/\s+/g, " ").trim().slice(0, limit);

/** `page.html:12:5` for a place in one of the page's own files. */
function place(url: unknown, line: unknown, column: unknown): string {
  const name = decoded(basename(URL.parse(text(url))?.pathname ?? ""));
  if (!name || typeof line !== "number") return "";
  return ` (${name}:${line + 1}${typeof column === "number" ? `:${column + 1}` : ""})`;
}

export class PageProblems {
  readonly #origin: string;
  readonly #found = new Set<string>();

  constructor(address: string) {
    this.#origin = new URL(address).origin;
  }

  get list(): readonly string[] {
    return [...this.#found];
  }

  clear(): void {
    this.#found.clear();
  }

  add(message: string): void {
    if (message && this.#found.size < MAX_PROBLEMS) this.#found.add(oneLine(message));
  }

  exception(details: ExceptionDetails): void {
    const said = text(details.exception?.description).split("\n    at ")[0] || text(details.text);
    this.add(said + place(details.url, details.lineNumber, details.columnNumber));
  }

  console(values: readonly ConsoleValue[]): void {
    this.add(values.map(({ value, description }) => text(description) || String(value ?? "")).join(" "));
  }

  /** Network and policy errors. Chrome reports most refused addresses twice, once without saying which. */
  logged({ level, text: message, url }: LogEntry): void {
    if (level !== "error") return;
    const address = text(url);
    const said = text(message);
    const own = address.startsWith(this.#origin);
    if (/Content Security Policy/.test(said)) {
      const refused = /'((?:https?|wss?):[^']+)'/.exec(said)?.[1];
      if (refused) this.add(`Refused: ${refused} is not one of the hosts a page may use.`);
    } else if (own && /status of 404/.test(said)) {
      const name = decoded(address.slice(this.#origin.length + 1));
      if (name !== "favicon.ico") this.add(`Not found: ${name}`);
    } else if (own ? !/status of 500/.test(said) : !/ERR_BLOCKED_BY_CLIENT/.test(said)) {
      this.add(address && !own ? `${said} ${address}` : said);
    }
  }
}
