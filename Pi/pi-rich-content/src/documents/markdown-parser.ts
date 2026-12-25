import { Marked, type RendererObject, type TokenizerAndRendererExtension } from "marked";
import markedCjkFriendly from "marked-cjk-friendly";
import markedFootnote from "marked-footnote";
import { mathExtensions } from "./markdown-math.ts";

/** Pi's emphasis, which also ends beside Chinese and Japanese punctuation. */
const tokenizer = { emStrong: markedCjkFriendly().tokenizer?.emStrong };

/** Reads Markdown and its formulas and renders nothing: for whoever looks for something in an answer. */
export const markdownReader = new Marked({ gfm: true });
markdownReader.use({ tokenizer, extensions: mathExtensions(() => "") });

/** The preview's Markdown parser, with its own math and renderer, and footnotes. */
export function previewParser(extensions: TokenizerAndRendererExtension[], renderer: RendererObject): Marked {
  const parser = new Marked({ gfm: true, breaks: false, async: false });
  parser.use({ tokenizer, extensions, renderer });
  // Extensions registered later tokenize first: marked-footnote must see the first block even when it is display math.
  // marked-footnote writes its back-reference label into aria-label unescaped, so a footnote label such as
  // [^x"><meta http-equiv=refresh …>] became markup in the preview: the label is never put into it.
  parser.use(markedFootnote({ headingClass: "", refMarkers: true, backRefLabel: "Back to reference" }));
  return parser;
}
