import type { RequestHandler } from "express";
import { z } from "zod";

import { AppError } from "../../../shared/errors/app-error";
import {
  printTriggerSchema,
  printTriggerSettingsSchema,
  agentDestinationBindingSchema,
  bindDestinationSchema,
  claimPrintJobSchema,
  createPairingSchema,
  createPrintJobSchema,
  enrollAgentSchema,
  jobListQuerySchema,
  leaseSchema,
  locationQuerySchema,
  physicalConfirmationSchema,
  printUuidSchema,
  receivedPrintJobSchema,
  registerPrinterSchema,
  reportResultSchema,
  reprintJobSchema,
  resolveUnknownSchema,
} from "../schemas/printing.schema";
import * as service from "../services/printing.service";
import * as triggers from "../services/print-trigger.service";

const requireUser = (request: Parameters<RequestHandler>[0]) => {
  if (!request.auth)
    throw new AppError(
      "Se requiere autenticación",
      401,
      "AUTHENTICATION_REQUIRED",
    );
  return request.auth;
};
const requireAgent = (request: Parameters<RequestHandler>[0]) => {
  if (!request.printAgent)
    throw new AppError(
      "Se requiere credencial de dispositivo",
      401,
      "PRINT_AGENT_CREDENTIAL_INVALID",
    );
  return request.printAgent;
};
const jobParams = z.object({ jobId: printUuidSchema }).strict();

const triggerSettingsController: RequestHandler = async (request, response) => {
  const { locationId } = locationQuerySchema.parse(request.query);
  response.json({
    status: "success",
    data: {
      settings: await triggers.getTriggerSettings(
        requireUser(request),
        locationId,
      ),
    },
  });
};
const saveTriggerSettingsController: RequestHandler = async (
  request,
  response,
) => {
  response.json({
    status: "success",
    data: {
      settings: await triggers.saveTriggerSettings(
        requireUser(request),
        printTriggerSettingsSchema.parse(request.body),
      ),
    },
  });
};
const triggerController: RequestHandler = async (request, response) => {
  response.json({
    status: "success",
    data: await triggers.requestPrintTrigger(
      requireUser(request),
      printTriggerSchema.parse(request.body),
    ),
  });
};
const attemptParams = jobParams.extend({ attemptId: printUuidSchema }).strict();
const reasonBody = z
  .object({ reason: z.string().trim().min(1).max(500) })
  .strict();
const noBody = z.object({}).strict();

const createPairingController: RequestHandler = async (request, response) => {
  response.status(201).json({
    status: "success",
    data: await service.createPairing(
      requireUser(request),
      createPairingSchema.parse(request.body),
    ),
  });
};
const enrollAgentController: RequestHandler = async (request, response) => {
  response.status(201).json({
    status: "success",
    data: await service.enrollAgent(enrollAgentSchema.parse(request.body)),
  });
};
const configurationController: RequestHandler = async (request, response) => {
  const { locationId } = locationQuerySchema.parse(request.query);
  response.json({
    status: "success",
    data: await service.getPrintingConfiguration(
      requireUser(request),
      locationId,
    ),
  });
};
const revokeAgentController: RequestHandler = async (request, response) => {
  const { agentId } = z
    .object({ agentId: printUuidSchema })
    .strict()
    .parse(request.params);
  const { locationId } = locationQuerySchema.parse(request.body);
  response.json({
    status: "success",
    data: await service.revokeAgent(requireUser(request), agentId, locationId),
  });
};
const contextController: RequestHandler = async (request, response) => {
  noBody.parse(request.query);
  response.json({
    status: "success",
    data: await service.getPrintingContext(requireAgent(request)),
  });
};

