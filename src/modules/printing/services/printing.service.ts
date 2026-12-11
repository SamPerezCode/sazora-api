import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

import type { z } from "zod";

import { AppError } from "../../../shared/errors/app-error";
import type { AuthenticatedSession } from "../../auth/auth.types";
import { findLocationById } from "../../locations/repositories/location.repository";
import { findPreparationAreasByBusinessId } from "../../preparation-areas/repositories/preparation-area.repository";
import type {
  PrintAgent,
  PrintArtifact,
  PrintAttempt,
  PrintDestination,
  PrintJob,
  PrintPrinter,
  PrintScope,
} from "../printing.types";
import { findPrintSourceContext } from "../repositories/printing-document.repository";
import { printingRepository as repo } from "../repositories/printing.repository";
import type { Executor } from "../repositories/printing.repository";
import { readPrintTriggerState } from "../repositories/print-trigger.repository";
import type {
  agentDestinationBindingSchema,
  bindDestinationSchema,
  claimPrintJobSchema,
  createPairingSchema,
  createPrintJobSchema,
  enrollAgentSchema,
  physicalConfirmationSchema,
  receivedPrintJobSchema,
  registerPrinterSchema,
  reportResultSchema,
  reprintJobSchema,
  resolveUnknownSchema,
} from "../schemas/printing.schema";
import {
  preparePrintArtifact,
  printSourceKey,
} from "./printing-document.service";

const LEASE_SECONDS = 120;
const hash = (value: string | Buffer): string =>
  createHash("sha256").update(value).digest("hex");
const secret = (): string => randomBytes(32).toString("base64url");
const now = (): string => new Date().toISOString();
const later = (seconds: number): string =>
  new Date(Date.now() + seconds * 1000).toISOString();
const fail: (code: string, message: string, status?: number) => never = (
  code,
  message,
  status = 409,
) => {
  throw new AppError(message, status, code);
};
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, canonical(record[key])]),
    );
  }
  return value;
};
const printRequestHash = (value: unknown): string =>
  hash(JSON.stringify(canonical(value)));
const destinationKey = (destination: PrintDestination): string =>
  destination.kind === "CUSTOMER_DOCUMENTS"
    ? destination.kind
    : `PREPARATION_AREA:${destination.preparationAreaId}`;
const duplicate = (error: unknown): boolean =>
  error !== null &&
  typeof error === "object" &&
  "code" in error &&
  error.code === "ER_DUP_ENTRY";

const assertLocationAccess = async (
  auth: AuthenticatedSession,
  locationId: string,
): Promise<PrintScope> => {
  if (
    !auth.locationAccess.hasGlobalAccess &&
    !auth.locationAccess.locations.some(
      (location) => location.id === locationId,
    )
  ) {
    fail("LOCATION_ACCESS_DENIED", "No tienes acceso a esta sede", 403);
  }
  const location = await findLocationById(auth.businessId, locationId);
  if (
    !location ||
    !location.isActive ||
    location.locationType !== "POINT_OF_SALE" ||
    !location.isSalesLocation
  ) {
    fail(
      "PRINT_LOCATION_UNAVAILABLE",
      "La sede no está habilitada para impresión",
    );
  }
  return { businessId: auth.businessId, locationId };
};

const assertDestination = async (
  scope: PrintScope,
  destination: PrintDestination,
  db: Executor = repo.pool,
): Promise<void> => {
  if (destination.kind === "PREPARATION_AREA") {
    const area = await repo.areaIsActive(
      scope,
      destination.preparationAreaId,
      db,
    );
    if (!area)
      fail(
        "PRINT_DESTINATION_UNAVAILABLE",
        "El área no está activa en esta sede",
      );
  }
};

const assertPrinterSnapshot = (job: PrintJob, printer: PrintPrinter): void => {
  if (
    printRequestHash({
      profile: printer.profile,
      localQueueName: printer.localQueueName,
    }) !==
    printRequestHash({
      profile: job.printerSnapshot.profile,
      localQueueName: job.printerSnapshot.localQueueName,
    })
  )
    fail(
      "PRINT_PROFILE_MISMATCH",
      "La cola o el perfil cambiaron desde la creación del trabajo",
    );
};

const assertActiveAgent = async (
  agent: PrintAgent,
  db: Executor,
): Promise<void> => {
  const stored = await repo.agentById(agent, agent.id, db);
  if (
    stored?.revokedAt !== null ||
    stored.credentialHash !== agent.credentialHash
  ) {
    fail(
      "PRINT_AGENT_CREDENTIAL_INVALID",
      "La credencial del agente no es válida",
      401,
    );
  }
};

const publicAgent = (agent: PrintAgent) => ({
  id: agent.id,
  businessId: agent.businessId,
  locationId: agent.locationId,
  installationId: agent.installationId,
  name: agent.name,
  revokedAt: agent.revokedAt,
  lastSeenAt: agent.lastSeenAt,
  createdAt: agent.createdAt,
});

const manifest = async (job: PrintJob, db: Executor = repo.pool) => {
  const artifact = await repo.artifact(job, job.artifactId, db, false);
  if (!artifact)
    fail("PRINT_ARTIFACT_NOT_FOUND", "No existe el archivo del trabajo", 404);
  const printer = await repo.printer(job, job.printerId, db);
  if (!printer)
    fail("PRINT_PRINTER_NOT_FOUND", "No existe la impresora del trabajo", 404);
  return {
    contractVersion: 1,
    jobId: job.id,
    businessId: job.businessId,
    locationId: job.locationId,
    agentId: job.agentId,
    printerId: job.printerId,
    destination: job.destination,
    source: artifact.source,
    document: {
      artifactId: artifact.id,
      mediaType: "application/pdf",
      pdfPageWidthMm: artifact.paperWidth,
      byteLength: artifact.byteLength,
      sha256: artifact.sha256,
      sourceSchemaVersion: artifact.sourceSchemaVersion,
      sourceTemplateVersion: artifact.sourceTemplateVersion,
      downloadPath: `/api/print-agent/jobs/${job.id}/document`,
    },
    execution: {
      physicalPaperWidthMm: job.printerSnapshot.profile.physicalPaperWidthMm,
      printableWidthMm: job.printerSnapshot.profile.printableWidthMm,
      dpi: job.printerSnapshot.profile.dpi,
      profileId: job.printerSnapshot.profile.profileId,
      localQueueName: job.printerSnapshot.localQueueName,
      copies: 1,
    },
    state: job.state,
    activeAttemptId: job.activeAttemptId,
    originalJobId: job.originalJobId,
    reason: job.reason,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    physicallyConfirmedAt: job.physicallyConfirmedAt,
  };
};

