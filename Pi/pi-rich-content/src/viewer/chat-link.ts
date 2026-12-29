import type { PageReply } from "../replies/page-quotes.ts";

/** What the viewer needs from the chat, whether Pi draws it or another program does. */
export interface ChatLink {
  send(text: string, title: string): void;
  copy(text: string): void;
  /** Puts a passage at the prompt, or asks about it in a side conversation. */
  quote(quote: PageReply, aside: boolean): void;
  /** A comment that is being written in a page, or none any more. */
  writing?(page: string, draft: PageReply | undefined): void;
  moved?(file: string, spot: unknown): void;
  notice(text: string): void;
  /** The viewer's shortcut was pressed in the viewer, where it means what it means in the chat. */
  toggle(): void;
  move?(): void;
}
