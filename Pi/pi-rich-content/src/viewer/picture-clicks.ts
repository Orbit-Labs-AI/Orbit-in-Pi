import { Image, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { patchMethods, type MethodPatch } from "../host/patch.ts";

/** Private members of Pi's Image component, checked on every click. */
interface PictureInternal {
  readonly base64Data?: unknown;
  readonly mimeType?: unknown;
  readonly cachedLines?: readonly string[];
  handleMouse?(event: TuiMouseEvent): TuiMouseEventResult | undefined;
}

/**
 * Makes every picture in Pi's transcript open with a click, whichever tool or message shows it. Pi's component hears no
 * mouse of its own; if it ever does, or another extension makes it, this stays out of the way.
 */
export function hearPictureClicks(open: (data: string, mimeType: string) => boolean): MethodPatch | undefined {
  // SAFETY: private fields of the class, read below only as far as they are strings.
  const prototype = Image.prototype as unknown as PictureInternal;
  return patchMethods(prototype, { owner: "pictures", adds: ["handleMouse"] }, () => ({
    handleMouse(event) {
      const { base64Data, cachedLines, mimeType } = this;
      if (event.type !== "click" || event.button !== "left") return undefined;
      if (typeof base64Data !== "string" || typeof mimeType !== "string") return undefined;
      // The component is as wide as the chat; only the cells its picture covers count.
      const columns = Number(/^\x1b_G[^;]*\bc=(\d+)/.exec(cachedLines?.[0]?.slice(0, 200) ?? "")?.[1] ?? 0);
      return event.x < columns && open(base64Data, mimeType) ? { handled: true } : undefined;
    },
  }));
}
