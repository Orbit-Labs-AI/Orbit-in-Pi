import { Article } from "./article.mjs";
import { node, sourceText } from "./view.mjs";

function script(src) {
  return new Promise((resolve, reject) => {
    const tag = node("script");
    tag.src = src;
    tag.onload = resolve;
    tag.onerror = () => reject(new Error("Cannot load the bundled diagram reader."));
    document.head.append(tag);
  });
}

export async function openView(stage, options) {
  const raw = await sourceText(options.source);
  const title = /^---\s*\r?\n\s*title:[ \t]*([^\n]+)\r?\n---[ \t]*\r?\n/.exec(raw);
  const source = title ? raw.slice(title[0].length) : raw;
  if (
    source.length > 50_000 ||
    /%%\{|^---\s*$|(?:^|;)\s*click\s|\b(?:href\s|javascript:|https?:|url\s*\()/im.test(source)
  )
    throw new Error("Use an offline Mermaid diagram without directives or links, up to 50,000 characters.");
  const body = node("div", "drawing-sheet", source);
  body.dataset.mermaid = "";
  const view = new Article(stage, options, [{ title: options.name, body }]);
  await script("/.pi/mermaid.js");
  const ready = new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      observer.disconnect();
      resolve();
    });
    observer.observe(body, { attributes: true, attributeFilter: ["data-rendered"] });
  });
  await script("/.pi/page/diagrams.js");
  await ready;
  if (body.dataset.rendered === "error") throw new Error("The Mermaid diagram could not be rendered safely.");
  if (title) body.prepend(node("h2", "", title[1].trim()));
  return view;
}
