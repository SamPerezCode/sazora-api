import type { RequestHandler } from "express";
import { z } from "zod";

import { AppError } from "../../../shared/errors/app-error";
import { findKitchenTicketPrint } from "../repositories/kitchen-ticket-print.repository";
import { kitchenTicketReprintParamsSchema } from "../schemas/kitchen-ticket-print.schema";
import { assertKitchenTicketLocationAccess } from "../services/kitchen-ticket-location-access.service";
import { buildKitchenTicketPrintPdf } from "../services/kitchen-ticket-print-pdf.service";

const kitchenTicketPdfQuerySchema = z
  .object({
    paperWidth: z
      .enum(["58", "80"])
      .default("80")
      .transform((value): 58 | 80 => (value === "58" ? 58 : 80)),

    download: z.enum(["0", "1"]).default("0"),
  })
  .strict();

const getKitchenTicketPrintPdfController: RequestHandler = async (
  request,
  response,
) => {
  if (!request.auth) {
    throw new AppError(
      "Se requiere autenticación",
      401,
      "AUTHENTICATION_REQUIRED",
    );
  }

  const { kitchenTicketId, kitchenTicketPrintId } =
    kitchenTicketReprintParamsSchema.parse(request.params);

  const { paperWidth, download } = kitchenTicketPdfQuerySchema.parse(
    request.query,
  );

  await assertKitchenTicketLocationAccess(request.auth, kitchenTicketId);

  const print = await findKitchenTicketPrint(
    request.auth.businessId,
    kitchenTicketId,
    kitchenTicketPrintId,
  );

  if (!print) {
    throw new AppError(
      "El registro de impresión no existe para esta comanda",
      404,
      "KITCHEN_TICKET_PRINT_NOT_FOUND",
    );
  }

  const pdf = await buildKitchenTicketPrintPdf(print, paperWidth);
  const disposition = download === "1" ? "attachment" : "inline";

  response.set({
    "Content-Type": "application/pdf",
    "Content-Disposition":
      `${disposition}; filename="comanda-${kitchenTicketId}` +
      `-registro-${kitchenTicketPrintId}-${paperWidth}mm.pdf"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });

  response.status(200).send(pdf);
};

export { getKitchenTicketPrintPdfController };
