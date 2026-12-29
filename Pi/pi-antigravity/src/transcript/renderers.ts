import type { EntryRenderOptions, ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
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
import { Card, type Part } from "./card.ts";
import { cardParts } from "./cards.ts";
import { backgroundCard, steerCard, steerMessageCard } from "./messages.ts";
import { View } from "./view.ts";

type Draw = (view: View) => readonly Part[];

/** Draws what this package wrote into a session, also what earlier releases did. */
export function registerRenderers(pi: Pick<ExtensionAPI, "registerEntryRenderer" | "registerMessageRenderer">): void {
  const card = (draw: Draw, { expanded, keyHint }: EntryRenderOptions, theme: Theme): Card | undefined => {
    const parts = (isOpen: boolean): readonly Part[] => draw(new View(isOpen, theme, keyHint));
    return parts(expanded).length ? new Card(parts, expanded) : undefined;
  };
  const entry = <T>(type: string, parts: (data: T | undefined, view: View) => readonly Part[]): void =>
    pi.registerEntryRenderer<T>(type, ({ data }, options, theme) => {
      const safe = plainAgyData(data);
      return card((view) => parts(safe, view), options, theme);
    });
  const message = <T>(
    type: string,
    parts: (stored: { content: unknown; details?: T }, view: View) => readonly Part[],
  ): void =>
    pi.registerMessageRenderer<T>(type, (stored, options, theme) => {
      const safe = plainAgyMessage(stored);
      return card((view) => parts(safe, view), options, theme);
    });
  for (const type of [AGY_ENTRY_TYPE, LEGACY_ENTRY_TYPES.event]) entry<AgyEvent>(type, cardParts);
  for (const type of [AGY_STEER_ENTRY_TYPE, LEGACY_ENTRY_TYPES.steer]) {
    message<SteerDetails>(type, steerMessageCard);
    entry<SteerEntry>(type, steerCard);
  }
  message<BackgroundDetails>(AGY_BACKGROUND_MESSAGE_TYPE, backgroundCard);
}
