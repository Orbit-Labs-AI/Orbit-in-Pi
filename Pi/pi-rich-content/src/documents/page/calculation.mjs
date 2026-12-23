const MAX_FILE_BYTES = 16 * 1024 ** 2;
const LIMIT_MS = 15_000;

export const notCalculated = (reason) => ({
  note: { text: "Not calculated", title: `Showing the saved workbook: ${reason}.` },
  problems: [`Spreadsheet calculation skipped: ${reason}. Open the file in Excel to recalculate it.`],
});

export async function calculated(bytes) {
  if (bytes.byteLength > MAX_FILE_BYTES) return notCalculated("the workbook is too large");
  const { promise, resolve } = Promise.withResolvers();
  let worker;
  const timer = setTimeout(() => resolve({ failed: "it took too long" }), LIMIT_MS);
  try {
    worker = new Worker(new URL("./formula-worker.mjs", import.meta.url), { type: "module" });
    worker.addEventListener("message", ({ data }) => resolve(data));
    worker.addEventListener("error", ({ message }) => resolve({ failed: message || "the calculator stopped" }));
    const copy = bytes.slice(0);
    worker.postMessage(copy, [copy]);
    const done = await promise;
    if (!done) return;
    if (done.failed) return notCalculated(done.failed);
    const left = done.doubtful ? " Formulas that could not be calculated appear as text." : "";
    const title = `The viewer calculated missing results without changing the file.${left}`;
    return { bytes: done.bytes, note: { text: "Calculated", title }, problems: done.problems };
  } catch (error) {
    return notCalculated(error.message);
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
}
