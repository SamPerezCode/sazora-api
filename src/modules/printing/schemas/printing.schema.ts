import { z } from "zod";

const databaseIdSchema = z.string().regex(/^[1-9]\d*$/);
const printUuidSchema = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const secretSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const reasonSchema = z.string().trim().min(1).max(500);

const destinationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("CUSTOMER_DOCUMENTS") }).strict(),
  z
    .object({
      kind: z.literal("PREPARATION_AREA"),
      preparationAreaId: databaseIdSchema,
    })
    .strict(),
]);

const documentSourceSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("ADVANCE_PAYMENT_RECEIPT"),
      orderId: databaseIdSchema,
      paymentBatchId: databaseIdSchema,
      receiptId: printUuidSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("PREBILL"),
      orderId: databaseIdSchema,
      prebillId: printUuidSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("SALE_RECEIPT"),
      saleId: databaseIdSchema,
      receiptId: printUuidSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("KITCHEN_TICKET_PRINT"),
      kitchenTicketId: databaseIdSchema,
      kitchenTicketPrintId: databaseIdSchema,
    })
    .strict(),
]);

const printerProfileSchema = z
  .object({
    profileId: z.string().trim().min(1).max(100),
    physicalPaperWidthMm: z.union([z.literal(58), z.literal(80)]),
    printableWidthMm: z.number().positive().max(80),
    dpi: z.number().int().min(72).max(1200),
    acceptedPdfWidthsMm: z
      .array(z.union([z.literal(58), z.literal(72), z.literal(80)]))
      .min(1)
      .max(3),
  })
  .strict()
  .refine(
    (profile) => profile.printableWidthMm <= profile.physicalPaperWidthMm,
    { message: "El ancho imprimible no puede superar el papel físico" },
  );

const createPairingSchema = z
  .object({
    locationId: databaseIdSchema,
    name: z.string().trim().min(1).max(120),
  })
  .strict();

const enrollAgentSchema = z
  .object({
    enrollmentCode: secretSchema,
    installationId: printUuidSchema,
    name: z.string().trim().min(1).max(120),
  })
  .strict();

const registerPrinterSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    localQueueName: z.string().trim().min(1).max(190),
    profile: printerProfileSchema,
    isActive: z.boolean().default(true),
  })
  .strict();

const bindDestinationSchema = z
  .object({
    locationId: databaseIdSchema,
    destination: destinationSchema,
    printerId: printUuidSchema,
  })
  .strict();

// Scope comes only from the authenticated device. Expected value prevents stale edits.
const agentDestinationBindingSchema = z
  .object({
    destination: destinationSchema,
    printerId: printUuidSchema.nullable(),
    expectedPrinterId: printUuidSchema.nullable(),
  })
  .strict();

const createPrintJobSchema = z
  .object({
    idempotencyKey: printUuidSchema,
    source: documentSourceSchema,
    destination: destinationSchema,
    paperWidth: z.union([z.literal(58), z.literal(80)]).default(80),
  })
  .strict();

const printTriggerSchema = z
  .object({
    trigger: z.enum([
      "KITCHEN_DOCUMENT",
      "PREBILL_PRINT",
      "PAID_SALE",
      "ADVANCE_PAYMENT",
    ]),
    source: documentSourceSchema,
    paperWidth: z.union([z.literal(58), z.literal(80)]),
  })
  .strict()
  .refine(
    (input) =>
      (input.trigger === "KITCHEN_DOCUMENT" &&
        input.source.type === "KITCHEN_TICKET_PRINT") ||
      (input.trigger === "PREBILL_PRINT" && input.source.type === "PREBILL") ||
      (input.trigger === "PAID_SALE" && input.source.type === "SALE_RECEIPT") ||
      (input.trigger === "ADVANCE_PAYMENT" &&
        input.source.type === "ADVANCE_PAYMENT_RECEIPT"),
    { message: "El disparador no corresponde al tipo de documento" },
  );

const printTriggerSettingsSchema = z
  .object({
    locationId: databaseIdSchema,
    kitchenAutoPrintEnabled: z.boolean(),
    saleReceiptAutoPrintEnabled: z.boolean(),
    kitchenPaperWidth: z.union([z.literal(58), z.literal(80)]),
    saleReceiptPaperWidth: z.union([z.literal(58), z.literal(80)]),
  })
  .strict();

