import { command, IDENTITY } from "../identity.ts";
import type { VersionRecord } from "../kit/lifecycle/record.ts";
import { dataDirectory } from "../kit/package.ts";
import { formatBytes, plural } from "../kit/text.ts";
import { placeFor } from "../pane/place.ts";
import type { TerminalReport } from "../terminal/terminal.ts";
import type { Renderer } from "./renderer.ts";
import type { RichSession } from "./session.ts";

interface Row {
  readonly label: string;
  readonly value: string;
  readonly tone?: "text" | "success" | "warning" | "error";
}
export interface Section {
  readonly title: string;
  readonly rows: readonly Row[];
}
export interface StatusReport {
  readonly summary: readonly Section[];
  readonly details: readonly Section[];
}

/** What the report is made of, taken from a session at one moment. */
interface StatusSnapshot {
  readonly pi: string;
  readonly mode: string;
  readonly enabled: boolean;
  /** Why the renderer did not start; undefined when it runs. */
  readonly problem: string | undefined;
  readonly showImages: boolean;
  /** What the terminal can do, whatever the user's preferences are. */
  readonly terminal: TerminalReport;
  readonly viewer: string;
  /** What a restart of Rex means for the viewer; undefined elsewhere. */
  readonly restart?: { readonly trusted: boolean; readonly says: string } | undefined;
  readonly renderer: (Renderer["status"] & { readonly inputReady: boolean }) | undefined;
  readonly attachments: { images: number; files: number; bytes: number; problem?: string | undefined };
  readonly settings: {
    readonly math: "auto" | "text";
    readonly prompt: boolean;
    readonly input: "rich" | "source";
    readonly assist: boolean;
    readonly dock: boolean;
    readonly paste: boolean;
    readonly sendImages: boolean;
    readonly compress: string;
    readonly artifacts: boolean;
    readonly artifactsOpen: "side" | "full" | "off";
    readonly changed: number;
    readonly warnings: readonly string[];
  };
  readonly folder: string;
  readonly install: VersionRecord | undefined;
}

export function statusOf(
  session: RichSession,
  { mode, install, pi, restart }: Pick<StatusSnapshot, "mode" | "install" | "pi" | "restart">,
): StatusReport {
  const { settings, surface, enabled, agentDir } = session.scope;
  const { renderer, problem } = session;
  const viewer = session.viewerPlace ?? placeFor(session.scope);
  return reportOf({
    viewer: `${viewer.place} · ${viewer.reason}`,
    restart,
    pi,
    mode,
    enabled,
    problem,
    showImages: surface.showImages,
    terminal: surface.report(true, mode),
    renderer: renderer && { ...renderer.status, inputReady: renderer.inputReady },
    attachments: session.attachments.stats(),
    settings: {
      math: settings.get("render.math"),
      prompt: settings.get("prompt.latex"),
      input: settings.get("input.mode"),
      assist: settings.get("input.assist"),
      dock: settings.get("input.dock"),
      paste: enabled && settings.get("attachments.enabled"),
      sendImages: settings.get("attachments.sendImages"),
      compress: settings.get("attachments.compress"),
      artifacts: settings.get("artifacts.enabled"),
      artifactsOpen: settings.get("artifacts.open"),
      changed: settings.keys.filter((key) => !settings.isDefault(key)).length,
      warnings: settings.warnings,
    },
    folder: dataDirectory(agentDir, IDENTITY),
    install,
  });
}

const onOff = (value: boolean): string => (value ? "On" : "Off");

