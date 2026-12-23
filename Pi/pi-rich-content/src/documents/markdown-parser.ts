import { Marked, type RendererObject, type TokenizerAndRendererExtension } from "marked";
import markedCjkFriendly from "marked-cjk-friendly";
import markedFootnote from "marked-footnote";

/** The preview's Markdown parser: Pi's CJK-friendly emphasis, the preview's math and renderer, and footnotes. */
export function previewParser(extensions: TokenizerAndRendererExtension[], renderer: RendererObject): Marked {
  const parser = new Marked({ gfm: true, breaks: false, async: false });
  parser.use({ tokenizer: { emStrong: markedCjkFriendly().tokenizer?.emStrong }, extensions, renderer });
  // Extensions registered later tokenize first: marked-footnote must see the first block even when it is display math.
  // marked-footnote writes its back-reference label into aria-label unescaped, so a footnote label such as
  // [^x"><meta http-equiv=refresh …>] became markup in the preview: the label is never put into it.
  parser.use(markedFootnote({ headingClass: "", refMarkers: true, backRefLabel: "Back to reference" }));
  return parser;
}
