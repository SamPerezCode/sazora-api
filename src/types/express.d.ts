import type { AuthenticatedSession } from "../modules/auth/auth.types";
import type { PrintAgent } from "../modules/printing/printing.types";

declare module "express-serve-static-core" {
  interface Request {
    auth?: AuthenticatedSession;
    printAgent?: PrintAgent;
  }
}
