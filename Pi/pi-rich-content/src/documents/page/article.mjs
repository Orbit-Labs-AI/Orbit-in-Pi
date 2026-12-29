import { layTables } from "./prose-tables.mjs";
import { goToPlace, node, partOnTop, placeIn, style, View } from "./view.mjs";

await style("article.css");

export class Article extends View {
  unit = "Section";
  #sections;
  #at = 1;

  constructor(stage, options, sections) {
    super(stage, options);
    if (!sections.length) throw new Error("The document has no readable sections.");
    this.root.classList.add("article");
    this.#sections = sections;
    const paper = node("article");
    for (const { title, body } of sections) {
      body.classList.add("part");
      body.ariaLabel = title;
      paper.append(body);
    }
    layTables(paper);
    this.root.append(paper);
    const visible = new Set();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.add(entry.target);
          else visible.delete(entry.target);
        }
        const i = sections.findIndex(({ body }) => visible.has(body));
        if (i !== -1 && this.#at !== i + 1) {
          this.#at = i + 1;
          this.changed();
        }
      },
      { root: this.root },
    );
    for (const { body } of sections) observer.observe(body);
  }

  resize() {
    const paper = this.root.firstChild;
    if (paper.querySelector(".picture,.drawing-sheet")) {
      paper.style.width = this.root.clientWidth + "px";
      paper.style.zoom = this.scale;
    } else super.resize();
  }

  parts() {
    return this.#sections.map(({ title }, i) => ({ title, go: () => this.goTo(i + 1) }));
  }

  get place() {
    return { at: this.#at, of: this.#sections.length };
  }

  goTo(i) {
    this.#sections[i - 1]?.body.scrollIntoView({ block: "start" });
  }

  get spot() {
    const bodies = this.#sections.map(({ body }) => body);
    const section = partOnTop(this.root, bodies);
    return { layer: this.layer, section, ...placeIn(this.root, bodies[section]), scale: this.scale };
  }

  async goBack(spot) {
    await super.goBack(spot);
    await goToPlace(this.root, () => this.#sections[spot.section]?.body, spot);
  }

  *#words() {
    const walk = document.createTreeWalker(this.root, NodeFilter.SHOW_TEXT);
    for (let text = walk.nextNode(); text; text = walk.nextNode()) {
      if (!text.parentElement.closest("style,script,.katex-mathml")) yield text;
    }
  }

  search(query) {
    const hits = [];
    for (const text of this.#words()) {
      if (hits.length >= 10_000) break;
      const value = text.data.toLowerCase();
      for (let i = value.indexOf(query); i !== -1 && hits.length < 10_000; i = value.indexOf(query, i + query.length)) {
        if (i + query.length > text.length) break;
        const range = new Range();
        range.setStart(text, i);
        range.setEnd(text, i + query.length);
        hits.push(range);
      }
    }
    return hits;
  }

  reveal(hit) {
    CSS.highlights.delete("found");
    if (!hit) return;
    const parent = hit.startContainer.parentElement;
    const detail = parent.closest("details");
    if (detail) detail.open = true;
    CSS.highlights.set("found", new Highlight(hit));
    parent.scrollIntoView({ block: "center", inline: "nearest" });
    const box = hit.getBoundingClientRect();
    if (box.bottom > innerHeight || box.top < 0) this.root.scrollBy(0, box.y - innerHeight / 2);
  }

  text() {
    // innerText skips sections Chrome has not painted yet.
    let result = "",
      previous;
    for (const text of this.#words()) {
      const block = text.parentElement.closest("h1,h2,h3,h4,h5,h6,p,div,li,pre,td,th,summary,text");
      if (result && block !== previous) result += "\n";
      result += text.data;
      previous = block;
      if (result.length >= 2000) break;
    }
    return result.slice(0, 2000);
  }
}

export async function imageSection(title, src) {
  const image = node("img");
  image.alt = title;
  image.src = src;
  await image.decode();
  const body = node("figure", "picture");
  body.append(image);
  return { title, body };
}
