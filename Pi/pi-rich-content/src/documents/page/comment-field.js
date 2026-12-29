/**
 * The field for a comment, in a frame of its own. In the document of a page any script can write into the field that has the
 * keyboard, read what is selected there and hear an input method, also where it cannot see that field. Of a frame inside our
 * closed bar it does not even know.
 */
globalThis.piCommentField = (css, { heard, lost }) => {
  const LABEL = "Your comment";
  /** Of the height of the window. */
  const MOST = 0.4;
  const FIELDS = "input,select,textarea,[contenteditable]";
  const frame = Object.assign(document.createElement("iframe"), { title: LABEL });
  let field;
  /** The page may throw the bar out, and a frame that comes back into it is empty. */
  let words = "";
  /** The user takes the keyboard elsewhere right now. */
  let byHand = false;

  const fit = () => {
    field.style.maxHeight = `${Math.round(innerHeight * MOST)}px`;
    frame.style.height = `${field.offsetHeight}px`;
  };
  const wrote = () => {
    words = field.value;
    fit();
  };
  const isInField = (event) => !!event.composedPath()[0]?.closest?.(FIELDS);
  const hand = (event) => {
    if (!event.isTrusted || !(event.key === "Tab" || isInField(event))) return;
    byHand = true;
    setTimeout(() => (byHand = false));
  };
  addEventListener("mousedown", hand, true);
  /** Whoever else took the keyboard would get the words that are typed for this field. A script is done before the next key. */
  const left = () => byHand || queueMicrotask(lost);

  return {
    frame,
    focus() {
      frame.contentWindow.focus();
      field.focus({ preventScroll: true });
    },
    /** Hidden, a frame would keep the keyboard. */
    blur() {
      frame.blur();
      globalThis.focus();
    },
    /** Makes the field, once its frame stands in the page. */
    mount() {
      const { contentDocument: inside, contentWindow: view } = frame;
      if (field?.ownerDocument === inside) return;
      const sheet = new view.CSSStyleSheet();
      sheet.replaceSync(css);
      inside.adoptedStyleSheets = [sheet];
      field = Object.assign(inside.createElement("textarea"), { rows: 3, placeholder: LABEL, ariaLabel: LABEL });
      inside.body.append(field);
      field.value = words;
      view.addEventListener("input", wrote, true);
      view.addEventListener("keydown", hand, true);
      for (const name of ["keydown", "keyup", "input"]) view.addEventListener(name, heard, true);
      view.addEventListener("blur", left);
    },
    /** A press may take the keyboard to a field of the page, and nowhere else. */
    isInField,
    /** Whether an event is one of its own. */
    holds: ({ currentTarget }) => currentTarget !== null && currentTarget === frame.contentWindow,
    get selected() {
      return words.slice(field.selectionStart, field.selectionEnd);
    },
    get text() {
      return words;
    },
    set text(text) {
      field.value = text;
      wrote();
    },
  };
};
