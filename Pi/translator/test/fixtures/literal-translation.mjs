import { DEFAULTS } from "../../shared/core.mjs";

export const config = Object.freeze({ ...DEFAULTS, enabled: true, outputEnabled: true, cacheEnabled: false });
export const answer = (text) => ({ stopReason: "stop", content: [{ type: "text", text }] });
export const messageText = (context) => context.messages[0].content[0].text;
export const markersIn = (text) => [...text.matchAll(/__PT_[a-f\d]{8}_\d+__/gu)].map(([token]) => token);
