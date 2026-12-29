import { stat } from "node:fs/promises";
import { basename } from "node:path";
import {
  defineTool,
  withFileMutationQueue,
  type ExtensionContext,
  type MessageUpdateEvent,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { getCapabilities, hyperlink, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { LIBRARY_HOSTS } from "../browser/policy.ts";
import { pageTitle } from "../documents/html.ts";
import { displayPath } from "../files/names.ts";
import { clickTarget } from "../files/open.ts";
import { formatBytes, plainLine, plainText } from "../kit/text.ts";
import {
  ARTIFACT_TOOL,
  reportText,
  resultLines,
  type ArtifactDetails,
  type ArtifactPage,
  type ArtifactReport,
} from "./report.ts";
import { artifactFile, freeTitle, saveArtifact, shownFile } from "./store.ts";

interface ArtifactToolHost {
  readonly agentDir: string;
  /** How the user opens an artifact that waits: a shortcut, and a click if the transcript shows a picture of it. */
  opening(picture: boolean): string;
  /** The line below an artifact in the transcript, on how to see it again. */
  returning(picture: boolean): string;
  present(artifact: ArtifactPage, wants: { picture: boolean }, signal?: AbortSignal): Promise<ArtifactReport>;
  pictures(): boolean;
  online(): boolean;
}

const HOSTS = [...LIBRARY_HOSTS, "Google Fonts"].join(", ");
const WITH_HOSTS = `Scripts, styles and fonts may also load from ${HOSTS}; every other address is blocked.`;

const parameters = (online: boolean) =>
  Type.Object({
    title: Type.Optional(
      Type.String({
        description:
          "Short name shown above the page; by default the <title> or first heading of a new page, or the name of the file. A new page replaces the one with the same title.",
      }),
    ),
    html: Type.Optional(
      Type.String({
        description: `A new page: a whole document or just its body, with CSS and JavaScript inline. ${online ? WITH_HOSTS : "It has no network."}`,
      }),
    ),
    path: Type.Optional(
      Type.String({
        description:
          "A file to show instead, such as an artifact you edited or a document you made: HTML, SVG, Markdown, PDF, Word, PowerPoint, Excel, CSV, a picture, audio, video or source code. It is shown offline where it is. HTML and SVG can load non-hidden files in the same folder and its subfolders by relative path.",
      }),
    ),
  });

/** Gives up at once when the user stops the turn: a page can take seconds to load. */
async function unlessAborted<T>(run: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return run();
  signal.throwIfAborted();
  const stopped = Promise.withResolvers<never>();
  const stop = (): void => stopped.reject(new Error("Operation aborted"));
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([run(), stopped.promise]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** Pi also renders past calls with incomplete arguments. Only a live tool stream can start a viewer. */
export function artifactStream(prepare: (generated: boolean) => void) {
  let warming: string | undefined;
  return (event: MessageUpdateEvent["assistantMessageEvent"]): void => {
    if (event.type === "start") warming = undefined;
    if (event.type !== "toolcall_start" && event.type !== "toolcall_delta" && event.type !== "toolcall_end") return;
    const call = event.type === "toolcall_end" ? event.toolCall : event.partial.content[event.contentIndex];
    if (call?.type !== "toolCall" || call.name !== ARTIFACT_TOOL || warming === call.id) return;
    const generated = typeof call.arguments.html === "string";
    if (!generated && typeof call.arguments.path !== "string") return;
    warming = call.id;
    prepare(generated);
  };
}

/** The tool a model shows pages with. Only the model can call it: a script would have to quote a whole page in JavaScript. */
export function artifactTool(
  host: ArtifactToolHost,
): ToolDefinition<ReturnType<typeof parameters>, ArtifactDetails | undefined> {
  return defineTool({
    name: ARTIFACT_TOOL,
    label: "Artifact",
    description:
      "Show the user an interactive page or a document inside Pi, beside the chat: a chart, dashboard, comparison, annotated diff, form, diagram, simulation, game or small tool, or a PDF, Word, PowerPoint or Excel file. Pass html for a new page, or path for a file. Returns the errors of the page and a picture of it, or its text where you cannot get pictures.",
    promptSnippet: "Show an interactive page or a document beside the chat",
    promptGuidelines: [
      "Use artifact when a result is easier to look at or to operate than to read, and for every document you make for the user. Keep plain text and short tables in the chat.",
      "To change an artifact, edit its file, which updates the open page, then call artifact with its path to check the result: you get the page as the user has it now.",
      "In an artifact, let a button call artifact.send(text) when the user should pick, sort, tune or fill in something for you: it arrives as their next message, headed by the title.",
      "Make an artifact responsive from 360 px up and readable in light and dark (prefers-color-scheme).",
    ],
    parameters: parameters(host.online()),
    exposure: "model-only",
    executionMode: "sequential",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },

    async execute(_id, { title, html, path }, signal, onUpdate, ctx: ExtensionContext) {
      signal?.throwIfAborted();
      if ((html === undefined) === (path === undefined))
        throw new Error("Pass either html for a new page or path for a file, not both.");
      const { sessionManager } = ctx;
      let name = plainLine(title ?? "").trim();
      let file: string;
      if (html === undefined) file = await shownFile(path ?? "", ctx.cwd);
      else {
        name ||= pageTitle(html) || (await freeTitle(host.agentDir, sessionManager));
        file = await artifactFile(host.agentDir, sessionManager, name);
        await withFileMutationQueue(file, () => {
          signal?.throwIfAborted();
          return saveArtifact(file, { title: name, html });
        });
      }
      const generated = html !== undefined;
      const details: ArtifactDetails = {
        generated,
        title: name || basename(file).replace(/\.html?$/i, ""),
        path: file,
        bytes: (await stat(file)).size,
        problems: [],
      };
      onUpdate?.({ content: [{ type: "text", text: "Rendering the page…" }], details });
      const picture = host.pictures() && ctx.model?.input.includes("image") !== false;
      const report = await unlessAborted(
        () => host.present({ file, title: details.title, generated }, { picture }, signal),
        signal,
      );
      const text = reportText(details, report, host.opening(report.picture !== undefined));
      return {
        details: {
          ...details,
          problems: report.problems,
          ...(typeof report.place === "object" ? { unavailable: report.place.unavailable } : {}),
        },
        content: [
          { type: "text", text },
          ...(report.picture ? [{ type: "image" as const, data: report.picture, mimeType: "image/png" }] : []),
        ],
      };
    },

    renderCall({ html, path, title }, theme, context) {
      const line = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
      // Pi replays completed results with argsComplete still false.
      const writing =
        typeof html === "string" && context.isPartial && !context.argsComplete && !context.executionStarted;
      const written = writing ? theme.fg("dim", ` writing… ${formatBytes(Buffer.byteLength(html))}`) : "";
      const name = typeof title === "string" ? title : typeof path === "string" ? displayPath(path) : "";
      line.setText(
        `${theme.fg("toolTitle", theme.bold(ARTIFACT_TOOL))} ${theme.fg("accent", plainLine(name))}${written}`,
      );
      return line;
    },

    renderResult({ content, details }, options, theme, context) {
      const line = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
      if (options.isPartial || !details || options.expanded) {
        const said = content.map((block) => (block.type === "text" ? block.text : "")).join("");
        line.setText(theme.fg("toolOutput", plainText(said)));
        return line;
      }
      const hint = host.returning(content.some((block) => block.type === "image"));
      const { name, size, problem } = resultLines(details);
      const url = getCapabilities().hyperlinks ? clickTarget(details.path) : undefined;
      const file = theme.fg("muted", `${url ? hyperlink(name, url) : name} · ${size}`);
      line.setText(`${file}\n${problem ? theme.fg("warning", problem) : theme.fg("dim", hint)}`);
      return line;
    },
  });
}
