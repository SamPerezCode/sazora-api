import { readProductSales } from "../repositories/product-sales-report.repository";
import type { SalesReportQuery } from "../schemas/sales-report.schema";
import { resolveSalesReportContext } from "./sales-report.service";
import { buildSalesReportWorkbook } from "./sales-workbook";

const exportSalesReport = async (
  businessId: string,
  query: SalesReportQuery,
): Promise<Buffer> => {
  const { business, scope, period, filters } = await resolveSalesReportContext(
    businessId,
    query,
  );
  const data = await readProductSales(businessId, filters, true);
  const workbook = buildSalesReportWorkbook(
    { business, scope, period },
    query,
    data,
  );
  return Buffer.from(await workbook.xlsx.writeBuffer());
};

export { exportSalesReport };
