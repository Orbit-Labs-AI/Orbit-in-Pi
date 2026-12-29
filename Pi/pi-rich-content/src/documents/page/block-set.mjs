/**
 * What somebody chooses in a page, a document, a picture or an answer, and the way through it with a pointer and with keys.
 * It knows neither a screen nor a document: a view says what its blocks are, see block-set.d.mts.
 */
export class BlockSet {
  #view;
  /** In the order they were chosen. An entry stays the same object for as long as it is chosen. */
  #chosen = [];
  #cursor;
  /** Where the keys go on from once the pointer is over nothing. */
  #last;
  /** The blocks one came out of, to go back inside the same way. */
  #trail = [];
  /** A drag, or steps with Shift: from where to where, what was chosen before, and whether it adds or takes back. */
  #reach;

  constructor(view) {
    this.#view = view;
  }

  get view() {
    return this.#view;
  }

  /** What a click or Space is about. */
  get cursor() {
    return this.#cursor;
  }

  get chosen() {
    return this.#chosen;
  }

  get dragging() {
    return this.#reach?.held === true;
  }

  /** Another view of the document is in front. What was chosen in the last one stays chosen. */
  look(view) {
    if (view === this.#view) return;
    this.cancel();
    this.#view = view;
    this.#chosen = this.#chosen.map((entry) => (view.knows?.(entry.block) ? { block: entry.block, view } : entry));
    this.#cursor = this.#last = this.#reach = undefined;
    this.#trail = [];
  }

  has(block) {
    return this.#around(block) !== undefined;
  }

  hover(point) {
    if (this.dragging) return this.drag(point);
    const block = this.#meant(point);
    const moved = this.#keyOf(block) !== this.#keyOf(this.#cursor);
    if (moved) this.goTo(block);
    return moved;
  }

  /** Puts the cursor on a block, or on none. */
  goTo(block) {
    this.#reach = undefined;
    this.#trail = [];
    this.#cursor = block;
    this.#last = block ?? this.#last;
  }

  /** A press shows at once what letting go will leave: a click is a drag that goes nowhere. */
  press(point) {
    this.cancel();
    this.hover(point);
    const block = this.#cursor;
    if (!block) return false;
    const from = this.#view.spot(point) ?? block;
    this.#reach = { block, from, to: from, base: this.#chosen, adds: !this.has(block), held: true };
    this.#take([block]);
    return true;
  }

  drag(point) {
    if (!this.dragging) return false;
    const { block, from, to: last } = this.#reach;
    const to = this.#view.spot(point, from);
    if (!to || this.#keyOf(to) === this.#keyOf(last)) return false;
    this.#reach.to = to;
    const back = this.#keyOf(to) === this.#keyOf(from);
    this.#take(back ? [block] : this.#between(from, to));
    this.#cursor = back ? block : to;
    return true;
  }

  release(point) {
    if (!this.dragging) return false;
    if (point) this.drag(point);
    this.#reach = undefined;
    this.#last = this.#cursor;
    return true;
  }

  /** Forgets a drag that is under way, or one whose end never came. */
  cancel() {
    if (!this.dragging) return false;
    const { base, block } = this.#reach;
    this.#chosen = base;
    this.goTo(block);
    return true;
  }

  /** One step with an arrow key; with Shift, what lies between is chosen. */
  move(way, extend = false) {
    const from = this.#cursor ?? this.#last;
    if (this.dragging || !from) return false;
    let to = this.#view.step(from, way);
    if (!to) return false;
    const back = this.#trail.at(-1);
    if (back && this.#view.holds(from, to) && this.#view.holds(from, back)) to = this.#trail.pop();
    else if (this.#view.holds(to, from)) this.#trail.push(from);
    else this.#trail = [];
    if (extend) {
      this.#reach ??= { from, base: this.#chosen, adds: true };
      this.#take(this.#between(this.#reach.from, to));
    } else this.#reach = undefined;
    this.#cursor = this.#last = to;
    return true;
  }

  /** Chooses the block at the cursor or takes it back. A part takes the place of the whole it was chosen in. */
  toggle() {
    const block = this.#cursor;
    if (!block || this.dragging) return false;
    this.#reach = undefined;
    const key = this.#keyOf(block);
    const others = this.#chosen.filter((entry) => !this.#own(entry) || this.#keyOf(entry.block) !== key);
    this.#chosen =
      others.length < this.#chosen.length
        ? others
        : [
            ...others.filter(
              (entry) => !this.#holds(entry.block, block, entry) && !this.#holds(block, entry.block, entry),
            ),
            { block, view: this.#view },
          ];
    return true;
  }

  /** Chooses a block that nobody pointed at, such as the passage a set begins with. */
  add(block) {
    this.#chosen = this.#with(this.#chosen, [block]);
  }

  /** The page was drawn anew, and a chosen block is another object now. Gives its new entry. */
  replace(entry, block) {
    const next = { block, view: this.#view };
    this.#chosen = this.#chosen.map((other) => (other === entry ? next : other));
    return next;
  }

  clear() {
    this.cancel();
    this.#reach = undefined;
    this.#chosen = [];
  }

  /** Within something chosen one points at what a click takes back: all of it, or a part that can go alone. */
  #meant(point) {
    const [spot, hit] = [this.#view.spot(point), this.#view.at(point)];
    if (!hit && !spot) return undefined;
    const around = (spot && this.#around(spot)) ?? (hit && this.#around(hit));
    if (!around || (hit && this.#keyOf(hit) === this.#keyOf(around.block))) return hit;
    return this.#view.part?.(around.block, spot ?? hit) ?? around.block;
  }

  #keyOf(block) {
    return block === undefined ? undefined : this.#view.key(block);
  }

  #own(entry) {
    return entry.view === this.#view;
  }

  #holds(outer, inner, entry) {
    return this.#own(entry) && this.#view.holds(outer, inner);
  }

  /** The chosen block that is this one, or that it is a part of. */
  #around(block) {
    const key = this.#keyOf(block);
    return this.#chosen.find(
      (entry) => this.#own(entry) && (this.#keyOf(entry.block) === key || this.#view.holds(entry.block, block)),
    );
  }

  #take(blocks) {
    const { adds, base } = this.#reach;
    this.#chosen = adds ? this.#with(base, blocks) : this.#without(base, blocks);
  }

  #between(from, to) {
    if (this.#keyOf(from) === this.#keyOf(to) || this.#view.holds(from, to)) return [from];
    return this.#view.holds(to, from) ? [to] : this.#view.span(from, to);
  }

  /** One that holds others takes their place, and what is chosen as a part of another is not chosen twice. */
  #with(base, blocks) {
    const known = new Set(base.filter((entry) => this.#own(entry)).map(({ block }) => this.#keyOf(block)));
    const isNew = (block) =>
      !known.has(this.#keyOf(block)) && !base.some((entry) => this.#holds(entry.block, block, entry));
    const kept = base.filter((entry) => !blocks.some((block) => this.#holds(block, entry.block, entry)));
    const fresh = blocks.filter(isNew).flatMap((block) => this.#rest(block, kept));
    return [...kept, ...fresh.map((block) => ({ block, view: this.#view }))];
  }

  /** What is left of a block without those that are chosen already, where the view can part them. */
  #rest(block, entries) {
    if (!this.#view.without) return [block];
    const own = entries.filter((entry) => this.#own(entry));
    return own.reduce((rest, entry) => rest.flatMap((part) => this.#view.without(part, entry.block)), [block]);
  }

  #without(base, blocks) {
    const keys = new Set(blocks.map((block) => this.#keyOf(block)));
    return base.flatMap((entry) => {
      if (!this.#own(entry)) return [entry];
      const key = this.#keyOf(entry.block);
      if (keys.has(key) || blocks.some((block) => this.#view.holds(block, entry.block))) return [];
      if (!this.#view.without) return blocks.some((block) => this.#view.holds(entry.block, block)) ? [] : [entry];
      const rest = blocks.reduce(
        (parts, block) => parts.flatMap((part) => this.#view.without(part, block)),
        [entry.block],
      );
      if (rest.length === 1 && this.#keyOf(rest[0]) === key) return [entry];
      return rest.map((block) => ({ block, view: this.#view }));
    });
  }
}
