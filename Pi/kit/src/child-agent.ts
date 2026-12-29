/** A Pi or Rex child can have a terminal of its own without a user waiting there. */
export function isChildAgent(env: NodeJS.ProcessEnv = process.env): boolean {
  const { PI_SUBAGENT_CHILD, PI_SUBAGENT_CHILD_AGENT, PI_SUBAGENT_PARENT_PID, PI_SUBAGENT_RUN_ID, REX_AGENT_DEPTH } =
    env;
  return (
    Boolean(PI_SUBAGENT_CHILD_AGENT || PI_SUBAGENT_PARENT_PID || PI_SUBAGENT_RUN_ID) ||
    /^(?:1|true)$/i.test(PI_SUBAGENT_CHILD ?? "") ||
    /^0*[1-9]\d*$/.test(REX_AGENT_DEPTH ?? "")
  );
}
