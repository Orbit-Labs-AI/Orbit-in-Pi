/** ECMA-48: OSC strings (titles, links), DCS, SOS, PM and APC strings (images), CSI (colours, cursor), short escapes. */
const SEQUENCES =
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b(?:[ -/]+[0-~]|[0-OQ-WYZ\\`-~])/g;
const UNFINISHED = /\x1b(?:\][^\x07\x1b]*|[PX^_][^\x1b]*|\[[0-?]*[ -/]*|[ -/]*)$/;
const CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

export function endsInsideSequence(text: string): boolean {
  return UNFINISHED.test(text);
}

/** Output as a terminal shows it: a line that was drawn again and again (a progress bar) is its last state. */
export function plainOutput(text: string): string {
  const plain = text.replace(SEQUENCES, "").replace(UNFINISHED, "");
  const drawn = /[\r\b]/.test(plain) ? plain.split("\n").map(lastState).join("\n") : plain;
  return drawn.replace(CONTROLS, "");
}

function lastState(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === "\r") end -= 1;
  const drawn = line.slice(line.lastIndexOf("\r", end - 1) + 1, end);
  if (!drawn.includes("\b")) return drawn;
  const shown: string[] = [];
  for (const character of drawn) {
    if (character === "\b") shown.pop();
    else shown.push(character);
  }
  return shown.join("");
}
