/** Value the remaining stock at the incoming cost when replenishing a deficit.
 * Historical sale costs stay unchanged; the before/after snapshots retain the
 * valuation difference instead of dividing by a zero or negative quantity.
 */
const replenishDeficit = (
  stockBefore: bigint,
  quantity: bigint,
  unitCost: bigint,
) => {
  const stockAfter = stockBefore + quantity;
  const absolute = stockAfter < 0n ? -stockAfter : stockAfter;
  const value = (absolute * unitCost + 500n) / 1000n;
  return {
    stockAfter,
    valueAfter: stockAfter < 0n ? -value : value,
    averageCostAfter: stockAfter === 0n ? null : unitCost,
  };
};

export { replenishDeficit };
