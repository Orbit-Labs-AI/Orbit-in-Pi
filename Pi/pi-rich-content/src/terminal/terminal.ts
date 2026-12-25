export const remoteTerminal = (env: NodeJS.ProcessEnv = process.env): boolean =>
  ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"].some((key) => env[key] != null && env[key] !== "");

export function desktopAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  return !remoteTerminal(env) && (process.platform !== "linux" || !!env.DISPLAY || !!env.WAYLAND_DISPLAY);
}

type MathPath = "kitty-placeholders" | "blocks" | "text";

export interface TerminalReport {
  program: string;
  protocol: "kitty" | "iterm2" | null;
  placeholders: boolean;
  path: MathPath;
  cell: { widthPx: number; heightPx: number };
  reason: string;
  setup: string[];
}

const TERMINALS: Record<string, string> = {
  ghostty: "Ghostty",
  kitty: "Kitty",
  "iterm.app": "iTerm2",
  wezterm: "WezTerm",
  apple_terminal: "Apple Terminal",
  warpterminal: "Warp",
  rex: "Rex",
};

/** A forced protocol cannot add graphics to an unsupported terminal path. */
export function usableProtocol(
  protocol: "kitty" | "iterm2" | null | undefined,
  fullscreen: boolean,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(
    protocol &&
    !env.TMUX &&
    !/^(?:tmux|screen)/i.test(env.TERM ?? "") &&
    env.TERM_PROGRAM?.toLowerCase() !== "apple_terminal" &&
    !(fullscreen && protocol === "iterm2"),
  );
}

interface ReportInput {
  env?: NodeJS.ProcessEnv;
  protocol: "kitty" | "iterm2" | null | undefined;
  placeholders: boolean;
  cell: { widthPx: number; heightPx: number };
  showImages: boolean;
  fullscreen: boolean;
}

function mathPath(protocol: TerminalReport["protocol"], input: ReportInput, env: NodeJS.ProcessEnv): MathPath {
  if (!input.showImages || !usableProtocol(protocol, input.fullscreen, env)) return "text";
  return protocol === "kitty" && input.placeholders ? "kitty-placeholders" : "blocks";
}

/** Why math renders the way it does and what the user can change; the first matching case wins. */
function explanation(
  program: string,
  protocol: TerminalReport["protocol"],
  input: ReportInput,
  env: NodeJS.ProcessEnv,
): { reason: string; setup: string[] } {
  if (!input.showImages) {
    return {
      reason: "Image math is disabled by the math preference or terminal.showImages.",
      setup: ["Run /rich set render.math auto and turn on Show images in Pi /settings."],
    };
  }
  if (env.TMUX || /^(?:tmux|screen)/i.test(env.TERM ?? "")) {
    return {
      reason: "This Pi integration uses text math under tmux/screen, even with a forced protocol.",
      setup: ["Run Pi directly in Ghostty, Kitty or Rex for typeset inline and display equations."],
    };
  }
  if (program === "apple_terminal") {
    return {
      reason: "Apple Terminal has no image protocol; a TUI setting cannot add one.",
      setup: [
        "Use Ghostty, Kitty or Rex. On macOS you can install Ghostty yourself: brew install --cask ghostty.",
        "Open that terminal, return to the same folder, and run pi --continue. The plugin is unchanged.",
        "Do not force terminal.images or PI_IMAGE_PROTOCOL in Apple Terminal; use /rich preview meanwhile.",
      ],
    };
  }
  if ((protocol === "iterm2" && input.fullscreen) || (program === "iterm.app" && input.fullscreen && !protocol)) {
    return {
      reason: "Pi disables the iTerm2 image protocol in fullscreen; inline math remains text.",
      setup: [
        "Choose regular TUI mode in /settings for display images, or use Ghostty, Kitty or Rex for inline images too.",
      ],
    };
  }
  if (!protocol) {
    return {
      reason: "Pi did not detect a supported image protocol.",
      setup: [
        "Use Ghostty, Kitty or Rex directly; check terminal.images in /settings before overriding detection.",
        "Only force PI_IMAGE_PROTOCOL=kitty or iterm2 if the complete terminal path supports it. Settings take precedence.",
      ],
    };
  }
  if (protocol === "iterm2")
    return { reason: "iTerm2 protocol renders top-level display blocks; inline and nested math use text.", setup: [] };
  if (!input.placeholders) {
    return {
      reason:
        "Kitty graphics detected without validated Unicode placeholders; only top-level display blocks use images.",
      setup: ["Ghostty, Kitty and Rex support Kitty Unicode placeholders for inline, nested and colored-card math."],
    };
  }
  return { reason: "Kitty Unicode placeholders render inline and display math, including colored cards.", setup: [] };
}

export function terminalReport(input: ReportInput): TerminalReport {
  const env = input.env ?? process.env;
  const raw = (env.TERM_PROGRAM ?? "not reported").toLowerCase();
  const program = TERMINALS[raw] ?? env.TERM_PROGRAM ?? "not reported";
  const protocol = input.protocol ?? null;
  const path = mathPath(protocol, input, env);
  const { reason, setup } = explanation(raw, protocol, input, env);
  return { program, protocol, placeholders: path === "kitty-placeholders", path, cell: input.cell, reason, setup };
}
