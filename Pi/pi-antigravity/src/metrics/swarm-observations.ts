import type { SwarmStatus } from "../swarm/status.ts";
import type { AgentObservationV2 } from "./contract.ts";
import { stepObservation, type ObservationTarget } from "./observations.ts";
import { StepCursors, type StepReading } from "./step-cursors.ts";

/** What the workers of a Swarm did, step by step; the coordinator's steps belong to Pi's own replies. */
export class SwarmObservations {
  readonly #cursors = new StepCursors();

  collect(swarm: SwarmStatus, reader: StepReading, accountId: string, target: ObservationTarget): AgentObservationV2[] {
    const { workers, members } = swarm;
    const coordinator = members.find((member) => !workers.includes(member));
    return workers.flatMap(({ name, conversationId, model }) => {
      const origin = {
        source: "antigravity-swarm",
        mode: "swarm" as const,
        agentId: name,
        parentAgentId: coordinator?.name ?? "coordinator",
        conversationId,
        provider: accountId,
        ...(model ? { model } : {}),
      };
      return this.#cursors.take(reader, conversationId).map((step) => stepObservation(step, origin, target));
    });
  }
}
