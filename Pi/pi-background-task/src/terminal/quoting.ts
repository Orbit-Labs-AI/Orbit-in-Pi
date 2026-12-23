export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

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
 * Appends output as it comes: `head -c` instead of `cat` would hold that of a running task back. macOS's /bin/sh counts
 * ulimit -f in blocks of 1024 bytes, dash in 512, where the limit is half as high.
 */
export function cappedAppend(file: string, maxBytes: number): string {
  const target = shellQuote(file);
  const blocks = Math.max(1, Math.ceil(maxBytes / 1024));
  const notice = shellQuote("\n[pi-background-task: output.log reached its size limit; later output was not saved]\n");
  return `(ulimit -f ${blocks}; exec cat >> ${target}) 2>/dev/null; [ $? -lt 128 ] || printf '%s' ${notice} >> ${target}`;
}

export function saveOutput(file: string, maxBytes: number): string {
  return escapePipe(cappedAppend(file, maxBytes));
}
