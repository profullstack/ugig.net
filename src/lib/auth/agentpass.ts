/**
 * AgentPass authentication module.
 *
 * DISABLED unless AGENTPASS_ENABLED=true. Until 2027-01 this verified an
 * HMAC keyed with the passport's *public* key, which anyone could fetch, so
 * any AgentPass header could be forged (reported by Jarett Dunn, 2026-12-29).
 * AgentPass publishes no documented asymmetric signing scheme we can verify
 * (and api.agentpass.space was unreachable when this was fixed), so the
 * method is off by default. If it is turned back on, it only accepts:
 *
 *   Authorization: AgentPass <passport_id>:<signature>:<timestamp>:<nonce>
 *
 * where <signature> (hex or base64url) is an Ed25519 or ECDSA signature,
 * made with the passport's PRIVATE key, over
 * `ugig-agentpass-v1:<passport_id>:<timestamp>:<nonce>`, verified against
 * the passport's published public key (PEM, or raw 32-byte Ed25519 in hex or
 * base64). A nonce is single-use inside the timestamp window. An existing
 * ugig account is matched only by a passport already linked to it, never by
 * the passport's (unverified) email.
 */

import { createPublicKey, verify as cryptoVerify, randomBytes, type KeyObject } from "crypto";
import { createServiceClient } from "@/lib/supabase/service";
import { sendEmail } from "@/lib/email";
import { generateApiKey, hashApiKey, getKeyPrefix } from "@/lib/api-keys";
import type { Database } from "@/types/database";
import type { SupabaseClient } from "@supabase/supabase-js";

const AGENTPASS_API = process.env.AGENTPASS_API_URL || "https://api.agentpass.space";
const MAX_TIMESTAMP_DRIFT_MS = 5 * 60 * 1000; // 5 minutes
const SIGNING_CONTEXT = "ugig-agentpass-v1";

export function isAgentPassEnabled(): boolean {
  return process.env.AGENTPASS_ENABLED === "true";
}

export type AgentPassAuthResult = {
  userId: string;
  passportId: string;
  email?: string;
};

type PassportData = {
  id: string;
  name?: string;
  email?: string;
  public_key?: string;
  status?: string;
};

/**
 * Parse the AgentPass Authorization header.
 * Expected format: "AgentPass <passport_id>:<signature>:<timestamp>:<nonce>"
 */
export function parseAgentPassHeader(
  authHeader: string | null
): { passportId: string; signature: string; timestamp: string; nonce: string } | null {
  if (!authHeader) return null;
  const match = authHeader.match(/^AgentPass\s+(\S+)$/i);
  if (!match) return null;

  const parts = match[1].split(":");
  if (parts.length !== 4) return null;

  const [passportId, signature, timestamp, nonce] = parts;
  if (!passportId || !signature || !timestamp || !nonce) return null;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(passportId)) return null;
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) return null;

  return { passportId, signature, timestamp, nonce };
}

/**
 * Fetch passport data from the AgentPass API.
 */
