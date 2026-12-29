/** The session entries Pi Metrics writes and reads back; reports it keeps are stored under the channel they came on. */
export const ENTRY = {
  request: "orbit.pi-metrics.v3",
  requestV2: "orbit.pi-metrics.v2",
  requestV1: "orbit.pi-metrics.v1",
  run: "orbit.pi-metrics.activity.v3",
  runV2: "orbit.pi-metrics.run.v2",
  trace: "orbit.pi-metrics.trace.v2",
  delegation: "orbit.pi-metrics.delegation.v1",
  children: "orbit.pi-metrics.child.v1",
  linked: "orbit.pi-metrics.linked.v1",
} as const;
