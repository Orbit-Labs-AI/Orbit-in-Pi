/**
 * Answers to a passage of a page: a bar beside what the user selects, and a field for the comment, which a mark opens again.
 * It runs before the page's own code, in a page that brings any in a world of its own, which that code cannot reach. Only
 * what the user does counts: an event a script made up is not trusted.
 */
globalThis.piReplies = (
  post,
  styles,
  { approach, find, framed, isHere, quote, rects, selected },
  { BlockSet, elements, maxBytes },
) => {
  const GAP = 8;
  const DRAG = 4;
  const HELD = ["Alt", "Control", "Meta", "Shift"];
  /** What one can press has a meaning of its own, also inside a marked passage. */
  const OWN = "a,button,input,select,textarea,label,summary,[role=button],[contenteditable]";
  const UNSAVED = "Enter saves · Esc discards";
  const tell = (type, value) => post(JSON.stringify({ type, value }));
  let ui;
  let bar = {};
  /** What the bar stands beside, or the comment is about; `saved` is that comment as the prompt has it. */
  let current;
  /** The user has read that Escape discards what is written. */
  let warned = false;
  /** Who had the keyboard before the field for a comment. */
  let before;
  let pressed = { x: 0, y: 0 };
  /** Text was selected since the button went down. */
  let fresh = false;
  /** The bar for the last drag, which is on its way. */
  let coming;

  const writing = () => current !== undefined && !ui.form.hidden;
  const unsaved = () => writing() && field.text.trim() !== (current.saved ?? "");
  const outside = (event) => !ui || (!field.holds(event) && !event.composedPath().includes(ui.host));

  const field = globalThis.piCommentField(styles.field, {
    heard: (event) => typed(event),
    lost() {
      if (!writing() || ui.root.activeElement) return;
      attach();
      field.focus();
    },
  });
  const make = (parent, tag, properties) => parent.appendChild(Object.assign(document.createElement(tag), properties));

  /** What each button does. */
  const actions = new WeakMap();
  const marks = globalThis.piReplyMarks(
    { find, framed, rects },
    {
      layer: () => ui?.layer,
      moved: () => settle(),
      press: (number, mark, x) => actions.set(number, () => edit(mark, x)),
      // What is chosen in blocks is drawn as such while its comment is written.
      written: () => (writing() && !current.blocks ? current : undefined),
    },
  );
  const { isAt, visible } = marks;
  const reveal = globalThis.piReveal({ approach, find, rects }, { color: marks.color, lost: () => tell("lost", "") });
  const button = (parent, label, run, key) => {
    const made = make(parent, "button", { type: "button", textContent: label });
    if (key) make(made, "kbd", { textContent: key });
    actions.set(made, run);
    return made;
  };
  /** Before all that listens below: in its mode none of that is meant. */
  const picker = globalThis.piBlockPicker(
    BlockSet,
    { elements, find, framed, isHere, quote, rects },
    {
      attach: () => {
        attach();
        return ui;
      },
      button,
      changed: () => current?.blocks && ask("reply"),
      keys: () => bar,
      outside,
      reply: (what) => act(what),
      tell,
      writing,
    },
  );

  const build = () => {
    // A popover is drawn over everything, also over a dialog that clips or moves what is in it.
    const host = Object.assign(document.createElement("pi-replies"), { popover: "manual" });
    const root = host.attachShadow({ mode: "closed" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(styles.bar);
    root.adoptedStyleSheets = [sheet];
    const layer = make(root, "div", {});
    const box = make(root, "div", { className: "box", hidden: true });
    const buttons = make(box, "div", { className: "bar", role: "toolbar", ariaLabel: "Answer to the selection" });
    button(buttons, "Reply", () => act("reply"), bar.reply).className = "reply";
    button(buttons, "Ask aside", () => act("aside"), bar.aside);
    button(buttons, "Select", () => select(true));
    const title = make(box, "div", { className: "title", hidden: true });
    const form = make(box, "form", { hidden: true });
    form.append(field.frame);
    const note = make(form, "div", { className: "note", role: "status", hidden: true });
    const ends = make(form, "div", { className: "ends" });
    const remove = button(ends, "Delete", () => send("remove"));
    remove.className = "remove";
    const cancel = button(ends, "Cancel", leave, "Esc");
    const save = button(ends, "Save", () => send("reply"), "Enter");
    const isUsed = () => (current || picker.on) && !host.isConnected;
    new MutationObserver(() => isUsed() && setTimeout(attach)).observe(document.documentElement, { childList: true });
    // The dialog's close event can arrive after the next key.
    const dialogs = new MutationObserver(() => (current || picker.on) && attach());
    dialogs.observe(document.documentElement, { subtree: true, attributeFilter: ["open"] });
    return { host, root, layer, box, buttons, cancel, form, note, remove, save, title };
  };

  /** There from the first use on, also after the page threw out what it did not know, and over whatever it opened since. */
  const attach = (isCovered = false) => {
    ui ??= build();
    const home = marks.modal() ?? document.documentElement;
    const isElsewhere = ui.host.parentNode !== home;
    if (isElsewhere || isCovered) {
      // A dialog that has just closed took the keyboard from the field in it.
      const pressed = ui.root.activeElement;
      if (ui.host.isConnected) ui.host.hidePopover();
      if (isElsewhere) {
        // Appending a live frame destroys its document. A key on the way there can be lost.
        if (ui.host.isConnected && home.moveBefore) home.moveBefore(ui.host, null);
        else home.append(ui.host);
      }
      ui.host.showPopover();
      field.mount();
      if (writing()) field.focus();
      else pressed?.focus({ preventScroll: true });
    }
    if (!document.adoptedStyleSheets.includes(marks.sheet))
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, marks.sheet];
  };

  /**
   * Below the passage, or above it where there is no room, and as far right as the pointer was. The bar goes out of view
   * with its passage; a comment that is being written stays, since a field nobody sees would lose the keyboard.
   */
  const settle = () => {
    if (!current) return;
    if (current.blocks) return picker.place(ui.box);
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
    const { bottom, left } = field.frame.getBoundingClientRect();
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
    const { selectionEnd, selectionStart, value } = document.activeElement ?? {};
    if (typeof selectionStart === "number") return value.slice(selectionStart, selectionEnd);
    if (writing()) return field.selected;
    if (picker.on) return picker.text();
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

  const show = (chosen, x) => {
    attach();
    current = { ...chosen, x };
    ui.box.hidden = false;
    settle();
    tell("open", "bar");
  };

  const write = (comment = "") => {
    before = ui.root.activeElement ?? document.activeElement;
    title();
    const { blocks, id } = current;
    ui.title.hidden = ui.remove.hidden = id === undefined;
    ui.buttons.hidden = !ui.title.hidden || !!blocks;
    ui.title.hidden &&= !blocks;
    ui.form.hidden = false;
    ui.box.classList.add("open");
    field.text = comment;
    warn(false);
    // The field takes the selection away, so the passage is marked as one that is being answered to.
    marks.paint();
    settle();
    field.focus();
    tell("open", "field");
    tell("draft", comment);
    caret();
  };

  const title = () => {
    const { blocks, id, passages } = current;
    const several = passages?.length > 1 ? `${passages.length} passages` : "";
    const what = blocks ? several || passages[0]?.place || (passages.length ? "1 passage" : "No blocks") : several;
    ui.title.textContent = [id === undefined ? "" : `Reply #${id}`, what].filter(Boolean).join(" · ");
  };

  /** Says what the next Escape does, before it does it. */
  function warn(now = true) {
    const large = field.text.length > maxBytes / 3 && new TextEncoder().encode(field.text.trim()).length > maxBytes;
    const need = large ? "Shorten to 128 KiB" : current.blocks && !current.passages.length ? "Choose a block" : "";
    const risk = need && `${need} before closing to keep this comment.`;
    const cancel = ui.root.activeElement === ui.cancel;
    const note = [risk, now && (cancel || risk ? "Esc discards" : UNSAVED)].filter(Boolean).join(" ");
    if (warned === now && ui.note.textContent === note) return;
    warned = now;
    ui.note.hidden = !note;
    ui.note.textContent = note;
    ui.cancel.firstChild.data = now ? "Discard" : "Cancel";
    if (now && !cancel) field.focus();
    settle();
  }

  /** Closes, unless that would throw away what is written and the user has not read so. */
  function leave() {
    if (unsaved() && !warned) warn();
    else close();
  }

  function close() {
    if (!current) return;
    const wrote = writing();
    held = current = undefined;
    ui.box.hidden = ui.form.hidden = ui.title.hidden = true;
    ui.buttons.hidden = false;
    ui.box.classList.remove("open");
    tell("open", picker.on ? "blocks" : "");
    picker.moved();
    if (!wrote) return;
    field.blur();
    marks.paint();
    marks.refocus(before);
    before = undefined;
  }

  /** The field stays, with what is written in it, until Pi says that it has the comment. */
  const send = (type) => tell(type, writing() ? field.text.trim() : "");

  /** Opens the comment of a reply at the prompt, beside the passage that was pressed. */
  function edit(mark, x) {
    if (writing() && mark.id === current.id) {
      field.focus();
      return;
    }
    if (unsaved()) {
      warn();
      return;
    }
    close();
    const { comment, range, ...passage } = mark;
    const opened = { ...passage, passages: marks.of(mark.id), saved: comment };
    tell("snapshot", { ...opened, x });
    show({ ...opened, range }, x);
    write(comment);
  }

  /** What a button of the bar does, or its shortcut; false when nothing is selected. */
  function act(what) {
    // A reply at the prompt is changed here, and asked about nowhere else.
    if (current?.id !== undefined) return true;
    if (picker.on) return ask(what);
    if (!current) {
      const chosen = capture();
      if (!chosen) return false;
      show(chosen, rects(chosen).at(-1)?.right ?? 0);
    }
    if (what === "aside") send("aside");
    else if (!writing()) write();
    return true;
  }

  /** One comment for all blocks that are chosen, which may still change while it is written. */
  function ask(what, comment) {
    const existing = writing() || comment !== undefined;
    const passages = existing ? picker.passages() : picker.some();
    if (!passages.length && !existing) return false;
    tell("snapshot", { passages });
    if (what === "aside") send("aside");
    else if (writing()) {
      current = { ...current, passages };
      title();
      warn(false);
      settle();
    } else {
      attach();
      current = { blocks: true, passages };
      ui.box.hidden = false;
      write(comment);
    }
    return true;
  }

  /** Switches the choosing of blocks on or off, or over, and says whether it is on. Written words stay. */
  function select(on = !picker.on) {
    if (on === picker.on) return on;
    if (unsaved()) warn();
    else {
      // What was dragged over is the first of several.
      const first = on && current && !writing() ? [current] : [];
      close();
      if (on) picker.start(first);
      else picker.leave();
    }
    return picker.on;
  }

  /** Typing in the field is nobody else's business: the page may have keys of its own, and would act on them. */
  const typed = (event) => {
    if (!event.isTrusted) return;
    if (!current) {
      // A number can have the keyboard before it has opened the comment.
      if (!outside(event)) event.stopImmediatePropagation();
      if (event.type === "keydown" && !HELD.includes(event.key)) held = undefined;
      return;
    }
    const { isComposing, key, repeat, shiftKey, type } = event;
    const inside = !outside(event);
    const down = type === "keydown" && !isComposing;
    const enter = key === "Enter" && !shiftKey && field.holds(event);
    const done = down && (key === "Escape" || enter);
    if (inside || done) event.stopImmediatePropagation();
    // The keyboard stays in the box until that is closed: behind its last button the field comes again.
    const [end, start] = shiftKey ? [field.frame, ui.save] : [ui.save, field];
    if (done) {
      event.preventDefault();
      if (key === "Enter") send("reply");
      else if (!repeat) leave();
    } else if (down && writing() && key === "Tab") {
      warn(false);
      if (!inside || ui.root.activeElement === end) {
        event.preventDefault();
        start.focus();
      }
    } else if (inside && type === "input") {
      warn(false);
      settle();
      tell("draft", field.text);
      caret();
    } else if (down && !inside && !writing() && !HELD.includes(key)) close();
  };
  for (const name of ["keydown", "keypress", "keyup", "beforeinput", "input", "paste"])
    addEventListener(name, typed, true);

  /** Neither is a press on the bar. A page may stop every click, so this hears of it first and does what it is for. */
  const pressing = (event) => {
    if (outside(event)) return;
    event.stopImmediatePropagation();
    const { clientX, clientY, detail, isTrusted, type } = event;
    // A key presses the button that has the keyboard.
    const under = type === "click" && !detail ? ui.root.activeElement : ui.root.elementFromPoint(clientX, clientY);
    // The selection the bar is about must not go.
    if (type === "mousedown") event.preventDefault();
    if (type === "click" && isTrusted) actions.get(under?.closest("button"))?.();
  };
  for (const name of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick", "contextmenu"])
    addEventListener(name, pressing, true);
  /** A page that keeps the keyboard in a dialog of its own would take it back at once. */
  const focusing = (event) => {
    const leaves = /out|blur/.test(event.type);
    if (leaves ? event.relatedTarget === ui?.host : !outside(event)) event.stopImmediatePropagation();
  };
  for (const name of ["focus", "focusin", "blur", "focusout"]) addEventListener(name, focusing, true);

  document.addEventListener("selectionchange", () => {
    fresh = true;
    if (!current && getSelection()?.isCollapsed) held = undefined;
  });
  addEventListener(
    "mousedown",
    (event) => {
      if (!outside(event)) return;
      ui?.layer.classList.add("selecting");
      pressed = { x: event.clientX, y: event.clientY };
      clearTimeout(coming);
      fresh = false;
      held = undefined;
      if (unsaved() && !field.isInField(event)) event.preventDefault();
      if (!current || (writing() && isAt(current, event.clientX, event.clientY))) return;
      if (unsaved()) warn();
      else close();
    },
    true,
  );
  /** After the page, which may have taken the click for something of its own. */
  addEventListener("click", (event) => {
    const { clientX: x, clientY: y, defaultPrevented, isTrusted } = event;
    // The innermost element that is pressed, also in a component of the page.
    const path = event.composedPath();
    if (!isTrusted || defaultPrevented || !outside(event) || path.some((node) => node.matches?.(OWN))) return;
    if (Math.hypot(x - pressed.x, y - pressed.y) >= DRAG || !getSelection().isCollapsed) return;
    const mark = marks.at(x, y, path[0]);
    if (mark) edit(mark, x);
  });
  addEventListener("mouseup", () => ui?.layer.classList.remove("selecting"), true);
  addEventListener(
    "mouseup",
    (event) => {
      if (!event.isTrusted || event.button || current || !bar.shown || !outside(event)) return;
      const { clientX: x, clientY: y, detail, shiftKey } = event;
      // A click chooses a cell of a sheet; only a drag or a second click says that something is meant with it.
      if (detail < 2 && !shiftKey && Math.hypot(x - pressed.x, y - pressed.y) < DRAG) return;
      // A sheet and the browser itself settle the selection after this event.
      coming = setTimeout(() => {
        const chosen = current ? undefined : capture(x);
        if (!chosen) return;
        // Something else may have been dragged, such as a scroll bar, while old cells are still chosen.
        if (chosen.range ? fresh : isAt(chosen, x, y)) show(chosen, x);
      }, 0);
    },
    true,
  );
  const moved = () => {
    settle();
    marks.arrange();
  };
  addEventListener("scroll", moved, { capture: true, passive: true });
  addEventListener("resize", moved);
  /** A dialog came or went, and the box with it; or something else of the page lies over all by now. */
  for (const name of ["toggle", "close", "fullscreenchange"])
    addEventListener(
      name,
      (event) => {
        if (!ui || event.target === ui.host) return;
        attach(event.type === "fullscreenchange" || event.newState === "open");
        moved();
      },
      true,
    );
  addEventListener("DOMContentLoaded", () => tell("ready", ""));

  return {
    act,
    copy,
    /** Pi has the comment. */
    taken() {
      getSelection()?.removeAllRanges();
      const chosen = picker.on && current?.id === undefined;
      close();
      if (chosen) picker.clear();
    },
    select,
    /** What is chosen, for the document that takes the place of this one. */
    chosen: () => picker.passages(),
    choose(passages, on) {
      picker.remember(passages.map((passage) => ({ ...passage, range: find(passage) })));
      if (on) picker.start();
    },
    /** The passages that wait at the prompt, each with its number and the way to find it, and how the bar is wanted. */
    set(next, wanted) {
      bar = wanted;
      marks.set(next);
      if (next.length) attach();
      marks.paint();
    },
    reveal(passage) {
      held = undefined;
      reveal(passage);
    },
    /** A comment that was being written when the document was loaded anew. */
    resume(saved) {
      const { comment, x, ...chosen } = saved;
      if (chosen.passages && chosen.id === undefined) return ask("reply", comment);
      show({ ...chosen, range: find(chosen) }, x);
      write(comment);
    },
  };
};
