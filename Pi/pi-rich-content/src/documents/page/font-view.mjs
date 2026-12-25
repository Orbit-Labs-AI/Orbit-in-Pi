import { Article } from "./article.mjs";
import { bytes, node } from "./view.mjs";

export async function openView(stage, options) {
  const face = await new FontFace("Preview", await bytes(options.source)).load();
  document.fonts.add(face);
  const sample = "山川异域，风月同天。 The quick brown fox jumps over the lazy dog. 0123456789";
  const body = node("div", "sample");
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const glyphs = (family) => {
    ctx.clearRect(0, 0, 280, 60);
    ctx.font = "32px " + family;
    ctx.fillText("山川异域", 0, 40);
    return ctx.getImageData(0, 0, 280, 60).data;
  };
  const chosen = glyphs("Preview, sans-serif"),
    fallback = glyphs("sans-serif");
  const missing = chosen.every((v, i) => v === fallback[i]);
  const field = node("input");
  field.ariaLabel = "Sample text";
  field.placeholder = "Type a sample";
  const paragraphs = Array.from({ length: 3 }, () => node("p", "", sample));
  field.oninput = () => {
    for (const p of paragraphs) p.textContent = field.value || sample;
  };
  body.append(field);
  if (missing) body.append(node("small", "address", "Chinese characters use a system fallback font."));
  body.append(...paragraphs);
  return new Article(stage, options, [{ title: options.name, body }]);
}
