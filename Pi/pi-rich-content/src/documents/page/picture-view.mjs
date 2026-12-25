import { Article, imageSection } from "./article.mjs";

export async function openView(stage, options) {
  const image = await imageSection(options.name, "data:image/png;base64," + options.data);
  return new Article(stage, options, [image]);
}
