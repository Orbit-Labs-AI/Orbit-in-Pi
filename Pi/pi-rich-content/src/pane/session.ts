import type { SessionScope } from "../host/scope.ts";
import { SessionViewer, type TakeQuote } from "../viewer/session-viewer.ts";
import type { Place } from "./place.ts";
import type { resume } from "./reload.ts";
import { RemoteDisplay } from "./remote.ts";

interface Options {
  measure(): void;
  readonly place: Place;
  quote: TakeQuote;
}

export async function viewerFor(
  scope: SessionScope,
  { place, measure, quote }: Options,
  saved?: ReturnType<typeof resume>,
): Promise<SessionViewer> {
  const driver = place.place === "pane" ? place.driver : place.place;
  if (saved?.kind === "live" && (!scope.enabled || saved.driver !== driver)) {
    await saved.connection.dispose();
    saved = undefined;
  }
  scope.signal.throwIfAborted();
  if (driver === "dock") {
    const { TerminalDisplay } = await import("../viewer/terminal-display.ts");
    return new SessionViewer(scope, (chat) => new TerminalDisplay(scope, chat, measure), quote);
  }
  let display: RemoteDisplay | undefined;
  const viewer = new SessionViewer(
    scope,
    (chat) => {
      display = new RemoteDisplay({ scope, chat, driver });
      return display;
    },
    quote,
    saved?.kind === "live" ? saved.waiting : undefined,
  );
  if (saved) display?.attach(saved, saved.kind === "live" ? viewer.gallery(saved.key) : undefined);
  return viewer;
}
