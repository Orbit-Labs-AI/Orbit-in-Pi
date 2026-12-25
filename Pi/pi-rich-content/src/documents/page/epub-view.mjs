import { Article } from "./article.mjs";
import { markup, xml } from "./markup.mjs";
import { bytes, node } from "./view.mjs";
import { ZipReader } from "./zip-reader.mjs";

export async function openView(stage, options) {
  const zip = new ZipReader(await bytes(options.source));
  const container = xml(await zip.text("META-INF/container.xml"));
  const path = container.querySelector("rootfile")?.getAttribute("full-path");
  if (!path) throw new Error("EPUB package not found.");
  const book = xml(await zip.text(path));
  const files = new Map(
    [...book.querySelectorAll("manifest item")].map((item) => [item.id, item.getAttribute("href")]),
  );
  const chapters = book.querySelectorAll("spine itemref");
  if (chapters.length > 500) throw new RangeError("The book exceeds 500 chapters.");
  const sections = [];
  let count = 0;
  for (const chapter of chapters) {
    const href = files.get(chapter.getAttribute("idref"));
    let body;
    try {
      if (!href) throw new Error("Missing entry in the EPUB reading order.");
      const url = new URL(href, "file:///" + path);
      if (url.protocol !== "file:" || url.host) throw new Error("An EPUB chapter is not inside the book.");
      const text = await zip.text(decodeURIComponent(url.pathname.slice(1)));
      if (!text.trim()) throw new Error("Missing or empty chapter.");
      body = markup(text, "xhtml");
      count += body.getElementsByTagName("*").length;
      if (count > 100_000) {
        sections.push({
          title: "Preview limit",
          body: node("p", "failure", "Remaining chapters omitted: the book exceeds 100,000 elements."),
        });
        break;
      }
    } catch (error) {
      body = node("p", "failure", "Chapter omitted: " + error.message);
    }
    const title = body.querySelector("h1,h2,h3")?.textContent.trim().slice(0, 120) || href || "Missing chapter";
    sections.push({ title, body });
  }
  const view = new Article(stage, options, sections);
  view.unit = "Chapter";
  return view;
}
