import { isRecord } from "../kit/json.ts";
import { AGENT_EVENT, AGENT_EVENT_V2, AGENT_MODES } from "./observation.ts";
import { QUOTA_EVENT } from "./quota-report.ts";
import { USAGE_MARKER } from "./usage-marker.ts";

/** Where Pi Metrics tells other extensions which reports it understands, and where they ask for it. */
export const CAPABILITIES = "orbit.pi-metrics.capabilities";
export const CAPABILITIES_REQUEST = "orbit.pi-metrics.capabilities.request";

export const capabilities = (version: string, sessionId: string | null) => ({
  contract: `${CAPABILITIES}.v1`,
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
