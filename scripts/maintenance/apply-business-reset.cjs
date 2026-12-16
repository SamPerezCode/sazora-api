// Destructive one-off: requires a verified backup, rehearsal, unchanged source and an explicit flag.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const mysql = require("mysql2/promise");
const {
  root,
  connectionOptions,
  snapshot,
  foreignKeyCheck,
  cleanupSql,
} = require("./prepare-business-reset.cjs");
async function main() {
  if (
    !process.argv.includes("--execute-business-1-reset") ||
    !process.argv.includes("--maintenance-confirmed")
  )
    throw Error("Explicit reset and maintenance flags required");
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "manifest.json"), "utf8"),
  );
  const original = JSON.parse(
    fs.readFileSync(path.join(root, "snapshot.json"), "utf8"),
  );
  if (
    !manifest.restorationVerified ||
    !manifest.cleanupRehearsalVerified ||
    manifest.businessId !== "1"
  )
    throw Error("Backup not verified");
  const sha = crypto
    .createHash("sha256")
    .update(fs.readFileSync(manifest.backupFile))
    .digest("hex");
  if (sha !== manifest.sha256) throw Error("Backup checksum changed");
  if (fs.existsSync(path.join(root, "reset-result.json")))
    throw Error("Reset already recorded: refusing repeat");
  const c = await mysql.createConnection(connectionOptions);
  let committed = false;
  try {
    const [identity] = await c.query("SELECT @@hostname server,DATABASE() db");
    if (
      identity[0].server !== manifest.server ||
      identity[0].db !== manifest.database
    )
      throw Error("Wrong server/database");
    const before = await snapshot(c);
    if (JSON.stringify(before) !== JSON.stringify(original))
      throw Error("Source changed since backup: aborting");
    const [active] = await c.query(
      "SELECT COUNT(*) n FROM print_jobs WHERE state IN ('RESERVED','DISPATCH_AUTHORIZED')",
    );
    if (Number(active[0].n) !== 0)
      throw Error("An agent may still be printing: aborting");
    await foreignKeyCheck(c);
    for (const sql of cleanupSql(original))
      if (!sql.startsWith("--")) await c.query(sql);
    await foreignKeyCheck(c);
    const after = await snapshot(c);
    for (const [table, data] of Object.entries(after)) {
      if (data.action === "KEEP" && data.sha256 !== original[table].sha256)
        throw Error("Configuration changed: " + table);
      if (data.action === "DELETE" && data.count !== 0)
        throw Error("Operational rows remain: " + table);
    }
    await c.query("COMMIT");
    committed = true;
    await c.query("SET SESSION FOREIGN_KEY_CHECKS=1");
    await foreignKeyCheck(c);
    const result = {
      completedAt: new Date().toISOString(),
      businessId: "1",
      server: manifest.server,
      backupSha256: manifest.sha256,
      deletedRows: manifest.deleteRows,
      configurationUnchanged: true,
      foreignKeysVerified: true,
      after,
    };
    fs.writeFileSync(
      path.join(root, "reset-result.json"),
      JSON.stringify(result, null, 2),
    );
    console.log(
      JSON.stringify({
        completedAt: result.completedAt,
        deletedRows: result.deletedRows,
        configurationUnchanged: true,
        foreignKeysVerified: true,
      }),
    );
  } catch (e) {
    if (!committed) await c.query("ROLLBACK").catch(() => {});
    else console.error("Commit succeeded; inspect database before retrying.");
    throw e;
  } finally {
    await c.query("SET SESSION FOREIGN_KEY_CHECKS=1").catch(() => {});
    await c.end();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
