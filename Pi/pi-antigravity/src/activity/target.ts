import type { SwarmMember, SwarmStatus } from "../swarm/status.ts";

export interface Target {
  readonly agent?: SwarmMember;
  readonly message?: string;
}

/** What `@name`, `name` or `#12` stands for in a team; undefined when it has nothing of that name. */
export function targetOf(about: string, { members, posts }: SwarmStatus): Target | undefined {
  if (!about) return {};
  if (about.startsWith("#")) return posts.some(({ seq }) => about === `#${seq}`) ? { message: about } : undefined;
  const name = about.replace(/^@/, "").toLowerCase();
  const agent = members.find((member) => member.name.toLowerCase() === name);
  return agent && { agent };
}
