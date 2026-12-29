import { matchesKey, type KeyId } from "@earendil-works/pi-tui";

export function togglesViewer(data: string, shortcut: string): boolean {
  // SAFETY: the setting accepts only modifiers with one key, which is what a KeyId is.
  return !!shortcut && matchesKey(data, shortcut as KeyId);
}

/** What a key of the viewer can ask of it. */
interface Commanded {
  leave(): void;
  step(by: number): void;
  jump(index: number): void;
  more(): void;
  openOutside(): void;
  togglePlacement(): void;
}

export interface Command {
  readonly keys: readonly KeyId[];
  run(viewer: Commanded): void;
}

/** These work whatever is on the stage. */
export const OVER_STAGE: readonly Command[] = [
  { keys: ["escape"], run: (viewer) => viewer.leave() },
  { keys: ["ctrl+n"], run: (viewer) => viewer.step(1) },
  { keys: ["ctrl+p"], run: (viewer) => viewer.step(-1) },
  { keys: ["ctrl+o"], run: (viewer) => viewer.openOutside() },
  { keys: ["alt+enter"], run: (viewer) => viewer.togglePlacement() },
  { keys: ["f1"], run: (viewer) => viewer.more() },
];
/** These only where the stage has no use for the key. */
export const UNDER_STAGE: readonly Command[] = [
  { keys: ["ctrl+c"], run: (viewer) => viewer.leave() },
  { keys: ["?"], run: (viewer) => viewer.more() },
  { keys: ["o"], run: (viewer) => viewer.openOutside() },
  { keys: ["f"], run: (viewer) => viewer.togglePlacement() },
  { keys: ["right", "pageDown"], run: (viewer) => viewer.step(1) },
  { keys: ["left", "pageUp"], run: (viewer) => viewer.step(-1) },
  { keys: ["home"], run: (viewer) => viewer.jump(0) },
  { keys: ["end"], run: (viewer) => viewer.jump(-1) },
];
