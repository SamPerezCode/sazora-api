import type { PoolConnection, RowDataPacket } from "mysql2/promise";

import { databasePool } from "../../../database/pool";
import { AppError } from "../../../shared/errors/app-error";
import type {
  PrintAgent,
  PrintArtifact,
  PrintAttempt,
  PrintBinding,
  PrintJob,
  PrintPairing,
  PrintPrinter,
  PrintScope,
} from "../printing.types";

type Executor = Pick<PoolConnection, "execute">;
type Value = string | number | boolean | Buffer | null;
const rows = async <T extends object>(
  db: Executor,
  sql: string,
  values: Value[] = [],
): Promise<T[]> => {
  const [result] = await db.execute<(RowDataPacket & T)[]>(sql, values);
  return result;
};
const run = async (
  db: Executor,
  sql: string,
  values: Value[],
): Promise<void> => {
  await db.execute(sql, values);
};
const json = <T>(value: unknown): T =>
  (typeof value === "string" ? JSON.parse(value) : value) as T;
// All new DATETIME fields contain UTC. Cast to CHAR to avoid mysql2's host-local Date conversion.
const date = (column: string, alias: string): string =>
  `IF(${column} IS NULL, NULL, CONCAT(REPLACE(CAST(${column} AS CHAR),' ','T'),'Z')) AS ${alias}`;
const sqlDate = (value: string | null): string | null =>
  value?.slice(0, 23).replace("T", " ") ?? null;
const scopeValues = (scope: PrintScope): string[] => [
  scope.businessId,
  scope.locationId,
];
const scopeWhere = "business_id=? AND location_id=?";
const scopeSelect =
  "CAST(business_id AS CHAR) AS businessId, CAST(location_id AS CHAR) AS locationId";

const agentSelect = `SELECT id, ${scopeSelect}, installation_id AS installationId, name,
  credential_hash AS credentialHash, ${date("revoked_at", "revokedAt")},
  ${date("last_seen_at", "lastSeenAt")}, ${date("created_at", "createdAt")} FROM print_agents`;
const printerSelect = `SELECT id, ${scopeSelect}, agent_id AS agentId, name,
  local_queue_name AS localQueueName, profile, is_active AS isActive, active_job_id AS activeJobId FROM print_printers`;
const jobSelect = `SELECT id, ${scopeSelect}, artifact_id AS artifactId, agent_id AS agentId,
  printer_id AS printerId, printer_snapshot AS printerSnapshot, destination, idempotency_key AS idempotencyKey, request_hash AS requestHash,
  original_job_id AS originalJobId, reason, state, active_attempt_id AS activeAttemptId,
  CAST(created_by_membership_id AS CHAR) AS createdByMembershipId,
  ${date("created_at", "createdAt")}, ${date("updated_at", "updatedAt")},
  ${date("physically_confirmed_at", "physicallyConfirmedAt")} FROM print_jobs`;
const attemptSelect = `SELECT id, job_id AS jobId, agent_id AS agentId, claim_request_id AS claimRequestId,
  lease_token_hash AS leaseTokenHash, ${date("lease_expires_at", "leaseExpiresAt")},
  ${date("received_at", "receivedAt")}, ${date("dispatch_authorized_at", "dispatchAuthorizedAt")},
  result, result_hash AS resultHash, ${date("closed_at", "closedAt")}, ${date("created_at", "createdAt")}
  FROM print_attempts`;
const mapPrinter = (row: PrintPrinter): PrintPrinter => ({
  ...row,
  profile: json(row.profile),
  isActive: Boolean(row.isActive),
});
const mapJob = (row: PrintJob): PrintJob => ({
  ...row,
  destination: json(row.destination),
  printerSnapshot: json(row.printerSnapshot),
});
const mapAttempt = (row: PrintAttempt): PrintAttempt => ({
  ...row,
  result: row.result === null ? null : json(row.result),
});