/** How formulas are drawn right now, and the first reason that decides it. */
function mathNow({
  enabled,
  problem,
  renderer,
  settings,
  showImages,
  terminal,
}: StatusSnapshot): Row & { why: string } {
  const row = (value: string, why: string, tone: Row["tone"] = "text") => ({ label: "Math now", value, why, tone });
  if (!renderer) return row("Native Pi", problem ?? "The renderer is not available.", "warning");
  if (!enabled) return row("Native Pi", `${IDENTITY.product} is off. ${command("on")} enables it.`);
  if (settings.math === "text")
    return row("Text only", `Text math was explicitly selected. Run ${command("set render.math auto")} for images.`);
  if (!showImages)
    return row("Text only", "Pi images are off (terminal.showImages). Turn on Show images in /settings.");
  if (terminal.path === "text") return row("Text only", terminal.reason);
  if (renderer.math.disposed)
    return row("Text only", "The math worker is unavailable. Run /reload to restart it.", "warning");
  if (renderer.math.disabled) {
    return row(
      "Text fallback; cached images may remain",
      "Math worker stopped after failures. /reload retries.",
      "warning",
    );
  }
  const { past } = renderer.images;
  if (past) {
    return row(
      `Images when ready · the oldest ${past} as text`,
      `The terminal's share is full, so new formulas took their place. ${command("repaint")} starts over.`,
      "warning",
    );
  }
  const where = terminal.path === "kitty-placeholders" ? "inline + display" : "display blocks only";
  return row(`Images when ready · ${where}`, "Pending or unsupported formulas retain text.", "success");
}

function rendererRow({ enabled, renderer }: StatusSnapshot): Row {
  if (!renderer)
    return { label: "Renderer", value: `Unavailable · ${onOff(enabled).toLowerCase()} requested`, tone: "warning" };
  return enabled
    ? { label: "Renderer", value: `On · ${IDENTITY.product}`, tone: "success" }
    : { label: "Renderer", value: "Off · native Pi" };
}

function restartRow({ restart }: StatusSnapshot): Row[] {
  if (!restart) return [];
  const { says, trusted } = restart;
  const value = trusted ? says : `${says} · ${command("setup rex")}`;
  return [{ label: "Restart", value, tone: trusted ? "success" : "text" }];
}

const PROTOCOLS = { kitty: "Kitty", iterm2: "iTerm2" } as const;
const CAPABILITIES: Readonly<Record<TerminalReport["path"], string>> = {
  "kitty-placeholders": "Inline + display images (Kitty placeholders)",
  blocks: "Top-level display images; inline/nested math uses text",
  text: "Text only on this terminal path",
};

function inputView({ enabled, renderer, settings }: StatusSnapshot): string {
  const dock = settings.dock ? " · dock on" : "";
  if (!renderer || !enabled) return "Native source · renderer off/unavailable";
  if (settings.input === "source") return `Source · explicitly selected${dock}`;
  return renderer.inputReady
    ? `Rich · assist ${onOff(settings.assist).toLowerCase()}${dock}`
    : `Native source · custom/incompatible editor${dock}`;
}

function attachmentsRow({ attachments, settings }: StatusSnapshot, label: string): Row {
  if (attachments.problem) return { label, value: `Unavailable · ${attachments.problem}`, tone: "warning" };
  if (!settings.paste) return { label, value: "Off · paths stay text" };
  const compress = settings.compress === "off" ? "uncompressed" : `compression ${settings.compress}`;
  return { label, value: `On · sends ${settings.sendImages ? `image data, ${compress}` : "local paths"}` };
}

const ARTIFACTS = {
  side: "On · new pages open beside the chat",
  full: "On · new pages open on the whole screen",
  off: `On · new pages wait for ${command("view")}`,
} as const;

function workerState(math: Renderer["status"]["math"] | undefined): string {
  if (!math || math.disposed) return "Unavailable";
  if (math.disabled) return "Stopped after failures · /reload retries";
  if (math.retiring) return "Retiring";
  if (!math.workerStarts) return "Not started (lazy)";
  return math.worker ? "Available" : "Idle";
}

function packageRows({ folder, install, settings }: StatusSnapshot): Row[] {
  const since = install?.installedAt.slice(0, 10) ?? "Unknown";
  const { previousVersion } = install ?? {};
  return [
    { label: "Installed", value: previousVersion ? `${since} · upgraded from ${previousVersion}` : since },
    { label: "Data", value: folder },
    { label: "Settings", value: `${settings.changed} changed from defaults` },
    ...settings.warnings.map((value): Row => ({ label: "Warning", value, tone: "warning" })),
  ];
}

