import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decodeHTML } from "entities";
import GithubSlugger from "github-slugger";
import katex from "katex";
import { Marked, Renderer, type RendererObject, type Token } from "marked";
import { mermaidBundle, packageFolder } from "../files/packages.ts";
import { IDENTITY } from "../identity.ts";
import { codeHtml } from "./code.ts";
import { escapeHtml, htmlDocument } from "./html.ts";
import { mathExtensions } from "./markdown-math.ts";
import { previewParser } from "./markdown-parser.ts";
import { pageFile } from "./page-files.ts";
import { CODE_COLORS, PALETTE } from "./style.ts";

/** Far more than people write, and few enough that a page still opens at once. */
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_FORMULAS = 3000;
const MAX_FORMULA = 8192;
const MAX_DIAGRAMS = 24;
const MAX_DIAGRAM = 50_000;
const MAX_PICTURE_BYTES = 24 * 1024 * 1024;
const PICTURE = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;

let katexStyle: string | undefined;

/** KaTeX's stylesheet with its fonts inside: a page has no other files. */
function katexCss(): string {
  if (katexStyle) return katexStyle;
  const path = join(packageFolder("katex"), "dist", "katex.min.css");
  katexStyle = readFileSync(path, "utf8").replace(/url\((fonts\/[\w-]+\.(woff2?|ttf))\)/g, (_match, file, type) => {
    const font = readFileSync(join(dirname(path), file)).toString("base64");
    return `url(data:font/${type};base64,${font})`;
  });
  return katexStyle;
}

function safeUrl(value: string, folder?: string): string | undefined {
  if (!value || /[\u0000-\u001f\u007f]/.test(value)) return undefined;
  if (value.startsWith("#")) return value;
  const url = URL.parse(value, folder && pathToFileURL(join(resolve(folder), "_")).href);
  if (!url) return undefined;
  if (["http:", "https:", "mailto:"].includes(url.protocol)) return url.href;
  if (url.protocol !== "file:" || url.hostname || !folder) return undefined;
  const child = relative(resolve(folder), fileURLToPath(url));
  // One folder up is as far as a document may point.
  return isAbsolute(child) || child === ".." || child.startsWith("../../") ? undefined : url.href;
}

function headingText(tokens: readonly Token[]): string {
  return tokens
    .map((token) => {
      if ("tokens" in token && Array.isArray(token.tokens)) return headingText(token.tokens);
      return "text" in token ? String(token.text) : token.raw;
    })
    .join("");
}

export function imageReferences(source: string): string[] {
  const parser = new Marked({ gfm: true });
  parser.use({ extensions: mathExtensions(() => "") });
  const urls = new Set<string>();
  parser.walkTokens(parser.lexer(source), (token) => {
    if (token.type === "image") urls.add(token.href);
  });
  return [...urls];
}

export function remoteImageHosts(source: string): string[] {
  const urls = imageReferences(source).map((href) => URL.parse(href));
  return [...new Set(urls.flatMap((url) => (url?.protocol === "https:" ? [url.hostname] : [])))];
}

interface Heading {
  readonly id: string;
  readonly depth: number;
  readonly title: string;
}

/** One document while it is rendered: its outline, and how much of each budget is spent. */
class MarkdownPage {
  readonly outline: Heading[] = [];
  formulas = 0;
  diagrams = 0;
  readonly #slugger = new GithubSlugger();
  readonly #images: ReadonlyMap<string, string>;
  readonly #folder: string | undefined;
  #pictureBytes = 0;

  constructor(images: ReadonlyMap<string, string>, folder: string | undefined) {
    this.#images = images;
    this.#folder = folder;
    this.#slugger.slug("footnote-label");
  }

  readonly math = (tex: string, display: boolean): string => {
    let rendered = `<code class="math-source">${escapeHtml(tex)}</code>`;
    if (++this.formulas <= MAX_FORMULAS && tex.length <= MAX_FORMULA) {
      try {
        rendered = katex.renderToString(tex.trim(), {
          displayMode: display,
          output: "htmlAndMathml",
          throwOnError: true,
          trust: false,
          strict: "ignore",
          maxExpand: 1000,
          maxSize: 50,
        });
      } catch {
        // Its source says more than an error would.
      }
    }
    return display ? `<figure class="equation"><figcaption>Equation</figcaption>${rendered}</figure>\n` : rendered;
  };

  get renderer(): RendererObject {
    // Marked calls the methods below with its own parser as `this`.
    const folder = this.#folder;
    const anchor = (title: string, depth: number) => this.#heading(title, depth);
    return {
      html: ({ text }) => escapeHtml(text),
      heading({ tokens, depth }) {
        const id = anchor(decodeHTML(headingText(tokens)), depth);
        return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
      },
      code: ({ text, lang }) => this.#code(text, lang?.trim().split(/\s+/)[0]?.toLowerCase() ?? ""),
      link({ href, tokens }) {
        const text = this.parser.parseInline(tokens);
        const url = safeUrl(href, folder);
        if (!url) return text;
        const target = url.startsWith("#") ? "" : ' target="_blank"';
        return `<a href="${escapeHtml(url)}" rel="noreferrer noopener"${target}>${text}</a>`;
      },
      image: ({ href, text }) => this.#image(href, text),
      table(token) {
        return `<div class="table-wrap">${Renderer.prototype.table.call(this, token)}</div>`;
      },
    };
  }