const claimPrintJobSchema = z
  .object({
    claimRequestId: printUuidSchema,
    // Generated and persisted by the agent BEFORE the HTTP request. Never stored in clear text.
    leaseToken: secretSchema,
  })
  .strict();

const leaseSchema = z.object({ leaseToken: secretSchema }).strict();
const receivedPrintJobSchema = z
  .object({
    attemptId: printUuidSchema,
    leaseToken: secretSchema,
    sha256: sha256Schema,
    persistedAt: z.string().datetime(),
  })
  .strict();

const reportResultSchema = z
  .object({
    outcome: z.enum([
      "EXECUTION_FINISHED",
      "FAILED_BEFORE_SEND",
      "OUTCOME_UNKNOWN",
    ]),
    auxiliary: z
      .object({
        status: z.enum(["NOT_STARTED", "COMPLETED", "FAILED", "UNKNOWN"]),
        exitCode: z.number().int().nullable(),
      })
      .strict(),
    spooler: z
      .object({
        status: z.enum(["NOT_OBSERVED", "ACCEPTED", "REJECTED"]),
        jobId: z.string().min(1).max(190).nullable(),
      })
      .strict(),
    physical: z.object({ status: z.literal("UNVERIFIED") }).strict(),
    error: z
      .object({
        code: z.string().regex(/^[A-Z0-9_]{1,100}$/),
        message: z.string().trim().min(1).max(500),
      })
      .strict()
      .nullable(),
    reportedAt: z.string().datetime(),
  })
  .strict()
  .superRefine((result, context) => {
    if (
      result.outcome === "EXECUTION_FINISHED" &&
      (result.auxiliary.status !== "COMPLETED" ||
        result.auxiliary.exitCode !== 0 ||
        result.error !== null ||
        result.spooler.status === "REJECTED")
    ) {
      context.addIssue({
        code: "custom",
        message:
          "EXECUTION_FINISHED requiere auxiliar completado con código 0, sin error ni rechazo del spooler",
      });
    }
    if (
      result.outcome === "FAILED_BEFORE_SEND" &&
      (result.auxiliary.status !== "NOT_STARTED" ||
        result.auxiliary.exitCode !== null ||
        result.spooler.status !== "NOT_OBSERVED" ||
        result.error === null)
    ) {
      context.addIssue({
        code: "custom",
        message:
          "FAILED_BEFORE_SEND requiere evidencia de que el auxiliar no se inició",
      });
    }
    if (result.spooler.status !== "ACCEPTED" && result.spooler.jobId !== null) {
      context.addIssue({
        code: "custom",
        message: "Solo se admite jobId con aceptación observada del spooler",
      });
    }
  });

const physicalConfirmationSchema = z
  .object({
    confirmed: z.literal(true),
    method: z.literal("MANUAL"),
    executionStopped: z.literal(true),
    notes: reasonSchema,
  })
  .strict();

const resolveUnknownSchema = z
  .object({
    decision: z.literal("CONFIRM_NOT_PRINTED"),
    executionStopped: z.literal(true),
    reason: reasonSchema,
  })
  .strict();

const reprintJobSchema = z
  .object({
    idempotencyKey: printUuidSchema,
    reason: reasonSchema,
  })
  .strict();

const locationQuerySchema = z.object({ locationId: databaseIdSchema }).strict();
const jobListQuerySchema = z
  .object({
    locationId: databaseIdSchema,
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export {
  printTriggerSchema,
  printTriggerSettingsSchema,
  agentDestinationBindingSchema,
  bindDestinationSchema,
  claimPrintJobSchema,
  createPairingSchema,
  createPrintJobSchema,
  destinationSchema,
  documentSourceSchema,
  enrollAgentSchema,
  jobListQuerySchema,
  leaseSchema,
  locationQuerySchema,
  physicalConfirmationSchema,
  printerProfileSchema,
  printUuidSchema,
  receivedPrintJobSchema,
  registerPrinterSchema,
  reportResultSchema,
  reprintJobSchema,
  resolveUnknownSchema,
};
