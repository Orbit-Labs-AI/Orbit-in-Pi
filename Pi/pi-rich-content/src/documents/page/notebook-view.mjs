import { Article } from "./article.mjs";
import { markup } from "./markup.mjs";
import { node } from "./view.mjs";

const lines = (value) =>
  Array.isArray(value)
    ? value.filter((line) => typeof line === "string").join("")
    : typeof value === "string"
      ? value
      : "";
const plain = (value) => lines(value).replace(/\x1b\[[\d;]*m/g, "");
const omitted = (reason) => node("p", "failure", reason);

function result(output) {
  if (!output || typeof output !== "object") return omitted("Invalid output omitted.");
  const data = output.data ?? {};
  const imageType = ["image/png", "image/jpeg", "image/webp"].find((type) => data[type]);
  if (imageType) {
    const img = node("img");
    img.loading = "lazy";
    img.alt = "Saved output";
    img.onerror = () => img.replaceWith(omitted("Unreadable image omitted."));
    img.src = "data:" + imageType + ";base64," + lines(data[imageType]);
    return img;
  }
  const text = plain(output.text ?? data["text/plain"]);
  if (data["text/html"]) {
    try {
      const html = markup(lines(data["text/html"]));
      if (html.textContent.trim()) return html;
      return omitted("No static HTML output. " + text);
    } catch (error) {
      return omitted("HTML output omitted: " + error.message + " " + text);
    }
  }
  if (output.output_type === "error") {
    const traceback = Array.isArray(output.traceback) ? plain(output.traceback.join("\n")) : "";
    return node("pre", "failure", traceback || [lines(output.ename), lines(output.evalue)].join(": "));
  }
  return node("pre", "", text || "No static text or picture saved.");
}

export function openView(stage, options) {
  const rendered = new Map(
    [...stage.querySelectorAll(":scope > [data-cell]")].map((body) => [Number(body.dataset.cell), body]),
  );
  const sections = [];
  let outputs = 0;
  for (const [i, cell] of options.data.entries()) {
    const source = lines(cell?.source);
    const title = i + 1 + ". " + (source.trim().split("\n", 1)[0].slice(0, 100) || "Cell");
    if (cell?.cell_type === "markdown") {
      sections.push({ title, body: rendered.get(i) ?? omitted("Missing Markdown source.") });
      continue;
    }
    if (cell?.cell_type === "raw") {
      sections.push({ title, body: node("pre", "", source) });
      continue;
    }
    if (cell?.cell_type !== "code") {
      sections.push({ title, body: omitted("Unknown notebook cell omitted.") });
      continue;
    }
    const body = node("details");
    body.open = true;
    const execution = Number.isInteger(cell.execution_count) ? cell.execution_count : " ";
    body.append(node("summary", "", `In [${execution}]`), node("pre", "", source));
    if (cell.outputs && !Array.isArray(cell.outputs)) body.append(omitted("Malformed output list omitted."));
    for (const output of Array.isArray(cell.outputs) ? cell.outputs : []) {
      if (++outputs > 3000) {
        body.append(omitted("Further outputs omitted: more than 3,000 outputs."));
        break;
      }
      const block = node("div", "result");
      block.append(result(output));
      body.append(block);
    }
    sections.push({ title, body });
  }
  for (const [i, { body }] of sections.entries()) body.dataset.cell = i;
  const view = new Article(stage, options, sections);
  view.unit = "Cell";
  return view;
}