const ownedJob = async (
  agent: PrintAgent,
  jobId: string,
  db: Executor = repo.pool,
): Promise<PrintJob> => {
  const job = await repo.job(agent.businessId, jobId, db);
  if (job?.agentId !== agent.id || job.locationId !== agent.locationId) {
    fail("PRINT_JOB_NOT_FOUND", "El trabajo no existe para este agente", 404);
  }
  return job;
};

const userJob = async (
  auth: AuthenticatedSession,
  id: string,
): Promise<PrintJob> => {
  const job = await repo.job(auth.businessId, id);
  if (!job) fail("PRINT_JOB_NOT_FOUND", "El trabajo no existe", 404);
  await assertLocationAccess(auth, job.locationId);
  return job;
};

const reconcileExpired = async (
  scope: PrintScope,
  db: Executor,
): Promise<void> => {
  for (const job of await repo.expired(scope, db)) {
    if (!job.activeAttemptId) continue;
    const attempt = await repo.attempt(job.activeAttemptId, db);
    if (!attempt)
      fail("PRINT_JOB_STATE_CONFLICT", "El intento activo no existe");
    if (job.state === "RESERVED") {
      job.state = "QUEUED";
      job.activeAttemptId = null;
      attempt.closedAt = now();
      await repo.updateAttempt(db, attempt);
      await repo.occupyPrinter(db, job.printerId, null);
    } else {
      // Never release the printer or requeue after the dispatch boundary.
      job.state = "OUTCOME_UNKNOWN";
    }
    job.updatedAt = now();
    await repo.updateJob(db, job);
    await repo.event(
      db,
      job,
      "LEASE_EXPIRED",
      { state: job.state, attemptId: attempt.id },
      { jobId: job.id, agentId: job.agentId },
    );
  }
};

const checkLease = (
  job: PrintJob,
  attempt: PrintAttempt,
  agent: PrintAgent,
  token: string,
): void => {
  const expected = Buffer.from(attempt.leaseTokenHash, "hex");
  const supplied = Buffer.from(hash(token), "hex");
  if (
    attempt.agentId !== agent.id ||
    attempt.jobId !== job.id ||
    job.activeAttemptId !== attempt.id ||
    attempt.closedAt !== null ||
    Date.parse(attempt.leaseExpiresAt) <= Date.now() ||
    !timingSafeEqual(expected, supplied)
  ) {
    fail(
      "PRINT_JOB_LEASE_INVALID",
      "La reserva no está vigente para este intento",
    );
  }
};

const createPairing = async (
  auth: AuthenticatedSession,
  input: z.infer<typeof createPairingSchema>,
) => {
  const scope = await assertLocationAccess(auth, input.locationId);
  const enrollmentCode = secret();
  const pairing = {
    ...scope,
    id: randomUUID(),
    name: input.name,
    enrollmentHash: hash(enrollmentCode),
    createdByMembershipId: auth.membershipId,
    expiresAt: later(600),
    consumedAt: null,
  };
  await repo.withScope(scope, async (db) => {
    await repo.insertPairing(db, pairing);
    await repo.event(
      db,
      scope,
      "PAIRING_CREATED",
      { pairingId: pairing.id },
      { membershipId: auth.membershipId },
    );
  });
  return {
    pairingId: pairing.id,
    enrollmentCode,
    expiresAt: pairing.expiresAt,
    expiresInSeconds: 600,
  };
};

const enrollAgent = async (input: z.infer<typeof enrollAgentSchema>) => {
  const pairing = await repo.pairingByHash(hash(input.enrollmentCode));
  if (!pairing)
    fail("PAIRING_INVALID", "El código de emparejamiento no es válido", 401);
  const deviceCredential = `spagent_${secret()}`;
  try {
    return await repo.withScope(pairing, async (db) => {
      const current = await repo.pairingByHash(pairing.enrollmentHash, db);
      if (!current) fail("PAIRING_INVALID", "El código no es válido", 401);
      if (current.consumedAt !== null)
        fail("PAIRING_ALREADY_USED", "El código ya fue utilizado");
      if (Date.parse(current.expiresAt) <= Date.now())
        fail("PAIRING_EXPIRED", "El código ha vencido", 410);
      const agent: PrintAgent = {
        businessId: current.businessId,
        locationId: current.locationId,
        id: randomUUID(),
        installationId: input.installationId,
        name: input.name,
        credentialHash: hash(deviceCredential),
        revokedAt: null,
        lastSeenAt: null,
        createdAt: now(),
      };
      await repo.insertAgent(db, agent);
      await repo.consumePairing(db, current.id);
      await repo.event(
        db,
        current,
        "AGENT_ENROLLED",
        { pairingId: current.id, installationId: input.installationId },
        { agentId: agent.id, membershipId: current.createdByMembershipId },
      );
      return {
        agentId: agent.id,
        businessId: agent.businessId,
        locationId: agent.locationId,
        deviceCredential,
      };
    });
  } catch (error) {
    if (duplicate(error))
      fail(
        "PRINT_INSTALLATION_ALREADY_ENROLLED",
        "La instalación ya tiene un agente activo; revócalo antes de emparejar de nuevo",
      );
    throw error;
  }
};

