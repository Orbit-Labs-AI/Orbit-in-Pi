/** Goes to a passage as soon as it is drawn, and selects it, which shows it and lets one answer to it again. */
globalThis.piReveal = ({ approach, find, rects }, { color, lost }) => {
  /** A large document takes a while to open, and then to draw the page somebody wants to see. */
  const ARRIVAL = { everyMs: 100, opened: 100, drawn: 30 };
  /** What the user does meanwhile is worth more. */
  let wanted;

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
      if (range.segments) color(range.segments);
      else getSelection().addRange(range);
    }
    if (range || (there && rects(wanted).length)) wanted = undefined;
    else if (left) setTimeout(go, ARRIVAL.everyMs, there, left - 1);
    else {
      wanted = undefined;
      lost();
    }
  };
  for (const name of ["mousedown", "keydown", "wheel"])
    addEventListener(name, () => (wanted = undefined), { capture: true, passive: true });

  return (passage) => {
    wanted = passage;
    go();
  };
};
