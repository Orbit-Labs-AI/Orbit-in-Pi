import { closeSync, openSync, readSync, statSync } from "node:fs";
import { basename, extname } from "node:path";

export type FileKind =
  | "image"
  | "pdf"
  | "word"
  | "sheet"
  | "slides"
  | "archive"
  | "audio"
  | "video"
  | "folder"
  | "file";

/** A view lives in page/<view>-view.mjs. Only formats Chrome cannot open directly need preparation. */
interface Basics {
  readonly kind: FileKind;
  readonly source?: true;
  readonly system?: "document" | "source";
}

export type DocumentType = Basics & {
  readonly reader: "pdf" | "word" | "slides" | "sheet" | "text" | "folder" | "document" | "markdown";
  readonly view:
    | "lines"
    | "office"
    | "prose"
    | "pdf"
    | "table"
    | "tree"
    | "diff"
    | "archive"
    | "apple"
    | "picture"
    | "notebook"
    | "mail"
    | "font"
    | "epub"
    | "diagram"
    | "mermaid";
  readonly syntax?:
    | "json"
    | "xml"
    | "config"
    | "csv"
    | "tsv"
    | "canvas"
    | "dot"
    | "drawio"
    | "excalidraw"
    | "zip"
    | "tar"
    | "tgz"
    | "gz";
  readonly prepare?: "yaml" | "toml" | "sqlite" | "parquet" | "picture" | "code" | "folder" | "rtf";
  /** Whole-file reads only. Logs and PDFs ask for byte ranges. */
  readonly maxMB?: number;
};

type FileType =
  | DocumentType
  | (Basics & {
      readonly reader?: "picture" | "media" | "web" | "drawing";
    });

export const PLAIN_TEXT = { kind: "file", reader: "text", view: "lines", source: true, system: "source" } as const;
const mac = process.platform === "darwin";
const TABLE: readonly (FileType & { readonly extensions: string })[] = [
  { extensions: "png jpg jpeg gif webp", kind: "image", reader: "picture", system: "document" },
  { extensions: "avif bmp ico", kind: "file", reader: "media", system: "document" },
  { extensions: "html htm", kind: "file", reader: "web", system: "document", source: true },
  { extensions: "svg", kind: "file", reader: "drawing", system: "document", source: true },
  {
    extensions: "md markdown",
    kind: "file",
    reader: "markdown",
    view: "prose",
    maxMB: 2,
    system: "document",
    source: true,
  },
  { extensions: "pdf", kind: "pdf", reader: "pdf", view: "pdf", system: "document" },
  { extensions: "docx docm doc odt", kind: "word", reader: "word", view: "office", system: "document" },
  mac
    ? {
        extensions: "rtf",
        kind: "word",
        reader: "document",
        view: "prose",
        prepare: "rtf",
        maxMB: 16,
        system: "document",
        source: true,
      }
    : { extensions: "rtf", kind: "word", system: "document" },
  { extensions: "pptx pptm ppt odp", kind: "slides", reader: "slides", view: "office", system: "document" },
  { extensions: "xlsx xlsm xls ods", kind: "sheet", reader: "sheet", view: "office", system: "document" },
  ...(["csv", "tsv"] as const).map(
    (syntax) =>
      ({
        extensions: syntax,
        kind: "sheet",
        reader: "sheet",
        view: "table",
        syntax,
        source: true,
        maxMB: 64,
        system: "document",
      }) as const,
  ),
  { extensions: "pages", kind: "word", reader: "document", view: "apple", maxMB: 64, system: "document" },
  { extensions: "key", kind: "slides", reader: "document", view: "apple", maxMB: 64, system: "document" },
  { extensions: "numbers", kind: "sheet", reader: "document", view: "apple", maxMB: 64, system: "document" },
  { extensions: "mp3 m4a aac wav flac ogg opus", kind: "audio", reader: "media", system: "document" },
  { extensions: "mp4 m4v mov webm", kind: "video", reader: "media", system: "document" },
  { extensions: "mkv avi", kind: "video", system: "document" },
  ...(["zip", "tar", "tgz", "gz"] as const).map(
    (syntax) =>
      ({
        extensions: syntax,
        kind: "archive",
        reader: "document",
        view: "archive",
        syntax,
        system: "document",
      }) as const,
  ),
  { extensions: "bz2 xz 7z rar", kind: "archive", system: "document" },
  { extensions: "aiff icns", kind: "file", system: "document" },
  mac
    ? {
        extensions: "tif tiff heic heif psd",
        kind: "file",
        reader: "document",
        view: "picture",
        prepare: "picture",
        maxMB: 64,
        system: "document",
      }
    : { extensions: "tif tiff heic heif psd", kind: "file", system: "document" },
  {
    extensions: "ipynb",
    kind: "file",
    reader: "document",
    view: "notebook",
    maxMB: 16,
    source: true,
    system: "source",
  },
  {
    extensions: "json geojson",
    kind: "file",
    reader: "document",
    view: "tree",
    syntax: "json",
    maxMB: 4,
    source: true,
    system: "document",
  },
  {
    extensions: "xml xsd xsl",
    kind: "file",
    reader: "document",
    view: "tree",
    syntax: "xml",
    maxMB: 4,
    source: true,
    system: "source",
  },
  {
    extensions: "yaml yml",
    kind: "file",
    reader: "document",
    view: "tree",
    syntax: "config",
    prepare: "yaml",
    maxMB: 2,
    source: true,
    system: "source",
  },
  {
    extensions: "toml",
    kind: "file",
    reader: "document",
    view: "tree",
    syntax: "config",
    prepare: "toml",
    maxMB: 2,
    source: true,
    system: "source",
  },
  {
    extensions: "diff patch",
    kind: "file",
    reader: "document",
    view: "diff",
    maxMB: 8,
    source: true,
    system: "source",
  },
  {
    extensions: "db sqlite sqlite3",
    kind: "file",
    reader: "document",
    view: "table",
    prepare: "sqlite",
    system: "document",
  },
  { extensions: "parquet", kind: "file", reader: "document", view: "table", prepare: "parquet", system: "document" },
  { extensions: "epub", kind: "file", reader: "document", view: "epub", maxMB: 64, system: "document" },
  { extensions: "eml", kind: "file", reader: "document", view: "mail", maxMB: 16, source: true, system: "document" },
  { extensions: "ttf otf woff woff2", kind: "file", reader: "document", view: "font", maxMB: 32, system: "document" },
  ...(["excalidraw", "drawio", "canvas", "dot"] as const).map(
    (syntax) =>
      ({
        extensions: syntax,
        kind: "file",
        reader: "document",
        view: "diagram",
        syntax,
        maxMB: 4,
        source: true,
        system: "source",
      }) as const,
  ),
  {
    extensions: "mmd mermaid",
    kind: "file",
    reader: "document",
    view: "mermaid",
    maxMB: 1,
    source: true,
    system: "source",
  },
  { extensions: "txt", ...PLAIN_TEXT, system: "document" },
  { extensions: "log jsonl ndjson", ...PLAIN_TEXT },
  {
    extensions:
      "tex bib rst adoc org mdx srt vtt ini cfg conf properties env json5 jsonc " +
      "plist lock css scss sass less ts tsx mts cts js jsx mjs cjs vue svelte astro py pyi rb php pl pm lua " +
      "r jl go rs c h cc cpp cxx hh hpp hxx m mm java kt kts scala groovy gradle clj ex exs erl hs ml fs cs vb swift dart zig " +
      "nim sql graphql gql proto cmake mk tf hcl nix sh bash zsh fish ps1 bat cmd",
    ...PLAIN_TEXT,
    prepare: "code" as const,
  },
];