const authenticatePrintCredential = async (
  credential: string,
): Promise<PrintAgent> => {
  if (!/^spagent_[A-Za-z0-9_-]{43}$/.test(credential))
    fail(
      "PRINT_AGENT_CREDENTIAL_INVALID",
      "La credencial del agente no es válida",
      401,
    );
  const agent = await repo.agentByHash(hash(credential));
  if (agent?.revokedAt !== null)
    fail(
      "PRINT_AGENT_CREDENTIAL_INVALID",
      "La credencial del agente no es válida",
      401,
    );
  const location = await findLocationById(agent.businessId, agent.locationId);
  if (
    !location?.isActive ||
    location.locationType !== "POINT_OF_SALE" ||
    !location.isSalesLocation
  ) {
    fail(
      "PRINT_LOCATION_UNAVAILABLE",
      "La sede no está habilitada para impresión",
      403,
    );
  }
  return agent;
};

const revokeAgent = async (
  auth: AuthenticatedSession,
  agentId: string,
  locationId: string,
) => {
  const scope = await assertLocationAccess(auth, locationId);
  await repo.withScope(scope, async (db) => {
    const agent = await repo.agentById(scope, agentId, db);
    if (!agent)
      fail("PRINT_AGENT_NOT_FOUND", "El agente no existe en esta sede", 404);
    await repo.revokeAgent(db, agentId);
    await repo.event(
      db,
      scope,
      "AGENT_REVOKED",
      {},
      { agentId, membershipId: auth.membershipId },
    );
  });
  return { agentId, revoked: true };
};

const getPrintingContext = async (agent: PrintAgent) => {
  const [printers, bindings, areas] = await Promise.all([
    repo.printers(agent),
    repo.bindings(agent),
    findPreparationAreasByBusinessId(agent.businessId, agent.locationId, true),
  ]);
  const ownPrinters = printers.filter((p) => p.agentId === agent.id);
  const ids = new Set(ownPrinters.map((p) => p.id));
  return {
    contractVersion: 1,
    agent: publicAgent(agent),
    leaseSeconds: LEASE_SECONDS,
    limits: { maxPdfBytes: 10 * 1024 * 1024, copies: 1 },
    destinations: [
      { kind: "CUSTOMER_DOCUMENTS", name: "Caja / documentos" },
      ...areas.map((a) => ({
        kind: "PREPARATION_AREA",
        preparationAreaId: a.id,
        name: a.name,
      })),
    ],
    printers: ownPrinters,
    bindings: bindings.filter((b) => ids.has(b.printerId)),
  };
};

const getPrintingConfiguration = async (
  auth: AuthenticatedSession,
  locationId: string,
) => {
  const scope = await assertLocationAccess(auth, locationId);
  const [agents, printers, bindings, areas] = await Promise.all([
    repo.agents(scope),
    repo.printers(scope),
    repo.bindings(scope),
    findPreparationAreasByBusinessId(scope.businessId, scope.locationId, true),
  ]);
  return {
    ...scope,
    agents: agents.map(publicAgent),
    printers,
    bindings,
    destinations: [
      { kind: "CUSTOMER_DOCUMENTS", name: "Caja / documentos" },
      ...areas.map((a) => ({
        kind: "PREPARATION_AREA",
        preparationAreaId: a.id,
        name: a.name,
      })),
    ],
  };
};

const registerPrinter = async (
  agent: PrintAgent,
  printerId: string,
  input: z.infer<typeof registerPrinterSchema>,
) => {
  try {
    return await repo.withScope(agent, async (db) => {
      await assertActiveAgent(agent, db);
      const old = await repo.printer(agent, printerId, db);
      if (old && old.agentId !== agent.id)
        fail(
          "PRINT_PRINTER_OWNER_CONFLICT",
          "La impresora pertenece a otro agente",
        );
      if (old?.activeJobId)
        fail(
          "PRINT_PRINTER_BUSY",
          "No se puede cambiar una impresora con un trabajo activo o incierto",
        );
      // A profile/queue is frozen while there are outstanding jobs, including RESERVED/UNKNOWN.
      const pending = await repo.printerHasPendingJobs(agent, printerId, db);
      if (
        old &&
        pending &&
        printRequestHash({
          ...old.profile,
          localQueueName: old.localQueueName,
        }) !==
          printRequestHash({
            ...input.profile,
            localQueueName: input.localQueueName,
          })
      ) {
        fail(
          "PRINT_PRINTER_PENDING_JOBS",
          "Resuelve los trabajos pendientes antes de cambiar cola o perfil",
        );
      }
      const printer = {
        ...input,
        id: printerId,
        businessId: agent.businessId,
        locationId: agent.locationId,
        agentId: agent.id,
        activeJobId: null,
      };
      if (old) await repo.updatePrinter(db, printer);
      else await repo.insertPrinter(db, printer);
      await repo.event(
        db,
        agent,
        "PRINTER_REGISTERED",
        { printerId, profileId: input.profile.profileId },
        { agentId: agent.id },
      );
      return printer;
    });
  } catch (error) {
    if (duplicate(error))
      fail(
        "PRINT_PRINTER_OWNER_CONFLICT",
        "El ID o la cola ya está registrado; reutiliza la impresora existente",
      );
    throw error;
  }
};

const bindDestination = async (
  auth: AuthenticatedSession,
  input: z.infer<typeof bindDestinationSchema>,
) => {
  const scope = await assertLocationAccess(auth, input.locationId);
  await assertDestination(scope, input.destination);
  return repo.withScope(scope, async (db) => {
    const printer = await repo.printer(scope, input.printerId, db);
    const agent = printer
      ? await repo.agentById(scope, printer.agentId, db)
      : null;
    if (!printer?.isActive || agent?.revokedAt !== null)
      fail(
        "PRINT_PRINTER_UNAVAILABLE",
        "La impresora o su agente no están disponibles",
      );
    const binding = {
      ...scope,
      destinationKey: destinationKey(input.destination),
      destination: input.destination,
      printerId: printer.id,
    };
    await repo.bind(db, binding);
    await repo.event(db, scope, "DESTINATION_BOUND", binding, {
      membershipId: auth.membershipId,
    });
    return binding;
  });
};

const unbindDestination = async (
  auth: AuthenticatedSession,
  locationId: string,
  destination: PrintDestination,
) => {
  const scope = await assertLocationAccess(auth, locationId);
  await repo.withScope(scope, async (db) => {
    await repo.unbind(db, scope, destinationKey(destination));
    await repo.event(
      db,
      scope,
      "DESTINATION_UNBOUND",
      { destination },
      { membershipId: auth.membershipId },
    );
  });
  return { unbound: true };
};

