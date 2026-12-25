import type { Quote } from "../replies/quote.ts";

/** What the viewer needs from the chat, whether Pi draws it or another program does. */
export interface ChatLink {
  send(text: string, title: string): void;
  /** Puts a passage at the prompt, or asks about it in a side conversation. */
  quote(quote: Quote, aside: boolean): void;
  notice(text: string): void;
  /** The viewer's shortcut was pressed in the viewer, where it means what it means in the chat. */
  toggle(): void;
}
