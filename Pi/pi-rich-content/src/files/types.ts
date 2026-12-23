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

/** How the viewer shows a file. One without a reader gets a card that says what it is. */
export type Reader =
  | "picture"
  | "web"
  | "drawing"
  | "markdown"
  | "pdf"
  | "word"
  | "slides"
  | "sheet"
  | "media"
  | "folder"
  | "converted"
  | "text";

interface FileType {
  readonly kind: FileKind;
  readonly reader?: Reader;
  readonly source?: true;
}

const TABLE: readonly (FileType & { readonly extensions: string })[] = [
  { extensions: "png jpg jpeg gif webp", kind: "image", reader: "picture" },
  { extensions: "avif bmp ico", kind: "file", reader: "media" },
  { extensions: "html htm", kind: "file", reader: "web" },
  { extensions: "svg", kind: "file", reader: "drawing" },
  { extensions: "md markdown", kind: "file", reader: "markdown" },
  { extensions: "pdf", kind: "pdf", reader: "pdf" },
  { extensions: "docx docm doc odt", kind: "word", reader: "word" },
  // macOS converts it; elsewhere there is only the source, which says nothing to a reader.
  { extensions: "rtf", kind: "word", ...(process.platform === "darwin" ? { reader: "converted" } : {}) },
  { extensions: "pages", kind: "word" },
  { extensions: "pptx pptm ppt odp", kind: "slides", reader: "slides" },
  { extensions: "key", kind: "slides" },
  { extensions: "xlsx xlsm xls ods csv tsv", kind: "sheet", reader: "sheet" },
  { extensions: "numbers", kind: "sheet" },
  { extensions: "mp3 m4a aac wav flac ogg opus", kind: "audio", reader: "media" },
  { extensions: "mp4 m4v mov webm", kind: "video", reader: "media" },
  { extensions: "mkv avi", kind: "video" },
  { extensions: "zip tar tgz gz bz2 xz 7z rar", kind: "archive" },
  { extensions: "aiff tif tiff heic heif icns psd epub", kind: "file" },
  { extensions: "txt json", kind: "file", reader: "text" },
  {
    extensions:
      "log tex bib rst adoc org mdx srt vtt xml xsd xsl yaml yml toml ini cfg conf properties env json5 jsonc jsonl ndjson " +
      "plist lock diff patch css scss sass less ts tsx mts cts js jsx mjs cjs vue svelte astro py pyi ipynb rb php pl pm lua " +
      "r jl go rs c h cc cpp cxx hh hpp hxx m mm java kt kts scala groovy gradle clj ex exs erl hs ml fs cs vb swift dart zig " +
      "nim sql graphql gql proto cmake mk tf hcl nix sh bash zsh fish ps1 bat cmd",
    kind: "file",
    reader: "text",
    source: true,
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
const PLAIN_TEXT: FileType = { kind: "file", reader: "text", source: true };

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
  if (head.subarray(0, 5).toString("latin1") === "%PDF-") return { kind: "pdf", reader: "pdf" };
  // A head cut inside a character is still text; a zero byte never is.
  const text = !head.includes(0) && !new TextDecoder().decode(head, { stream: true }).includes("\uFFFD");
  return text ? PLAIN_TEXT : { kind: "file" };
}

/** What a file or folder is: by its name, or else by how it begins. Undefined when nothing is there. */
export function fileType(path: string): FileType | undefined {
  try {
    const info = statSync(path);
    if (info.isDirectory()) return { kind: "folder", reader: "folder" };
    return info.isFile() ? (namedType(path) ?? sniffed(readHead(path))) : undefined;
  } catch {
    return undefined;
  }
}
