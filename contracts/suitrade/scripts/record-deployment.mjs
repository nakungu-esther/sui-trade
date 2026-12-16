// Reads `sui client publish --json` output on stdin and prints the public ids worth keeping.
// It drops everything else, including the raw transaction, so nothing sensitive is written.
import { readFileSync } from "node:fs";

const network = process.argv[2];
if (!network) throw new Error("usage: record-deployment.mjs <network>");
const raw = readFileSync(0, "utf8");
const start = raw.indexOf("{");
if (start < 0) throw new Error("No JSON in publish output");
const result = JSON.parse(raw.slice(start));

const status = result.effects?.status?.status ?? result.effects?.V2?.status ?? null;
if (status && status !== "success") throw new Error(`Publish failed: ${JSON.stringify(status)}`);

const changes = result.objectChanges ?? result.changed_objects ?? [];
const published = changes.find((change) => change.type === "published");
const created = changes.filter((change) => change.type === "created");
const find = (suffix) => created.find((change) => String(change.objectType ?? "").endsWith(suffix))?.objectId ?? null;

const record = {
  network,
  packageId: published?.packageId ?? null,
  registryId: find("::registry::Registry"),
  adminCapId: find("::registry::AdminCap"),
  upgradeCapId: find("0x2::package::UpgradeCap") ?? find("::package::UpgradeCap"),
  digest: result.digest ?? null,
  publishedAt: new Date().toISOString(),
};
if (!record.packageId || !record.registryId || !record.adminCapId) {
  throw new Error("Publish output did not contain the package, Registry and AdminCap ids");
}
process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