const configureAgentDestination = async (
  agent: PrintAgent,
  input: z.infer<typeof agentDestinationBindingSchema>,
) =>
  repo.withScope(agent, async (db) => {
    await assertActiveAgent(agent, db);
    await assertDestination(agent, input.destination, db);
    const key = destinationKey(input.destination);
    const current = (await repo.bindings(agent, db)).find(
      (b) => b.destinationKey === key,
    );
    const previous = current
      ? await repo.printer(agent, current.printerId, db)
      : null;
    if (current && previous?.agentId !== agent.id)
      fail(
        "PRINT_DESTINATION_OWNER_CONFLICT",
        "El destino está asignado a otro agente; un administrador debe resolverlo",
      );
    const target =
      input.printerId === null
        ? null
        : await repo.printer(agent, input.printerId, db);
    if (input.printerId !== null && target?.agentId !== agent.id)
      fail(
        "PRINT_PRINTER_NOT_FOUND",
        "La impresora no pertenece a este agente y sede",
        404,
      );
    if (target && !target.isActive)
      fail("PRINT_PRINTER_UNAVAILABLE", "La impresora no está activa");
    const currentId = current?.printerId ?? null;
    const response = (changed: boolean) => ({
      changed,
      businessId: agent.businessId,
      locationId: agent.locationId,
      destination: input.destination,
      printerId: input.printerId,
    });
    // Lost-response replay is safe, even when the original expected value is now stale.
    if (currentId === input.printerId) return response(false);
    if (currentId !== input.expectedPrinterId)
      fail(
        "PRINT_DESTINATION_BINDING_CONFLICT",
        "La asignación cambió; actualiza el contexto antes de guardar",
      );
    for (const printer of [previous, target]) {
      if (!printer) continue;
      if (printer.activeJobId !== null)
        fail(
          "PRINT_PRINTER_BUSY",
          "Resuelve el trabajo activo o incierto antes de cambiar destinos",
        );
      if (await repo.printerHasPendingJobs(agent, printer.id, db))
        fail(
          "PRINT_PRINTER_PENDING_JOBS",
          "Resuelve los trabajos pendientes de la impresora antes de cambiar destinos",
        );
    }
    if (target) {
      await repo.bind(db, {
        businessId: agent.businessId,
        locationId: agent.locationId,
        destinationKey: key,
        destination: input.destination,
        printerId: target.id,
      });
    } else {
      await repo.unbind(db, agent, key);
    }
    await repo.event(
      db,
      agent,
      "AGENT_DESTINATION_CONFIGURED",
      {
        destination: input.destination,
        previousPrinterId: currentId,
        printerId: input.printerId,
      },
      { agentId: agent.id },
    );
    return response(true);
  });

const assertDocumentPermission = (
  auth: AuthenticatedSession,
  kitchen: boolean,
): void => {
  const permission = kitchen ? "kitchen.tickets.read" : "orders.read";
  if (!auth.permissions.includes(permission))
    fail("PRINT_PERMISSION_DENIED", `Se requiere ${permission}`, 403);
};

const createPrintJob = async (
  auth: AuthenticatedSession,
  input: z.infer<typeof createPrintJobSchema>,
  beforeCreate?: (scope: PrintScope, db: Executor) => Promise<void>,
) => {
  assertDocumentPermission(auth, input.source.type === "KITCHEN_TICKET_PRINT");
  const requestHash = printRequestHash(input);
  const old = await repo.jobByKey(auth.businessId, input.idempotencyKey);
  if (old) {
    await assertLocationAccess(auth, old.locationId);
    if (old.requestHash !== requestHash)
      fail("PRINT_JOB_KEY_CONFLICT", "La clave corresponde a otra solicitud");
    return { created: false, job: await manifest(old) };
  }
  const context = await findPrintSourceContext(auth.businessId, input.source);
  await assertLocationAccess(auth, context.locationId);
  if (input.source.type === "KITCHEN_TICKET_PRINT") {
    if (
      input.destination.kind !== "PREPARATION_AREA" ||
      input.destination.preparationAreaId !== context.preparationAreaId
    ) {
      fail(
        "PRINT_SOURCE_DESTINATION_MISMATCH",
        "La comanda solo puede dirigirse a su área de preparación",
      );
    }
  } else if (input.destination.kind !== "CUSTOMER_DOCUMENTS")
    fail(
      "PRINT_SOURCE_DESTINATION_MISMATCH",
      "El documento debe dirigirse a Caja",
    );
  await assertDestination(context, input.destination);
  const prepared = await preparePrintArtifact(
    context,
    input.source,
    input.paperWidth,
  );
  const initialKey = hash(
    `${context.locationId}:${prepared.sourceKey}:${destinationKey(input.destination)}`,
  );
  try {
    return await repo.withScope(context, async (db) => {
      const existing = await repo.jobByKey(
        auth.businessId,
        input.idempotencyKey,
        db,
      );
      if (existing) {
        if (existing.requestHash !== requestHash)
          fail(
            "PRINT_JOB_KEY_CONFLICT",
            "La clave corresponde a otra solicitud",
          );
        return { created: false, job: await manifest(existing, db) };
      }
      if (await repo.initialJob(auth.businessId, initialKey, db))
        fail(
          "PRINT_JOB_REPRINT_REQUIRED",
          "El documento ya tiene un trabajo; consulta su resultado o solicita reimpresión explícita",
        );
      if (beforeCreate) await beforeCreate(context, db);
      if (input.source.type === "ADVANCE_PAYMENT_RECEIPT") {
        const state = await readPrintTriggerState(context, input.source, db);
        if (!state?.paid)
          fail(
            "PRINT_ADVANCE_NOT_VERIFIED",
            "El anticipo no está verificado para imprimir",
          );
      }
      const binding = (await repo.bindings(context, db)).find(
        (b) => b.destinationKey === destinationKey(input.destination),
      );
      if (!binding)
        fail(
          "PRINT_DESTINATION_UNASSIGNED",
          "El destino no tiene impresora asignada",
        );
      const printer = await repo.printer(context, binding.printerId, db);
      const agent = printer
        ? await repo.agentById(context, printer.agentId, db)
        : null;
      if (!printer?.isActive || agent?.revokedAt !== null)
        fail(
          "PRINT_PRINTER_UNAVAILABLE",
          "La impresora o su agente no están disponibles",
        );
      if (!printer.profile.acceptedPdfWidthsMm.includes(prepared.paperWidth))
        fail(
          "PRINT_PROFILE_MISMATCH",
          "El perfil no admite el ancho del PDF original",
        );
      const artifact =
        (await repo.artifactBySource(context, prepared.sourceKey, db)) ??
        prepared;
      if (artifact === prepared) await repo.insertArtifact(db, prepared);
      const job: PrintJob = {
        businessId: context.businessId,
        locationId: context.locationId,
        id: randomUUID(),
        artifactId: artifact.id,
        agentId: agent.id,
        printerId: printer.id,
        printerSnapshot: {
          name: printer.name,
          localQueueName: printer.localQueueName,
          profile: printer.profile,
        },
        destination: input.destination,
        idempotencyKey: input.idempotencyKey,
        requestHash,
        originalJobId: null,
        reason: null,
        state: "QUEUED",
        activeAttemptId: null,
        createdByMembershipId: auth.membershipId,
        createdAt: now(),
        updatedAt: now(),
        physicallyConfirmedAt: null,
      };
      await repo.insertJob(db, job, initialKey);
      await repo.event(
        db,
        context,
        "JOB_CREATED",
        {
          artifactId: artifact.id,
          printerId: printer.id,
          destination: job.destination,
        },
        { jobId: job.id, membershipId: auth.membershipId },
      );
      return { created: true, job: await manifest(job, db) };
    });
  } catch (error) {
    if (duplicate(error))
      fail(
        "PRINT_JOB_KEY_CONFLICT",
        "La clave, el documento o su trabajo ya existen; consulta antes de reintentar",
      );
    throw error;
  }
};

