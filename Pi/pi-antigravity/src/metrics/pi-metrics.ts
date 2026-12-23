import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { IDENTITY } from "../identity.ts";
import { plainObject } from "../values.ts";
import {
  PI_METRICS_AGENT_EVENT,
  PI_METRICS_AGENT_EVENT_V2,
  PI_METRICS_CAPABILITIES,
  PI_METRICS_CAPABILITIES_CONTRACT,
  PI_METRICS_CAPABILITIES_REQUEST,
  PI_METRICS_QUOTA_EVENT,
  V1_FIELDS,
  type AgentObservationV2,
  type QuotaObservation,
} from "./contract.ts";

/** The plugin pi-metrics, which may not be there, or be an older one: it says itself what it takes. */
export class PiMetrics {
  readonly #events: ExtensionAPI["events"];
  #takes: readonly unknown[] = [];

  constructor(events: ExtensionAPI["events"]) {
    this.#events = events;
    events.on(PI_METRICS_CAPABILITIES, (payload) => {
      const announced = plainObject(payload);
      if (announced?.contract === PI_METRICS_CAPABILITIES_CONTRACT && Array.isArray(announced.observations))
        this.#takes = announced.observations;
    });
    // The answer comes before this returns, unless pi-metrics loads later and then says so itself.
    events.emit(PI_METRICS_CAPABILITIES_REQUEST, { requester: IDENTITY.packageName });
  }

  /** Reports a step on the newest channel it takes; releases that announce nothing take the first one. */
  observe(observation: AgentObservationV2): void {
    if (this.#takes.includes(PI_METRICS_AGENT_EVENT_V2)) {
      this.#emit(PI_METRICS_AGENT_EVENT_V2, observation);
      return;
    }
    const fields = V1_FIELDS.map((name) => [name, observation[name]]);
    this.#emit(PI_METRICS_AGENT_EVENT, { version: 1, ...Object.fromEntries(fields) });
  }

  reportQuota(observation: QuotaObservation): void {
    if (this.#takes.includes(PI_METRICS_QUOTA_EVENT)) this.#emit(PI_METRICS_QUOTA_EVENT, observation);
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