const agentBindingController: RequestHandler = async (request, response) => {
  response.json({
    status: "success",
    data: await service.configureAgentDestination(
      requireAgent(request),
      agentDestinationBindingSchema.parse(request.body),
    ),
  });
};
const heartbeatController: RequestHandler = async (request, response) => {
  noBody.parse(request.body ?? {});
  response.json({
    status: "success",
    data: await service.heartbeatAgent(requireAgent(request)),
  });
};
const printerController: RequestHandler = async (request, response) => {
  const { printerId } = z
    .object({ printerId: printUuidSchema })
    .strict()
    .parse(request.params);
  response.json({
    status: "success",
    data: {
      printer: await service.registerPrinter(
        requireAgent(request),
        printerId,
        registerPrinterSchema.parse(request.body),
      ),
    },
  });
};
const bindingController: RequestHandler = async (request, response) => {
  response.json({
    status: "success",
    data: {
      binding: await service.bindDestination(
        requireUser(request),
        bindDestinationSchema.parse(request.body),
      ),
    },
  });
};
const unbindController: RequestHandler = async (request, response) => {
  const { locationId, destination } = bindDestinationSchema
    .omit({ printerId: true })
    .parse(request.body);
  response.json({
    status: "success",
    data: await service.unbindDestination(
      requireUser(request),
      locationId,
      destination,
    ),
  });
};
const createJobController: RequestHandler = async (request, response) => {
  const result = await service.createPrintJob(
    requireUser(request),
    createPrintJobSchema.parse(request.body),
  );
  response
    .status(result.created ? 201 : 200)
    .json({ status: "success", data: result });
};
const listJobsController: RequestHandler = async (request, response) => {
  const { locationId, limit } = jobListQuerySchema.parse(request.query);
  response.json({
    status: "success",
    data: await service.listPrintJobs(requireUser(request), locationId, limit),
  });
};
const getJobController: RequestHandler = async (request, response) => {
  const { jobId } = jobParams.parse(request.params);
  response.json({
    status: "success",
    data: await service.getPrintJob(requireUser(request), jobId),
  });
};
const claimController: RequestHandler = async (request, response) => {
  response.json({
    status: "success",
    data: await service.claimPrintJob(
      requireAgent(request),
      claimPrintJobSchema.parse(request.body),
    ),
  });
};
const agentJobController: RequestHandler = async (request, response) => {
  const { jobId } = jobParams.parse(request.params);
  response.json({
    status: "success",
    data: await service.agentPrintJob(requireAgent(request), jobId),
  });
};
const downloadController: RequestHandler = async (request, response) => {
  const { jobId } = jobParams.parse(request.params);
  const artifact = await service.downloadPrintDocument(
    requireAgent(request),
    jobId,
  );
  response.set({
    "Content-Type": "application/pdf",
    "Content-Disposition": `attachment; filename="print-job-${jobId}.pdf"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Content-SHA256": artifact.sha256,
  });
  response.send(artifact.pdf);
};
const renewController: RequestHandler = async (request, response) => {
  const { jobId } = jobParams.parse(request.params);
  const { attemptId, leaseToken } = leaseSchema
    .extend({ attemptId: printUuidSchema })
    .parse(request.body);
  response.json({
    status: "success",
    data: await service.renewPrintJob(
      requireAgent(request),
      jobId,
      attemptId,
      leaseToken,
    ),
  });
};
const receiptController: RequestHandler = async (request, response) => {
  const { jobId } = jobParams.parse(request.params);
  const input = receivedPrintJobSchema.parse(request.body);
  response.json({
    status: "success",
    data: await service.receivePrintJob(
      requireAgent(request),
      jobId,
      input.attemptId,
      input,
    ),
  });
};
const startController: RequestHandler = async (request, response) => {
  const { jobId, attemptId } = attemptParams.parse(request.params);
  const { leaseToken } = leaseSchema.parse(request.body);
  response.json({
    status: "success",
    data: await service.startPrintAttempt(
      requireAgent(request),
      jobId,
      attemptId,
      leaseToken,
    ),
  });
};
const resultController: RequestHandler = async (request, response) => {
  const { jobId, attemptId } = attemptParams.parse(request.params);
  response.json({
    status: "success",
    data: await service.reportPrintResult(
      requireAgent(request),
      jobId,
      attemptId,
      reportResultSchema.parse(request.body),
    ),
  });
};
const physicalController: RequestHandler = async (request, response) => {
  const { jobId } = jobParams.parse(request.params);
  response.json({
    status: "success",
    data: await service.confirmPhysicalPrint(
      requireUser(request),
      jobId,
      physicalConfirmationSchema.parse(request.body),
    ),
  });
};
const resolveController: RequestHandler = async (request, response) => {
  const { jobId } = jobParams.parse(request.params);
  response.json({
    status: "success",
    data: await service.resolveUnknownPrint(
      requireUser(request),
      jobId,
      resolveUnknownSchema.parse(request.body),
    ),
  });
};
const retryController: RequestHandler = async (request, response) => {
  const { jobId } = jobParams.parse(request.params);
  const { reason } = reasonBody.parse(request.body);
  response.json({
    status: "success",
    data: await service.retryPrintJob(requireUser(request), jobId, reason),
  });
};
const cancelController: RequestHandler = async (request, response) => {
  const { jobId } = jobParams.parse(request.params);
  const { reason } = reasonBody.parse(request.body);
  response.json({
    status: "success",
    data: await service.cancelPrintJob(requireUser(request), jobId, reason),
  });
};
const reprintController: RequestHandler = async (request, response) => {
  const { jobId } = jobParams.parse(request.params);
  const result = await service.reprintPhysicalJob(
    requireUser(request),
    jobId,
    reprintJobSchema.parse(request.body),
  );
  response
    .status(result.created ? 201 : 200)
    .json({ status: "success", data: result });
};

export {
  triggerSettingsController,
  saveTriggerSettingsController,
  triggerController,
  agentBindingController,
  agentJobController,
  bindingController,
  cancelController,
  claimController,
  configurationController,
  contextController,
  createJobController,
  createPairingController,
  downloadController,
  enrollAgentController,
  getJobController,
  heartbeatController,
  listJobsController,
  physicalController,
  printerController,
  receiptController,
  renewController,
  reprintController,
  resolveController,
  resultController,
  retryController,
  revokeAgentController,
  startController,
  unbindController,
};
