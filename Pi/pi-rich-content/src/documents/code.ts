import hljs from "highlight.js";
import { escapeHtml } from "./html.ts";

/** Longer text keeps its plain look: coloring it would take seconds. */
const MAX_COLORED = 400_000;

export function codeHtml(text: string, language: string): string {
  if (!language || text.length > MAX_COLORED || !hljs.getLanguage(language)) return escapeHtml(text);
  return hljs.highlight(text, { language, ignoreIllegals: true }).value;
}