const withPrintScope = async <T>(
  scope: PrintScope,
  action: (db: PoolConnection) => Promise<T>,
): Promise<T> => {
  const db = await databasePool.getConnection();
  try {
    await db.beginTransaction();
    await run(
      db,
      "INSERT INTO print_scope_locks (business_id,location_id) VALUES (?,?) ON DUPLICATE KEY UPDATE location_id=VALUES(location_id)",
      scopeValues(scope),
    );
    await rows(
      db,
      "SELECT business_id FROM print_scope_locks WHERE business_id=? AND location_id=? FOR UPDATE",
      scopeValues(scope),
    );
    const [location] = await rows<{ id: string }>(
      db,
      "SELECT CAST(id AS CHAR) AS id FROM business_locations WHERE business_id=? AND id=? AND is_active=TRUE AND is_sales_location=TRUE AND location_type='POINT_OF_SALE'",
      scopeValues(scope),
    );
    if (!location)
      throw new AppError(
        "La sede no está habilitada para impresión",
        409,
        "PRINT_LOCATION_UNAVAILABLE",
      );
    const result = await action(db);
    await db.commit();
    return result;
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    db.release();
  }
};

const printingRepository = {
  pool: databasePool,
  withScope: withPrintScope,
  areaIsActive: async (
    scope: PrintScope,
    areaId: string,
    db: Executor = databasePool,
  ): Promise<boolean> => {
    const [row] = await rows<{ id: string }>(
      db,
      `SELECT CAST(pa.id AS CHAR) AS id FROM preparation_areas pa
       JOIN preparation_area_locations pal ON pal.business_id=pa.business_id AND pal.preparation_area_id=pa.id
       WHERE pa.business_id=? AND pal.location_id=? AND pa.id=? AND pa.is_active=TRUE`,
      [...scopeValues(scope), areaId],
    );
    return Boolean(row);
  },
  printerHasPendingJobs: async (
    scope: PrintScope,
    printerId: string,
    db: Executor,
  ): Promise<boolean> => {
    const [row] = await rows<{ id: string }>(
      db,
      `SELECT id FROM print_jobs WHERE ${scopeWhere} AND printer_id=? AND state IN ('QUEUED','RESERVED','DISPATCH_AUTHORIZED','OUTCOME_UNKNOWN') LIMIT 1`,
      [...scopeValues(scope), printerId],
    );
    return Boolean(row);
  },
  pairingByHash: async (
    hash: string,
    db: Executor = databasePool,
  ): Promise<PrintPairing | null> => {
    const [row] = await rows<PrintPairing>(
      db,
      `SELECT id,${scopeSelect},name,enrollment_hash AS enrollmentHash,
      CAST(created_by_membership_id AS CHAR) AS createdByMembershipId,${date("expires_at", "expiresAt")},${date("consumed_at", "consumedAt")}
      FROM print_agent_pairings WHERE enrollment_hash=?`,
      [hash],
    );
    return row ?? null;
  },
  insertPairing: async (db: Executor, p: PrintPairing): Promise<void> =>
    run(
      db,
      "INSERT INTO print_agent_pairings (id,business_id,location_id,name,enrollment_hash,created_by_membership_id,expires_at) VALUES (?,?,?,?,?,?,?)",
      [
        p.id,
        p.businessId,
        p.locationId,
        p.name,
        p.enrollmentHash,
        p.createdByMembershipId,
        sqlDate(p.expiresAt),
      ],
    ),
  consumePairing: async (db: Executor, id: string): Promise<void> =>
    run(
      db,
      "UPDATE print_agent_pairings SET consumed_at=UTC_TIMESTAMP(3) WHERE id=?",
      [id],
    ),
  agentByHash: async (hash: string): Promise<PrintAgent | null> => {
    const [row] = await rows<PrintAgent>(
      databasePool,
      `${agentSelect} WHERE credential_hash=?`,
      [hash],
    );
    return row ?? null;
  },
  agentById: async (
    scope: PrintScope,
    id: string,
    db: Executor = databasePool,
  ): Promise<PrintAgent | null> => {
    const [row] = await rows<PrintAgent>(
      db,
      `${agentSelect} WHERE ${scopeWhere} AND id=?`,
      [...scopeValues(scope), id],
    );
    return row ?? null;
  },
  agents: async (scope: PrintScope): Promise<PrintAgent[]> =>
    rows<PrintAgent>(
      databasePool,
      `${agentSelect} WHERE ${scopeWhere} ORDER BY created_at,id`,
      scopeValues(scope),
    ),
  insertAgent: async (db: Executor, a: PrintAgent): Promise<void> =>
    run(
      db,
      "INSERT INTO print_agents (id,business_id,location_id,installation_id,name,credential_hash,created_at) VALUES (?,?,?,?,?,?,?)",
      [
        a.id,
        a.businessId,
        a.locationId,
        a.installationId,
        a.name,
        a.credentialHash,
        sqlDate(a.createdAt),
      ],
    ),
  revokeAgent: async (db: Executor, id: string): Promise<void> =>
    run(
      db,
      "UPDATE print_agents SET revoked_at=COALESCE(revoked_at,UTC_TIMESTAMP(3)) WHERE id=?",
      [id],
    ),
  heartbeat: async (db: Executor, id: string): Promise<void> =>
    run(
      db,
      "UPDATE print_agents SET last_seen_at=UTC_TIMESTAMP(3) WHERE id=?",
      [id],
    ),
  printer: async (
    scope: PrintScope,
    id: string,
    db: Executor = databasePool,
  ): Promise<PrintPrinter | null> => {
    const [row] = await rows<PrintPrinter>(
      db,
      `${printerSelect} WHERE ${scopeWhere} AND id=?`,
      [...scopeValues(scope), id],
    );
    return row ? mapPrinter(row) : null;
  },
  printers: async (
    scope: PrintScope,
    db: Executor = databasePool,
  ): Promise<PrintPrinter[]> =>
    (
      await rows<PrintPrinter>(
        db,
        `${printerSelect} WHERE ${scopeWhere} ORDER BY name,id`,
        scopeValues(scope),
      )
    ).map(mapPrinter),
  insertPrinter: async (db: Executor, p: PrintPrinter): Promise<void> =>
    run(
      db,
      "INSERT INTO print_printers (id,business_id,location_id,agent_id,name,local_queue_name,profile,is_active) VALUES (?,?,?,?,?,?,?,?)",
      [
        p.id,
        p.businessId,
        p.locationId,
        p.agentId,
        p.name,
        p.localQueueName,
        JSON.stringify(p.profile),
        p.isActive,
      ],
    ),
  updatePrinter: async (db: Executor, p: PrintPrinter): Promise<void> =>
    run(
      db,
      "UPDATE print_printers SET name=?,local_queue_name=?,profile=?,is_active=? WHERE id=?",
      [p.name, p.localQueueName, JSON.stringify(p.profile), p.isActive, p.id],
    ),
  occupyPrinter: async (
    db: Executor,
    printerId: string,
    jobId: string | null,
  ): Promise<void> =>
    run(db, "UPDATE print_printers SET active_job_id=? WHERE id=?", [
      jobId,
      printerId,
    ]),
  bindings: async (
    scope: PrintScope,
    db: Executor = databasePool,
  ): Promise<PrintBinding[]> =>
    (
      await rows<PrintBinding>(
        db,
        `SELECT ${scopeSelect},destination_key AS destinationKey,destination,printer_id AS printerId
      FROM print_destination_bindings WHERE ${scopeWhere} ORDER BY destination_key`,
        scopeValues(scope),
      )
    ).map((row) => ({ ...row, destination: json(row.destination) })),
  bind: async (db: Executor, b: PrintBinding): Promise<void> =>
    run(
      db,
      "INSERT INTO print_destination_bindings (business_id,location_id,destination_key,destination,printer_id) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE destination=VALUES(destination),printer_id=VALUES(printer_id)",
      [
        b.businessId,
        b.locationId,
        b.destinationKey,
        JSON.stringify(b.destination),
        b.printerId,
      ],
    ),
  unbind: async (db: Executor, scope: PrintScope, key: string): Promise<void> =>
    run(
      db,
      `DELETE FROM print_destination_bindings WHERE ${scopeWhere} AND destination_key=?`,
      [...scopeValues(scope), key],
    ),
  artifact: async (
    scope: PrintScope,
    id: string,
    db: Executor = databasePool,
    includeContent = true,
  ): Promise<PrintArtifact | null> => {
    const [row] = await rows<PrintArtifact>(
      db,
      `SELECT id,${scopeSelect},source_key AS sourceKey,source_reference AS source,
      paper_width AS paperWidth,${includeContent ? "pdf_content" : "NULL"} AS pdf,byte_length AS byteLength,sha256,
      source_schema_version AS sourceSchemaVersion,source_template_version AS sourceTemplateVersion
      FROM print_artifacts WHERE ${scopeWhere} AND id=?`,
      [...scopeValues(scope), id],
    );
    return row
      ? { ...row, source: json(row.source), pdf: row.pdf ?? Buffer.alloc(0) }
      : null;
  },
  artifactBySource: async (
    scope: PrintScope,
    key: string,
    db: Executor = databasePool,
  ): Promise<PrintArtifact | null> => {
    const [row] = await rows<{ id: string }>(
      db,
      `SELECT id FROM print_artifacts WHERE ${scopeWhere} AND source_key=?`,
      [...scopeValues(scope), key],
    );
    return row ? printingRepository.artifact(scope, row.id, db) : null;
  },
  insertArtifact: async (db: Executor, a: PrintArtifact): Promise<void> =>
    run(
      db,
      "INSERT INTO print_artifacts (id,business_id,location_id,source_key,source_reference,paper_width,pdf_content,byte_length,sha256,source_schema_version,source_template_version) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      [
        a.id,
        a.businessId,
        a.locationId,
        a.sourceKey,
        JSON.stringify(a.source),
        a.paperWidth,
        a.pdf,
        a.byteLength,
        a.sha256,
        a.sourceSchemaVersion,
        a.sourceTemplateVersion,
      ],
    ),
  job: async (
    businessId: string,
    id: string,
    db: Executor = databasePool,
  ): Promise<PrintJob | null> => {
    const [row] = await rows<PrintJob>(
      db,
      `${jobSelect} WHERE business_id=? AND id=?`,
      [businessId, id],
    );
    return row ? mapJob(row) : null;
  },
  jobByKey: async (
    businessId: string,
    key: string,
    db: Executor = databasePool,
  ): Promise<PrintJob | null> => {
    const [row] = await rows<PrintJob>(
      db,
      `${jobSelect} WHERE business_id=? AND idempotency_key=?`,
      [businessId, key],
    );
    return row ? mapJob(row) : null;
  },
  initialJob: async (
    businessId: string,
    key: string,
    db: Executor,
  ): Promise<PrintJob | null> => {
    const [row] = await rows<PrintJob>(
      db,
      `${jobSelect} WHERE business_id=? AND initial_document_key=?`,
      [businessId, key],
    );
    return row ? mapJob(row) : null;
  },
  jobs: async (
    scope: PrintScope,
    limit: number,
    db: Executor = databasePool,
  ): Promise<PrintJob[]> =>
    (
      await rows<PrintJob>(
        db,
        `${jobSelect} WHERE ${scopeWhere} ORDER BY created_at DESC,id DESC LIMIT ${limit}`,
        scopeValues(scope),
      )
    ).map(mapJob),
  claimable: async (agent: PrintAgent, db: Executor): Promise<PrintJob[]> =>
    (
      await rows<PrintJob>(
        db,
        `${jobSelect} WHERE ${scopeWhere} AND agent_id=? AND state='QUEUED' ORDER BY created_at,id`,
        [...scopeValues(agent), agent.id],
      )
    ).map(mapJob),
  expired: async (scope: PrintScope, db: Executor): Promise<PrintJob[]> => {
    const ids = await rows<{ id: string }>(
      db,
      `SELECT j.id FROM print_jobs j JOIN print_attempts a ON a.id=j.active_attempt_id
      WHERE j.business_id=? AND j.location_id=? AND j.state IN ('RESERVED','DISPATCH_AUTHORIZED')
      AND a.lease_expires_at<=UTC_TIMESTAMP(3) LIMIT 500`,
      scopeValues(scope),
    );
    const result: PrintJob[] = [];
    for (const { id } of ids) {
      const job = await printingRepository.job(scope.businessId, id, db);
      if (job) result.push(job);
    }
    return result;
  },
  insertJob: async (
    db: Executor,
    j: PrintJob,
    initialKey: string | null,
  ): Promise<void> =>
    run(
      db,
      `INSERT INTO print_jobs (id,business_id,location_id,artifact_id,agent_id,printer_id,printer_snapshot,destination,idempotency_key,request_hash,
      initial_document_key,original_job_id,reason,state,active_attempt_id,created_by_membership_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        j.id,
        j.businessId,
        j.locationId,
        j.artifactId,
        j.agentId,
        j.printerId,
        JSON.stringify(j.printerSnapshot),
        JSON.stringify(j.destination),
        j.idempotencyKey,
        j.requestHash,
        initialKey,
        j.originalJobId,
        j.reason,
        j.state,
        j.activeAttemptId,
        j.createdByMembershipId,
        sqlDate(j.createdAt),
        sqlDate(j.updatedAt),
      ],
    ),
  updateJob: async (db: Executor, j: PrintJob): Promise<void> =>
    run(
      db,
      "UPDATE print_jobs SET state=?,active_attempt_id=?,updated_at=?,physically_confirmed_at=? WHERE id=?",
      [
        j.state,
        j.activeAttemptId,
        sqlDate(j.updatedAt),
        sqlDate(j.physicallyConfirmedAt),
        j.id,
      ],
    ),
  attempt: async (
    id: string,
    db: Executor = databasePool,
  ): Promise<PrintAttempt | null> => {
    const [row] = await rows<PrintAttempt>(db, `${attemptSelect} WHERE id=?`, [
      id,
    ]);
    return row ? mapAttempt(row) : null;
  },
  attemptByClaim: async (
    agentId: string,
    claim: string,
    db: Executor,
  ): Promise<PrintAttempt | null> => {
    const [row] = await rows<PrintAttempt>(
      db,
      `${attemptSelect} WHERE agent_id=? AND claim_request_id=?`,
      [agentId, claim],
    );
    return row ? mapAttempt(row) : null;
  },
  attempts: async (jobId: string): Promise<PrintAttempt[]> =>
    (
      await rows<PrintAttempt>(
        databasePool,
        `${attemptSelect} WHERE job_id=? ORDER BY created_at,id`,
        [jobId],
      )
    ).map(mapAttempt),
  insertAttempt: async (db: Executor, a: PrintAttempt): Promise<void> =>
    run(
      db,
      "INSERT INTO print_attempts (id,job_id,agent_id,claim_request_id,lease_token_hash,lease_expires_at,created_at) VALUES (?,?,?,?,?,?,?)",
      [
        a.id,
        a.jobId,
        a.agentId,
        a.claimRequestId,
        a.leaseTokenHash,
        sqlDate(a.leaseExpiresAt),
        sqlDate(a.createdAt),
      ],
    ),
  updateAttempt: async (db: Executor, a: PrintAttempt): Promise<void> =>
    run(
      db,
      "UPDATE print_attempts SET lease_expires_at=?,received_at=?,dispatch_authorized_at=?,result=?,result_hash=?,closed_at=? WHERE id=?",
      [
        sqlDate(a.leaseExpiresAt),
        sqlDate(a.receivedAt),
        sqlDate(a.dispatchAuthorizedAt),
        a.result === null ? null : JSON.stringify(a.result),
        a.resultHash,
        sqlDate(a.closedAt),
        a.id,
      ],
    ),
  event: async (
    db: Executor,
    scope: PrintScope,
    type: string,
    detail: object,
    actor: { jobId?: string; agentId?: string; membershipId?: string } = {},
  ): Promise<void> =>
    run(
      db,
      "INSERT INTO print_events (business_id,location_id,job_id,agent_id,membership_id,event_type,detail) VALUES (?,?,?,?,?,?,?)",
      [
        scope.businessId,
        scope.locationId,
        actor.jobId ?? null,
        actor.agentId ?? null,
        actor.membershipId ?? null,
        type,
        JSON.stringify(detail),
      ],
    ),
  events: async (scope: PrintScope, jobId: string): Promise<object[]> =>
    (
      await rows<{
        id: string;
        eventType: string;
        detail: unknown;
        createdAt: string;
      }>(
        databasePool,
        `SELECT CAST(id AS CHAR) AS id,event_type AS eventType,detail,${date("created_at", "createdAt")}
      FROM print_events WHERE ${scopeWhere} AND job_id=? ORDER BY id`,
        [...scopeValues(scope), jobId],
      )
    ).map((row) => ({ ...row, detail: json<object>(row.detail) })),
};

export { printingRepository };
export type { Executor };
