import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { Replies } from "../../src/replies/replies.ts";
import { WaitingReplies } from "../../src/replies/reply.ts";
import { answered } from "./chat.mjs";
import { sdk, tui } from "./host.mjs";
import { sessionScope } from "./scope.mjs";

export const PARAGRAPHS = Array.from({ length: 60 }, (_, index) => `Paragraph ${index} says **something** of its own.`);
/** The row a paragraph stands in; the first one is blank. */
export const rowOf = (paragraph) => 2 * paragraph + 1;

/** The background of a marked passage, by which a test knows it again. */
const TINT = "\x1b[48;5;60m";
const theme = {
  fg: (_color, text) => text,
  bg: (_color, text) => text,
  bold: (text) => text,
  inverse: (text) => `\x1b[7m${text}\x1b[27m`,
  getBgAnsi: () => TINT,
};

/** The text of a row that stands between one of these codes and what ends it. */
function styled(row, start, end) {
  let [inside, text] = [false, ""];
  for (const [part] of row.matchAll(/\x1b\[[\d;:]*m|\x1b\][^\x07]*\x07|[^\x1b]+/g)) {
    if (part === start) inside = true;
    else if (end.test(part)) inside = false;
    else if (inside && !part.startsWith("\x1b")) text += part;
  }
  return text;
}

/** What waits at a prompt that is only a list, and says no while it holds a command. */
function promptOf(takes) {
  const list = [];
  let last = 0;
  let cursor;
  const at = (id) => list.findIndex((reply) => reply.id === id);
  const change = (act) => (act(), waiting.changed());
  const waiting = new WaitingReplies({
    list: () => list,
    atCursor: () => cursor,
    add: (reply) => takes() && (change(() => list.push({ ...reply, id: (cursor = ++last) })), true),
    change: (id, comment) => change(() => (list[at(id)] = { ...list[at(id)], comment })),
    remove: (id) => change(() => list.splice(at(id), 1)),
  });
  /** Takes what waits away, as sending the prompt does. */
  const sent = () => {
    const all = list.splice(0);
    waiting.changed();
    return all;
  };
  return { list, waiting, sent, moveTo: (id) => (cursor = id) };
}

