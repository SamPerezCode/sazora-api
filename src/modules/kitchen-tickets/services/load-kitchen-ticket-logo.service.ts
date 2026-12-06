import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";

import { AppError } from "../../../shared/errors/app-error";
import { preparePrintLogo } from "../../../shared/images/prepare-print-logo";

const loadKitchenTicketLogo = async (
  enabled: boolean,
  logoUrl: string | null,
): Promise<string | null> => {
  if (!enabled) {
    return null;
  }

  if (!logoUrl) {
    throw new AppError(
      "Configura un logo o desactiva el logo en comandas",
      409,
      "PRINT_LOGO_REQUIRED",
    );
  }

  if (!/^\/uploads\/business-logos\/[0-9a-f-]{36}\.webp$/i.test(logoUrl)) {
    throw new AppError(
      "La referencia del logo no es válida",
      409,
      "PRINT_LOGO_UNAVAILABLE",
    );
  }

  try {
    const source = await readFile(
      resolve(process.cwd(), "uploads", "business-logos", basename(logoUrl)),
    );

    return (await preparePrintLogo(source)).toString("base64");
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw new AppError(
      "No fue posible preparar el logo de la comanda",
      409,
      "PRINT_LOGO_UNAVAILABLE",
    );
  }
};

export { loadKitchenTicketLogo };
