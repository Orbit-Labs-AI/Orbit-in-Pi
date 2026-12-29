type Color = "accent" | "text" | "muted" | "dim" | "warning" | "borderMuted";

/** The colors these parts use. Pi's theme has them; a program outside Pi brings its own. */
export interface Look {
  fg(color: Color, text: string): string;
  bg(color: "selectedBg", text: string): string;
  bold(text: string): string;
  /** Marks where the user types, for the window of an input method. */
  readonly cursor?: string;
}
