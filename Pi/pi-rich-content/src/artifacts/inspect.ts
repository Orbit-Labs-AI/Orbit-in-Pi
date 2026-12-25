import type { FilePage } from "../browser/page.ts";
import type { ArtifactReport } from "./report.ts";

const READY_MS = 15_000;

function within(task: Promise<unknown>, ms: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return Promise.race([task, limit]).finally(() => clearTimeout(timer));
}

/** The tool inspects the live page, including edits since the user opened it. */
export async function inspectPage(
  opening: Promise<FilePage>,
  picture: boolean,
  refresh: (page: FilePage) => Promise<unknown>,
  place: () => ArtifactReport["place"],
): Promise<ArtifactReport> {
  let page: FilePage | undefined;
  let kept = false;
  try {
    page = await opening;
    const target = page;
    return await target.activity.inspect(async () => {
      kept = !(await target.stale());
      // A page that asks something does nothing else until it is answered; a changed file replaces it, question and all.
      if (!kept) await target.settle();
      if (!target.waiting) {
        await within(refresh(target), READY_MS);
        await target.drawn();
      }
      const { text, ...size } = await target.describe();
      const shot = picture ? await target.picture().catch(() => undefined) : undefined;
      return {
        place: place(),
        problems: target.problems,
        size,
        kept,
        ...(shot ? { picture: shot } : { text }),
      };
    });
  } catch (error) {
    return { place: { unavailable: whyNot(error, page) }, problems: page?.problems ?? [], kept };
  }
}

function whyNot(error: unknown, page: FilePage | undefined): string {
  if (error instanceof Error && /browser is required|absolute path/.test(error.message))
    return "it needs an installed Chrome or Chromium.";
  if (!page) return "Chrome could not open it.";
  return page.waiting ? "it waits for the user to answer a question." : "it does not respond.";
}