// For UI-owned triggers only: recover the SAME initial job, even if originally
// created with a manual key. Never resets its state or changes its routing.
const ensureInitialPrintJob = async (
  auth: AuthenticatedSession,
  input: z.infer<typeof createPrintJobSchema>,
  beforeCreate?: (scope: PrintScope, db: Executor) => Promise<void>,
) => {
  assertDocumentPermission(auth, input.source.type === "KITCHEN_TICKET_PRINT");
  const context = await findPrintSourceContext(auth.businessId, input.source);
  await assertLocationAccess(auth, context.locationId);
  const initialKey = hash(
    `${context.locationId}:${printSourceKey(input.source, input.paperWidth)}:${destinationKey(input.destination)}`,
  );
  const existing = await repo.initialJob(
    auth.businessId,
    initialKey,
    repo.pool,
  );
  if (existing) return { created: false, job: await manifest(existing) };
  if (beforeCreate) await beforeCreate(context, repo.pool);
  try {
    return await createPrintJob(auth, input, beforeCreate);
  } catch (error) {
    if (
      error instanceof AppError &&
      ["PRINT_JOB_REPRINT_REQUIRED", "PRINT_JOB_KEY_CONFLICT"].includes(
        error.code,
      )
    ) {
      const recovered = await repo.initialJob(
        auth.businessId,
        initialKey,
        repo.pool,
      );
      if (recovered) return { created: false, job: await manifest(recovered) };
    }
    throw error;
  }
};

const leaseResponse = async (
  job: PrintJob,
  attempt: PrintAttempt,
  db: Executor,
) => ({
  job: await manifest(job, db),
  lease: { attemptId: attempt.id, expiresAt: attempt.leaseExpiresAt },
});

const claimPrintJob = async (
  agent: PrintAgent,
  input: z.infer<typeof claimPrintJobSchema>,
) =>
  repo.withScope(agent, async (db) => {
    await assertActiveAgent(agent, db);
    await reconcileExpired(agent, db);
    const previous = await repo.attemptByClaim(
      agent.id,
      input.claimRequestId,
      db,
    );
    if (previous) {
      const job = await ownedJob(agent, previous.jobId, db);
      checkLease(job, previous, agent, input.leaseToken);
      return leaseResponse(job, previous, db);
    }
    for (const job of await repo.claimable(agent, db)) {
      const printer = await repo.printer(agent, job.printerId, db);
      if (
        !printer?.isActive ||
        printer.agentId !== agent.id ||
        printer.activeJobId !== null
      )
        continue;
      try {
        await assertDestination(agent, job.destination, db);
        assertPrinterSnapshot(job, printer);
      } catch (error) {
        if (!(error instanceof AppError) || error.statusCode !== 409)
          throw error;
        job.state = "FAILED_BEFORE_SEND";
        job.updatedAt = now();
        await repo.updateJob(db, job);
        await repo.event(
          db,
          job,
          "DISPATCH_PRECONDITION_FAILED",
          { code: error.code },
          { jobId: job.id, agentId: agent.id },
        );
        continue;
      }
      const artifact = await repo.artifact(agent, job.artifactId, db, false);
      if (
        !artifact ||
        !printer.profile.acceptedPdfWidthsMm.includes(artifact.paperWidth)
      )
        fail(
          "PRINT_PROFILE_MISMATCH",
          "El archivo no es compatible con la impresora",
        );
      const attempt: PrintAttempt = {
        id: randomUUID(),
        jobId: job.id,
        agentId: agent.id,
        claimRequestId: input.claimRequestId,
        leaseTokenHash: hash(input.leaseToken),
        leaseExpiresAt: later(LEASE_SECONDS),
        receivedAt: null,
        dispatchAuthorizedAt: null,
        result: null,
        resultHash: null,
        closedAt: null,
        createdAt: now(),
      };
      await repo.insertAttempt(db, attempt);
      job.state = "RESERVED";
      job.activeAttemptId = attempt.id;
      job.updatedAt = now();
      await repo.updateJob(db, job);
      await repo.occupyPrinter(db, printer.id, job.id);
      await repo.event(
        db,
        job,
        "JOB_RESERVED",
        { attemptId: attempt.id, claimRequestId: input.claimRequestId },
        { jobId: job.id, agentId: agent.id },
      );
      return leaseResponse(job, attempt, db);
    }
    return { job: null, lease: null };
  });

