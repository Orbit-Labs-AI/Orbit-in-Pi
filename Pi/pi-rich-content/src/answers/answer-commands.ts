import { copyToClipboard, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { TemporaryFiles } from "../files/temporary.ts";
import type { SessionScope } from "../host/scope.ts";
import { command } from "../identity.ts";
import { UsageError } from "../kit/command/hub.ts";
import { errorMessage, formatBytes, plural } from "../kit/text.ts";
import type { CopyTarget } from "./copy.ts";

const MAX_BYTES = 256_000;
const NAMED_HOSTS = 8;

/** The text of the latest completed answer; empty when there is none. */
function lastAnswer({ sessionManager }: ExtensionCommandContext): string {
  for (const entry of sessionManager.getBranch().toReversed()) {
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    if (!["stop", "length"].includes(entry.message.stopReason)) continue;
    const text = entry.message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
    if (text) return text;
  }
  return "";
}

/** The subcommands that act on the latest completed answer: copy, source, preview and export. */
export class AnswerCommands {
  readonly #scope: SessionScope;
  readonly #files = new TemporaryFiles();

  constructor(scope: SessionScope) {
    this.#scope = scope;
  }

  /** Copies code, a table, display math or the whole answer as plain text: no frames, borders or styling. */
  async copy(wanted: string, ctx: ExtensionCommandContext): Promise<void> {
    const { copyTargets, pickTarget } = await import("./copy.ts");
    const targets = copyTargets(lastAnswer(ctx));
    if (!targets.length) {
      this.#scope.notify("No completed assistant answer to copy.");
      return;
    }
    const target = pickTarget(targets, wanted) ?? (wanted ? undefined : await this.#ask(targets, ctx));
    if (!target && wanted) throw new UsageError(`Nothing matches "${wanted}". Use ${command("copy")} [all|last|<n>].`);
    if (!target) return;
    try {
      await copyToClipboard(target.text);
      const lines = plural(target.text.split("\n").length, "line");
      this.#scope.notify(`Copied ${target.label.split(" · ")[0]} · ${lines}.`);
    } catch (error) {
      this.#scope.notify(errorMessage(error, "The clipboard is unavailable."), "warning");
    }
  }

  /** Pi's own editor allows selecting and copying; what is typed there goes nowhere. */
  async source(ctx: ExtensionCommandContext): Promise<void> {
    const answer = this.#answer(lastAnswer(ctx));
    if (answer) await ctx.ui.editor("Original Markdown / LaTeX · edits are discarded, nothing is sent", answer);
  }

  /** Writes the answer as a private web page, and for `preview` opens it in the browser. */
  async page(kind: "preview" | "export", markdown: string | undefined, ctx: ExtensionCommandContext): Promise<void> {
    const scope = this.#scope;
    const answer = this.#answer(markdown ?? lastAnswer(ctx));
    if (!answer) return;
    try {
      const [{ imageReferences, markdownPage, remoteImageHosts }, { loadImages }] = await Promise.all([
        import("../documents/markdown-page.ts"),
        import("../pictures/assets.ts"),
      ]);
      const remote = await this.#mayLoad(remoteImageHosts(answer), ctx);
      const { cwd } = ctx;
      const images = await loadImages(imageReferences(answer), { cwd, remote, signal: scope.signal });
      const file = await this.#files.write("answer.html", markdownPage(answer, { images, folder: cwd, header: true }));
      if (kind === "preview" && !(await scope.openOutside(file)))
        scope.notify("The browser could not be opened automatically; open the local file below.", "warning");
      scope.notify(`Local, private preview: ${file}\nRemoved on /reload or exit.`);
    } catch {
      scope.notify("Preview could not be generated. Source content was left unchanged.", "warning");
    }
  }

  async dispose(): Promise<void> {
    await this.#files.dispose();
  }

  #answer(markdown: string): string | undefined {
    if (!markdown) {
      this.#scope.notify(`No completed assistant answer found. Try ${command("preview demo")}.`);
      return undefined;
    }
    if (Buffer.byteLength(markdown) > MAX_BYTES)
      throw new UsageError(`An answer of more than ${formatBytes(MAX_BYTES)} has no source view or preview.`);
    return markdown;
  }

  async #ask(targets: readonly CopyTarget[], ctx: ExtensionCommandContext): Promise<CopyTarget | undefined> {
    const labels = targets.map(({ label }, index) => (index ? `${index}. ${label}` : label));
    const chosen = await ctx.ui.select("Copy to the clipboard", labels);
    return chosen === undefined ? undefined : targets[labels.indexOf(chosen)];
  }

  async #mayLoad(hosts: readonly string[], ctx: ExtensionCommandContext): Promise<boolean> {
    if (!hosts.length) return false;
    const named = `${hosts.slice(0, NAMED_HOSTS).join(", ")}${hosts.length > NAMED_HOSTS ? ", …" : ""}`;
    return ctx.ui.confirm(
      "Load remote images for this preview?",
      `Hosts: ${named}\n\nFetching contacts these hosts and any public HTTPS redirects. Requested URLs may contain query parameters. Decline to keep labeled image references.`,
    );
  }
}
