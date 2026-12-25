/**
 * Answers to a passage of a page: a bar beside what the user selects, a field for the comment, and the marks of what was
 * answered to. It runs before the page's own code, in a page that brings any in a world of its own, which that code
 * cannot reach. Only what the user does counts: an event a script made up is not trusted.
 */
globalThis.piReplies = (post, css, { approach, find, rects, selected }) => {
  const HIGHLIGHT = "pi-reply";
  const GAP = 8;
  const DRAG = 4;
  const HELD = ["Alt", "Control", "Meta", "Shift"];
  /** A large document takes a while to open, and then to draw the page somebody wants to see. */
  const ARRIVAL = { everyMs: 100, opened: 100, drawn: 30 };
  const tell = (type, value) => post(JSON.stringify({ type, value }));
  let ui;
  let bar = {};
  /** What the bar stands beside, or the comment is about. */
  let current;
  /** What waits at the prompt. */
  let marks = [];
  let watcher;
  /** Who had the keyboard before the field for a comment. */
  let before;
  let pressed = { x: 0, y: 0 };
  /** Text was selected since the button went down. */
  let fresh = false;
  /** A passage to go to. What the user does meanwhile is worth more. */
  let wanted;

  const writing = () => current !== undefined && !ui.form.hidden;
  const outside = (event) => !ui || !event.composedPath().includes(ui.host);
  const visible = ({ bottom, top }) => bottom > 0 && top < innerHeight;

  const make = (parent, tag, properties) => parent.appendChild(Object.assign(document.createElement(tag), properties));

  const button = (parent, label, run, key) => {
    const made = make(parent, "button", { type: "button", textContent: label });
    if (key) make(made, "kbd", { textContent: key });
    made.addEventListener("click", run);
    return made;
  };

  const build = () => {
    const host = document.createElement("pi-replies");
    const root = host.attachShadow({ mode: "closed" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [sheet];
    // Text is colored in the page itself, where the shadow's own styles do not reach.
    const colors = new CSSStyleSheet();
    colors.replaceSync(`
      ::highlight(${HIGHLIGHT}) { background-color: light-dark(#375bd238, #8caaff40); text-decoration: underline 2px light-dark(#375bd2, #8caaff); }
      .row-list :is(.number,.side-number)::highlight(${HIGHLIGHT}) { background-color: transparent; text-decoration: none; }
    `);
    const boxes = make(root, "div", {});
    const box = make(root, "div", { className: "box", hidden: true });
    const buttons = make(box, "div", { className: "bar", role: "toolbar", ariaLabel: "Answer to the selection" });
    button(buttons, "Reply", () => act("reply"), bar.reply).className = "reply";
    button(buttons, "Ask aside", () => act("aside"), bar.aside);
    const form = make(box, "form", { hidden: true });
    const field = make(form, "textarea", { rows: 3, placeholder: "Your comment", ariaLabel: "Your comment" });
    const ends = make(form, "div", { className: "ends" });
    button(ends, "Cancel", close);
    button(ends, "Add to the prompt", () => send("reply"));
    // A press on the bar must not take the selection away it is about.
    box.addEventListener("mousedown", (event) => event.target !== field && event.preventDefault());
    return { host, boxes, box, colors, form, field };
  };

  /** There from the first use on, also after the page threw out what it did not know. */
  const attach = () => {
    ui ??= build();
    if (!ui.host.isConnected) document.documentElement.append(ui.host);
    if (!document.adoptedStyleSheets.includes(ui.colors))
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, ui.colors];
  };

  /**
   * Below the passage, or above it where there is no room, and as far right as the pointer was. The bar goes out of view
   * with its passage; a comment that is being written stays, since a field nobody sees would lose the keyboard.
   */
  const settle = () => {
    if (!current) return;
    const boxes = rects(current);
    const rect = boxes.filter(visible).at(-1) ?? boxes.at(-1);
    const { bottom, top } = rect ?? { bottom: 0, top: 0 };
    const { height, width } = ui.box.getBoundingClientRect();
    const place = bottom + GAP + height <= innerHeight ? bottom + GAP : top - GAP - height;
    const within = (at, size, room) => Math.max(GAP, Math.min(at, room - size - GAP));
    ui.box.style.visibility = writing() || (rect && visible(rect)) ? "" : "hidden";
    ui.box.style.top = `${within(place, height, innerHeight)}px`;
    ui.box.style.left = `${within(current.x - 30, width, innerWidth)}px`;
  };

  /** Where the text cursor is, so an input method opens its window there. */
  const caret = () => {
    const { bottom, left } = ui.field.getBoundingClientRect();
    tell("caret", `${Math.round(left + 12)},${Math.round(bottom - 14)}`);
  };

  let held;
  const capture = (x = pressed.x) => {
    if (!held) {
      held = selected();
      if (held) {
        const { range: _range, ...snapshot } = held;
        tell("snapshot", { ...snapshot, x });
      }
    }
    return held;
  };
  const copy = (inViewer = false) => {
    const field = document.activeElement;
    if (typeof field?.selectionStart === "number" && field.selectionEnd > field.selectionStart)
      return field.value.slice(field.selectionStart, field.selectionEnd);
    if (writing()) return "";
    const passage = current ?? capture();
    return passage ? (inViewer ? undefined : passage.text) : "";
  };
  addEventListener(
    "copy",
    (event) => {
      if (!event.isTrusted || !outside(event) || !event.clipboardData) return;
      const text = copy();
      if (!text) return;
      event.clipboardData.setData("text/plain", text);
      event.preventDefault();
    },
    true,
  );

  /** Cells have no text to color and get boxes. The number says which reply at the prompt is meant. */
  const arrange = () => {
    if (!ui) return;
    const put = (className, place, textContent = "") => {
      const box = Object.assign(document.createElement("div"), { className, textContent });
      for (const [side, px] of Object.entries(place)) box.style[side] = `${px}px`;
      return box;
    };
    const shown = [...(writing() ? [current] : []), ...marks];
    ui.boxes.replaceChildren(
      ...shown.flatMap((passage) => {
        const drawn = rects(passage).filter(visible);
        const cells = passage.range
          ? []
          : drawn.map(({ height, left, top, width }) => put("mark", { height, left, top, width }));
        const last = drawn.at(-1);
        if (!last || passage.id === undefined) return cells;
        const corner = { left: Math.min(last.right, innerWidth - 40), top: last.top };
        return [...cells, put("number", corner, `#${passage.id}`)];
      }),
    );
  };

  /** Looks for everything that is marked, wherever it is drawn by now, and colors it. */
  const paint = () => {
    const shown = [...(writing() ? [current] : []), ...marks];
    const texts = new Map();
    for (const passage of shown) if (!passage.range || passage.range.collapsed) passage.range = find(passage, texts);
    const ranges = shown.flatMap(({ range }) => range?.segments ?? range ?? []);
    if (ranges.length) CSS.highlights.set(HIGHLIGHT, new Highlight(...ranges));
    else CSS.highlights.delete(HIGHLIGHT);
    arrange();
  };

  /** A document draws its pages while one scrolls, and a page may change by itself. */
  const watch = () => {
    const needed = marks.length > 0 || writing();
    if (!needed) {
      watcher?.disconnect();
      watcher = undefined;
    } else if (!watcher && document.body) {
      let waiting = false;
      watcher = new MutationObserver(() => {
        if (waiting) return;
        waiting = true;
        setTimeout(() => {
          waiting = false;
          for (const mark of marks) mark.range = undefined;
          if (writing()) current.range = undefined;
          paint();
          settle();
        }, 100);
      });
      watcher.observe(document.body, { characterData: true, childList: true, subtree: true });
    }
  };

  const show = (chosen, x) => {
    attach();
    current = { ...chosen, x };
    ui.box.hidden = false;
    settle();
    tell("open", "bar");
  };

  const write = (comment = "") => {
    before = document.activeElement;
    ui.form.hidden = false;
    ui.box.classList.add("open");
    ui.field.value = comment;
    // The field takes the selection away, so the passage is marked as one that is being answered to.
    paint();
    settle();
    ui.field.focus({ preventScroll: true });
    watch();
    tell("open", "field");
    tell("draft", comment);
    caret();
  };

  function close() {
    if (!current) return;
    const wrote = writing();
    held = current = undefined;
    ui.box.hidden = ui.form.hidden = true;
    ui.box.classList.remove("open");
    tell("open", "");
    if (!wrote) return;
    before?.focus?.({ preventScroll: true });
    paint();
    watch();
  }

  function send(type) {
    const comment = writing() ? ui.field.value.trim() : "";
    if (new TextEncoder().encode(comment).length > 128 * 1024) {
      tell("large", "");
      return;
    }
    tell(type, comment);
    getSelection()?.removeAllRanges();
    close();
  }

  /** What a button of the bar does, or its shortcut; false when nothing is selected. */
  function act(what) {
    if (!current) {
      const chosen = capture();
      if (!chosen) return false;
      show(chosen, rects(chosen).at(-1)?.right ?? 0);
    }
    if (what === "aside") send("aside");
    else if (!writing()) write();
    return true;
  }

  /** Typing in the field is nobody else's business: the page may have keys of its own, and would act on them. */
  const typed = (event) => {
    if (!event.isTrusted) return;
    if (!current) {
      if (event.type === "keydown" && !HELD.includes(event.key)) held = undefined;
      return;
    }
    const { isComposing, key, shiftKey, type } = event;
    const inside = !outside(event);
    const down = type === "keydown" && !isComposing;
    const done = down && (key === "Escape" || (inside && key === "Enter" && !shiftKey));
    if (inside || done) event.stopImmediatePropagation();
    if (done) {
      event.preventDefault();
      if (key === "Escape") close();
      else send("reply");
    } else if (inside && type === "input") {
      settle();
      tell("draft", ui.field.value);
      caret();
    } else if (down && !inside && !writing() && !HELD.includes(key)) close();
  };
  for (const name of ["keydown", "keypress", "keyup", "beforeinput", "input", "paste"])
    addEventListener(name, typed, true);

  document.addEventListener("selectionchange", () => {
    fresh = true;
    if (!current && getSelection()?.isCollapsed) held = undefined;
  });
  addEventListener(
    "mousedown",
    (event) => {
      if (!outside(event)) return;
      pressed = { x: event.clientX, y: event.clientY };
      fresh = false;
      held = undefined;
      if (current && !(writing() && ui.field.value.trim())) close();
    },
    true,
  );
  addEventListener(
    "mouseup",
    (event) => {
      if (!event.isTrusted || event.button || current || !bar.shown || !outside(event)) return;
      const { clientX: x, clientY: y, detail, shiftKey } = event;
      // A click chooses a cell of a sheet; only a drag or a second click says that something is meant with it.
      if (detail < 2 && !shiftKey && Math.hypot(x - pressed.x, y - pressed.y) < DRAG) return;
      // A sheet and the browser itself settle the selection after this event.
      setTimeout(() => {
        const chosen = current ? undefined : capture(x);
        if (!chosen) return;
        // Something else may have been dragged, such as a scroll bar, while old cells are still chosen.
        const under = ({ bottom, left, right, top }) => x >= left && x <= right && y >= top && y <= bottom;
        if (chosen.range ? fresh : rects(chosen).some(under)) show(chosen, x);
      }, 0);
    },
    true,
  );
  /** Goes to the wanted passage as soon as it is drawn, and selects it, which shows it and lets one answer to it again. */
  const go = (near = false, tries = ARRIVAL.opened) => {
    if (!wanted) return;
    const there = near || approach(wanted);
    const left = there && !near ? ARRIVAL.drawn : tries;
    const range = there ? find(wanted) : undefined;
    if (range) {
      const { startContainer: start } = range;
      (start instanceof Element ? start : start.parentElement).scrollIntoView({ block: "center" });
      getSelection().removeAllRanges();
      if (range.rows) globalThis.documentView?.()?.selectEnds(...range.rows);
      if (range.segments) CSS.highlights.set(HIGHLIGHT, new Highlight(...range.segments));
      else getSelection().addRange(range);
    }
    if (range || (there && rects(wanted).length)) wanted = undefined;
    else if (left) setTimeout(go, ARRIVAL.everyMs, there, left - 1);
    else {
      wanted = undefined;
      tell("lost", "");
    }
  };
  for (const name of ["mousedown", "keydown", "wheel"])
    addEventListener(name, () => (wanted = undefined), { capture: true, passive: true });

  const moved = () => {
    settle();
    arrange();
  };
  addEventListener("scroll", moved, { capture: true, passive: true });
  addEventListener("resize", moved);
  addEventListener("DOMContentLoaded", () => tell("ready", ""));

  return {
    act,
    copy,
    /** The passages that wait at the prompt, each with its number and the way to find it, and how the bar is wanted. */
    set(next, wanted) {
      bar = wanted;
      marks = next;
      if (marks.length) attach();
      if (ui) paint();
      watch();
    },
    reveal(passage) {
      held = undefined;
      wanted = passage;
      go();
    },
    /** A comment that was being written when the document was loaded anew. */
    resume(saved) {
      const { comment, x, ...chosen } = saved;
      show({ ...chosen, range: find(chosen) }, x);
      write(comment);
    },
  };
};
