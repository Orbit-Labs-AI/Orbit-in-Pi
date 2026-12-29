import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { IDENTITY } from "../identity.ts";
import {
  AGENT_EVENT,
  AGENT_EVENT_V2,
  CAPABILITIES,
  CAPABILITIES_CONTRACT,
  CAPABILITIES_REQUEST,
  QUOTA_EVENT,
  type AgentObservationV2,
  type QuotaReport,
} from "../kit/metrics/contract.ts";
import { V1_FIELDS } from "../kit/metrics/observation.ts";
import { plainObject } from "../values.ts";

/** The plugin pi-metrics, which may not be there, or be an older one: it says itself what it takes. */
export class PiMetrics {
  readonly #events: ExtensionAPI["events"];
  #takes: readonly string[] = [];

  constructor(events: ExtensionAPI["events"]) {
    this.#events = events;
    events.on(CAPABILITIES, (payload) => {
      const announced = plainObject(payload);
      if (announced?.contract === CAPABILITIES_CONTRACT && Array.isArray(announced.observations))
        this.#takes = announced.observations.filter((name): name is string => typeof name === "string");
    });
    // The answer comes before this returns, unless pi-metrics loads later and then says so itself.
    events.emit(CAPABILITIES_REQUEST, { requester: IDENTITY.packageName });
  }

  /** Reports a step on the newest channel it takes; releases that announce nothing take the first one. */
  observe(observation: AgentObservationV2): void {
    if (this.#takes.includes(AGENT_EVENT_V2)) {
      this.#emit(AGENT_EVENT_V2, observation);
      return;
    }
    const fields = V1_FIELDS.map((name) => [name, observation[name]]);
    this.#emit(AGENT_EVENT, { version: 1, ...Object.fromEntries(fields) });
  }

  reportQuota(observation: QuotaReport): void {
    if (this.#takes.includes(QUOTA_EVENT)) this.#emit(QUOTA_EVENT, observation);
  }

  /** An error of a listener, or of an API Pi has replaced, must not reach a turn. */
  #emit(channel: string, payload: object): void {
    try {
      this.#events.emit(channel, payload);
    } catch {
      // The numbers are lost, and nothing else.
    }
  }
}
