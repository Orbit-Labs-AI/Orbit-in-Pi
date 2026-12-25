import { watch } from "node:fs";
import { basename, dirname } from "node:path";

const RELOAD_MS = 150;

/** Follow the name, not the inode: editors often replace the file. Reload still works if watching fails. */
export function followFile(path: string, changed: () => void): (() => void) | undefined {
  let timer: NodeJS.Timeout | undefined;
  try {
    const watcher = watch(dirname(path), { persistent: false }, (_event, name) => {
      if (name !== null && name !== basename(path)) return;
      clearTimeout(timer);
      timer = setTimeout(changed, RELOAD_MS).unref();
    });
    const stop = () => {
      clearTimeout(timer);
      watcher.close();
    };
    watcher.on("error", stop);
    return stop;
  } catch {
    return undefined;
  }
}
