// Bundles the API, worker and operational scripts for production.
// Workspace packages (@suitrade/*) and the generated Prisma client are TypeScript source, so they
// are bundled in. Everything in "dependencies" stays external and is installed in the image.
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { build } from "esbuild";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const external = Object.keys(pkg.dependencies ?? {}).filter((name) => !name.startsWith("@suitrade/"));

await rm(new URL("../dist", import.meta.url), { recursive: true, force: true });
await build({
  entryPoints: {
    server: "src/server.ts",
    worker: "src/worker.ts",
    readiness: "src/scripts/readiness.ts",
    "create-admin": "src/scripts/create-admin.ts",
  },
  outdir: "dist",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  external,
  // Some bundled CommonJS code calls require(); give ESM output a require.
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  logLevel: "warning",
});
console.log(`Built dist/ (${external.length} external packages)`);
