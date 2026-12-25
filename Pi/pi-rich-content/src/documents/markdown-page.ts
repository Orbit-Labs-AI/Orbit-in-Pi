import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decodeHTML } from "entities";
import GithubSlugger from "github-slugger";
import katex from "katex";
import { Renderer, type RendererObject, type Token } from "marked";
import { mermaidBundle, packageFolder } from "../files/packages.ts";
import { IDENTITY } from "../identity.ts";
import { latexCommands } from "../pictures/latex-commands.mjs";
import { codeHtml } from "./code.ts";
import { escapeHtml, htmlDocument } from "./html.ts";
import { mathExtensions } from "./markdown-math.ts";
import { markdownReader, previewParser } from "./markdown-parser.ts";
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
  katexStyle = readFileSync(path, "utf8").replace(/src:url\((fonts\/[\w-]+\.woff2)\)[^}]+/g, (_match, file) => {
    const font = readFileSync(join(dirname(path), file)).toString("base64");
    return `src:url(data:font/woff2;base64,${font}) format("woff2")`;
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
  const urls = new Set<string>();
  markdownReader.walkTokens(markdownReader.lexer(source), (token) => {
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

  render(source: string): string {
    if (Buffer.byteLength(source) > MAX_BYTES) throw new Error("A page is made of at most 2 MB of Markdown.");
    const parser = previewParser(mathExtensions(this.math), this.renderer);
    return parser.parse(source, { async: false });
  }

  get style() {
    return [this.formulas ? katexCss() : "", PALETTE, CODE_COLORS, pageFile("markdown.css")].join("\n");
  }

  readonly math = (tex: string, display: boolean): string => {
    let rendered = `<code class="math-source">${escapeHtml(tex)}</code>`;
    if (++this.formulas <= MAX_FORMULAS && tex.length <= MAX_FORMULA) {
      try {
        rendered = katex.renderToString(tex.trim(), {
          displayMode: display,
          output: "htmlAndMathml",
          throwOnError: true,
          macros: latexCommands(),
          // Some of these commands mark lines with a class. Links, pictures and other classes stay forbidden.
          trust: (asked) => asked.command === "\\htmlClass" && /^(?:flush-(?:left|right)|cancel-to)$/.test(asked.class),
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

async function markdownOptions(file: string, source: string) {
  const { loadImages } = await import("../pictures/assets.ts");
  const folder = dirname(file);
  if (Buffer.byteLength(source) > MAX_BYTES) throw new Error("A page is made of at most 2 MB of Markdown.");
  return { title: basename(file), folder, images: await loadImages(imageReferences(source), { cwd: folder }) };
}

export async function browserMarkdown(file: string, source: string) {
  return markdownPage(source, await markdownOptions(file, source));
}

/** Only Markdown generated here enters the reader as HTML. Saved notebook outputs stay inert JSON. */
export async function manuscript(file: string, notebook: boolean) {
  const source = await readFile(file, "utf8");
  if (!notebook) {
    const { images, folder } = await markdownOptions(file, source);
    const page = new MarkdownPage(images, folder);
    return { body: page.render(source), style: page.style, diagrams: page.diagrams, data: undefined };
  }
  const doc: unknown = JSON.parse(source);
  if (
    !doc ||
    typeof doc !== "object" ||
    !("cells" in doc) ||
    !Array.isArray(doc.cells) ||
    !doc.cells.length ||
    doc.cells.length > 2000
  )
    throw new Error("Expected a Jupyter notebook with 1 to 2,000 cells.");
  const page = new MarkdownPage(new Map(), undefined);
  let remaining = MAX_BYTES;
  const body = doc.cells
    .map((cell: unknown, index: number) => {
      if (
        !cell ||
        typeof cell !== "object" ||
        !("cell_type" in cell) ||
        cell.cell_type !== "markdown" ||
        !("source" in cell)
      )
        return "";
      const text =
        typeof cell.source === "string"
          ? cell.source
          : Array.isArray(cell.source)
            ? cell.source.filter((s) => typeof s === "string").join("")
            : "";
      let html;
      try {
        if ((remaining -= Buffer.byteLength(text)) < 0) throw new Error("Notebook Markdown exceeds 2 MB.");
        html = page.render(text);
      } catch (error) {
        html =
          '<p class="failure">Markdown shown as text: ' +
          escapeHtml(String(error)) +
          "</p><pre>" +
          escapeHtml(text) +
          "</pre>";
      }
      return `<div data-cell="${index}">${html}</div>`;
    })
    .join("");
  return { body, style: page.style, diagrams: page.diagrams, data: doc.cells };
}

/** Standalone exports carry every asset. */
export function markdownPage(source: string, options: MarkdownPageOptions = {}): string {
  const page = new MarkdownPage(options.images ?? new Map(), options.folder);
  const body = page.render(source);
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
    style: page.style,
    body: `${header}<div class="layout">${contents(page.outline)}<main class="paper">${body}</main></div>${scripts}<template id="licenses">${escapeHtml(notices)}</template>`,
  });
}