function detailsOf(state: StatusSnapshot): Section[] {
  const { attachments, renderer, settings, terminal } = state;
  const { widthPx, heightPx } = terminal.cell;
  const { math, images, thumbnails } = renderer ?? {};
  const count = (value: number | undefined): string => String(value ?? "Unavailable");
  const cell = widthPx > 0 && heightPx > 0 ? `${widthPx} × ${heightPx} px (Pi value; may be a default)` : "Unavailable";
  return [
    {
      title: "Runtime",
      rows: [
        { label: "Versions", value: `${IDENTITY.product} ${IDENTITY.version} · Pi ${state.pi}` },
        { label: "Cell size", value: cell },
        { label: "Path note", value: terminal.reason },
        ...(state.problem ? [{ label: "Startup", value: state.problem, tone: "error" } as const] : []),
      ],
    },
    {
      title: "Formulas · local worker",
      rows: [
        { label: "Worker", value: workerState(math), tone: math?.disabled ? "warning" : "text" },
        { label: "Completed", value: count(math?.completed) },
        { label: "Pending", value: `${count(math?.pending)} · queued + active` },
        { label: "Failed", value: `${count(math?.failures)} · ${count(math?.timeouts)} timed out` },
        { label: "Last job", value: math?.lastJobMs === undefined ? "Not measured" : `${math.lastJobMs} ms` },
      ],
    },
    {
      title: "Retained Kitty images",
      rows: [
        { label: "Images", value: images ? `${images.images} · ${formatBytes(images.bytes)} encoded` : "Unavailable" },
        { label: "In terminal", value: `${count(images?.sent)} · the others follow when they come into view` },
        { label: "As text", value: `${count(images?.past)} · made room for newer ones` },
      ],
    },
    {
      title: "Local thumbnails",
      rows: [
        { label: "Completed", value: count(thumbnails?.completed) },
        { label: "Pending", value: count(thumbnails?.pending) },
        { label: "Failed", value: count(thumbnails?.failures) },
      ],
    },
    {
      title: "Attachments",
      rows: [
        attachmentsRow(state, "Paste"),
        {
          label: "Draft",
          value: [
            plural(attachments.images, "image"),
            plural(attachments.files, "file"),
            formatBytes(attachments.bytes),
          ].join(" · "),
        },
      ],
    },
    {
      title: "Artifacts",
      rows: [
        {
          label: "Tool",
          value: settings.artifacts ? ARTIFACTS[settings.artifactsOpen] : "Off · the model has no artifact tool",
        },
      ],
    },
    { title: "Package", rows: packageRows(state) },
  ];
}

export function reportOf(state: StatusSnapshot): StatusReport {
  const { settings, terminal } = state;
  const { why, ...math } = mathNow(state);
  return {
    summary: [
      {
        title: "Overview",
        rows: [rendererRow(state), math, { label: "Why", value: why, tone: state.problem ? "error" : "text" }],
      },
      {
        title: "Terminal & capability",
        rows: [
          { label: "Terminal", value: `${terminal.program} · ${state.mode} TUI` },
          { label: "Protocol", value: terminal.protocol ? PROTOCOLS[terminal.protocol] : "None detected" },
          { label: "Capability", value: CAPABILITIES[terminal.path] },
          { label: "Viewer", value: state.viewer },
          ...restartRow(state),
        ],
      },
      {
        title: "Preferences",
        rows: [
          {
            label: "Math",
            value: settings.math === "auto" ? "Auto · prefer images where supported" : "Text · no formula images",
          },
          { label: "Pi images", value: `${onOff(state.showImages)} · terminal.showImages` },
          { label: "Input view", value: inputView(state) },
          attachmentsRow(state, "Attachments"),
          { label: "LaTeX prompt", value: onOff(settings.prompt) },
        ],
      },
      {
        title: "Commands · after closing",
        rows: [{ label: "Try it", value: `${command("settings")} · ${command("demo math")} · ${command("help")}` }],
      },
    ],
    details: detailsOf(state),
  };
}
