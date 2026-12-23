export const PALETTE = `:root {
  color-scheme: light dark;
  --bg: #f4f6fa; --paper: #fff; --fg: #243047; --muted: #63708a; --line: #dce3ee;
  --accent: #375bd2; --code: #f0f3f9; --math: #f7f9fe;
  --bar: #fbfcfe; --desk: #e6eaf1; --page-ring: #0000000d; --page-shadow: 0 1px 2px #1524401a, 0 8px 24px #15244014;
  --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0d1119; --paper: #151c29; --fg: #dce4f2; --muted: #8d9ab1; --line: #2b374b;
    --accent: #8caaff; --code: #1d2738; --math: #121d30;
    --bar: #141923; --desk: #1c222e; --page-ring: #ffffff17; --page-shadow: 0 10px 28px #00000073;
  }
}
* { box-sizing: border-box; }`;

export const CODE_COLORS = `.hljs-keyword, .hljs-selector-tag, .hljs-literal { color: light-dark(#8b40b5, #d7a2fa); }
.hljs-string, .hljs-regexp, .hljs-addition { color: light-dark(#287958, #9dd8ab); }
.hljs-number, .hljs-built_in { color: light-dark(#b35c1b, #edbd88); }
.hljs-comment, .hljs-quote { color: var(--muted); font-style: italic; }
.hljs-title, .hljs-function, .hljs-type, .hljs-section { color: var(--accent); }
.hljs-attr, .hljs-attribute, .hljs-variable { color: light-dark(#96621f, #e6c68b); }
.hljs-deletion { color: light-dark(#b3372c, #f0a29a); }`;
