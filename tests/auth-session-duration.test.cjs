// Functional authentication tests with a disposable key; no .env or database.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const jwt = require("jsonwebtoken");
const { randomBytes } = require("node:crypto");

const secret = randomBytes(64).toString("hex");
const payload = {
  tokenType: "access",
  userId: "123",
  businessId: "456",
  membershipId: "789",
  authVersion: 1,
  roles: ["CAJA"],
};
const filename = path.resolve(
  __dirname,
  "../src/modules/auth/services/token.service.ts",
);
const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    esModuleInterop: true,
  },
}).outputText;

function load(duration) {
  const module = { exports: {} };
  vm.runInThisContext(
    "(function(require,module,exports){" + compiled + "\n})",
    { filename },
  )(
    (name) =>
      name === "../../../config/env"
        ? { environment: { JWT_SECRET: secret, JWT_EXPIRES_IN: duration } }
        : require(name),
    module,
    module.exports,
  );
  return module.exports;
}

for (const duration of ["15m", "1h", "8h", "1d", "7d"]) {
  test(`access tokens last at least 24h with configuration ${duration}`, () => {
    const service = load(duration);
    const token = service.signAccessToken(payload);
    const expected = duration === "7d" ? 604800 : 86400;
    const claims = jwt.verify(token, secret, {
      algorithms: ["HS256"],
      audience: "sazora-web",
      issuer: "sazora-api",
    });
    assert.equal(claims.exp - claims.iat, expected);
    assert.equal(service.ACCESS_TOKEN_EXPIRES_IN_SECONDS, expected);
    assert.deepEqual(service.verifyAccessToken(token), payload);
    assert.doesNotThrow(() =>
      jwt.verify(token, secret, { clockTimestamp: claims.iat + expected - 1 }),
    );
    assert.throws(
      () =>
        jwt.verify(token, secret, { clockTimestamp: claims.iat + expected }),
      { name: "TokenExpiredError" },
    );
  });
}

test("role selection keeps its 10-minute lifetime and cannot authorize access", () => {
  const service = load("8h");
  const selection = {
    tokenType: "role_selection",
    userId: "123",
    businessId: "456",
    membershipId: "789",
    authVersion: 1,
    assignedRoles: ["CAJA", "MESERO"],
  };
  const token = service.signRoleSelectionToken(selection);
  const claims = jwt.verify(token, secret);
  assert.equal(claims.exp - claims.iat, 600);
  assert.equal(service.ROLE_SELECTION_TOKEN_EXPIRES_IN_SECONDS, 600);
  assert.deepEqual(service.verifyRoleSelectionToken(token), selection);
  assert.throws(() => service.verifyAccessToken(token));
  assert.throws(() =>
    service.verifyRoleSelectionToken(service.signAccessToken(payload)),
  );
});

test("expired tokens and incorrect credentials are still rejected", () => {
  const service = load("8h");
  const options = {
    algorithm: "HS256",
    audience: "sazora-web",
    issuer: "sazora-api",
    expiresIn: 86400,
  };
  const expired = jwt.sign(
    { ...payload, iat: Math.floor(Date.now() / 1000) - 86401 },
    secret,
    options,
  );
  assert.throws(() => service.verifyAccessToken(expired), {
    name: "TokenExpiredError",
  });
  const cases = [
    jwt.sign(payload, randomBytes(64).toString("hex"), options),
    jwt.sign(payload, secret, { ...options, audience: "other-app" }),
    jwt.sign(payload, secret, { ...options, issuer: "other-api" }),
  ];
  for (const token of cases)
    assert.throws(() => service.verifyAccessToken(token));
});
