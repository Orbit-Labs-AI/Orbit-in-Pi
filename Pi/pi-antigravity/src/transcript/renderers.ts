import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import {
  AGY_BACKGROUND_MESSAGE_TYPE,
  AGY_ENTRY_TYPE,
  AGY_STEER_ENTRY_TYPE,
  LEGACY_ENTRY_TYPES,
  type AgyEvent,
  type BackgroundDetails,
  type SteerDetails,
  type SteerEntry,
} from "../entries.ts";
import { plainAgyData, plainAgyMessage } from "../text/plain.ts";
import { cardLines } from "./cards.ts";
import { backgroundLines, steerLines, steerMessageLines } from "./messages.ts";
import { View } from "./view.ts";

/** Draws what this package wrote into a session, also what earlier releases did. */
export function registerRenderers(pi: Pick<ExtensionAPI, "registerEntryRenderer" | "registerMessageRenderer">): void {
  const entry = <T>(type: string, lines: (data: T | undefined, view: View) => string[]): void =>
    pi.registerEntryRenderer<T>(type, ({ data }, { expanded }, theme) =>
      draw(lines(plainAgyData(data), new View(expanded, theme))),
    );
  const message = <T>(type: string, lines: (stored: { content: unknown; details?: T }, view: View) => string[]): void =>
    pi.registerMessageRenderer<T>(type, (stored, { expanded }, theme) =>
      draw(lines(plainAgyMessage(stored), new View(expanded, theme))),
    );
  for (const type of [AGY_ENTRY_TYPE, LEGACY_ENTRY_TYPES.event]) entry<AgyEvent>(type, cardLines);
  for (const type of [AGY_STEER_ENTRY_TYPE, LEGACY_ENTRY_TYPES.steer]) {
    message<SteerDetails>(type, steerMessageLines);
    entry<SteerEntry>(type, steerLines);
  }
  message<BackgroundDetails>(AGY_BACKGROUND_MESSAGE_TYPE, backgroundLines);
}

const draw = (lines: readonly string[]): Text => new Text(lines.join("\n"), 0, 0);
