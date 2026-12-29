/**
 * The mode in which one chooses blocks instead of text: what the pointer and the keys do then, and what one sees of it.
 * While it is on, the page hears nothing of a click or a key; a wheel still scrolls it.
 */
globalThis.piBlockPicker = (BlockSet, { elements, find, framed, isHere, quote, rects }, host) => {
  const { attach, button, changed, keys, outside, reply, tell, writing } = host;
  const WAYS = { ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up" };
  /** What the page would do with the pointer or the keyboard. */
  const POINTER = "pointerdown pointermove pointerup pointercancel pointerover pointerout pointerenter pointerleave";
  const MOUSE =
    "mousedown mousemove mouseup mouseover mouseout mouseenter mouseleave click dblclick auxclick contextmenu";
  const OTHERS =
    "touchstart touchmove touchend touchcancel dragstart selectstart keydown keypress keyup beforeinput submit";
  /** Without the mode, Alt and a press leave these to the page. */
  const CONTROLS = "a[href],button,input,select,textarea,label,summary,[role=button],[contenteditable]";
  /** So near to an edge of the window a drag scrolls, and so far in a frame. */
  const EDGE = { px: 28, by: 18 };
  /** So long after the last step with Shift the words are kept. */
  const SETTLED_MS = 120;
  const BAR_GAP = 12;
  const HINT = "Click a block, or drag over several";

  let set;
  let on = false;
  let ui;
  let pointer;
  /** The keys moved last: what the pointer happens to be over says nothing then. */
  let byKeys = false;
  let frame;
  let stale = true;
  let settling;
  let waiting;
  let took = 0;
  const quotes = new WeakMap();
  const sheet = new CSSStyleSheet();
  // The events in another page inside this one would never come here.
  sheet.replaceSync("iframe, object, embed { pointer-events: none !important; }");

  const isIn = ({ bottom, left, right, top }, { x, y }) => x >= left && x <= right && y >= top && y <= bottom;
  const own = () => globalThis.documentView?.()?.blocks ?? elements;
  /** A passage of text can be chosen beside the blocks of every view. */
  const views = new WeakMap();
  const withPassages = (view) => {
    if (views.has(view)) return views.get(view);
    const passageAt = (point) =>
      set.chosen
        .map(({ block }) => block)
        .find((block) => block.passage && rects(block).some((box) => isIn(box, point)));
    const both = {
      own: view,
      at: (point) => passageAt(point) ?? view.at(point),
      spot: (point, from) => (from ? undefined : passageAt(point)) ?? view.spot(point, from),
      step: (block, way) => (block.passage ? undefined : view.step(block, way)),
      span: (from, to) => (from.passage || to.passage ? [from] : view.span(from, to)),
      key: (block) => (block.passage ? `passage ${block.anchor} ${block.text}` : view.key(block)),
      holds: (outer, inner) => !outer.passage && !inner.passage && view.holds(outer, inner),
      knows: (block) => !!block.passage,
      part: (whole, spot) => (whole.passage || !view.part ? whole : view.part(whole, spot)),
    };
    if (view.without)
      both.without = (whole, other) => (whole.passage || other.passage ? [whole] : view.without(whole, other));
    views.set(view, both);
    return both;
  };
  const front = () => {
    const view = withPassages(own());
    if (view !== set.view) {
      set.look(view);
      stale = true;
    }
    return view.own;
  };

  const make = (parent, className, tag = "div") =>
    parent.appendChild(Object.assign(document.createElement(tag), { className }));
  const build = () => {
    const { root } = attach();
    const layer = document.createElement("div");
    root.prepend(layer);
    const [chosen, cursor] = [make(layer, "chosen"), make(layer, "cursor")];
    const bar = Object.assign(make(layer, "picking"), { role: "toolbar", ariaLabel: "Chosen blocks" });
    const count = Object.assign(make(bar, "count", "span"), { role: "status" });
    const { aside, reply: replyKey } = keys();
    const some = [
      button(bar, "Reply", () => reply("reply"), replyKey),
      button(bar, "Ask aside", () => reply("aside"), aside),
      button(bar, "Copy", () => tell("copy", api.text())),
      button(bar, "Clear", clear),
    ];
    const done = button(bar, "Done", () => leave(), "Esc");
    return { layer, chosen, cursor, bar, count, some, done };
  };

  const boxesOf = (block, view) => (block.passage ? rects(block) : view.rects(block));
  const frameOf = (box, air, className) => {
    const { bottom, left, right, top } = box;
    const element = Object.assign(document.createElement("i"), { className });
    const place = { left: left - air, top: top - air, width: right - left + 2 * air, height: bottom - top + 2 * air };
    for (const [side, px] of Object.entries(place)) element.style[side] = `${px}px`;
    return element;
  };
  const airOf = (block, view) => (block.passage ? 0 : (view.air?.(block) ?? 0));
  const isSeen = ({ bottom, top }) => bottom > 0 && top < innerHeight;

  const draw = () => {
    const view = front();
    if (stale) {
      const here = set.chosen.filter((entry) => entry.block.passage || entry.view === set.view);
      const frames = here.flatMap(({ block }) =>
        boxesOf(block, view)
          .filter(isSeen)
          .map((box) => frameOf(box, airOf(block, view), "")),
      );
      ui.chosen.replaceChildren(...frames);
      const total = set.chosen.reduce(
        (sum, { block, view: { own: its } }) => sum + ((!block.passage && its.count?.(block)) || 1),
        0,
      );
      ui.count.textContent = total ? `${total} ${total === 1 ? "block" : "blocks"}` : HINT;
      for (const one of ui.some) one.hidden = !total;
      ui.done.hidden = !!total;
      ui.bar.hidden = writing();
      stale = false;
    }
    const { cursor } = set;
    const boxes = cursor && !set.dragging ? boxesOf(cursor, view).filter(isSeen) : [];
    const [box] = boxes;
    ui.cursor.replaceChildren(...boxes.map((each) => frameOf(each, airOf(cursor, view), "")));
    if (!box) return;
    const label = make(ui.cursor, "name", "span");
    label.textContent = `${set.has(cursor) ? "✓ " : ""}${cursor.passage ? "passage" : view.name(cursor)}`;
    const { height, width } = label.getBoundingClientRect();
    const air = airOf(cursor, view);
    const above = box.top - air - height;
    label.style.top = `${Math.max(0, above >= 0 ? above : Math.min(box.top, innerHeight - height))}px`;
    label.style.left = `${Math.max(0, Math.min(box.left - air, innerWidth - width))}px`;
    // The bar goes out of the way of what it would hide, once that is chosen or reached with the keys.
    if (!writing() && (byKeys || set.has(cursor))) dodge(box);
  };
  /** The bar stands at the bottom of the window, or below the toolbar of a document. */
  const stand = (atTop) => {
    const start = area()?.getBoundingClientRect().top ?? 0;
    ui.bar.style.top = atTop ? `${start + BAR_GAP}px` : "";
    ui.bar.style.bottom = atTop ? "auto" : "";
  };
  const dodge = ({ bottom, top }) => {
    const { height } = ui.bar.getBoundingClientRect();
    const start = area()?.getBoundingClientRect().top ?? 0;
    const hides = (atTop) => (atTop ? top < start + height + EDGE.px : bottom > innerHeight - height - EDGE.px);
    const atTop = ui.bar.style.top !== "";
    if (hides(atTop) && !hides(!atTop)) stand(!atTop);
  };

  /** Once in a frame, however often the pointer moved. */
  const look = () => {
    frame = undefined;
    if (!on) return;
    const view = front();
    const { px, by } = EDGE;
    const edge = !set.dragging || !pointer ? 0 : pointer.y < px ? -by : pointer.y > innerHeight - px ? by : 0;
    if (edge) {
      view.scroll?.(pointer, edge);
      plan();
    }
    // A new object is a new question: what lies there may have been scrolled or drawn anew.
    if (pointer && !byKeys && set.hover({ ...pointer }) && set.dragging) stale = true;
    draw();
  };
  const plan = () => {
    frame ??= requestAnimationFrame(look);
  };
  /** Something was chosen or taken back. Its words are kept from now on, whatever the page does; steps are too many for that. */
  const settle = (later = 0) => {
    stale = true;
    plan();
    clearTimeout(settling);
    const keep = () => {
      api.passages();
      changed();
    };
    if (later) settling = setTimeout(keep, later);
    else keep();
  };

  /** A block that is not in the page any more: the same one as it stands there now, or at least its passage. */
  const renew = (entry, texts) => {
    const view = set.view.own;
    const { anchor, place, text } = passageOf(entry) ?? {};
    if (!anchor) return;
    const passage = { anchor, place, text };
    const range = find(passage, texts);
    const block = framed(passage) && isHere(passage) ? view.again?.(passage, range) : undefined;
    const same = block && quote(view.quote(block))?.text === text;
    quotes.set(set.replace(entry, same ? block : { ...passage, passage: true, range }), passage);
  };
  /** A page changes by itself, and a document is built while one looks at it: what is chosen is looked for again. */
  const watcher = new MutationObserver(() => {
    const look = () => {
      const began = performance.now();
      const texts = new Map();
      front();
      for (const entry of set.chosen) if (entry.block.passage || isGone(entry)) renew(entry, texts);
      waiting = undefined;
      took = performance.now() - began;
      moved();
    };
    // A large page that changes all the time is left most of its time for itself.
    waiting ??= setTimeout(look, Math.max(100, 10 * took));
  });
  const isGone = ({ block, view }) => view.own.isGone?.(block) === true;

  function start(point) {
    if (on) return;
    set ??= new BlockSet(withPassages(own()));
    ui ??= build();
    on = stale = true;
    ui.layer.hidden = false;
    // Chrome looks at every element again for a new sheet.
    if (document.querySelector("iframe,object,embed"))
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    watcher.observe(document.documentElement, { characterData: true, childList: true, subtree: true });
    for (const element of [document.body, area()?.firstElementChild]) if (element) resized.observe(element);
    pointer = point ?? pointer;
    byKeys = false;
    getSelection()?.removeAllRanges();
    tell("open", "blocks");
    tell("selecting", "on");
    const view = front();
    if (pointer) set.hover(pointer);
    begin(view);
    draw();
  }
  /** A sheet may not have its cells yet when Select is pressed. Try again on the first key. */
  const begin = (view = front()) => {
    if (!set.cursor) set.goTo(view.first?.() ?? firstSeen());
  };
  /** Where the keys begin when no pointer has been there. */
  const firstSeen = () => {
    for (let y = 0.1; y < 1; y += 0.1) {
      const block = set.view.at({ x: innerWidth / 2, y: innerHeight * y });
      if (block) return block;
    }
    return undefined;
  };
  function leave() {
    if (!on) return;
    set.cancel();
    on = false;
    ui.layer.hidden = true;
    watcher.disconnect();
    resized.disconnect();
    clearTimeout(waiting);
    waiting = undefined;
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((one) => one !== sheet);
    tell("open", "");
    tell("selecting", "");
  }
  function clear() {
    set.clear();
    settle();
  }

  const act = {
    pointerdown(event) {
      if (event.button || !event.isPrimary) return;
      move(event);
      front();
      if (set.press(pointer)) stale = true;
      plan();
    },
    pointermove(event) {
      // Chrome says so too when something moved below a pointer that stands still.
      if (pointer && event.clientX === pointer.x && event.clientY === pointer.y) return;
      move(event);
      if (set.dragging && !event.buttons && event.pointerType === "mouse") set.release();
      plan();
    },
    pointerup(event) {
      if (event.button) return;
      move(event);
      if (set.release(pointer)) settle();
    },
    pointercancel() {
      if (set.cancel()) settle();
    },
    keydown(event) {
      const { altKey, ctrlKey, key, metaKey, repeat, shiftKey } = event;
      const way = WAYS[key];
      if (altKey || ctrlKey || metaKey) return false;
      if (way || key === " ") begin();
      if (way) {
        byKeys = true;
        if (!set.move(way, shiftKey)) return true;
        if (shiftKey) settle(SETTLED_MS);
        const { cursor } = set;
        if (!cursor.passage) set.view.own.reveal(cursor, ui.bar.offsetHeight + EDGE.px);
        plan();
      } else if (key === " " && !repeat) {
        byKeys = true;
        if (set.toggle()) settle();
      } else if (key === "Enter" && !repeat) reply("reply");
      else if (key === "Escape" && !repeat) {
        if (set.cancel()) settle();
        else leave();
      } else if (key === "Tab") [...ui.some, ui.done].find((one) => !one.hidden)?.focus();
      else return [" ", "Enter", "Escape"].includes(key);
      return true;
    },
  };
  const move = ({ clientX: x, clientY: y }) => {
    pointer = { x, y };
    byKeys = false;
  };

  /** A document stands below the toolbar of its reader, which goes on working, and so do its keys. */
  const area = () => {
    const view = globalThis.documentView?.();
    return view && (view.root ?? document.querySelector("#stage"));
  };
  const isTool = ({ target }) => !!area() && !area().contains(target);
  const beginsHere = (event) => {
    const { altKey, button: which, target, type } = event;
    return type === "pointerdown" && altKey && !which && !target.closest?.(CONTROLS) && !isTool(event);
  };
  const guard = (event) => {
    if (!event.isTrusted) return;
    if (!outside(event)) {
      // From the bar the keys lead back to the blocks.
      if (!on || writing() || event.type !== "keydown" || !(event.key in WAYS || event.key === "Escape")) return;
      attach().root.activeElement?.blur();
    }
    if (writing() && /^(?:key|before)/.test(event.type)) return;
    if (!on) {
      if (!beginsHere(event)) return;
      start({ x: event.clientX, y: event.clientY });
    }
    const { type } = event;
    const isKey = /^(?:key|before)/.test(type);
    if (isKey ? isTool(event) && event.target.closest?.("input") : isTool(event)) return;
    const used = Object.hasOwn(act, type) ? act[type](event) : undefined;
    // A document has keys of its own, such as those for its size.
    if (isKey && !used && globalThis.documentView) return;
    event.stopImmediatePropagation();
    const { ctrlKey, key = "", metaKey } = event;
    const types = type === "beforeinput" || (key.length === 1 && !ctrlKey && !metaKey) || /^(?:a|Enter)$/i.test(key);
    if (isKey ? used || types : !/^(?:pointer|touch)|contextmenu/.test(type)) event.preventDefault();
  };
  for (const type of `${POINTER} ${MOUSE} ${OTHERS}`.split(" "))
    addEventListener(type, guard, { capture: true, passive: false });
  const moved = () => {
    if (!on) return;
    stale = true;
    plan();
  };
  // Pictures arrive, and a long document learns how high a part is once that comes into view.
  const resized = new ResizeObserver(moved);
  addEventListener("scroll", moved, { capture: true, passive: true });
  addEventListener("resize", moved);

  const passageOf = (entry) => {
    if (entry.block.passage) return entry.block;
    if (!quotes.has(entry)) quotes.set(entry, quote(entry.view.own.quote(entry.block)));
    return quotes.get(entry);
  };
  const api = {
    get on() {
      return on;
    },
    /** Each chosen block as a reply quotes it; what says nothing at all is not among them. */
    passages: () =>
      (set?.chosen ?? []).flatMap((entry) => {
        const passage = passageOf(entry);
        return passage ? [{ anchor: passage.anchor, place: passage.place, text: passage.text }] : [];
      }),
    text: () =>
      api
        .passages()
        .map(({ text }) => text)
        .join("\n\n"),
    /** Chooses the block at the cursor when nothing is chosen yet. */
    some() {
      if (!set.chosen.length) {
        begin();
        if (set.toggle()) settle();
      }
      return api.passages();
    },
    /**
     * Puts the field for the comment in the place of the bar, when it opens at the edge away from the last block: those
     * beside that are the ones one may still want to choose.
     */
    place(box) {
      if (!ui.bar.hidden) {
        const entry = set.chosen.findLast(({ block, view }) => block.passage || view === set.view);
        const last = entry && boxesOf(entry.block, set.view.own).find(isSeen);
        if (last) stand(last.top + last.bottom > innerHeight + (area()?.getBoundingClientRect().top ?? 0));
        ui.bar.hidden = true;
      }
      const { height, width } = box.getBoundingClientRect();
      const atTop = ui.bar.style.top !== "";
      box.style.visibility = "";
      box.style.top = atTop ? ui.bar.style.top : `${Math.max(0, innerHeight - height - BAR_GAP)}px`;
      box.style.left = `${Math.max(0, (innerWidth - width) / 2)}px`;
    },
    start(passages = []) {
      start();
      api.remember(passages);
      if (passages.length) settle();
    },
    /** What was chosen already, also while the mode is off. */
    remember(passages) {
      set ??= new BlockSet(withPassages(own()));
      for (const passage of passages) set.add({ ...passage, passage: true });
    },
    leave,
    clear,
    moved,
  };
  return api;
};
