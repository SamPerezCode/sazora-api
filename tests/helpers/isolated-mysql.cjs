// Never reads .env and never accepts a remote URL. Starts its OWN disposable mysqld on loopback.
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const mysql = require("mysql2/promise");

const startIsolatedMysql = async () => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "sazora-printing-mysql-"),
  );
  const executable =
    process.env.PRINTING_TEST_MYSQLD ||
    (process.platform === "win32"
      ? "C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysqld.exe"
      : "mysqld");
  const initialized = spawnSync(
    executable,
    [
      "--no-defaults",
      "--initialize-insecure",
      `--datadir=${directory}`,
      "--console",
    ],
    { encoding: "utf8", windowsHide: true, timeout: 60000 },
  );
  if (initialized.status !== 0)
    throw new Error(
      `Could not initialize isolated MySQL: ${initialized.error?.message || initialized.stderr}`,
    );
  const port = await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
  const child = spawn(
    executable,
    [
      "--no-defaults",
      `--datadir=${directory}`,
      `--port=${port}`,
      "--bind-address=127.0.0.1",
      "--mysqlx=OFF",
      "--skip-log-bin",
      "--console",
    ],
    { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  let logs = "";
  child.stdout.on("data", (c) => {
    logs = (logs + c).slice(-12000);
  });
  child.stderr.on("data", (c) => {
    logs = (logs + c).slice(-12000);
  });
  let connection;
  for (let tries = 0; tries < 100; tries++) {
    if (child.exitCode !== null)
      throw new Error(`Isolated mysqld exited: ${logs}`);
    try {
      connection = await mysql.createConnection({
        host: "127.0.0.1",
        port,
        user: "root",
        password: "",
        connectTimeout: 300,
        multipleStatements: true,
        timezone: "Z",
      });
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  if (!connection) {
    child.kill();
    throw new Error(`Isolated MySQL did not start: ${logs}`);
  }
  await connection.query(
    "CREATE DATABASE sazora_db CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci",
  );
  await connection.end();
  const pool = mysql.createPool({
    host: "127.0.0.1",
    port,
    user: "root",
    password: "",
    database: "sazora_db",
    connectionLimit: 12,
    multipleStatements: true,
    timezone: "Z",
  });
  const stop = async () => {
    await pool.end();
    // Ask this exact private server to shut down; never uses the user's mysql configuration.
    try {
      const admin = await mysql.createConnection({
        host: "127.0.0.1",
        port,
        user: "root",
        password: "",
        connectTimeout: 1000,
      });
      await admin.query("SHUTDOWN").catch(() => {});
      await admin.end().catch(() => {});
    } catch {
      child.kill();
    }
    if (child.exitCode === null)
      await new Promise((resolve) => {
        child.once("exit", resolve);
        setTimeout(resolve, 5000).unref();
      });
    // Deliberately leave the uniquely named temp data dir for diagnostics; no recursive deletion.
  };
  return { pool, stop, directory };
};

module.exports = { startIsolatedMysql };
