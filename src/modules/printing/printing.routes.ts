import { Router } from "express";

import { authenticate } from "../auth/middlewares/authenticate.middleware";
import { authorizePermissions } from "../auth/middlewares/authorize-permissions.middleware";
import * as controller from "./controllers/printing.controller";
import {
  authenticatePrintAgent,
  limitPrintEnrollment,
} from "./middlewares/authenticate-print-agent.middleware";

const printingRouter = Router();
// Every response, including credentials/errors, is private and must not be cached.
printingRouter.use((request, response, next) => {
  if (
    /^\/(?:print-agent(?:s|-pairings)?|print-jobs|print-destination-bindings|print-configuration|print-triggers|print-trigger-settings)(?:\/|$)/.test(
      request.path,
    )
  ) {
    response.set("Cache-Control", "private, no-store");
  }
  next();
});

printingRouter.get(
  "/print-trigger-settings",
  authenticate,
  authorizePermissions("print.jobs.read"),
  controller.triggerSettingsController,
);
printingRouter.put(
  "/print-trigger-settings",
  authenticate,
  authorizePermissions("print.settings.manage"),
  controller.saveTriggerSettingsController,
);
printingRouter.post(
  "/print-triggers",
  authenticate,
  authorizePermissions("print.jobs.create"),
  controller.triggerController,
);

printingRouter.post(
  "/print-agent-pairings",
  authenticate,
  authorizePermissions("print.agents.manage"),
  controller.createPairingController,
);
printingRouter.post(
  "/print-agents/enroll",
  limitPrintEnrollment,
  controller.enrollAgentController,
);
printingRouter.post(
  "/print-agents/:agentId/revoke",
  authenticate,
  authorizePermissions("print.agents.manage"),
  controller.revokeAgentController,
);
printingRouter.get(
  "/print-configuration",
  authenticate,
  authorizePermissions("print.settings.manage"),
  controller.configurationController,
);
printingRouter.put(
  "/print-destination-bindings",
  authenticate,
  authorizePermissions("print.settings.manage"),
  controller.bindingController,
);
printingRouter.delete(
  "/print-destination-bindings",
  authenticate,
  authorizePermissions("print.settings.manage"),
  controller.unbindController,
);

printingRouter.get(
  "/print-agent/context",
  authenticatePrintAgent,
  controller.contextController,
);
printingRouter.post(
  "/print-agent/heartbeat",
  authenticatePrintAgent,
  controller.heartbeatController,
);
printingRouter.put(
  "/print-agent/destination-bindings",
  authenticatePrintAgent,
  controller.agentBindingController,
);
printingRouter.put(
  "/print-agent/printers/:printerId",
  authenticatePrintAgent,
  controller.printerController,
);
printingRouter.post(
  "/print-agent/jobs/claim",
  authenticatePrintAgent,
  controller.claimController,
);
printingRouter.get(
  "/print-agent/jobs/:jobId",
  authenticatePrintAgent,
  controller.agentJobController,
);
printingRouter.get(
  "/print-agent/jobs/:jobId/document",
  authenticatePrintAgent,
  controller.downloadController,
);
printingRouter.post(
  "/print-agent/jobs/:jobId/renew",
  authenticatePrintAgent,
  controller.renewController,
);
printingRouter.put(
  "/print-agent/jobs/:jobId/receipt",
  authenticatePrintAgent,
  controller.receiptController,
);
printingRouter.post(
  "/print-agent/jobs/:jobId/attempts/:attemptId/start",
  authenticatePrintAgent,
  controller.startController,
);
printingRouter.put(
  "/print-agent/jobs/:jobId/attempts/:attemptId/result",
  authenticatePrintAgent,
  controller.resultController,
);

printingRouter.post(
  "/print-jobs",
  authenticate,
  authorizePermissions("print.jobs.create"),
  controller.createJobController,
);
printingRouter.get(
  "/print-jobs",
  authenticate,
  authorizePermissions("print.jobs.read"),
  controller.listJobsController,
);
printingRouter.get(
  "/print-jobs/:jobId",
  authenticate,
  authorizePermissions("print.jobs.read"),
  controller.getJobController,
);
printingRouter.post(
  "/print-jobs/:jobId/cancel",
  authenticate,
  authorizePermissions("print.jobs.create"),
  controller.cancelController,
);
printingRouter.post(
  "/print-jobs/:jobId/retry",
  authenticate,
  authorizePermissions("print.jobs.create"),
  controller.retryController,
);
printingRouter.post(
  "/print-jobs/:jobId/reprints",
  authenticate,
  authorizePermissions("print.jobs.reprint"),
  controller.reprintController,
);
printingRouter.post(
  "/print-jobs/:jobId/physical-confirmations",
  authenticate,
  authorizePermissions("print.jobs.confirm"),
  controller.physicalController,
);
printingRouter.post(
  "/print-jobs/:jobId/resolve",
  authenticate,
  authorizePermissions("print.jobs.confirm"),
  controller.resolveController,
);

export { printingRouter };
