import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The app starts its server with this PATH, whatever the user's shell adds to it. */
const SYSTEM_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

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

/** While Rex stops, a call that may start a server starts a second one, which takes over the saved sessions. */
function command([flag, ...args]) {
  if (flag !== "--autostart=false") throw new Error(`rex ${[flag, ...args].join(" ")}: this call may start a server`);
  return args;
}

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
    if (this.state.focused === block) this.state.focused = this.self;
    this.state.layout = without(this.state.layout, block) ?? { block_id: this.self };
    this.state.tabs = this.tabs.flatMap((layout) => without(layout, block) ?? []);
  }

  /** The layouts of the tabs Pi is not in. */
  get tabs() {
    return this.state.tabs ?? [];
  }

  /** The user moves a pane to a tab of its own. */
  moveAway(block) {
    this.drop(block);
    this.state.tabs = [...this.tabs, { block_id: block }];
  }

  /**
   * Rex starts again. Every pane is back in its place and keeps its ID, and `runs` says by ID which process is in it now:
   * `{ foreground, ancestors }` as `rex block call process` prints them.
   */
  restart(runs = {}) {
    for (const [block, program] of Object.entries(this.state.programs)) program.process = runs[block];
  }

  /** What `rex …` prints; throws the message it fails with. */
  answer(args) {
    this.calls.push(args);
    const [group, verb, ...rest] = args;
    if (group === "zoom" && verb === this.self && rest[0] === "--off") {
      delete this.state.zoomed;
      return {};
    }
    if (group === "whoami")
      return {
        block_id: this.self,
        session_id: "session:1",
        started_at: this.state.startedAt ?? "2026-01-01T00:00:00Z",
      };
    if (group === "block" && verb === "call" && rest.at(-1) === "size") return this.size;
    if (group === "block" && verb === "call" && rest[2] === "format") return this.#format(rest[1], JSON.parse(rest[3]));
    if (group === "block" && verb === "call" && rest.at(-1) === "process")
      return this.state.programs[rest[1]]?.process ?? { foreground: null };
    if (group === "block") return this.#block(verb, rest[0]);
    if (group === "api" && verb === "call") return this.#api(rest[2], JSON.parse(rest[3] ?? "{}"));
    throw new Error(`unexpected: rex ${args.join(" ")}`);
  }

  /** Stands in for `pi.exec`: answers `rex`, and other programs through `others`. */
  exec(others = {}) {
    return async (program, args) => {
      const other = others[program];
      const answered = { code: 0, stdout: "", stderr: "", killed: false };
      try {
        if (other) return { ...answered, ...(await other(program === "rex" ? command(args) : args)) };
        if (program !== "rex") return { ...answered, code: 127, stderr: `${program}: command not found` };
        return { ...answered, stdout: JSON.stringify(this.answer(command(args))) };
      } catch (error) {
        return { code: 1, stdout: "", stderr: error.message, killed: false };
      }
    };
  }

  /** A shell at its first prompt, unless a test set another `screen` for the program: `[before the cursor, from it on]`. */
  #format(block, { area }) {
    const [before, behind] = this.state.programs[block]?.screen ?? ["$ ", ""];
    if (area.to === "cursor") return { content: before };
    return { content: area.from === "cursor" ? behind : before + behind };
  }

  #block(verb, block) {
    const known = [this.state.layout, ...this.tabs].flatMap(blocksOf);
    if (!known.includes(block)) throw new Error(`block target "${block}" not found`);
    if (verb === "close") this.drop(block);
    if (verb === "focus") this.state.focused = block;
    return {};
  }

  #api(method, params) {
    if (method === "session.view") {
      const window = (layout, focused_block_id) => ({ layers: [{ layout }], focused_block_id });
      const others = this.tabs.map((layout) => window(layout, blocksOf(layout)[0]));
      return {
        windows: [{ ...window(this.state.layout, this.state.focused), zoomed_block_id: this.state.zoomed }, ...others],
      };
    }
    if (method === "session.new_split") return this.#split(params);
    if (method === "session.resize_pane") return this.#resize(params);
    throw new Error(`unexpected method ${method}`);
  }

  #split(params) {
    const block = `block:${this.state.next++}`;
    const { label, options } = params.layout.block;
    const [program = "/bin/sh"] = options.command ?? [];
    if (!program.includes("/") && !SYSTEM_PATH.some((folder) => existsSync(join(folder, program))))
      throw new Error(`executable "${program}" not found in PATH "${SYSTEM_PATH.join(":")}"`);
    this.state.programs[block] = { label, ...options };
    this.#place(block, params.anchor_id, params);
    if (params.focus) this.state.focused = block;
    return { block_ids: [block] };
  }

  #place(block, anchor, { direction, side, ratio }) {
    const divide = (layout) =>
      replace(layout, anchor, (node) => {
        const [before, after] = side === "before" ? [{ block_id: block }, node] : [node, { block_id: block }];
        return { split: { split_id: `split:${this.state.next++}`, direction, ratio, before, after } };
      });
    this.state.layout = divide(this.state.layout);
    this.state.tabs = this.tabs.map(divide);
    if (![this.state.layout, ...this.tabs].flatMap(blocksOf).includes(block))
      throw new Error(`no such anchor: ${anchor}`);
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
    process.stdout.write(JSON.stringify(rex.answer(command(args))));
    // A test reads the layout while the next call writes it.
    const next = `${file}.${process.pid}`;
    writeFileSync(next, JSON.stringify(rex.state));
    renameSync(next, file);
  } catch (error) {
    process.stderr.write(error.message);
    process.exitCode = 1;
  }
}
