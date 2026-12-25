import { bytes } from "./view.mjs";
import { ZipReader } from "./zip-reader.mjs";

export async function openView(stage, options) {
  const zip = new ZipReader(await bytes(options.source));
  for (const name of [
    "QuickLook/Preview.pdf",
    "Preview.pdf",
    "Preview.jpg",
    "Preview.png",
    "QuickLook/Thumbnail.jpg",
    "Preview-micro.jpg",
  ]) {
    const data = await zip.read(name);
    if (!data) continue;
    if (name.endsWith(".pdf")) return (await import("./pdf-view.mjs")).openView(stage, { ...options, data });
    const { Article, imageSection } = await import("./article.mjs");
    const url = URL.createObjectURL(new Blob([data], { type: name.endsWith("png") ? "image/png" : "image/jpeg" }));
    try {
      const view = new Article(stage, options, [await imageSection(name, url)]);
      view.note = { text: "Embedded preview", title: name };
      return view;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  throw new Error("No embedded iWork preview. Save the file with a preview in its original app.");
}
