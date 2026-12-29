/** The function a page's script reports to Pi with; the page itself never sees it. */
export const BINDING = "__piArtifact";

/** The field for a comment has a frame of its own. What is typed there is no business of the page, and gives it no leave. */
export const IN_OUR_FRAME = "globalThis.frameElement?.getRootNode().host?.localName === 'pi-replies'";

interface PageReport {
  type: "send" | "copy" | "open" | "caret" | "toolbar";
  value: string;
}

/**
 * Runs in every document before the page's own code. `artifact.send()` is the one thing it adds; the rest makes ordinary
 * pages work where there is no browser window: copy buttons, links that leave the page, and saved localStorage.
 * Whether a report counts is decided outside the page, where the user's clicks and keys come from. WebRTC is taken away:
 * it asks no policy and goes through a proxy.
 */
const SCRIPT = String.raw`(state => {
  const post = globalThis.__piArtifact;
  delete globalThis.__piArtifact;
  if (${IN_OUR_FRAME}) return;
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) delete globalThis[name];
  if (typeof post !== 'function') return;
  const tell = (type, value) => post(JSON.stringify({ type, value }));
  const define = (target, name, value) => Object.defineProperty(target, name, { configurable: true, writable: true, value });
  define(globalThis, 'artifact', Object.freeze({
    send: value => tell('send', typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? String(value)),
  }));
  define(globalThis, 'open', url => {
    const address = new URL(url, location.href);
    if (address.origin !== location.origin) tell('open', address.href);
    else if (address.href !== location.href) location.href = address.href;
    return null;
  });
  if (navigator.clipboard) {
    define(navigator.clipboard, 'writeText', async text => { tell('copy', String(text)); });
    define(navigator.clipboard, 'write', async items => {
      const item = [...items].find(entry => entry.types.includes('text/plain'));
      if (!item) throw new DOMException('Only text can be copied from here.', 'NotAllowedError');
      tell('copy', await (await item.getType('text/plain')).text());
    });
  }
  addEventListener('copy', event => {
    const text = event.clipboardData?.getData('text/plain') || String(getSelection() ?? '');
    if (text) tell('copy', text);
  });
  addEventListener('click', event => {
    const link = event.composedPath().find(node => node instanceof HTMLAnchorElement && node.href);
    if (!link || event.defaultPrevented || link.hasAttribute('download')) return;
    const url = new URL(link.href, location.href);
    if (['https:', 'http:', 'mailto:'].includes(url.protocol) && url.origin !== location.origin) {
      event.preventDefault();
      tell('open', url.href);
    } else if (link.target === '_blank') {
      event.preventDefault();
      location.href = url.href;
    }
  });
  // Chrome stops what plays when the viewer is put away, and leaves it at that.
  let playing = [];
  document.addEventListener('freeze', () => { playing = [...document.querySelectorAll('video,audio')].filter(media => !media.paused); });
  document.addEventListener('resume', () => { for (const media of playing.splice(0)) media.play().catch(() => {}); });
  addEventListener('pi:toolbar', event => tell('toolbar', event.detail === true ? 'open' : ''));
  const measure = document.createElement('canvas').getContext('2d');
  const caret = () => {
    const field = document.activeElement;
    // The field for a comment says itself where its cursor is.
    if (field?.localName === 'pi-replies') return;
    let box;
    if (field && 'selectionEnd' in field && typeof field.value === 'string') {
      const area = field.getBoundingClientRect(), style = getComputedStyle(field), line = field.value.slice(0, field.selectionEnd ?? undefined).split('\n');
      measure.font = style.font;
      const width = parseFloat(style.paddingLeft) + measure.measureText(line.at(-1)).width - field.scrollLeft;
      const height = field instanceof HTMLTextAreaElement ? parseFloat(style.paddingTop) + (parseFloat(style.lineHeight) || 20) * (line.length - 0.5) - field.scrollTop : area.height / 2;
      box = [area.left + Math.max(0, Math.min(width, area.width)), area.top + Math.max(0, Math.min(height, area.height))];
    } else if (field?.isContentEditable) {
      // A newly focused, empty field may not even have a range yet.
      const selection = getSelection();
      const rect = (selection?.rangeCount ? selection.getRangeAt(0).getClientRects()[0] : undefined) ?? field.getBoundingClientRect();
      box = [rect.left, rect.top + rect.height / 2];
    }
    tell('caret', box ? box.map(Math.round).join(',') : field && field !== document.body ? 'field' : '');
  };
  // A key can follow the click before a page's timers run. Report a change of field in the click itself.
  for (const name of ['focusin', 'focusout']) document.addEventListener(name, caret, true);
  for (const name of ['selectionchange', 'input']) document.addEventListener(name, () => setTimeout(caret, 0), true);
  try {
    if (!localStorage.length) for (const [name, value] of Object.entries(state)) localStorage.setItem(name, value);
  } catch { /* A sandboxed frame has no storage. */ }
})`;

export function pageScript(state: Readonly<Record<string, string>>): string {
  return `${SCRIPT}(${JSON.stringify(state)})`;
}

export function pageReport(payload: unknown): PageReport | undefined {
  if (typeof payload !== "string" || payload.length > 1_000_000) return undefined;
  try {
    const { type, value } = JSON.parse(payload) as Partial<PageReport>;
    return (type === "send" || type === "copy" || type === "open" || type === "caret" || type === "toolbar") &&
      typeof value === "string"
      ? { type, value }
      : undefined;
  } catch {
    return undefined;
  }
}

