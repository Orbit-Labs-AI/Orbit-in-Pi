import type { SwarmStatus } from "./status.ts";

export function swarmSummary(status: SwarmStatus): string {
  const { working, waiting, killed } = status.counts;
  return `🐝 Swarm "${status.name}": ${working} working, ${waiting} waiting, ${killed} killed · board #${status.boardHead}`;
}

export function swarmReport(status: SwarmStatus): string {
  const { working, waiting, killed } = status.counts;
  return [
    `🐝 Swarm: ${status.name} (board #${status.boardHead})`,
    `  coordinator: ${status.coordinatorId}`,
    `  summary:     ${working} working · ${waiting} waiting · ${killed} killed`,
    ...status.members.map(
      ({ name, role, phase, model }) => `  - ${name} [${role}]: ${phase}${model ? ` (${model})` : ""}`,
    ),
  ].join("\n");
}
