import { isRecord } from "../kit/json.ts";
import type { UserGestures } from "./gestures.ts";
import { AIM, IN_OUR_FRAME } from "./page-script.ts";
import type { PageSession } from "./page-session.ts";

export const WINDOW_INPUT = "__piWindowInput";
const WORLD = "pi-window";

// Only a browser event in our isolated world can spend a gesture. A page cannot call its binding.
const INPUT = `(() => {
  if (${IN_OUR_FRAME}) return;
  const hit = ${AIM};
  const post = globalThis.${WINDOW_INPUT};
  addEventListener("pointerdown", event => {
    if (event.isTrusted && event.button === 0)
      post(JSON.stringify(hit(event.clientX, event.clientY, 1, 1)));
  }, true);
  addEventListener("keydown", event => {
    if (event.isTrusted && !event.repeat && (event.target.matches("textarea,input,button,select") || event.target.isContentEditable))
      post('{"filled":true}');
  }, true);
})()`;

export async function hearWindow(session: PageSession): Promise<void> {
  await session.call("Runtime.addBinding", { name: WINDOW_INPUT, executionContextName: WORLD });
  await session.call("Page.addScriptToEvaluateOnNewDocument", { worldName: WORLD, source: INPUT });
}

export function windowGesture(gestures: UserGestures, payload: unknown): void {
  if (typeof payload !== "string" || payload.length > 64_000) return;
  let hit: unknown;
  try {
    hit = JSON.parse(payload);
  } catch {
    return;
  }
  if (!isRecord(hit) || typeof hit.filled !== "boolean") return;
  gestures.begin(
    Promise.resolve({
      filled: hit.filled,
      ...(typeof hit.link === "string" ? { link: hit.link } : {}),
      ...(typeof hit.written === "string" ? { written: hit.written } : {}),
    }),
  );
}

export function windowSize(session: PageSession): Promise<[number, number, number]> {
  return session.inspect("[innerWidth,innerHeight,devicePixelRatio]");
}
