import { shellQuote } from "../kit/programs.ts";
import { endMark } from "../protocol.mjs";

/** tmux expands # formats in a working directory, and in a pipe-pane command also the % sequences of strftime. */
export function escapeFormat(text: string): string {
  return text.replaceAll("#", "##");
}

function escapePipe(text: string): string {
  return escapeFormat(text.replaceAll("%", "%%"));
}

/** A semicolon at the end of a word would end the tmux command. */
export function tmuxWord(text: string): string {
  return text.endsWith(";") ? `${text.slice(0, -1)}\\;` : text;
}

/**
 * Saves what comes in, as it comes, up to a limit, and at the end what was too much: a failed command says why last.
 * tee goes on past the limit, where another reader would miss what was read ahead of it. The log is cut if it does not
 * end as the output did. A log that was deleted meanwhile is none of these, and its successor has a logger of its own.
 */
export function logger(log: string, maxBytes: number): string {
  const [file, mark] = [log, endMark(log)].map(shellQuote);
  const end = `${file}.$$`;
  const blocks = Math.max(1, Math.ceil(maxBytes / (process.platform === "darwin" ? 1024 : 512)));
  const notice = shellQuote(
    "\n[pi-background-task: output.log reached its size limit; the last 64 KiB of the output follow]\n",
  );
  const save = `(trap '' XFSZ; ulimit -f ${blocks}; exec tee -a ${file}) 2>/dev/null | tail -c 65536 > ${end}`;
  const compare = `tail -c 65536 ${file} | cmp -s - ${end}`;
  return `${save}; ${compare}; [ $? != 1 ] || { printf '%s' ${notice}; cat ${end}; } >> ${file}; mv ${end} ${mark}`;
}

export function saveOutput(log: string, maxBytes: number): string {
  return escapePipe(logger(log, maxBytes));
}
