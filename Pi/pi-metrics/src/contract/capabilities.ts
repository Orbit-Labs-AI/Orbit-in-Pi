import { isRecord } from "../kit/json.ts";
import {
  AGENT_EVENT,
  AGENT_EVENT_V2,
  AGENT_MODES,
  CAPABILITIES_CONTRACT,
  QUOTA_EVENT,
  USAGE_MARKER,
} from "../kit/metrics/contract.ts";

export const capabilities = (version: string, sessionId: string | null) => ({
  contract: CAPABILITIES_CONTRACT,
  product: "pi-metrics",
  version,
  sessionId,
  observations: [AGENT_EVENT, AGENT_EVENT_V2, QUOTA_EVENT],
  usageMarker: USAGE_MARKER,
  modes: [...AGENT_MODES],
});

/** Nothing, `{}` or `{ requester }`; anything else is not a request. */
export function isCapabilityRequest(data: unknown): boolean {
  if (data === undefined) return true;
  if (!isRecord(data)) return false;
  const { requester, ...others } = data;
  return !Object.keys(others).length && (requester === undefined || typeof requester === "string");
}
