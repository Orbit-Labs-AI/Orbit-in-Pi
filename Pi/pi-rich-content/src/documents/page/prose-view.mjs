import { Article } from "./article.mjs";
import { node } from "./view.mjs";

export async function openView(stage, options) {
  const root = options.data ? (await import("./markup.mjs")).markup(options.data, "rtf") : stage;
  const sections = [];
  while (root.firstChild) {
    const child = root.removeChild(root.firstChild);
    if (child.nodeType === 3 && !child.data.trim()) continue;
    const heading = child.matches?.("h1,h2,h3,h4,h5,h6");
    if (heading || !sections.length)
      sections.push({ title: heading ? child.textContent.trim().slice(0, 120) : options.name, body: node("section") });
    sections.at(-1).body.append(child);
  }
  return new Article(stage, options, sections);
}