const operateLease = async <T>(
  agent: PrintAgent,
  jobId: string,
  attemptId: string,
  token: string,
  action: (job: PrintJob, attempt: PrintAttempt, db: Executor) => Promise<T>,
) =>
  repo.withScope(agent, async (db) => {
    await assertActiveAgent(agent, db);
    const job = await ownedJob(agent, jobId, db);
    const attempt = await repo.attempt(attemptId, db);
    if (!attempt)
      fail("PRINT_JOB_LEASE_INVALID", "El intento no existe para esta reserva");
    checkLease(job, attempt, agent, token);
    return action(job, attempt, db);
  });

const renewPrintJob = async (
  agent: PrintAgent,
  jobId: string,
  attemptId: string,
  token: string,
) =>
  operateLease(agent, jobId, attemptId, token, async (job, attempt, db) => {
    if (!["RESERVED", "DISPATCH_AUTHORIZED"].includes(job.state))
      fail("PRINT_JOB_STATE_CONFLICT", "El trabajo no admite renovación");
    attempt.leaseExpiresAt = later(LEASE_SECONDS);
    await repo.updateAttempt(db, attempt);
    return { attemptId: attempt.id, expiresAt: attempt.leaseExpiresAt };
  });

const receivePrintJob = async (
  agent: PrintAgent,
  jobId: string,
  attemptId: string,
  input: z.infer<typeof receivedPrintJobSchema>,
) =>
  operateLease(
    agent,
    jobId,
    attemptId,
    input.leaseToken,
    async (job, attempt, db) => {
      const artifact = await repo.artifact(agent, job.artifactId, db);
      if (artifact?.sha256 !== input.sha256)
        fail(
          "PRINT_DOCUMENT_HASH_MISMATCH",
          "El hash no coincide con el archivo del trabajo",
        );
      if (!["RESERVED", "DISPATCH_AUTHORIZED"].includes(job.state))
        fail("PRINT_JOB_STATE_CONFLICT", "El trabajo no admite recepción");
      if (attempt.receivedAt === null) {
        attempt.receivedAt = now();
        await repo.updateAttempt(db, attempt);
        await repo.event(
          db,
          job,
          "DOCUMENT_PERSISTED",
          { attemptId, persistedAt: input.persistedAt },
          { jobId: job.id, agentId: agent.id },
        );
      }
      return { attemptId, receivedAt: attempt.receivedAt };
    },
  );

const startPrintAttempt = async (
  agent: PrintAgent,
  jobId: string,
  attemptId: string,
  token: string,
) =>
  operateLease(agent, jobId, attemptId, token, async (job, attempt, db) => {
    const replay = attempt.dispatchAuthorizedAt !== null;
    if (
      job.state !== "RESERVED" &&
      !(job.state === "DISPATCH_AUTHORIZED" && replay)
    )
      fail("PRINT_JOB_STATE_CONFLICT", "El trabajo no admite iniciar envío");
    if (attempt.receivedAt === null)
      fail(
        "PRINT_DOCUMENT_NOT_PERSISTED",
        "Confirma la persistencia e integridad del PDF antes de enviar",
      );
    const printer = await repo.printer(agent, job.printerId, db);
    if (
      !printer?.isActive ||
      printer.agentId !== agent.id ||
      printer.activeJobId !== job.id
    )
      fail(
        "PRINT_PRINTER_UNAVAILABLE",
        "La impresora ya no está disponible para este intento",
      );
    assertPrinterSnapshot(job, printer);
    await assertDestination(agent, job.destination, db);
    if (!replay) {
      attempt.dispatchAuthorizedAt = now();
      attempt.leaseExpiresAt = later(LEASE_SECONDS);
      job.state = "DISPATCH_AUTHORIZED";
      job.updatedAt = now();
      await repo.updateAttempt(db, attempt);
      await repo.updateJob(db, job);
      await repo.event(
        db,
        job,
        "DISPATCH_AUTHORIZED",
        { attemptId },
        { jobId: job.id, agentId: agent.id },
      );
    }
    // A replay is NOT a second permission to launch. The agent must reconcile its durable send journal.
    return {
      jobState: job.state,
      attemptId,
      dispatchAuthorizedAt: attempt.dispatchAuthorizedAt,
      replayed: replay,
    };
  });

const reportPrintResult = async (
  agent: PrintAgent,
  jobId: string,
  attemptId: string,
  input: z.infer<typeof reportResultSchema>,
) =>
  repo.withScope(agent, async (db) => {
    await assertActiveAgent(agent, db);
    const job = await ownedJob(agent, jobId, db);
    const attempt = await repo.attempt(attemptId, db);
    if (attempt?.jobId !== job.id || attempt.agentId !== agent.id)
      fail(
        "PRINT_JOB_ATTEMPT_NOT_FOUND",
        "El intento no existe para este trabajo",
        404,
      );
    const resultHash = printRequestHash(input);
    if (attempt.resultHash !== null) {
      if (attempt.resultHash !== resultHash)
        fail(
          "PRINT_JOB_RESULT_CONFLICT",
          "El intento ya tiene otro resultado; se requiere resolución manual",
        );
      return { job: await manifest(job, db), replayed: true };
    }
    // A delayed agent report remains auditable after a human has resolved the paper.
    // It must never rewind that decision or release a different job's printer lock.
    const manuallyResolved =
      job.activeAttemptId === attempt.id &&
      attempt.dispatchAuthorizedAt !== null &&
      ["PHYSICALLY_CONFIRMED", "CANCELLED"].includes(job.state);
    if (
      !manuallyResolved &&
      (job.activeAttemptId !== attempt.id ||
        attempt.closedAt !== null ||
        !["RESERVED", "DISPATCH_AUTHORIZED", "OUTCOME_UNKNOWN"].includes(
          job.state,
        ))
    ) {
      fail(
        "PRINT_JOB_STATE_CONFLICT",
        "El intento ya no es el activo; consulta el estado antes de actuar",
      );
    }
    if (
      input.outcome === "EXECUTION_FINISHED" &&
      attempt.dispatchAuthorizedAt === null
    )
      fail(
        "PRINT_JOB_STATE_CONFLICT",
        "No se autorizó el envío de este intento",
      );
    if (
      input.outcome === "FAILED_BEFORE_SEND" &&
      attempt.dispatchAuthorizedAt !== null
    ) {
      fail(
        "PRINT_JOB_STATE_CONFLICT",
        "Después de autorizar envío, informa resultado incierto y resuelve manualmente",
      );
    }
    attempt.result = input;
    attempt.resultHash = resultHash;
    attempt.closedAt = now();
    await repo.updateAttempt(db, attempt);
    if (!manuallyResolved) {
      job.state = input.outcome;
      job.updatedAt = now();
      await repo.updateJob(db, job);
      const printer = await repo.printer(job, job.printerId, db);
      if (
        input.outcome !== "OUTCOME_UNKNOWN" &&
        printer?.activeJobId === job.id
      )
        await repo.occupyPrinter(db, job.printerId, null);
    }
    await repo.event(
      db,
      job,
      "ATTEMPT_RESULT",
      { attemptId, result: input, manuallyResolved },
      { jobId: job.id, agentId: agent.id },
    );
    return { job: await manifest(job, db), replayed: false };
  });