/** What the scripts below share. They run in a world of their own, where nothing a page redefined applies. */
const LOOK = String.raw`
  const drawn = 'img,svg,canvas,video,audio,iframe,object,embed,button,input,select,textarea,progress,meter,hr';
  /** The closest element that fits, also around the shadow tree the node is in. */
  const closest = (node, selector) => node && (node.closest(selector) ?? closest(node.getRootNode().host, selector));
  const visible = node => node.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  /** Whether a box can be seen: it has a background, a border or a shadow. */
  const painted = node => {
    const style = getComputedStyle(node);
    return style.backgroundImage !== 'none' || style.boxShadow !== 'none' || !/^rgba\(.*, 0\)$|\/ 0\)$/.test(style.backgroundColor)
      || ['Top', 'Right', 'Bottom', 'Left'].some(side => parseFloat(style['border' + side + 'Width']) > 0);
  };`;

/**
 * The lowest edge in the window that something visible reaches, in CSS pixels. The end of the body is not it: a toolbar, a
 * board or a canvas that is positioned lies outside the body's box.
 */
export const EXTENT = String.raw`(() => {${LOOK}
  let end = document.body?.getBoundingClientRect().bottom ?? 0;
  const look = root => {
    for (const node of root?.querySelectorAll('*') ?? []) {
      if (end >= innerHeight) return;
      const { top, bottom, left, right } = node.getBoundingClientRect();
      if (bottom > end && bottom > top && right > left && top < innerHeight && left < innerWidth && right > 0
        && (node.matches(drawn) || painted(node)) && visible(node)) end = bottom;
      look(node.shadowRoot);
    }
  };
  look(document.body);
  return end;
})()`;

export interface Hit {
  x: number;
  y: number;
  /** The address of a link one can see there, and the address as the page has it. */
  link?: string;
  written?: string;
  filled: boolean;
}

/**
 * The point to press inside a terminal cell, and what is there. A cell is wider and taller than many controls, so when its
 * center misses, the nearest of a few other points that hits something to operate is used. A label is no such thing:
 * pressing it works for a checkbox, but a slider beside it has to be hit itself. The point is a whole pixel: Chrome presses
 * at a fraction of one but drags from the pixel, and where the two are on different letters nothing gets selected.
 */
export const AIM = String.raw`((x, y, width, height) => {${LOOK}
  const control = ':is(a[href],button,input,select,textarea,summary,option,[role=button],[role=checkbox],[role=radio],[role=switch],[role=slider],[role=tab],[role=menuitem],[role=option],[contenteditable],[draggable=true],[onclick]):not(html,body)';
  const w = width * 0.45, h = height * 0.45;
  const at = (px, py, root = document) => {
    const node = root.elementFromPoint(px, py), inner = node?.shadowRoot && at(px, py, node.shadowRoot);
    return inner || node;
  };
  const operable = node => Boolean(node && (closest(node, control) || getComputedStyle(node).cursor === 'pointer'));
  const points = [[0, 0], [0, -h], [0, h], [-w, 0], [w, 0], [-w, -h], [w, -h], [-w, h], [w, h]].map(([dx, dy]) => [Math.round(x + dx), Math.round(y + dy)]);
  const [px, py] = points.find(point => operable(at(...point))) ?? points[0];
  const node = at(px, py);
  if (!node) return { x: px, y: py, filled: false };
  const range = document.createRange();
  const text = [...node.childNodes].some(child => {
    if (child.nodeType !== 3 || !child.data.trim()) return false;
    range.selectNode(child);
    return [...range.getClientRects()].some(box => box.left < px + w && box.right > px - w && box.top < py + h && box.bottom > py - h);
  });
  // An icon or a color is an element without others in it.
  const mark = !node.childElementCount && node !== document.body && node !== document.documentElement
    && (painted(node) || ['::before', '::after'].some(part => !['none', 'normal', '""'].includes(getComputedStyle(node, part).content)));
  const link = closest(node, 'a[href]');
  const seen = link && visible(node) && Boolean(link.textContent.trim() || link.querySelector(drawn) || painted(link));
  return { x: px, y: py, filled: Boolean(text || mark || operable(node) || closest(node, drawn)),
    ...(seen ? { link: URL.parse(link.href.baseVal ?? link.href, document.baseURI)?.href, written: link.getAttribute('href') ?? undefined } : {}) };
})`;

/** Lets a press on selected text begin a new selection. Chrome would drag the text away, which a terminal has no use for. */
export const RESELECT = String.raw`((x, y) => {
  const selection = getSelection(), caret = document.caretPositionFromPoint?.(x, y);
  if (!caret || !selection?.rangeCount || selection.isCollapsed) return;
  if (selection.getRangeAt(0).comparePoint(caret.offsetNode, caret.offset) === 0) selection.removeAllRanges();
})`;

/** Fonts, then two frames, and what a page starts right after its load event. */
export const DRAWN = `Promise.race([
  document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))),
  new Promise((done) => setTimeout(done, 1500)),
]).then(() => new Promise((done) => setTimeout(done, 150)))`;
export interface PageDescription {
  readonly width: number;
  readonly height: number;
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly text: string;
}

export const DESCRIPTION = `({
  contentWidth: document.documentElement.scrollWidth,
  contentHeight: document.documentElement.scrollHeight,
  text: (document.body?.innerText ?? "").slice(0, 1500),
})`;
