/** The same choices in every run; another seed gives others. */
export function randomly(seed) {
  let state = seed * 7919;
  const below = (count) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return (state >>> 8) % count;
  };
  const pick = (list) => list[below(list.length)];
  const some = (most, make, joined) => Array.from({ length: 1 + below(most) }, make).join(joined);
  return { below, pick, some };
}
