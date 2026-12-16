const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const command = process.argv.slice(2).join(" ");
if (!command) throw Error("Explicit remote command required");
const commands = [command];
fs.mkdirSync("backups/maintenance", { recursive: true });
const file = path.resolve("backups/maintenance/ssm-parameters.json");
fs.writeFileSync(file, JSON.stringify({ commands }));
const args = ["--region", "us-west-2", "--output", "json", "--no-cli-pager"];
const sent = JSON.parse(
  execFileSync(
    "aws",
    [
      "ssm",
      "send-command",
      "--instance-ids",
      "i-084831b50c0cb2f1a",
      "--document-name",
      "AWS-RunShellScript",
      "--parameters",
      "file://" + file,
      ...args,
    ],
    { encoding: "utf8", windowsHide: true },
  ),
);
console.log("CommandId:", sent.Command.CommandId);
(async () => {
  for (let n = 0; n < 90; n++) {
    await new Promise((r) => setTimeout(r, 1500));
    let result;
    try {
      result = JSON.parse(
        execFileSync(
          "aws",
          [
            "ssm",
            "get-command-invocation",
            "--command-id",
            sent.Command.CommandId,
            "--instance-id",
            "i-084831b50c0cb2f1a",
            ...args,
          ],
          {
            encoding: "utf8",
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
          },
        ),
      );
    } catch {
      continue;
    }
    if (["Pending", "InProgress", "Delayed"].includes(result.Status)) continue;
    console.log(result.Status);
    console.log(result.StandardOutputContent);
    console.error(result.StandardErrorContent);
    if (result.Status !== "Success") process.exitCode = 1;
    return;
  }
  throw Error("Remote command polling timed out");
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
