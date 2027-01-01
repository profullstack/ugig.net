import { describe, it, expect, vi, afterEach } from "vitest";
import { createHmac, generateKeyPairSync, sign } from "crypto";

vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn(() => ({})) }));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn() }));

import {
  parseAgentPassHeader,
  verifySignature,
  signingPayload,
  consumeNonce,
  authenticateAgentPass,
  parsePublicKey,
} from "./agentpass";

const NONCE = "n0nce-abcdef0123456789";

describe("parseAgentPassHeader", () => {
  it("parses a valid 4-part header", () => {
    expect(parseAgentPassHeader(`AgentPass ap_abc123:sig456:1710000000000:${NONCE}`)).toEqual({
      passportId: "ap_abc123",
      signature: "sig456",
      timestamp: "1710000000000",
      nonce: NONCE,
    });
  });

  it("is case-insensitive for scheme", () => {
    expect(parseAgentPassHeader(`agentpass ap_abc123:sig456:1710000000000:${NONCE}`)).not.toBeNull();
  });

  it("rejects the old nonce-less 3-part header", () => {
    expect(parseAgentPassHeader("AgentPass ap_abc123:sig456:1710000000000")).toBeNull();
  });

  it("rejects a short nonce", () => {
    expect(parseAgentPassHeader("AgentPass ap_abc123:sig456:1710000000000:abc")).toBeNull();
  });

  it("rejects a passport id with path characters", () => {
    expect(parseAgentPassHeader(`AgentPass ../x:sig:1:${NONCE}`)).toBeNull();
  });

  it("returns null for Bearer / null / empty", () => {
    expect(parseAgentPassHeader("Bearer token123")).toBeNull();
    expect(parseAgentPassHeader(null)).toBeNull();
    expect(parseAgentPassHeader("AgentPass ")).toBeNull();
  });
});

describe("verifySignature (asymmetric only)", () => {
  const passportId = "ap_test123";
  const timestamp = "1710000000000";
  const ed = generateKeyPairSync("ed25519");
  const edPem = ed.publicKey.export({ type: "spki", format: "pem" }).toString();
  const edRawHex = (ed.publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(12).toString("hex");
  const payload = Buffer.from(signingPayload(passportId, timestamp, NONCE));
  const edSig = sign(null, payload, ed.privateKey).toString("hex");

  it("accepts an Ed25519 signature made with the private key (PEM key)", () => {
    expect(verifySignature(passportId, timestamp, NONCE, edSig, edPem)).toBe(true);
  });

  it("accepts a raw hex Ed25519 public key and base64url signature", () => {
    const b64 = Buffer.from(edSig, "hex").toString("base64url");
    expect(verifySignature(passportId, timestamp, NONCE, b64, edRawHex)).toBe(true);
  });

  it("accepts ECDSA P-256", () => {
    const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = ec.publicKey.export({ type: "spki", format: "pem" }).toString();
    const sig = sign("sha256", payload, ec.privateKey).toString("hex");
    expect(verifySignature(passportId, timestamp, NONCE, sig, pem)).toBe(true);
  });

  it("REJECTS the reported forgery: HMAC keyed with the public key", () => {
    const forged = createHmac("sha256", edPem).update(`${passportId}:${timestamp}`).digest("hex");
    expect(verifySignature(passportId, timestamp, NONCE, forged, edPem)).toBe(false);
    const forged2 = createHmac("sha256", edPem).update(payload).digest("hex");
    expect(verifySignature(passportId, timestamp, NONCE, forged2, edPem)).toBe(false);
  });

  it("rejects a non-asymmetric 'public key' string", () => {
    expect(parsePublicKey("test-secret-key-123")).toBeNull();
    const hmac = createHmac("sha256", "test-secret-key-123").update(payload).digest("hex");
    expect(verifySignature(passportId, timestamp, NONCE, hmac, "test-secret-key-123")).toBe(false);
  });

  it("rejects a tampered timestamp, nonce or passport", () => {
    expect(verifySignature(passportId, "9999999999999", NONCE, edSig, edPem)).toBe(false);
    expect(verifySignature(passportId, timestamp, "other-nonce-0123456789", edSig, edPem)).toBe(false);
    expect(verifySignature("ap_other", timestamp, NONCE, edSig, edPem)).toBe(false);
  });

  it("rejects a signature from a different key", () => {
    const other = generateKeyPairSync("ed25519");
    const sig = sign(null, payload, other.privateKey).toString("hex");
    expect(verifySignature(passportId, timestamp, NONCE, sig, edPem)).toBe(false);
  });
});

describe("consumeNonce", () => {
  it("accepts a nonce once and refuses the replay", () => {
    expect(consumeNonce("ap_x", "replay-nonce-0123456789")).toBe(true);
    expect(consumeNonce("ap_x", "replay-nonce-0123456789")).toBe(false);
    expect(consumeNonce("ap_y", "replay-nonce-0123456789")).toBe(true);
  });
});

describe("authenticateAgentPass", () => {
  afterEach(() => {
    delete process.env.AGENTPASS_ENABLED;
    vi.restoreAllMocks();
  });

  it("is disabled by default: a forged header never reaches the network", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    const header = `AgentPass ap_victim:${"a".repeat(64)}:${Date.now()}:${NONCE}`;
    expect(await authenticateAgentPass(header)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it("when enabled, refuses an HMAC forged with the fetched public key", async () => {
    process.env.AGENTPASS_ENABLED = "true";
    const ed = generateKeyPairSync("ed25519");
    const pem = ed.publicKey.export({ type: "spki", format: "pem" }).toString();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ passport: { id: "ap_victim", public_key: pem, email: "v@example.com", status: "active" } }), { status: 200 })
    );
    const ts = String(Date.now());
    const forged = createHmac("sha256", pem).update(`ap_victim:${ts}`).digest("hex");
    expect(await authenticateAgentPass(`AgentPass ap_victim:${forged}:${ts}:${NONCE}`)).toBeNull();
  });
});