const agentPrintJob = async (agent: PrintAgent, jobId: string) => {
  const job = await ownedJob(agent, jobId);
  const attempts = await repo.attempts(job.id);
  return {
    job: await manifest(job),
    attempts: attempts.map((a) => ({
      attemptId: a.id,
      claimRequestId: a.claimRequestId,
      leaseExpiresAt: a.leaseExpiresAt,
      receivedAt: a.receivedAt,
      dispatchAuthorizedAt: a.dispatchAuthorizedAt,
      result: a.result,
      closedAt: a.closedAt,
    })),
  };
};

const downloadPrintDocument = async (
  agent: PrintAgent,
  jobId: string,
): Promise<PrintArtifact> => {
  const job = await ownedJob(agent, jobId);
  const artifact = await repo.artifact(agent, job.artifactId);
  if (!artifact) fail("PRINT_ARTIFACT_NOT_FOUND", "El archivo no existe", 404);
  if (
    artifact.byteLength !== artifact.pdf.length ||
    hash(artifact.pdf) !== artifact.sha256
  ) {
    fail(
      "PRINT_ARTIFACT_INTEGRITY_ERROR",
      "El archivo almacenado no supera la verificación de integridad",
      500,
    );
  }
  return artifact;
};

const heartbeatAgent = async (agent: PrintAgent) =>
  repo.withScope(agent, async (db) => {
    await assertActiveAgent(agent, db);
    await reconcileExpired(agent, db);
    await repo.heartbeat(db, agent.id);
    return {
      agentId: agent.id,
      serverTime: now(),
      leaseSeconds: LEASE_SECONDS,
    };
  });

const listPrintJobs = async (
  auth: AuthenticatedSession,
  locationId: string,
  limit: number,
) => {
  const scope = await assertLocationAccess(auth, locationId);
  const result = [];
  for (const job of await repo.jobs(scope, limit))
    result.push(await manifest(job));
  return { jobs: result };
};

const getPrintJob = async (auth: AuthenticatedSession, jobId: string) => {
  const job = await userJob(auth, jobId);
  const attempts = await repo.attempts(job.id);
  return {
    job: await manifest(job),
    attempts: attempts.map((a) => ({
      attemptId: a.id,
      agentId: a.agentId,
      receivedAt: a.receivedAt,
      dispatchAuthorizedAt: a.dispatchAuthorizedAt,
      leaseExpiresAt: a.leaseExpiresAt,
      result: a.result,
      closedAt: a.closedAt,
    })),
    events: await repo.events(job, job.id),
  };
};

const confirmPhysicalPrint = async (
  auth: AuthenticatedSession,
  jobId: string,
  input: z.infer<typeof physicalConfirmationSchema>,
) => {
  const original = await userJob(auth, jobId);
  return repo.withScope(original, async (db) => {
    const job = await repo.job(auth.businessId, jobId, db);
    if (!job) fail("PRINT_JOB_NOT_FOUND", "El trabajo no existe", 404);
    if (job.state === "PHYSICALLY_CONFIRMED")
      return { job: await manifest(job, db), replayed: true };
    if (
      ![
        "EXECUTION_FINISHED",
        "DISPATCH_AUTHORIZED",
        "OUTCOME_UNKNOWN",
      ].includes(job.state)
    )
      fail(
        "PRINT_JOB_STATE_CONFLICT",
        "El trabajo no admite confirmación física",
      );
    job.state = "PHYSICALLY_CONFIRMED";
    job.physicallyConfirmedAt = now();
    job.updatedAt = now();
    await repo.updateJob(db, job);
    const printer = await repo.printer(job, job.printerId, db);
    if (printer?.activeJobId === job.id)
      await repo.occupyPrinter(db, job.printerId, null);
    await repo.event(db, job, "PHYSICAL_PRINT_CONFIRMED", input, {
      jobId: job.id,
      membershipId: auth.membershipId,
    });
    return { job: await manifest(job, db), replayed: false };
  });
};

const resolveUnknownPrint = async (
  auth: AuthenticatedSession,
  jobId: string,
  input: z.infer<typeof resolveUnknownSchema>,
) => {
  const original = await userJob(auth, jobId);
  return repo.withScope(original, async (db) => {
    const job = await repo.job(auth.businessId, jobId, db);
    if (
      !job ||
      ![
        "OUTCOME_UNKNOWN",
        "DISPATCH_AUTHORIZED",
        "EXECUTION_FINISHED",
      ].includes(job.state)
    )
      fail("PRINT_JOB_STATE_CONFLICT", "El trabajo no admite esta resolución");
    job.state = "CANCELLED";
    job.updatedAt = now();
    await repo.updateJob(db, job);
    const printer = await repo.printer(job, job.printerId, db);
    if (printer?.activeJobId === job.id)
      await repo.occupyPrinter(db, job.printerId, null);
    await repo.event(db, job, "MANUALLY_CONFIRMED_NOT_PRINTED", input, {
      jobId: job.id,
      membershipId: auth.membershipId,
    });
    return { job: await manifest(job, db) };
  });
};

