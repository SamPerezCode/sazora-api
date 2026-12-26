import type { RequestHandler } from "express";
import multer from "multer";
import { resolve } from "node:path";
import { z } from "zod";
import { AppError } from "../../../shared/errors/app-error";
import { emitInventoryChanged } from "../../../realtime/realtime.events";
import { resolveAssignedInventoryLocation } from "../services/inventory-location-access.service";
import { parseInventoryImportFile } from "../services/inventory-import-file.service";
import {
  checkInventoryImportSkus,
  createInventoryItemImport,
  validateInventoryImportLocation,
} from "../repositories/inventory-import.repository";

const receiveFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 4, parts: 5 },
  fileFilter: (_req, file, done) => {
    if (!file.originalname.toLowerCase().endsWith(".xlsx")) {
      done(new AppError("Usa un archivo .xlsx", 415, "INVALID_IMPORT_FILE"));
      return;
    }
    done(null, true);
  },
}).single("file");
const inventoryImportUpload: RequestHandler = (req, res, next) => {
  receiveFile(req, res, (error: unknown) => {
    if (error) {
      next(
        error instanceof multer.MulterError
          ? new AppError(
              error.code === "LIMIT_FILE_SIZE"
                ? "El Excel no puede superar 2 MB"
                : "Envía un único Excel en el campo file",
              400,
              "INVALID_IMPORT_FILE",
            )
          : error,
      );
      return;
    }
    next();
  });
};
const bodySchema = z
  .object({
    locationId: z.string().regex(/^[1-9]\d*$/),
    idempotencyKey: z.uuid().optional(),
    expectedHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
const importInventoryTemplateController: RequestHandler = (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.download(
    resolve("assets/inventory-import-template.xlsx"),
    "plantilla-articulos-inventario.xlsx",
  );
};
const previewInventoryImportController: RequestHandler = async (req, res) => {
  if (!req.auth)
    throw new AppError(
      "Se requiere autenticación",
      401,
      "AUTHENTICATION_REQUIRED",
    );
  const body = bodySchema.parse(req.body);
  const locationId = await resolveAssignedInventoryLocation(
    req.auth,
    body.locationId,
  );
  await validateInventoryImportLocation(req.auth.businessId, locationId);
  if (!req.file)
    throw new AppError(
      "Selecciona un archivo Excel",
      400,
      "IMPORT_FILE_REQUIRED",
    );
  const file = await parseInventoryImportFile(req.file.buffer);
  const conflicts = await checkInventoryImportSkus(req.auth.businessId, file);
  res.json({
    status: "success",
    data: {
      ...file,
      locationId,
      errors: [...file.errors, ...conflicts].slice(0, 100),
      valid: file.errors.length === 0 && conflicts.length === 0,
    },
  });
};
const createInventoryImportController: RequestHandler = async (req, res) => {
  if (!req.auth)
    throw new AppError(
      "Se requiere autenticación",
      401,
      "AUTHENTICATION_REQUIRED",
    );
  const body = bodySchema
    .extend({
      idempotencyKey: z.uuid(),
      expectedHash: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .parse(req.body);
  const locationId = await resolveAssignedInventoryLocation(
    req.auth,
    body.locationId,
  );
  if (!req.file)
    throw new AppError(
      "Selecciona el archivo revisado",
      400,
      "IMPORT_FILE_REQUIRED",
    );
  const file = await parseInventoryImportFile(req.file.buffer);
  if (file.fileHash !== body.expectedHash)
    throw new AppError(
      "El archivo cambió; vuelve a revisarlo",
      409,
      "IMPORT_FILE_CHANGED",
    );
  const result = await createInventoryItemImport(
    req.auth.businessId,
    req.auth.membershipId,
    locationId,
    body.idempotencyKey,
    file,
  );
  if (result.created) emitInventoryChanged(req.auth.businessId);
  res
    .status(result.created ? 201 : 200)
    .json({ status: "success", data: result });
};
export {
  inventoryImportUpload,
  importInventoryTemplateController,
  previewInventoryImportController,
  createInventoryImportController,
};
