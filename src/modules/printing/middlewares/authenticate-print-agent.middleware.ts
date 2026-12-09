import type { RequestHandler } from "express";

import { AppError } from "../../../shared/errors/app-error";
import { authenticatePrintCredential } from "../services/printing.service";

const authenticatePrintAgent: RequestHandler = async (
  request,
  response,
  next,
) => {
  response.set("Cache-Control", "private, no-store");
  const match = /^Bearer (spagent_[A-Za-z0-9_-]{43})$/i.exec(
    request.header("authorization") ?? "",
  );
  if (!match?.[1])
    throw new AppError(
      "Se requiere la credencial del dispositivo",
      401,
      "PRINT_AGENT_CREDENTIAL_INVALID",
    );
  request.printAgent = await authenticatePrintCredential(match[1]);
  next();
};

// Bounded per-process abuse protection in addition to the high-entropy, one-use pairing code.
const attempts = new Map<string, { count: number; expires: number }>();
const limitPrintEnrollment: RequestHandler = (request, _response, next) => {
  const time = Date.now();
  for (const [key, value] of attempts)
    if (value.expires <= time) attempts.delete(key);
  const ip = request.ip ?? "unknown";
  const attempt = attempts.get(ip) ?? { count: 0, expires: time + 600_000 };
  if (attempt.count >= 20 || (attempts.size >= 10_000 && !attempts.has(ip))) {
    throw new AppError(
      "Demasiados intentos de emparejamiento",
      429,
      "PRINT_PAIRING_RATE_LIMITED",
    );
  }
  attempt.count += 1;
  attempts.set(ip, attempt);
  next();
};

export { authenticatePrintAgent, limitPrintEnrollment };