const retryPrintJob = async (
  auth: AuthenticatedSession,
  jobId: string,
  reason: string,
) => {
  const original = await userJob(auth, jobId);
  return repo.withScope(original, async (db) => {
    const job = await repo.job(auth.businessId, jobId, db);
    if (job?.state !== "FAILED_BEFORE_SEND")
      fail(
        "PRINT_JOB_STATE_CONFLICT",
        "Solo se reintentan los fallos anteriores al envío",
      );
    const printer = await repo.printer(job, job.printerId, db);
    if (!printer?.isActive)
      fail("PRINT_PRINTER_UNAVAILABLE", "La impresora no está disponible");
    assertPrinterSnapshot(job, printer);
    await assertDestination(job, job.destination, db);
    job.state = "QUEUED";
    job.activeAttemptId = null;
    job.updatedAt = now();
    await repo.updateJob(db, job);
    await repo.event(
      db,
      job,
      "RETRY_REQUESTED",
      { reason },
      { jobId: job.id, membershipId: auth.membershipId },
    );
    return { job: await manifest(job, db) };
  });
};

const reprintPhysicalJob = async (
  auth: AuthenticatedSession,
  jobId: string,
  input: z.infer<typeof reprintJobSchema>,
) => {
  const original = await userJob(auth, jobId);
  const requestHash = printRequestHash({ originalJobId: jobId, ...input });
  try {
    return await repo.withScope(original, async (db) => {
      const old = await repo.jobByKey(
        auth.businessId,
        input.idempotencyKey,
        db,
      );
      if (old) {
        if (old.requestHash !== requestHash)
          fail(
            "PRINT_JOB_KEY_CONFLICT",
            "La clave corresponde a otra solicitud",
          );
        return { created: false, job: await manifest(old, db) };
      }
      const parent = await repo.job(auth.businessId, jobId, db);
      if (
        !parent ||
        !["EXECUTION_FINISHED", "PHYSICALLY_CONFIRMED", "CANCELLED"].includes(
          parent.state,
        )
      ) {
        fail(
          "PRINT_JOB_STATE_CONFLICT",
          "Resuelve el trabajo anterior antes de solicitar una copia",
        );
      }
      const artifact = await repo.artifact(parent, parent.artifactId, db);
      if (!artifact)
        fail("PRINT_ARTIFACT_NOT_FOUND", "El archivo no existe", 404);
      assertDocumentPermission(
        auth,
        artifact.source.type === "KITCHEN_TICKET_PRINT",
      );
      const printer = await repo.printer(parent, parent.printerId, db);
      const agent = printer
        ? await repo.agentById(parent, printer.agentId, db)
        : null;
      if (!printer?.isActive || agent?.revokedAt !== null)
        fail(
          "PRINT_PRINTER_UNAVAILABLE",
          "La impresora o el agente no están disponibles",
        );
      assertPrinterSnapshot(parent, printer);
      await assertDestination(parent, parent.destination, db);
      const job: PrintJob = {
        ...parent,
        id: randomUUID(),
        idempotencyKey: input.idempotencyKey,
        requestHash,
        originalJobId: parent.id,
        reason: input.reason,
        state: "QUEUED",
        activeAttemptId: null,
        createdByMembershipId: auth.membershipId,
        createdAt: now(),
        updatedAt: now(),
        physicallyConfirmedAt: null,
      };
      // Physical reprint: exact original bytes. It does NOT create another kitchen documentary print.
      await repo.insertJob(db, job, null);
      await repo.event(
        db,
        job,
        "PHYSICAL_REPRINT_REQUESTED",
        { originalJobId: parent.id, reason: input.reason },
        { jobId: job.id, membershipId: auth.membershipId },
      );
      return { created: true, job: await manifest(job, db) };
    });
  } catch (error) {
    if (duplicate(error))
      fail(
        "PRINT_JOB_KEY_CONFLICT",
        "La clave ya fue utilizada; consulta el trabajo",
      );
    throw error;
  }
};

const cancelPrintJob = async (
  auth: AuthenticatedSession,
  jobId: string,
  reason: string,
) => {
  const original = await userJob(auth, jobId);
  return repo.withScope(original, async (db) => {
    const job = await repo.job(auth.businessId, jobId, db);
    if (
      !job ||
      !["QUEUED", "RESERVED", "FAILED_BEFORE_SEND"].includes(job.state)
    )
      fail(
        "PRINT_JOB_STATE_CONFLICT",
        "No se puede cancelar un envío autorizado; resuelve su resultado",
      );
    job.state = "CANCELLED";
    job.updatedAt = now();
    await repo.updateJob(db, job);
    if (job.activeAttemptId) {
      const attempt = await repo.attempt(job.activeAttemptId, db);
      if (attempt) {
        attempt.closedAt = now();
        await repo.updateAttempt(db, attempt);
      }
    }
    const printer = await repo.printer(job, job.printerId, db);
    if (printer?.activeJobId === job.id)
      await repo.occupyPrinter(db, job.printerId, null);
    await repo.event(
      db,
      job,
      "JOB_CANCELLED",
      { reason },
      { jobId: job.id, membershipId: auth.membershipId },
    );
    return { job: await manifest(job, db) };
  });
};

export {
  assertLocationAccess,
  ensureInitialPrintJob,
  configureAgentDestination,
  agentPrintJob,
  authenticatePrintCredential,
  bindDestination,
  cancelPrintJob,
  claimPrintJob,
  confirmPhysicalPrint,
  createPairing,
  createPrintJob,
  downloadPrintDocument,
  enrollAgent,
  getPrintJob,
  getPrintingConfiguration,
  getPrintingContext,
  heartbeatAgent,
  listPrintJobs,
  printRequestHash,
  receivePrintJob,
  registerPrinter,
  renewPrintJob,
  reportPrintResult,
  reprintPhysicalJob,
  resolveUnknownPrint,
  retryPrintJob,
  revokeAgent,
  startPrintAttempt,
  unbindDestination,
};
