import { EFFORTS, isEffort, type AgyEffort } from "../agy/types.ts";

/** The effort itself or the closest lower one that is offered; what is asked for when there is none, for AGY to refuse. */
export function nearestLower(wanted: AgyEffort, offered: readonly AgyEffort[]): AgyEffort {
  const lower = EFFORTS.slice(0, EFFORTS.indexOf(wanted) + 1);
  return lower.findLast((effort) => offered.includes(effort)) ?? wanted;
}

/** The effort for Pi's thinking level; Pi clamps the level by the map below, so this rarely changes anything. */
export function toAgyEffort(level: string | undefined, efforts: readonly AgyEffort[]): AgyEffort {
  const wanted = level === "minimal" ? "low" : isEffort(level) ? level : (efforts.at(-1) ?? "high");
  const nearest = nearestLower(wanted, efforts);
  return efforts.includes(nearest) ? nearest : (efforts[0] ?? "high");
}
