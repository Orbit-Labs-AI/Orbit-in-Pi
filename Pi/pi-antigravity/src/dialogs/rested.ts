import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";

type Custom = ExtensionUIContext["custom"];
type View = Awaited<ReturnType<Parameters<Custom>[0]>>;

/** Longer than between two keys or clicks, and shorter than it takes to read a question and answer it. */
const REST_MS = 500;

/**
 * Pi's interface for one request of AGY's, which can come while the user types or clicks. Until keys and buttons have
 * rested once, its panels take only Escape: what was meant for something else must not grant or answer anything.
 */
export function restedUi(ui: ExtensionUIContext): ExtensionUIContext {
  let last: number | undefined;
  let hasRested = false;
  const counts = (): boolean => {
    const now = performance.now();
    hasRested ||= last !== undefined && now - last >= REST_MS;
    last = now;
    return hasRested;
  };
  const guarded = (view: View): View => {
    last ??= performance.now();
    const { handleInput, handleMouse } = view;
    return Object.assign(view, {
      handleInput: (data: string): void => {
        if (counts() || matchesKey(data, "escape")) handleInput?.call(view, data);
      },
      // Without its press a click runs nothing. Moving and scrolling decide nothing.
      handleMouse: (event: TuiMouseEvent): TuiMouseEventResult | undefined =>
        event.type === "press" && !counts() ? { handled: true, render: false } : handleMouse?.call(view, event),
    });
  };
  const custom: Custom = (factory, options) =>
    ui.custom((...given) => {
      const view = factory(...given);
      return view instanceof Promise ? view.then(guarded) : guarded(view);
    }, options);
  return Object.create(ui, { custom: { value: custom } }) as ExtensionUIContext;
}
