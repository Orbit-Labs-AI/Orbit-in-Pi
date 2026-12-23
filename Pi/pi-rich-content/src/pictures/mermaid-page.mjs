import { randomBytes } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { cameraGeometry } from "./visual-geometry.mjs";
import { frameFromPng, VISUAL_ERROR } from "./visual-raster.mjs";

export const MERMAID_LIMITS = Object.freeze({
  sourceChars: 64_000,
  edges: 1000,
  vectorPrimitives: 1000,
  domNodes: 20_000,
  svgChars: 1_000_000,
  bundleBytes: 16_000_000,
  naturalSide: 10_000_000,
});
const fail = (cause) => {
  throw new Error(VISUAL_ERROR, { cause });
};

/** Reject active resource syntax, not Mermaid's normal shape/label grammar.
 * Secure config keys are additionally pinned recursively by Mermaid itself. */
export function safeMermaidSource(source) {
  if (
    typeof source !== "string" ||
    !source.trim() ||
    source.length > MERMAID_LIMITS.sourceChars ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(source) ||
    /<\s*\/?\s*(?:script|iframe|object|embed|style|link|img|image|video|audio|source|svg|math|a|input|button|form|meta|base)\b/i.test(
      source,
    ) ||
    /\bon[a-z]+\s*=|(?:javascript|vbscript|file|blob|data)\s*:|@import\b|@font-face\b|url\s*\(/i.test(source) ||
    /(?:^|[;\n])\s*(?:click|callback|link)\s/i.test(source) ||
    /\b(?:img|icon)\s*:/i.test(source)
  )
    fail("unsafe");
  return source;
}

/** Mermaid's strict configuration; the secure list pins these keys against diagram directives. */
function mermaidConfig(theme) {
  return {
    startOnLoad: false,
    securityLevel: "strict",
    logLevel: 5,
    maxTextSize: MERMAID_LIMITS.sourceChars,
    maxEdges: MERMAID_LIMITS.edges,
    suppressErrorRendering: true,
    theme: theme === "dark" ? "dark" : "default",
    fontFamily: "Arial, sans-serif",
    deterministicIds: true,
    deterministicIDSeed: "rich-visual",
    themeCSS: "",
    dompurifyConfig: {},
    secure: [
      "secure",
      "securityLevel",
      "startOnLoad",
      "maxTextSize",
      "maxEdges",
      "suppressErrorRendering",
      "dompurifyConfig",
      "themeCSS",
      "fontFamily",
      "altFontFamily",
      "themeVariables",
      "logLevel",
      "deterministicIds",
      "deterministicIDSeed",
    ],
  };
}

async function mountDiagram({ source, config, limits }) {
  const mermaid = globalThis.mermaid;
  mermaid.initialize(config);
  const stage = document.getElementById("stage");
  stage.style.width = "1024px";
  stage.style.height = "768px";
  stage.replaceChildren();
  const rendered = await mermaid.render("richVisualDiagram", source, stage);
  if (rendered.diagramType === "error" || rendered.svg.length > limits.svgChars) throw new Error("Invalid visual.");
  // Mermaid emits HTML void tags in foreignObject; parsing as XML drops those labels.
  const parsed = new DOMParser().parseFromString(rendered.svg, "text/html");
  const svg = parsed.body.firstElementChild;
  if (
    !svg ||
    svg.localName !== "svg" ||
    parsed.body.childElementCount !== 1 ||
    svg.querySelectorAll("*").length > limits.domNodes ||
    svg.querySelectorAll("path,line,polyline").length > limits.vectorPrimitives
  )
    throw new Error("Invalid visual.");
  // Defense in depth after Mermaid's strict DOMPurify pass. Keep HTML
  // labels/foreignObject, titles and local marker references intact.
  for (const node of svg.querySelectorAll(
    "script,iframe,object,embed,image,img,video,audio,source,link,meta,base,form,input,button,animate,animateMotion,animateTransform,set",
  ))
    node.remove();
  for (const node of [svg, ...svg.querySelectorAll("*")]) {
    for (const attr of Array.from(node.attributes)) {
      if (
        /^on/i.test(attr.name) ||
        (/^(?:href|xlink:href|src|action|formaction)$/i.test(attr.name) && !/^#[\w:.-]+$/.test(attr.value))
      )
        node.removeAttribute(attr.name);
    }
  }
  const original = svg.viewBox.baseVal;
  const originalBox = [original.x, original.y, original.width, original.height];
  svg.setAttribute("width", "1024");
  svg.setAttribute("height", "768");
  svg.style.cssText = "display:block;max-width:none;width:1024px;height:768px;overflow:hidden";
  stage.replaceChildren(document.importNode(svg, true));
  return { originalBox, type: rendered.diagramType };
}

async function measureDiagram({ originalBox, type, limits }) {
  const stage = document.getElementById("stage");
  const live = stage.firstElementChild;
  await document.fonts.ready;
  const boxes = [originalBox];
  const bbox = live.getBBox();
  boxes.push([bbox.x, bbox.y, bbox.width, bbox.height]);
  // HTML labels and titles can extend beyond both the declared viewBox and getBBox().
  const inverse = live.getScreenCTM().inverse();
  for (const node of live.querySelectorAll("foreignObject,text")) {
    const rect = node.getBoundingClientRect();
    const a = new DOMPoint(rect.left, rect.top).matrixTransform(inverse);
    const b = new DOMPoint(rect.right, rect.bottom).matrixTransform(inverse);
    boxes.push([a.x, a.y, b.x - a.x, b.y - a.y]);
  }
  const valid = boxes.filter((box) => box.every(Number.isFinite) && box[2] > 0 && box[3] > 0);
  if (!valid.length) throw new Error("Invalid visual.");
  const x = Math.min(...valid.map((b) => b[0])) - 8,
    y = Math.min(...valid.map((b) => b[1])) - 8;
  const width = Math.max(...valid.map((b) => b[0] + b[2])) + 8 - x;
  const height = Math.max(...valid.map((b) => b[1] + b[3])) + 8 - y;
  if (width > limits.naturalSide || height > limits.naturalSide) throw new Error("Invalid visual.");
  const result = { svg: live.outerHTML, x, y, width, height, type };
  if (result.svg.length > limits.svgChars) throw new Error("Invalid visual.");
  stage.replaceChildren();
  return result;
}

export async function loadMermaid(page, path) {
  const nonce = randomBytes(24).toString("base64");
  await page.setContent(
    `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'none'; font-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'"><style>html,body{margin:0;overflow:hidden;background:transparent}*{animation:none!important;transition:none!important}#stage{width:1024px;height:768px;overflow:hidden}#stage>div>svg{max-width:1024px!important;max-height:768px!important}</style></head><body><div id="stage"></div></body></html>`,
  );
  if ((await stat(path)).size > MERMAID_LIMITS.bundleBytes) fail();
  const bundle = await readFile(path, "utf8");
  // Only the pinned bundle enters a script. Pass source as data, never as executable text.
  await page.evaluate(
    ({ bundle, nonce }) => {
      // No untrusted callbacks are bound, but also deny popup creation at the
      // page boundary so a future renderer cannot race target interception.
      Object.defineProperty(globalThis, "open", { value: () => null, writable: false, configurable: false });
      document.addEventListener("click", (event) => event.preventDefault(), true);
      document.addEventListener("submit", (event) => event.preventDefault(), true);
      const script = document.createElement("script");
      script.nonce = nonce;
      script.textContent = bundle;
      document.head.append(script);
      script.remove();
    },
    { bundle, nonce },
  );
}

export async function layoutDiagram(page, request) {
  await page.setViewport({ width: 1024, height: 768, deviceScaleFactor: 1 });
  const mounted = await page.evaluate(mountDiagram, {
    source: request.source,
    config: mermaidConfig(request.theme),
    limits: MERMAID_LIMITS,
  });
  return page.evaluate(measureDiagram, { ...mounted, limits: MERMAID_LIMITS });
}

export async function drawDiagram(page, request, layout) {
  const view = cameraGeometry(
    layout.width,
    layout.height,
    request.widthPx,
    request.heightPx,
    request.zoom,
    request.centerX,
    request.centerY,
  );
  await page.setViewport({ width: request.widthPx, height: request.heightPx, deviceScaleFactor: 1 });
  await page.evaluate(
    ({ svg, x, y, view }) => {
      const stage = document.getElementById("stage");
      const parsed = new DOMParser().parseFromString(svg, "text/html");
      const root = parsed.body.firstElementChild;
      // The SVG camera changes, never a huge CSS surface or scaled screenshot.
      root.setAttribute(
        "viewBox",
        `${x - view.x / view.scale} ${y - view.y / view.scale} ${view.widthPx / view.scale} ${view.heightPx / view.scale}`,
      );
      root.setAttribute("preserveAspectRatio", "none");
      root.setAttribute("width", String(view.widthPx));
      root.setAttribute("height", String(view.heightPx));
      root.style.cssText = `display:block;max-width:none;width:${view.widthPx}px;height:${view.heightPx}px;overflow:hidden`;
      stage.style.width = `${view.widthPx}px`;
      stage.style.height = `${view.heightPx}px`;
      stage.replaceChildren(document.importNode(root, true));
    },
    { svg: layout.svg, x: layout.x, y: layout.y, view },
  );
  const png = await page.screenshot({ type: "png", omitBackground: true, captureBeyondViewport: false });
  await page.evaluate(() => document.getElementById("stage").replaceChildren());
  return frameFromPng(png, request, view);
}
