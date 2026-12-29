import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** As the extension of a terminal does it: a message nobody sees goes ahead of the first prompt of a session. */
export default function hiddenNote(pi: ExtensionAPI): void {
  let isTold = false;
  pi.on("before_agent_start", () => {
    if (isTold) return;
    isTold = true;
    pi.sendMessage({ customType: "note", content: "You run in pane 7.", display: false }, { triggerTurn: false });
  });
}
