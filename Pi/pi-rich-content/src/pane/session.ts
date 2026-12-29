import type { SessionScope } from "../host/scope.ts";
import type { PageReply } from "../replies/page-quotes.ts";
import type { MediaItem } from "../viewer/media.ts";
import type { Stand } from "../viewer/saved-view.ts";
import { SessionViewer, type TakeQuote } from "../viewer/session-viewer.ts";
import type { Place } from "./place.ts";
import type { resume } from "./reload.ts";
import { RemoteDisplay } from "./remote.ts";

interface Options {
  measure(): void;
  readonly place: Place;
  quote: TakeQuote;
  keep?(shown: { item: MediaItem; stand: Stand } | undefined, hungUp?: boolean): void;
  moved?(key: string, spot: unknown): void;
  move?(): void;
  writing?(page: string, draft: PageReply | undefined): void;
  gone?(): void;
  draft?(): readonly MediaItem[];
}

export async function viewerFor(
  scope: SessionScope,
  { place, quote, draft, ...hooks }: Options,
  saved?: ReturnType<typeof resume>,
): Promise<SessionViewer> {
  const driver = place.place === "pane" ? place.driver : place.place;
  if (saved?.kind === "live" && (!scope.enabled || saved.driver !== driver)) {
    await saved.connection.dispose();
    saved = undefined;
  }
  scope.signal.throwIfAborted();
  let display: RemoteDisplay | undefined;
  const viewer = new SessionViewer(
    scope,
    (chat) => {
      display = new RemoteDisplay({ scope, chat, driver, ...hooks });
      return display;
    },
    quote,
    saved?.kind === "live" ? saved.waiting : undefined,
    draft,
  );
  if (saved) display?.attach(saved, saved.kind === "live" ? viewer.gallery(saved.key) : undefined);
  return viewer;
}
