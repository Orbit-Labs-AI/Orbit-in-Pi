import { node } from "./view.mjs";

export function xml(source) {
  if (/<!ENTITY|<!DOCTYPE[^>]*\[/i.test(source)) throw new Error("XML entities and stylesheets are disabled.");
  if (/<[^>]{256000}/.test(source)) throw new Error("XML tag exceeds 256,000 characters.");
  const doc = new DOMParser().parseFromString(
    source.replace(/<\?xml-stylesheet\b[\s\S]*?\?>/gi, ""),
    "application/xml",
  );
  if (doc.querySelector("parsererror")) throw new Error("Malformed XML.");
  return doc;
}

const KEEP = new Set(
  "p div span pre blockquote br hr h1 h2 h3 h4 h5 h6 em strong b i s u small sup sub code kbd ul ol li dl dt dd table caption thead tbody tfoot tr th td figure figcaption".split(
    " ",
  ),
);
const SKIP = new Set("script style iframe object embed template head svg math audio video noscript title".split(" "));

/** Nothing from the file is adopted: we copy text and reconstruct a short list of elements without attributes. */
export function markup(source, kind = "html") {
  if (source.length > 2 * 1024 ** 2) throw new Error("A section exceeds 2 MB.");
  const fonts = new Map();
  let root;
  if (kind === "xhtml" && /<(?:[\w.-]+:)?html(?:\s|>)/i.test(source)) root = xml(source);
  else {
    const template = node("template");
    template.innerHTML = source;
    root = template.content;
    if (kind === "rtf")
      for (const style of root.querySelectorAll("style")) {
        for (const [, name, size] of style.textContent.matchAll(
          /\b(?:p|span)\.(\w+)\s*\{[^{}]*?font:[^{}]*?(\d+(?:\.\d+)?)px/g,
        )) {
          fonts.set(name, Math.min(100, Math.max(9, Number(size))) + "px");
        }
      }
  }
  const result = node("div");
  let count = 0;
  function copy(target, tree, depth) {
    if (depth > 96) throw new Error("Markup exceeds 96 levels.");
    for (const child of tree.childNodes) {
      if (++count > 50_000) throw new Error("Too many elements in a section.");
      if (child.nodeType === 3 || child.nodeType === 4) target.append(child.data);
      else if (child.nodeType === 1 && !SKIP.has(child.localName)) {
        const name = child.localName;
        if (name === "img") {
          const alt = child.getAttribute("alt");
          target.append(node("i", "", alt ? "Image: " + alt : "[Image not loaded]"));
        } else {
          const element = KEEP.has(name) ? target.appendChild(node(name)) : target;
          const size = fonts.get(child.getAttribute("class"));
          if (size && element !== target) element.style.fontSize = size;
          copy(element, child, depth + 1);
        }
      }
    }
  }
  copy(result, root, 0);
  return result;
}
