import type { StepTelemetry } from "../telemetry/types.ts";

export interface StepReading {
  readNewSteps(conversationId: string, afterStep: number): StepTelemetry[];
}

/** Hands out each step of a conversation once. */
export class StepCursors {
  readonly #last = new Map<string, number>();

  take(reader: StepReading, conversationId: string): StepTelemetry[] {
    const steps = reader.readNewSteps(conversationId, this.#last.get(conversationId) ?? -1);
    const last = steps.at(-1);
    if (last) this.#last.set(conversationId, last.stepIdx);
    return steps;
  }
}
