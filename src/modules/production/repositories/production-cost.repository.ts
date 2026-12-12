import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { databasePool } from "../../../database/pool";
import {
  decimalToScaledBigInt,
  scaledBigIntToDecimal,
} from "../../../shared/math/fixed-decimal";
import { additionalCostsSchema } from "../schemas/additional-cost.schema";
import type {
  AdditionalProductionCost,
  ProductionCostSummary,
} from "../schemas/additional-cost.schema";

const parseAdditionalCosts = (value: unknown): AdditionalProductionCost[] =>
  additionalCostsSchema.parse(
    typeof value === "string" ? JSON.parse(value) : (value ?? []),
  );
const sumAdditionalCosts = (costs: readonly AdditionalProductionCost[]) =>
  costs.reduce((sum, c) => sum + decimalToScaledBigInt(c.amount, 6), 0n);
const storeProductionCosts = async (
  db: PoolConnection,
  businessId: string,
  movementId: string,
  materialCost: bigint,
  costs: readonly AdditionalProductionCost[],
) => {
  const additional = sumAdditionalCosts(costs);
  const estimated = sumAdditionalCosts(
    costs.filter((c) => c.costType === "ESTIMATED"),
  );
  await db.execute(
    `INSERT INTO production_cost_details(business_id,movement_id,material_cost,additional_cost,estimated_additional_cost,total_cost,additional_costs) VALUES(?,?,?,?,?,?,?)`,
    [
      businessId,
      movementId,
      scaledBigIntToDecimal(materialCost, 6),
      scaledBigIntToDecimal(additional, 6),
      scaledBigIntToDecimal(estimated, 6),
      scaledBigIntToDecimal(materialCost + additional, 6),
      JSON.stringify(costs),
    ],
  );
};
const readProductionCosts = async (
  businessId: string,
  movementId: string,
): Promise<{
  additionalCosts: AdditionalProductionCost[];
  costSummary: ProductionCostSummary | null;
}> => {
  const [rows] = await databasePool.execute<
    (RowDataPacket & {
      materialCost: string;
      additionalCost: string;
      estimatedAdditionalCost: string;
      totalCost: string;
      costs: unknown;
    })[]
  >(
    `SELECT CAST(material_cost AS CHAR) AS materialCost,CAST(additional_cost AS CHAR) AS additionalCost,
     CAST(estimated_additional_cost AS CHAR) AS estimatedAdditionalCost,CAST(total_cost AS CHAR) AS totalCost,additional_costs AS costs
     FROM production_cost_details WHERE business_id=? AND movement_id=?`,
    [businessId, movementId],
  );
  const row = rows[0];
  if (!row) return { additionalCosts: [], costSummary: null };
  return {
    additionalCosts: parseAdditionalCosts(row.costs),
    costSummary: {
      materialCost: row.materialCost,
      additionalCost: row.additionalCost,
      estimatedAdditionalCost: row.estimatedAdditionalCost,
      totalCost: row.totalCost,
      hasEstimatedCosts:
        decimalToScaledBigInt(row.estimatedAdditionalCost, 6) > 0n,
    },
  };
};
export {
  parseAdditionalCosts,
  sumAdditionalCosts,
  storeProductionCosts,
  readProductionCosts,
};