  #heading(title: string, depth: number): string {
    const id = this.#slugger.slug(title) || this.#slugger.slug("section");
    this.outline.push({ id, depth, title });
    return id;
  }

  #code(text: string, language: string): string {
    if (language === "math") return this.math(text, true);
    if (language === "mermaid" && this.diagrams < MAX_DIAGRAMS && text.length <= MAX_DIAGRAM) {
      this.diagrams++;
      const source = escapeHtml(text);
      return `<figure class="diagram"><figcaption>Mermaid</figcaption><div data-mermaid><pre>${source}</pre></div><details><summary>Diagram source</summary><pre><code>${source}</code></pre></details></figure>\n`;
    }
    return `<section class="code-block"><div class="block-label">${escapeHtml(language || "Code")}</div><pre><code>${codeHtml(text, language)}</code></pre></section>\n`;
  }

  #image(href: string, text: string): string {
    const data = this.#images.get(href);
    const said = escapeHtml(text);
    if (data && PICTURE.test(data) && this.#pictureBytes + data.length <= MAX_PICTURE_BYTES) {
      this.#pictureBytes += data.length;
      return `<span class="image-frame"><img src="${data}" alt="${said}" loading="lazy"><span class="image-caption">${said}</span></span>`;
    }
    const url = safeUrl(href, this.#folder);
    const label = `Image: ${said || "untitled"}`;
    const shown = url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer noopener">${label}</a>` : label;
    // A remote picture is not loaded: the page makes no request the user did not ask for.
    return `<span class="image-placeholder" title="Not loaded">${shown}</span>`;
  }
}

function contents(outline: readonly Heading[]): string {
  if (outline.length < 2) return "";
  const links = outline.map(
    ({ id, depth, title }) => `<a class="level-${depth}" href="#${id}">${escapeHtml(title)}</a>`,
  );
  return `<nav class="toc" aria-label="Document outline"><strong>CONTENTS</strong>${links.join("")}</nav>`;
}

const inlineScript = (nonce: string, script: string): string =>
  `<script nonce="${nonce}" src="data:text/javascript;base64,${Buffer.from(script).toString("base64")}"></script>`;

interface MarkdownPageOptions {
  readonly title?: string;
  readonly images?: ReadonlyMap<string, string>;
  readonly folder?: string;
  /** Says above the text whose page this is, for a browser that shows it on its own. */
  readonly header?: boolean;
}

/** A page of its own: styles, fonts and pictures are inside, and no script but the bundled Mermaid runs. */
export function markdownPage(source: string, options: MarkdownPageOptions = {}): string {
  if (Buffer.byteLength(source) > MAX_BYTES) throw new Error("A page is made of at most 2 MB of Markdown.");
  const page = new MarkdownPage(options.images ?? new Map(), options.folder);
  const body = previewParser(mathExtensions(page.math), page.renderer).parse(source, { async: false });
  const nonce = randomBytes(24).toString("base64");
  const scripts = page.diagrams
    ? [readFileSync(mermaidBundle(), "utf8"), pageFile("diagrams.js")]
        .map((script) => inlineScript(nonce, script))
        .join("")
    : "";
  const licenses = [join(IDENTITY.root, "LICENSE")];
  if (page.formulas) licenses.push(join(IDENTITY.root, "vendor/katex/THIRD_PARTY_NOTICES"));
  if (page.diagrams) licenses.push(join(IDENTITY.root, "vendor/mermaid/THIRD_PARTY_NOTICES"));
  const notices = licenses.map((file) => readFileSync(file, "utf8")).join("\n");
  const policy = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    "font-src data:",
    "img-src data:",
    ...["connect-src", "base-uri", "form-action", "object-src", "frame-src"].map((name) => `${name} 'none'`),
  ].join("; ");
  const header = options.header
    ? `<header class="page-header"><span>${escapeHtml(IDENTITY.product)}</span><small>Private local preview · no external browser requests</small></header>`
    : "";
  return htmlDocument({
    title: options.title ?? `${IDENTITY.product} · preview`,
    head: `<meta http-equiv="Content-Security-Policy" content="${policy}">\n<meta name="referrer" content="no-referrer">\n`,
    style: [page.formulas ? katexCss() : "", PALETTE, CODE_COLORS, pageFile("markdown.css")].join("\n"),
    body: `${header}<div class="layout">${contents(page.outline)}<main class="paper">${body}</main></div>${scripts}<template id="licenses">${escapeHtml(notices)}</template>`,
  });
}
