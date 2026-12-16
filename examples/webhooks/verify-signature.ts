/**
 * Verifying SuiTrade Africa webhooks in TypeScript (Node.js 18+). No dependencies.
 *
 *   import { verifySuiTradeWebhook } from "./verify-signature";
 *
 *   // Express: read the RAW body. A parsed-and-re-serialised body will not match the signature.
 *   app.post("/webhooks/suitrade", express.raw({ type: "application/json" }), async (req, res) => {
 *     const result = verifySuiTradeWebhook({
 *       rawBody: req.body,                                  // Buffer
 *       signatureHeader: req.get("SuiTrade-Signature"),
 *       secret: process.env.SUITRADE_WEBHOOK_SECRET!,       // whsec_…
 *     });
 *     if (!result.ok) return res.status(400).send(result.reason);
 *     if (await alreadyProcessed(result.event.id)) return res.sendStatus(200); // replay or retry
 *     await handle(result.event);                           // then record result.event.id
 *     res.sendStatus(200);
 *   });
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type SuiTradeEvent = {
  id: string;
  object: "event";
  type: string;
  apiVersion: string;
  createdAt: string;
  livemode: boolean;
  simulated: boolean;
  data: { object: Record<string, unknown> };
};

export type VerifyResult =
  | { ok: true; event: SuiTradeEvent; timestamp: number }
  | { ok: false; reason: "missing_signature" | "malformed_signature" | "timestamp_out_of_tolerance" | "signature_mismatch" | "invalid_json" };

const DEFAULT_TOLERANCE_SECONDS = 300;

export function verifySuiTradeWebhook(input: {
  rawBody: Buffer | string;
  signatureHeader: string | undefined;
  secret: string;
  toleranceSeconds?: number;
  nowSeconds?: number;
}): VerifyResult {
  if (!input.signatureHeader) return { ok: false, reason: "missing_signature" };

  let timestamp: number | null = null;
  const candidates: string[] = [];
  for (const part of input.signatureHeader.split(",")) {
    const [key, value] = part.split("=", 2).map((item) => item?.trim());
    if (key === "t" && value && /^\d+$/.test(value)) timestamp = Number(value);
    if (key === "v1" && value && /^[0-9a-f]{64}$/.test(value)) candidates.push(value);
  }
  if (timestamp === null || candidates.length === 0) return { ok: false, reason: "malformed_signature" };

  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > (input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS)) {
    return { ok: false, reason: "timestamp_out_of_tolerance" };
  }

  // Sign `${timestamp}.${rawBody}` with HMAC-SHA256 and compare in constant time. During a secret
  // rotation the header carries one v1 per active secret: any match is enough.
  const expected = createHmac("sha256", input.secret).update(`${timestamp}.`).update(input.rawBody).digest();
  const matches = candidates.some((candidate) => {
    const actual = Buffer.from(candidate, "hex");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
  if (!matches) return { ok: false, reason: "signature_mismatch" };

  try {
    const event = JSON.parse(typeof input.rawBody === "string" ? input.rawBody : input.rawBody.toString("utf8")) as SuiTradeEvent;
    return { ok: true, event, timestamp };
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
}