/** Pi's fullscreen chat of 120 rows, 40 of them in view, with the replies of a session and a prompt that takes keys. */
export function replyChat(t, { settings, source = PARAGRAPHS.join("\n\n"), takes = () => true, ...options } = {}) {
  sdk.initTheme("dark", false);
  const shown = answered(t, source, options);
  const { screen, terminal } = shown;
  const [keys, notes, picks, titles, opened, typed] = [[], [], [], [], [], []];
  let focused = 0;
  const picker = { keys: ["\r"] };
  const ui = {
    theme,
    notify: (message) => notes.push(message),
    async custom(build) {
      let closed = false;
      const panel = build(
        { terminal: { columns: 380, rows: 600 }, requestRender() {} },
        theme,
        tui.getKeybindings(),
        () => {
          closed = true;
        },
      );
      const rows = panel.render(380).map((line) => tui.stripTerminalSequences(line).trim());
      titles.push(rows[0].split("─")[1].trim());
      picks.push(rows.flatMap((line) => line.match(/[☐☑↺] +(.+)/)?.slice(1) ?? []));
      for (const key of picker.keys) panel.handleInput(key);
      if (!closed)
        throw new Error(`Picker still open after ${JSON.stringify(picker.keys)}: ${rows.slice(0, 4).join(" / ")}`);
    },
    onTerminalInput(handler) {
      const unlisten = screen.addInputListener(handler);
      keys.push(handler);
      return () => (unlisten(), keys.splice(keys.indexOf(handler), 1));
    },
  };
  const scope = sessionScope(tempDir(t), {
    screen,
    ui,
    context: { sessionManager: sdk.SessionManager.inMemory("/work") },
    settings: { "keys.reply": "", "keys.aside": "", ...settings },
  });
  const prompt = promptOf(takes);
  const replies = new Replies(scope, {
    waiting: prompt.waiting,
    open: (...wanted) => opened.push(wanted),
    focus: () => (focused += 1),
    repaint: () => {},
  });
  t.after(() => replies.dispose());
  screen.setFocus({ render: () => [], invalidate() {}, handleInput: (data) => typed.push(data) });
  const drawn = () => {
    screen.renderNow();
    return screen.getScreenLines();
  };
  const inverse = () => drawn().map((row) => styled(row, "\x1b[7m", /^\x1b\[(?:0|27)m$/));
  const lines = () => drawn().map((line) => tui.stripTerminalSequences(line).trimEnd());
  const type = (...inputs) => inputs.forEach((data) => terminal.input(data));
  const clickOn = (words, from = 0) => {
    const all = lines();
    const y = all.findIndex((line, row) => row >= from && line.includes(words));
    if (y < 0) throw new Error(`${words} is not on the screen\n${all.join("\n")}`);
    shown.press([tui.visibleWidth(all[y].slice(0, all[y].indexOf(words))) + 1, y]);
    drawn();
  };
  /** A person presses what is drawn. */
  const press = (at) => (drawn(), shown.press(at));
  /** Drags over cells and presses Reply on the bar, which opens the box. */
  const replyTo = (from, to) => {
    shown.drag(from, to);
    clickOn("Reply │");
  };
  return {
    ...shown,
    press,
    scope,
    keys,
    lines,
    notes,
    opened,
    picks,
    picker,
    replies,
    titles,
    prompt,
    /** The passages at the prompt. */
    passages: () => prompt.list.flatMap(({ passages }) => passages),
    comments: () => prompt.list.map(({ comment }) => comment),
    /** What the prompt itself was typed. */
    typed,
    type,
    write: (text) => type(...text),
    replyTo,
    /** The same for a paragraph that is in view. */
    replyToParagraph(paragraph) {
      const y = lines().findIndex((line) => line.startsWith(` Paragraph ${paragraph} `));
      replyTo([1, y], [tui.visibleWidth(lines()[y].replace(/  #\d+.*$/, "")) - 1, y]);
    },
    /** The box on the screen: its rows, and the first row and column; undefined when none is open. */
    box() {
      const all = lines();
      const top = all.findIndex((line) => line.includes("╭ "));
      if (top < 0) return undefined;
      const left = tui.visibleWidth(all[top].slice(0, all[top].indexOf("╭")));
      const bottom = all.findIndex((line, row) => row > top && line.includes("╰"));
      return { top, left, rows: all.slice(top, bottom + 1).map((line) => tui.sliceByColumn(line, left, 200)) };
    },
    /** Clicks on words of the screen, the first of their kind from this row on. */
    clickOn,
    /** The marked text of each row that has some. */
    marked: () =>
      drawn()
        .map((row) => styled(row, TINT, /^\x1b\[(?:0|49)m$/))
        .filter(Boolean),
    /** The numbers beside marked passages, each row with its place on the screen. */
    numbers: () => inverse().flatMap((text, y) => (/#\d/.test(text) ? [[y, ...text.match(/#\d+/g)]] : [])),
    /** What stands inverse otherwise: the button that has the keyboard. */
    pressed: () =>
      inverse()
        .map((text) => text.trim())
        .filter((text) => text && !/^(?:#|Copied!)/.test(text)),
    /** How often the chat took the keyboard. */
    focused: () => focused,
    /** The row of the bar on the screen, or -1. */
    bar: () => lines().findIndex((line) => line.includes("Reply │ Ask aside")),
    column: () =>
      lines()
        .find((line) => line.includes("Reply │"))
        .indexOf("Reply"),
    scroll: (rows) => screen.scrollBy(rows),
    resize(columns) {
      terminal.columns = columns;
      screen.renderNow(true);
    },
  };
}
