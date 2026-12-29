import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { lazy } from "../lazy.ts";
import { plainLine, plainText } from "../text.ts";
import type { ReleaseNotes } from "./changelog.ts";

const reader = lazy(() => import("../layout/reader.ts"), "tui");
const panel = lazy(() => import("../layout/show.ts"), "tui");

/** Pi's own confirmation accepts Yes even where the editor slot cuts off both the question and the answers. */
export async function confirmChange(
  ctx: Pick<ExtensionCommandContext, "mode" | "ui">,
  title: string,
  body: string,
  { notes, signal }: { notes?: ReleaseNotes; signal?: AbortSignal } = {},
): Promise<boolean> {
  const question = (text?: string) => (text ? `${body}\n${text}` : body);
  if (ctx.mode !== "tui" || !process.stdout.isTTY)
    return ctx.ui.confirm(plainLine(title), plainText(question(notes?.full ?? notes?.summary)), { signal });
  const [{ Reader }, { showPanel }] = await Promise.all([reader(), panel()]);
  const agreed = await showPanel<boolean>(
    ctx.ui,
    (view) => {
      const full = notes?.full;
      const actions = [{ key: "enter", label: "Yes", afterReading: true, run: () => view.close(true) }];
      if (full)
        actions.push({
          key: "v",
          label: "All notes",
          afterReading: false,
          run: () => view.open(new Reader(() => ({ title: "All notes", body: full }))),
        });
      const prompt = question(notes?.summary);
      return new Reader(() => ({ title, body: prompt, leave: "No", actions }));
    },
    { blocked: { kind: "permission", message: plainLine(title) }, signal },
  );
  return agreed === true;
}

/** False once Pi replaced the session a command ran in: its context throws from then on. */
export function alive(ctx: ExtensionCommandContext): boolean {
  try {
    return Boolean(ctx.ui);
  } catch {
    return false;
  }
}

/** A reload clears the chat, so what was done is said after it; `otherwise` when Pi refuses, as during a turn. */
export async function reloadAndSay(ctx: ExtensionCommandContext, done: string, otherwise: string): Promise<void> {
  // The context ends with the reload, the interface behind it does not.
  const { ui, hasUI } = ctx;
  await ctx.reload();
  if (hasUI) ui.notify(plainText(alive(ctx) ? `${done} ${otherwise}` : `Reloaded. ${done}`), "info");
}
