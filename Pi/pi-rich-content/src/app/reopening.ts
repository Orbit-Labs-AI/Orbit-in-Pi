import type { SessionScope } from "../host/scope.ts";
import { RexClient } from "../kit/rex/client.ts";
import { isLeftOver } from "../kit/rex/leftover.ts";
import { errorMessage } from "../kit/text.ts";
import { exec, PANE_PROGRAM } from "../pane/exec.ts";
import { placeFor, SplitUnavailable, type Place } from "../pane/place.ts";
import { fitsBeside } from "../viewer/display.ts";
import type { LeftView, SavedView } from "../viewer/saved-view.ts";

interface Host {
  readonly scope: SessionScope;
  readonly saved: SavedView;
  /** Something is open or opening already: the user was faster. */
  busy(): boolean;
  /** Opens it in this place; false if it is not there any more. */
  open(left: LeftView, place: Place): Promise<boolean>;
}

const IN_PLACE: Place = { place: "pane", driver: "Rex", reason: "Rex split with Kitty graphics" };

/**
 * Brings back what a session had in view when it ended. It stands beside the chat and leaves the keyboard at the prompt:
 * where it would cover the chat it waits for more room, and no window opens that the user did not have.
 */
export class Reopening {
  readonly #host: Host;
  #begun = false;
  #waiting: LeftView | undefined;

  constructor(host: Host) {
    this.#host = host;
  }

  /** Pi has drawn a frame. The first one says that it is there, and later ones whether there is room by now. */
  drawn(): void {
    if (!this.#begun) {
      this.#begun = true;
      setImmediate(() => void this.#begin());
    } else if (this.#waiting && this.#hasRoom) {
      const left = this.#waiting;
      this.#waiting = undefined;
      setImmediate(() => void this.#bringBack(left));
    }
  }

  get #hasRoom(): boolean {
    return fitsBeside(this.#host.scope.surface.screen?.terminal.columns);
  }

  async #begin(): Promise<void> {
    const { saved, scope } = this.#host;
    if (!scope.enabled || !scope.surface.showImages) return;
    const left = await saved.left();
    if (left) await this.#bringBack(left);
  }

  async #bringBack(left: LeftView): Promise<void> {
    const { busy, saved, scope } = this.#host;
    const { block = "", ...stand } = left.stand;
    const rex = block ? RexClient.fromEnvironment(exec) : undefined;
    const old = rex && (await isLeftOver(rex, block, PANE_PROGRAM)) ? rex : undefined;
    try {
      if (!scope.live || busy()) return;
      const opened = old
        ? this.#open(left, IN_PLACE)
        : this.#open({ ...left, stand }, placeFor(scope, undefined, stand.place));
      if (!(await opened)) saved.keep();
    } catch (error) {
      scope.notify(errorMessage(error, "The viewer could not come back."), "warning");
    } finally {
      // What a restart of Rex left has been replaced by now, or serves nobody.
      if (old && (await isLeftOver(old, block, PANE_PROGRAM, "again")))
        await old.run(["block", "close", block]).catch(() => undefined);
    }
  }

  /** What cannot be shown here and now stays remembered, for a wider window or another terminal. */
  async #open(left: LeftView, place: Place): Promise<boolean> {
    const { open, scope } = this.#host;
    if (place.place === "window" && left.stand.place !== "window") return true;
    if (place.place === "dock" && !this.#hasRoom) {
      this.#waiting = left;
      return true;
    }
    try {
      return await open(left, place);
    } catch (error) {
      if (!(error instanceof SplitUnavailable) || place.place !== "pane") throw error;
      return this.#open(left, placeFor(scope, error.message, "pane"));
    }
  }
}