const TYPES: ReadonlyMap<string, FileType> = new Map(
  TABLE.flatMap(({ extensions, ...type }) => extensions.split(" ").map((name) => [`.${name}`, type] as const)),
);

/** Text files without a type, beside settings such as `.gitignore`; `LICENSE-MIT` is one too. */
const TEXT_NAMES = new Set(
  (
    "license licence copying notice readme changelog authors contributing codeowners todo version makefile gnumakefile " +
    "dockerfile containerfile gemfile rakefile podfile brewfile procfile justfile vagrantfile jenkinsfile"
  ).split(" "),
);

/** The type a file's name tells; undefined for a name that says nothing. */
export function namedType(path: string): FileType | undefined {
  const name = basename(path).toLowerCase();
  const extension = extname(name);
  if (extension) return TYPES.get(extension);
  return name.startsWith(".") || TEXT_NAMES.has(name.split("-")[0] ?? "") ? PLAIN_TEXT : undefined;
}

const HEAD_BYTES = 4096;

export function readHead(path: string, size = HEAD_BYTES): Buffer | undefined {
  let handle: number | undefined;
  try {
    handle = openSync(path, "r");
    const head = Buffer.alloc(size);
    return head.subarray(0, readSync(handle, head, 0, size, 0));
  } catch {
    return undefined;
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
}

function sniffed(head: Buffer | undefined): FileType {
  if (!head) return { kind: "file" };
  if (head.subarray(0, 5).toString("latin1") === "%PDF-") return { kind: "pdf", reader: "pdf", view: "pdf" };
  // A head cut inside a character is still text; a zero byte never is.
  const text = !head.includes(0) && !new TextDecoder().decode(head, { stream: true }).includes("\uFFFD");
  return text ? PLAIN_TEXT : { kind: "file" };
}

/** What a file or folder is: by its name, or else by how it begins. Undefined when nothing is there. */
export function fileType(path: string): FileType | undefined {
  try {
    const info = statSync(path);
    if (info.isDirectory()) return { kind: "folder", reader: "folder", view: "table", prepare: "folder" };
    return info.isFile() ? (namedType(path) ?? sniffed(readHead(path))) : undefined;
  } catch {
    return undefined;
  }
}