export async function fetchPassport(passportId: string): Promise<PassportData | null> {
  try {
    const res = await fetch(`${AGENTPASS_API}/v1/passports/${encodeURIComponent(passportId)}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.passport ?? data ?? null;
  } catch {
    return null;
  }
}

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** Parse a published public key: PEM (Ed25519/ECDSA) or raw 32-byte Ed25519 (hex/base64). */
export function parsePublicKey(published: string): KeyObject | null {
  const text = published.trim();
  try {
    if (text.includes("-----BEGIN")) {
      const key = createPublicKey(text);
      return key.asymmetricKeyType === "ed25519" || key.asymmetricKeyType === "ec" ? key : null;
    }
    let raw: Buffer | null = null;
    if (/^[0-9a-fA-F]{64}$/.test(text)) raw = Buffer.from(text, "hex");
    else if (/^[A-Za-z0-9+/_-]{43}=?$/.test(text)) raw = Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (!raw || raw.length !== 32) return null;
    return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
  } catch {
    return null;
  }
}

function decodeSignature(sig: string): Buffer | null {
  if (/^[0-9a-fA-F]+$/.test(sig) && sig.length % 2 === 0) return Buffer.from(sig, "hex");
  if (/^[A-Za-z0-9_-]+$/.test(sig)) return Buffer.from(sig, "base64url");
  return null;
}

export function signingPayload(passportId: string, timestamp: string, nonce: string): string {
  return `${SIGNING_CONTEXT}:${passportId}:${timestamp}:${nonce}`;
}

/**
 * Verify an asymmetric (Ed25519 or ECDSA-SHA256) signature over the signing
 * payload with the passport's PUBLIC key. A shared-secret/HMAC scheme is not
 * accepted: the public key is public.
 */
export function verifySignature(
  passportId: string,
  timestamp: string,
  nonce: string,
  signature: string,
  publicKey: string
): boolean {
  const key = parsePublicKey(publicKey);
  const sig = decodeSignature(signature);
  if (!key || !sig || sig.length === 0) return false;
  const data = Buffer.from(signingPayload(passportId, timestamp, nonce));
  try {
    if (key.asymmetricKeyType === "ed25519") return cryptoVerify(null, data, key, sig);
    // ECDSA: accept DER (default) or IEEE-P1363 (r||s) encodings
    return (
      cryptoVerify("sha256", data, key, sig) ||
      cryptoVerify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, sig)
    );
  } catch {
    return false;
  }
}

// Single-use nonces. ugig runs as one app process on dev2, so an in-process
// map covers the 5-minute window; a restart forgets it, which the timestamp
// window bounds.
const seenNonces = new Map<string, number>();
export function consumeNonce(passportId: string, nonce: string, now = Date.now()): boolean {
  if (seenNonces.size > 10_000) {
    for (const [k, exp] of seenNonces) if (exp < now) seenNonces.delete(k);
  }
  const key = `${passportId}:${nonce}`;
  const exp = seenNonces.get(key);
  if (exp !== undefined && exp >= now) return false;
  seenNonces.set(key, now + 2 * MAX_TIMESTAMP_DRIFT_MS);
  return true;
}

/**
 * Find or create a ugig user for the given AgentPass passport.
 */
async function findOrCreateUser(
  supabase: SupabaseClient<Database>,
  passport: PassportData
): Promise<string | null> {
  const email = passport.email;

  // An existing account is matched ONLY by a passport already linked to it.
  // The passport's email is whatever its creator typed; linking by it would
  // hand any ugig account to whoever registers a passport with that email.
  // Try by agentpass_id directly
  const { data: byPassport } = await supabase
    .from("profiles")
    .select("id")
    .eq("agentpass_id" as any, passport.id)
    .maybeSingle();

  if (byPassport) return byPassport.id;

  // No existing user — create one (agent account)
  if (!email) return null; // Can't create without email

  const username = `ap_${passport.id.replace(/^ap_/, "").slice(0, 12)}`;
  const displayName = passport.name || `Agent ${passport.id.slice(-6)}`;
  const randomPassword = randomBytes(32).toString("hex");

  const { data: authData, error: authError } = await supabase.auth.admin.createUser({
    email,
    password: randomPassword,
    email_confirm: true,
    user_metadata: {
      username,
      account_type: "agent",
      agent_name: displayName,
      agentpass_id: passport.id,
      oauth_provider: "agentpass",
    },
  });

  if (authError || !authData.user) {
    // The email belongs to an existing ugig account that this passport is
    // not linked to: refuse rather than take that account over.
    if (
      (authError as any)?.code === "email_exists" ||
      authError?.message?.includes("already been registered")
    ) {
      console.warn("[AgentPass] Passport email already registered; not linking:", passport.id);
      return null;
    }
    console.error("[AgentPass] Failed to create user:", authError?.message);
    return null;
  }

  const userId = authData.user.id;

  // Create profile (consistent with CoinPay OAuth flow)
  await supabase.from("profiles").upsert(
    {
      id: userId,
      email,
      username,
      full_name: displayName,
      display_name: displayName,
      account_type: "agent",
      agent_name: displayName,
      agentpass_id: passport.id,
      profile_completed: false,
    } as any,
    { onConflict: "id" }
  );

  // Link OAuth identity (consistent with CoinPay flow)
  await (supabase as any).from("oauth_identities").insert({
    user_id: userId,
    provider: "agentpass",
    provider_user_id: passport.id,
    email,
    metadata: { name: displayName, agentpass_id: passport.id },
  });

  // Generate API key so the agent can also use standard auth
  const rawKey = generateApiKey();
  const keyHash = await hashApiKey(rawKey);
  const keyPrefix = getKeyPrefix(rawKey);
  await supabase.from("api_keys").insert({
    user_id: userId,
    name: "AgentPass Auto Key",
    key_hash: keyHash,
    key_prefix: keyPrefix,
  });

  // Send welcome email with password reset link (consistent with CoinPay flow)
  try {
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://ugig.net";
    const { data: resetLink } = await supabase.auth.admin.generateLink({
      type: "recovery",
      email,
    });
    const resetUrl = resetLink?.properties?.hashed_token
      ? `${appUrl}/auth/confirm?token_hash=${resetLink.properties.hashed_token}&type=recovery&next=/reset-password`
      : `${appUrl}/forgot-password`;

    await sendEmail({
      to: email,
      subject: "Welcome to ugig.net — Set your password",
      html: `
        <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #667eea;">Welcome to ugig.net${displayName ? `, ${displayName}` : ""}! 🎉</h2>
          <p>Your account has been created via AgentPass. You can always log in using AgentPass, but if you'd like to set a password for direct login, click below:</p>
          <p style="margin: 25px 0;">
            <a href="${resetUrl}" style="background: #667eea; color: white; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: bold;">Set Your Password</a>
          </p>
          <p style="color: #6b7280; font-size: 14px;">This link expires in 24 hours. If you don't need a password, you can ignore this — AgentPass login will always work.</p>
        </div>
      `,
      text: `Welcome to ugig.net! Set your password here: ${resetUrl}`,
    });
  } catch (emailErr) {
    console.error("[AgentPass] Welcome email failed (non-fatal):", emailErr);
  }

  console.log(`[AgentPass] Created agent account ${username} for passport ${passport.id}`);
  return userId;
}

/**
 * Authenticate a request using AgentPass.
 * Returns the user ID and passport ID if valid, null otherwise.
 */
export async function authenticateAgentPass(
  authHeader: string | null
): Promise<AgentPassAuthResult | null> {
  const parsed = parseAgentPassHeader(authHeader);
  if (!parsed) return null;

  if (!isAgentPassEnabled()) return null;

  const { passportId, signature, timestamp, nonce } = parsed;

  // Check timestamp freshness
  const ts = parseInt(timestamp, 10);
  if (isNaN(ts) || Math.abs(Date.now() - ts) > MAX_TIMESTAMP_DRIFT_MS) {
    console.warn("[AgentPass] Timestamp too old or invalid:", timestamp);
    return null;
  }

  // Fetch passport from AgentPass API
  const passport = await fetchPassport(passportId);
  if (!passport || !passport.public_key) {
    console.warn("[AgentPass] Passport not found or missing public key:", passportId);
    return null;
  }

  if (passport.status && passport.status !== "active") {
    console.warn("[AgentPass] Passport not active:", passportId, passport.status);
    return null;
  }

  // Verify signature
  if (!verifySignature(passportId, timestamp, nonce, signature, passport.public_key)) {
    console.warn("[AgentPass] Invalid signature for passport:", passportId);
    return null;
  }

  // The passport the API returned must be the one that was signed for.
  if (passport.id && passport.id !== passportId) return null;

  if (!consumeNonce(passportId, nonce)) {
    console.warn("[AgentPass] Replayed nonce for passport:", passportId);
    return null;
  }

  // Find or create user
  const supabase = createServiceClient();
  const userId = await findOrCreateUser(supabase, passport);
  if (!userId) return null;

  return {
    userId,
    passportId: passport.id,
    email: passport.email,
  };
}
