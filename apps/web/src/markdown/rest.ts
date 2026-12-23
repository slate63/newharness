/** Drawing that is quicker than this is not noticed. */
const unnoticed = 16;
const longestRest = 3000;

/** How long a growing text stays as it is after drawing it took `cost` milliseconds, so that most of the time is left for the person. */
export const restAfter = (cost: number): number => (cost <= unnoticed ? 0 : Math.min(4 * cost, longestRest));
