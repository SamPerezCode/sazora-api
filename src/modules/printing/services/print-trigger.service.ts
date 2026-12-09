import { createHash } from "node:crypto";
import type { z } from "zod";
import { AppError } from "../../../shared/errors/app-error";
import type { AuthenticatedSession } from "../../auth/auth.types";
import type { PrintDestination, PrintScope } from "../printing.types";
import { findPrintSourceContext } from "../repositories/printing-document.repository";
import {
  readPrintTriggerSettings,
  writePrintTriggerSettings,
  readPrintTriggerState,
} from "../repositories/print-trigger.repository";
import { printingRepository as repo } from "../repositories/printing.repository";
import type { Executor } from "../repositories/printing.repository";
import type {
  printTriggerSchema,
  printTriggerSettingsSchema,
} from "../schemas/printing.schema";
import {
  assertLocationAccess,
  ensureInitialPrintJob,
} from "./printing.service";

const getTriggerSettings = async (
  auth: AuthenticatedSession,
  locationId: string,
) => {
  const scope = await assertLocationAccess(auth, locationId);
  return { ...scope, ...(await readPrintTriggerSettings(scope)) };
};
const saveTriggerSettings = async (
  auth: AuthenticatedSession,
  input: z.infer<typeof printTriggerSettingsSchema>,
) => {
  const scope = await assertLocationAccess(auth, input.locationId);
  return repo.withScope(scope, async (db) => {
    const previous = await readPrintTriggerSettings(scope, db);
    await writePrintTriggerSettings(scope, auth.membershipId, input, db);
    await repo.event(
      db,
      scope,
      "PRINT_TRIGGER_SETTINGS_UPDATED",
      { previous, settings: input },
      { membershipId: auth.membershipId },
    );
    return { ...scope, ...(await readPrintTriggerSettings(scope, db)) };
  });
};

// Stable UUID identity derived from the issued document, not a click or a page load.
const triggerRequestKey = (
  businessId: string,
  input: z.infer<typeof printTriggerSchema>,
): string => {
  const identity =
    input.source.type === "PREBILL"
      ? input.source.prebillId
      : input.source.type === "SALE_RECEIPT"
        ? input.source.receiptId
        : input.source.kitchenTicketPrintId;
  const h = createHash("sha256")
    .update(
      `sazora-print-trigger-v1:${businessId}:${input.source.type}:${identity}:${input.paperWidth}`,
    )
    .digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

const requestPrintTrigger = async (
  auth: AuthenticatedSession,
  input: z.infer<typeof printTriggerSchema>,
) => {
  const permission =
    input.source.type === "KITCHEN_TICKET_PRINT"
      ? "kitchen.tickets.read"
      : "orders.read";
  if (!auth.permissions.includes(permission))
    throw new AppError(
      `Se requiere ${permission}`,
      403,
      "PRINT_PERMISSION_DENIED",
    );
  const context = await findPrintSourceContext(auth.businessId, input.source);
  await assertLocationAccess(auth, context.locationId);
  const destination: PrintDestination =
    input.source.type === "KITCHEN_TICKET_PRINT"
      ? {
          kind: "PREPARATION_AREA",
          preparationAreaId: context.preparationAreaId!,
        }
      : { kind: "CUSTOMER_DOCUMENTS" };
  const requestKey = triggerRequestKey(auth.businessId, input);
  const base = {
    trigger: input.trigger,
    source: input.source,
    destination,
    paperWidth: input.paperWidth,
    requestKey,
  };
  const guard = async (scope: PrintScope, db: Executor): Promise<void> => {
    const settings = await readPrintTriggerSettings(scope, db);
    if (
      (input.trigger === "KITCHEN_DOCUMENT" &&
        !settings.kitchenAutoPrintEnabled) ||
      (input.trigger === "PAID_SALE" && !settings.saleReceiptAutoPrintEnabled)
    )
      throw new AppError(
        "La impresión automática de este documento está desactivada",
        409,
        "PRINT_TRIGGER_DISABLED",
      );
    const width =
      input.trigger === "KITCHEN_DOCUMENT"
        ? settings.kitchenPaperWidth
        : input.trigger === "PAID_SALE"
          ? settings.saleReceiptPaperWidth
          : input.paperWidth;
    if (width !== input.paperWidth)
      throw new AppError(
        "El ancho no coincide con la configuración de impresión de la sede",
        409,
        "PRINT_TRIGGER_WIDTH_MISMATCH",
      );
    const state = await readPrintTriggerState(scope, input.source, db);
    if (!state)
      throw new AppError(
        "El documento ya no está disponible",
        404,
        "PRINT_SOURCE_NOT_FOUND",
      );
    if (input.trigger === "KITCHEN_DOCUMENT") {
      if (
        !["PRINT_ONLY", "PRINT_AND_SCREEN"].includes(state.workflowMode ?? "")
      )
        throw new AppError(
          "El modo persistido de la orden no habilita impresión de comanda",
          409,
          "PRINT_KITCHEN_MODE_NOT_PRINTABLE",
        );
      if (!["INITIAL", "MODIFICATION"].includes(state.printType ?? ""))
        throw new AppError(
          "Las copias requieren la acción explícita de reimpresión",
          409,
          "PRINT_TRIGGER_REPRINT_REQUIRED",
        );
      if (state.ticketVersion !== state.currentVersion)
        throw new AppError(
          "La comanda tiene otra versión; consulta su historial",
          409,
          "PRINT_KITCHEN_VERSION_STALE",
        );
    }
    if (input.trigger === "PAID_SALE" && !state.paid)
      throw new AppError(
        "La venta no está completada con pago aplicado y orden cerrada",
        409,
        "PRINT_SALE_NOT_PAID",
      );
  };
  try {
    const result = await ensureInitialPrintJob(
      auth,
      {
        idempotencyKey: requestKey,
        source: input.source,
        destination,
        paperWidth: input.paperWidth,
      },
      guard,
    );
    return {
      ...base,
      outcome: result.created ? ("QUEUED" as const) : ("EXISTING" as const),
      ...result,
      issue: null,
    };
  } catch (error) {
    // Printing is a separate request AFTER the commercial operation. Never asks to repeat it.
    if (!(error instanceof AppError) || error.statusCode !== 409) throw error;
    const skipped = [
      "PRINT_TRIGGER_DISABLED",
      "PRINT_KITCHEN_MODE_NOT_PRINTABLE",
    ].includes(error.code);
    return {
      ...base,
      outcome: skipped ? ("SKIPPED" as const) : ("BLOCKED" as const),
      created: false,
      job: null,
      issue: { code: error.code, message: error.message },
    };
  }
};
export {
  getTriggerSettings,
  saveTriggerSettings,
  requestPrintTrigger,
  triggerRequestKey,
};
