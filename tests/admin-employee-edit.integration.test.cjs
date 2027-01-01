// Fictional identities in a private disposable server. Never reads .env.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm"),
  ts = require("typescript");
const { test, before, after } = require("node:test");
const { startIsolatedMysql } = require("./helpers/isolated-mysql.cjs");
let db, pool, update, schema, password, roles;
const cache = new Map();
function load(file) {
  file = path.resolve("src", file);
  if (file.endsWith(path.join("database", "pool.ts")))
    return { databasePool: pool };
  if (cache.has(file)) return cache.get(file).exports;
  const m = { exports: {} };
  cache.set(file, m);
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
    },
  }).outputText;
  vm.runInThisContext("(function(require,module,exports){" + code + "\n})", {
    filename: file,
  })(
    (n) =>
      n.startsWith(".")
        ? load(path.resolve(path.dirname(file), n + ".ts"))
        : require(n),
    m,
    m.exports,
  );
  return m.exports;
}
before(
  async () => {
    db = await startIsolatedMysql();
    pool = db.pool;
    password = load("modules/auth/services/password.service.ts");
    const hash = await password.hashPassword("Original-fictional-password");
    await pool.query(`CREATE TABLE users(id BIGINT UNSIGNED PRIMARY KEY,full_name VARCHAR(150),email VARCHAR(254) UNIQUE,password_hash VARCHAR(255),auth_version INT DEFAULT 1,is_active BOOLEAN DEFAULT TRUE,last_login_at DATETIME(3));
CREATE TABLE business_memberships(id BIGINT UNSIGNED PRIMARY KEY,business_id BIGINT UNSIGNED,user_id BIGINT UNSIGNED,is_active BOOLEAN DEFAULT TRUE,created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3));
CREATE TABLE roles(id BIGINT UNSIGNED PRIMARY KEY,code VARCHAR(50),is_active BOOLEAN DEFAULT TRUE);
CREATE TABLE business_membership_roles(id BIGINT UNSIGNED PRIMARY KEY,business_membership_id BIGINT UNSIGNED,role_id BIGINT UNSIGNED,is_active BOOLEAN DEFAULT TRUE);
CREATE TABLE password_reset_tokens(id BIGINT UNSIGNED PRIMARY KEY,user_id BIGINT UNSIGNED,used_at DATETIME(3) NULL,invalidated_at DATETIME(3) NULL);
INSERT INTO roles VALUES(1,'ADMIN',1),(2,'WAITER',1);
INSERT INTO business_memberships(id,business_id,user_id) VALUES(1,1,1),(2,1,2),(3,1,3),(4,1,4),(5,2,5),(6,1,6),(7,2,6);
INSERT INTO business_membership_roles VALUES(1,1,1,1),(2,2,1,1),(3,3,2,1),(4,4,2,1),(5,5,1,1),(6,6,2,1),(7,7,2,1);
INSERT INTO password_reset_tokens VALUES(1,3,NULL,NULL),(2,3,'2026-01-01',NULL),(3,2,NULL,NULL);`);
    for (let i = 1; i <= 6; i++)
      await pool.execute(
        "INSERT INTO users(id,full_name,email,password_hash) VALUES(?,?,?,?)",
        [i, "Fictional user " + i, "fixture" + i + "@example.test", hash],
      );
    update = load(
      "modules/employees/services/update-employee.service.ts",
    ).updateEmployee;
    schema = load(
      "modules/employees/schemas/update-employee.schema.ts",
    ).updateEmployeeSchema;
    roles = load("modules/auth/middlewares/authorize-roles.middleware.ts");
  },
  { timeout: 120000 },
);
after(async () => {
  await db?.stop();
});
test("a business administrator identity can be edited without changing its password or session version", async () => {
  const [[before]] = await pool.query(
    "SELECT password_hash hash,auth_version version FROM users WHERE id=2",
  );
  const employee = await update(
    "1",
    "2",
    schema.parse({
      fullName: "Renamed admin",
      email: "new-admin@example.test",
    }),
  );
  assert.equal(employee.fullName, "Renamed admin");
  assert(employee.roles.includes("ADMIN"));
  const [[after]] = await pool.query(
    "SELECT password_hash hash,auth_version version FROM users WHERE id=2",
  );
  assert.deepEqual(after, before);
});
test("password reset hashes the new password and revokes only that identity sessions and reset links", async () => {
  const employee = await update(
    "1",
    "3",
    schema.parse({
      password: "New-fictional-password",
      passwordConfirmation: "New-fictional-password",
    }),
  );
  const [[row]] = await pool.query(
    "SELECT password_hash hash,auth_version version FROM users WHERE id=3",
  );
  assert.equal(row.version, 2);
  assert(await password.verifyPassword("New-fictional-password", row.hash));
  assert.equal(
    await password.verifyPassword("Original-fictional-password", row.hash),
    false,
  );
  assert(!JSON.stringify(employee).includes("password"));
  const [tokens] = await pool.query(
    "SELECT id,invalidated_at invalidated FROM password_reset_tokens WHERE user_id=3 ORDER BY id",
  );
  assert(tokens[0].invalidated);
  assert.equal(tokens[1].invalidated, null);
  const [[other]] = await pool.query(
    "SELECT auth_version version FROM users WHERE id=1",
  );
  assert.equal(other.version, 1);
});
test("name-only changes preserve the password and authentication version", async () => {
  const [[before]] = await pool.query(
    "SELECT password_hash hash,auth_version version FROM users WHERE id=4",
  );
  await update("1", "4", schema.parse({ fullName: "Updated waiter" }));
  const [[after]] = await pool.query(
    "SELECT password_hash hash,auth_version version FROM users WHERE id=4",
  );
  assert.deepEqual(after, before);
});
test("email conflicts roll back the accompanying name change", async () => {
  await assert.rejects(
    update(
      "1",
      "4",
      schema.parse({
        fullName: "Must roll back",
        email: "fixture1@example.test",
      }),
    ),
    (e) => e.code === "EMPLOYEE_EMAIL_CONFLICT",
  );
  const [[row]] = await pool.query(
    "SELECT full_name name FROM users WHERE id=4",
  );
  assert.equal(row.name, "Updated waiter");
});
test("cannot edit a membership from another business", async () => {
  await assert.rejects(
    update("1", "5", schema.parse({ fullName: "Forbidden" })),
    (e) => e.code === "EMPLOYEE_NOT_FOUND",
  );
  const [[row]] = await pool.query(
    "SELECT full_name name FROM users WHERE id=5",
  );
  assert.equal(row.name, "Fictional user 5");
});
test("shared identities retain the existing cross-business protection", async () => {
  await assert.rejects(
    update("1", "6", schema.parse({ fullName: "Forbidden" })),
    (e) => e.code === "SHARED_IDENTITY_NOT_EDITABLE",
  );
});
test("password rules enforce length, byte limit and confirmation", () => {
  for (const body of [
    { password: "short", passwordConfirmation: "short" },
    { password: "Long-enough-password", passwordConfirmation: "Mismatch" },
    { password: "é".repeat(40), passwordConfirmation: "é".repeat(40) },
    { passwordConfirmation: "Without-password" },
    {},
  ])
    assert.equal(schema.safeParse(body).success, false);
  assert.equal(
    schema.parse({ email: "  ADMIN@EXAMPLE.TEST  " }).email,
    "admin@example.test",
  );
});
test("any administrator can use the edit gate; non-admin roles are denied", () => {
  const gate = roles.authorizeRoles("ADMIN");
  for (const membershipId of ["1", "2", "99"]) {
    let called = false;
    gate({ auth: { roles: ["ADMIN"], membershipId } }, {}, () => {
      called = true;
    });
    assert(called);
  }
  assert.throws(
    () =>
      gate(
        { auth: { roles: ["WAITER"], permissions: ["employees.manage"] } },
        {},
        () => {},
      ),
    (e) => e.statusCode === 403,
  );
});
