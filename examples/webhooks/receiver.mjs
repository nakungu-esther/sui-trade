// Minimal SuiTrade Africa webhook receiver for Node.js 18+, no dependencies.
//
//   SUITRADE_WEBHOOK_SECRET=whsec_… node examples/webhooks/receiver.mjs
//
// Then register http://<your public host>:8787/webhooks/suitrade as a sandbox endpoint (https is
// required outside local development) and use "Send test event" in the developer portal.

import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const SECRET = process.env.SUITRADE_WEBHOOK_SECRET;
const PORT = Number(process.env.PORT ?? 8787);
const TOLERANCE_SECONDS = 300;

if (!SECRET) {
  console.error("Set SUITRADE_WEBHOOK_SECRET to the endpoint's signing secret (whsec_…).");
  process.exit(1);
}

// Replay protection: remember event ids already handled. Use a database table in production.
const processed = new Set();

function verify(rawBody, header) {
  if (!header) return "missing signature";
  let timestamp = null;
  const candidates = [];
  for (const part of header.split(",")) {
    const [key, value] = part.split("=", 2).map((item) => item?.trim());
    if (key === "t" && /^\d+$/.test(value ?? "")) timestamp = Number(value);
    if (key === "v1" && /^[0-9a-f]{64}$/.test(value ?? "")) candidates.push(value);
  }
  if (timestamp === null || candidates.length === 0) return "malformed signature";
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > TOLERANCE_SECONDS) return "timestamp outside tolerance";
  const expected = createHmac("sha256", SECRET).update(`${timestamp}.`).update(rawBody).digest();
  const ok = candidates.some((candidate) => {
    const actual = Buffer.from(candidate, "hex");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
  return ok ? null : "signature mismatch";
}

createServer((req, res) => {
  if (req.method !== "POST" || req.url !== "/webhooks/suitrade") {
    res.writeHead(404).end();
    return;
  }
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const rawBody = Buffer.concat(chunks); // verify the exact bytes, before JSON.parse
    const problem = verify(rawBody, req.headers["suitrade-signature"]);
    if (problem) {
      res.writeHead(400).end(problem);
      return;
    }
    const event = JSON.parse(rawBody.toString("utf8"));
    if (processed.has(event.id)) {
      res.writeHead(200).end("already processed"); // a retry or a replay: acknowledge, do nothing
      return;
    }
    processed.add(event.id);
    console.log(`${event.type} ${event.id}${event.simulated ? " (simulated)" : ""}`);
    // Acknowledge quickly (within 10 s); do slow work after responding.
    res.writeHead(200).end("ok");
  });
}).listen(PORT, () => console.log(`Listening on http://localhost:${PORT}/webhooks/suitrade`));
