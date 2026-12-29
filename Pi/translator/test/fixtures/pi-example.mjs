const text = { type: "string" };
const item = { type: "object", properties: { agent: text, task: text, cwd: text }, required: ["agent", "task"] };
const items = { type: "array", items: item };

/** The parameters of the `subagent` tool in Pi's example, for tests that don't load the example itself. */
export const EXAMPLE_PARAMETERS = {
  type: "object",
  properties: {
    agent: text,
    task: text,
    tasks: items,
    chain: items,
    agentScope: text,
    confirmProjectAgents: { type: "boolean" },
    cwd: text,
  },
};
export const exampleTools = () => [{ name: "read" }, { name: "subagent", parameters: EXAMPLE_PARAMETERS }];
