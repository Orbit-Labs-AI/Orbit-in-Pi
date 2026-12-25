import hljs from "highlight.js";
import { color } from "./color-limit.mjs";
import { escapeHtml } from "./html.ts";
export function codeHtml(text: string, language: string): string {
  return color(hljs, text, language) ?? escapeHtml(text);
}
