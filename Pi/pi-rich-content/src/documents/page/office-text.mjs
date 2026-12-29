/** Of these the engine can draw the pages, but not tell the words. */
const WORDLESS = ["odt", "odp", "ppt"];
/** Office exposes the zoom but not the text size. Estimate body type in points, not a slide's larger title. */
const BODY_POINTS = { Page: 11, Slide: 18 };

/** A document can still be drawn and searched even where the engine cannot export it. */
export async function textOf(book) {
  try {
    return await book.markdown();
  } catch (error) {
    return "Only a picture is available for this document; its text could not be extracted: " + error.message;
  }
}

export function wordsOf(format, book, view) {
  if (WORDLESS.includes(format)) return;
  return {
    size: () => ((BODY_POINTS[view.unit] * 96) / 72) * view.scale,
    async open(layer, options) {
      const [{ marked }, { openView }, markdown] = await Promise.all([
        import("../marked/lib/marked.esm.js"),
        import("./prose-view.mjs"),
        book.markdown(),
      ]);
      return openView(layer, { ...options, data: marked.parse(markdown) });
    },
  };
}
