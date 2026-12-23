import { getNativeClipboard, TuiAltScreen } from "@earendil-works/pi-tui";
import { patchMethods, type MethodPatch } from "./patch.ts";

/** Private members of Pi's fullscreen screen, which opens the link under a click with the system. */
interface LinkScreen {
  openUrl?: (url: string) => void;
  handleSelectionMouseEvent(event: unknown): void;
}

/** Takes a click on a link; false leaves it to Pi. `outside` says that Command was held. */
type LinkHandler = (url: string, outside: boolean) => boolean;

/**
 * Whether Command is held (Control outside macOS). A terminal opens a link on Command+click by itself; one that passes the
 * click on does not say which keys were down, so the system is asked.
 */
export function modifierHeld(): boolean {
  // SAFETY: Pi's platform helper has more methods than the clipboard's type names; this one is checked before its use.
  const helper = getNativeClipboard() as { isModifierPressed?: (name: "command" | "control") => boolean } | undefined;
  try {
    return helper?.isModifierPressed?.(process.platform === "darwin" ? "command" : "control") === true;
  } catch {
    return false;
  }
}

/**
 * Hears the clicks on links in fullscreen mode, where Pi has the mouse. It sits on the class, not on a screen: Pi makes a
 * new screen for every change of mode, and hands extensions a stand-in from which no method can be taken back.
 */
export function hearLinkClicks(handle: LinkHandler, outside: () => boolean = modifierHeld): MethodPatch | undefined {
  // SAFETY: private members of the class; patchMethods checks the method, and the callback is used only if it is there.
  const prototype = TuiAltScreen.prototype as unknown as LinkScreen;
  return patchMethods(prototype, { owner: "links" }, (native) => ({
    handleSelectionMouseEvent(event) {
      const { openUrl } = this;
      if (openUrl) this.openUrl = (url) => void (handle(url, outside()) || openUrl(url));
      try {
        native.handleSelectionMouseEvent.call(this, event);
      } finally {
        if (openUrl) this.openUrl = openUrl;
      }
    },
  }));
}
