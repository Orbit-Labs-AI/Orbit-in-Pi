/**
 * Where the user is in a page, said a moment after it changed, and the way back there in a new window with the same file.
 * It runs before the page's own code, in a page that brings any in a world of its own.
 */
globalThis.piSpot = (post) => {
  const QUIET_MS = 300;
  /** A page can build itself for a while after it was loaded. */
  const LOOK = { everyMs: 100, times: 40, still: 5 };
  const MOST = 8;
  const tell = (message) => post(JSON.stringify(message));
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  /** A document knows its own places, such as a page, a sheet or a line. */
  const view = () => globalThis.documentView?.();
  const scrolled = new Set();
  let timer;
  /** Where the page is going back to. What the user does meanwhile is worth more. */
  let wanted;

  const pathOf = (element) => {
    const path = [];
    for (let node = element; node.parentElement; node = node.parentElement)
      path.unshift([...node.parentElement.children].indexOf(node));
    return path;
  };
  const elementAt = (path) => path.reduce((node, index) => node?.children[index], document.documentElement);

  /** As shares of what there is to scroll, which another width changes the least. */
  const here = () =>
    view()?.spot ??
    [...scrolled]
      .filter((element) => element.isConnected && (element.scrollTop || element.scrollLeft))
      .map((element) => ({
        path: pathOf(element),
        top: element.scrollTop / element.scrollHeight,
        left: element.scrollLeft / element.scrollWidth,
      }));

  const moved = ({ target, type }) => {
    if (type === "scroll" && !view()) {
      const element = target === document ? document.scrollingElement : target;
      scrolled.delete(element);
      if (element) scrolled.add(element);
      if (scrolled.size > MOST) scrolled.delete(scrolled.values().next().value);
    }
    clearTimeout(timer);
    timer = setTimeout(() => wanted === undefined && tell({ spot: here() }), QUIET_MS);
  };
  addEventListener("scroll", moved, { capture: true, passive: true });
  addEventListener("pi:moved", moved);
  for (const name of ["mousedown", "keydown", "wheel"])
    addEventListener(name, () => (wanted = undefined), { capture: true, passive: true });
  addEventListener("DOMContentLoaded", () => tell({ ready: true }));

  /** Says whether everything stands where it should, as far as it is there by now. */
  const scrollTo = (spots) => {
    let still = true;
    for (const { left, path, top } of spots) {
      const element = elementAt(path);
      if (!element) return false;
      const before = [element.scrollTop, element.scrollLeft];
      element.scrollTo({ behavior: "instant", left: left * element.scrollWidth, top: top * element.scrollHeight });
      still &&= Math.abs(element.scrollTop - before[0]) < 1 && Math.abs(element.scrollLeft - before[1]) < 1;
    }
    return still;
  };

  const inDocument = async (spot) => {
    await globalThis.documentVisible;
    if (wanted !== spot) return;
    // Source, Text and the sortable table of a sheet have places of their own, unrelated to the preview.
    if (view()?.layer !== spot.layer && view()?.other) {
      view().other(spot);
      for (let i = 0; i < LOOK.times && wanted === spot && view()?.layer !== spot.layer; i++) await pause(LOOK.everyMs);
    }
    const shown = view();
    if (wanted !== spot || !shown?.goBack || shown.layer !== spot.layer) return;
    await shown.goBack(spot);
    // More of a large document can come in above it.
    if (shown.settled) {
      await shown.settled;
      if (wanted === spot && shown === view()) await shown.goBack(spot);
    }
  };

  return {
    async goBack(spot) {
      wanted = spot;
      try {
        if (!Array.isArray(spot)) await inDocument(spot);
        else
          for (let i = 0, still = 0; wanted === spot && i < LOOK.times && still < LOOK.still; i++) {
            still = scrollTo(spot) ? still + 1 : 0;
            await pause(LOOK.everyMs);
          }
      } finally {
        if (wanted === spot) wanted = undefined;
      }
    },
  };
};
