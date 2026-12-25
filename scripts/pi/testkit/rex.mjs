import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

const idOf = (node) => node.split?.split_id ?? node.block_id;

function mapSplits(node, change) {
  if (!node.split) return node;
  const split = change(node.split);
  return { split: { ...split, before: mapSplits(split.before, change), after: mapSplits(split.after, change) } };
}

function replace(node, id, make) {
  if (idOf(node) === id) return make(node);
  if (!node.split) return node;
  const { before, after } = node.split;
  return { split: { ...node.split, before: replace(before, id, make), after: replace(after, id, make) } };
}

function without(node, block) {
  if (!node.split) return node.block_id === block ? undefined : node;
  const before = without(node.split.before, block);
  const after = without(node.split.after, block);
  return before && after ? { split: { ...node.split, before, after } } : (before ?? after);
}

const blocksOf = (node) =>
  node.split ? [...blocksOf(node.split.before), ...blocksOf(node.split.after)] : [node.block_id];

/** A Rex session that keeps its layout, so a test reads where the panes ended up instead of which calls were made. */
export class FakeRex {
  static PI = "block:pi";

  constructor({ self = FakeRex.PI, size = { columns: 200, rows: 50 }, state } = {}) {
    this.self = self;
    this.size = size;
    this.calls = [];
    this.state = state ?? { next: 1, layout: { block_id: self }, programs: {}, focused: self };
  }

  /** The layout in words: `pi | (metrics / tasks)`, side by side with `|`, stacked with `/`. */
  get picture() {
    const draw = (node) => {
      if (!node.split)
        return node.block_id === this.self ? "pi" : (this.state.programs[node.block_id]?.label ?? node.block_id);
      const { direction, before, after } = node.split;
      const part = (side) => (side.split ? `(${draw(side)})` : draw(side));
      return `${part(before)} ${direction === "horizontal" ? "|" : "/"} ${part(after)}`;
    };
    return draw(this.state.layout);
  }

  /** The share of the window each pane has, by label. */
  get shares() {
    const found = {};
    const visit = (node, share) => {
      if (!node.split) {
        found[node.block_id === this.self ? "pi" : (this.state.programs[node.block_id]?.label ?? node.block_id)] =
          Number(share.toFixed(2));
        return;
      }
      visit(node.split.before, share * node.split.ratio);
      visit(node.split.after, share * (1 - node.split.ratio));
    };
    visit(this.state.layout, 1);
    return found;
  }

  get panes() {
    return blocksOf(this.state.layout).filter((block) => block !== this.self);
  }

  /** The user closes a pane, or its program ends. */
  drop(block) {
    this.state.layout = without(this.state.layout, block) ?? { block_id: this.self };
  }

  /** What `rex …` prints; throws the message it fails with. */
  answer(args) {
    this.calls.push(args);
    const [group, verb, ...rest] = args;
    if (group === "whoami") return { block_id: this.self, window_id: "window:1", session_id: "session:1" };
    if (group === "block" && verb === "call" && rest.at(-1) === "size") return this.size;
    if (group === "block") return this.#block(verb, rest[0]);
    if (group === "api" && verb === "call") return this.#api(rest[2], JSON.parse(rest[3] ?? "{}"));
    throw new Error(`unexpected: rex ${args.join(" ")}`);
  }

  /** Stands in for `pi.exec`: answers `rex`, and other programs through `others`. */
  exec(others = {}) {
    return async (command, args) => {
      const other = others[command];
      if (other) return { code: 0, stdout: "", stderr: "", killed: false, ...(await other(args)) };
      if (command !== "rex") return { code: 127, stdout: "", stderr: `${command}: command not found`, killed: false };
      try {
        return { code: 0, stdout: JSON.stringify(this.answer(args)), stderr: "", killed: false };
      } catch (error) {
        return { code: 1, stdout: "", stderr: error.message, killed: false };
      }
    };
  }

  #block(verb, block) {
    const detached = (this.state.detached ??= []);
    if (!blocksOf(this.state.layout).includes(block) && !detached.includes(block))
      throw new Error(`block target "${block}" not found`);
    if (verb === "close") {
      this.drop(block);
      this.state.detached = detached.filter((id) => id !== block);
    }
    if (verb === "focus") this.state.focused = block;
    return {};
  }

  #api(method, params) {
    if (method === "session.view")
      return { windows: [{ layers: [{ layout: this.state.layout }], focused_block_id: this.state.focused }] };
    if (method === "session.new_split") return this.#split(params);
    if (method === "session.detach_block") {
      const block = params.block_id;
      if (!this.panes.includes(block)) throw new Error("no such pane");
      this.drop(block);
      (this.state.detached ??= []).push(block);
      if (this.state.focused === block) this.state.focused = this.self;
      return {};
    }
    if (method === "session.move_block") {
      const { block_id: block, anchor_block_id: anchor } = params;
      if (!this.state.detached?.includes(block)) throw new Error("no such detached pane");
      this.#place(block, anchor, params);
      this.state.detached = this.state.detached.filter((id) => id !== block);
      return {};
    }
    if (method === "session.resize_pane") return this.#resize(params);
    throw new Error(`unexpected method ${method}`);
  }

  #split(params) {
    const block = `block:${this.state.next++}`;
    const { label, options } = params.layout.block;
    this.state.programs[block] = { label, ...options };
    this.#place(block, params.anchor_id, params);
    if (params.focus) this.state.focused = block;
    return { block_ids: [block] };
  }

  #place(block, anchor, { direction, side, ratio }) {
    this.state.layout = replace(this.state.layout, anchor, (node) => {
      const [before, after] = side === "before" ? [{ block_id: block }, node] : [node, { block_id: block }];
      return { split: { split_id: `split:${this.state.next++}`, direction, ratio, before, after } };
    });
    if (!blocksOf(this.state.layout).includes(block)) throw new Error(`no such anchor: ${anchor}`);
  }

  #resize({ before_block_id: first, after_block_id: second, direction, ratio }) {
    let found = false;
    this.state.layout = mapSplits(this.state.layout, (split) => {
      const divides =
        split.direction === direction &&
        blocksOf(split.before).includes(first) &&
        blocksOf(split.after).includes(second);
      found ||= divides;
      return divides ? { ...split, ratio } : split;
    });
    if (!found) throw new Error("no such border");
    return { revision: 1 };
  }
}

/** Run as a program it is the `rex` command of an end-to-end test; the layout lives in FAKE_REX_STATE between calls. */
if (import.meta.main ?? process.argv[1]?.endsWith("testkit/rex.mjs")) {
  const { FAKE_REX_STATE: file, FAKE_REX_LOG: log, REX_BLOCK: self } = process.env;
  const args = process.argv.slice(2);
  if (log) appendFileSync(log, `${JSON.stringify(args)}\n`);
  const rex = new FakeRex({ self, ...(existsSync(file) ? { state: JSON.parse(readFileSync(file, "utf8")) } : {}) });
  try {
    process.stdout.write(JSON.stringify(rex.answer(args)));
    // A test reads the layout while the next call writes it.
    const next = `${file}.${process.pid}`;
    writeFileSync(next, JSON.stringify(rex.state));
    renameSync(next, file);
  } catch (error) {
    process.stderr.write(error.message);
    process.exitCode = 1;
  }
}
