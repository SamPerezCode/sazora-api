import type { z } from "zod";

import type {
  destinationSchema,
  documentSourceSchema,
  printerProfileSchema,
  reportResultSchema,
} from "./schemas/printing.schema";

type PrintDestination = z.infer<typeof destinationSchema>;
type PrintDocumentSource = z.infer<typeof documentSourceSchema>;
type PrinterProfile = z.infer<typeof printerProfileSchema>;
type PrintResult = z.infer<typeof reportResultSchema>;

type PrintJobState =
  | "QUEUED"
  | "RESERVED"
  | "DISPATCH_AUTHORIZED"
  | "EXECUTION_FINISHED"
  | "PHYSICALLY_CONFIRMED"
  | "FAILED_BEFORE_SEND"
  | "OUTCOME_UNKNOWN"
  | "CANCELLED";

interface PrintScope {
  businessId: string;
  locationId: string;
}

interface PrintAgent extends PrintScope {
  id: string;
  installationId: string;
  name: string;
  credentialHash: string;
  revokedAt: string | null;
  lastSeenAt: string | null;
  createdAt: string;
}

interface PrintPrinter extends PrintScope {
  id: string;
  agentId: string;
  name: string;
  localQueueName: string;
  profile: PrinterProfile;
  isActive: boolean;
  activeJobId: string | null;
}

interface PrintBinding extends PrintScope {
  destinationKey: string;
  destination: PrintDestination;
  printerId: string;
}

interface PrintArtifact extends PrintScope {
  id: string;
  sourceKey: string;
  source: PrintDocumentSource;
  paperWidth: 58 | 80;
  pdf: Buffer;
  byteLength: number;
  sha256: string;
  sourceSchemaVersion: number | null;
  sourceTemplateVersion: number | null;
}

interface PrintJob extends PrintScope {
  id: string;
  artifactId: string;
  agentId: string;
  printerId: string;
  printerSnapshot: {
    name: string;
    localQueueName: string;
    profile: PrinterProfile;
  };
  destination: PrintDestination;
  idempotencyKey: string;
  requestHash: string;
  originalJobId: string | null;
  reason: string | null;
  state: PrintJobState;
  activeAttemptId: string | null;
  createdByMembershipId: string;
  createdAt: string;
  updatedAt: string;
  physicallyConfirmedAt: string | null;
}

interface PrintAttempt {
  id: string;
  jobId: string;
  agentId: string;
  claimRequestId: string;
  leaseTokenHash: string;
  leaseExpiresAt: string;
  receivedAt: string | null;
  dispatchAuthorizedAt: string | null;
  result: PrintResult | null;
  resultHash: string | null;
  closedAt: string | null;
  createdAt: string;
}

interface PrintPairing extends PrintScope {
  id: string;
  name: string;
  enrollmentHash: string;
  createdByMembershipId: string;
  expiresAt: string;
  consumedAt: string | null;
}

export type {
  PrintAgent,
  PrintArtifact,
  PrintAttempt,
  PrintBinding,
  PrintDestination,
  PrintDocumentSource,
  PrintJob,
  PrintJobState,
  PrintPairing,
  PrintPrinter,
  PrintResult,
  PrintScope,
  PrinterProfile,
};
