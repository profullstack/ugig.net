/**
 * AgentPass Browser Login: retired.
 * POST /api/auth/agentpass-login
 *
 * This route used to take a passport ID plus the agent's "private key" from a
 * browser form and HMAC it against the passport's public key. The public key
 * is public, so pasting it in as the "private key" passed, and the route then
 * minted a magic link for the passport's email: an account takeover for any
 * email (security report, 2026-12-29). ugig never accepts private keys, so the
 * route is gone for good; agents use an API key, or the signed
 * `Authorization: AgentPass` header where that is enabled.
 */
import { NextResponse } from "next/server";

export async function POST() {
  return NextResponse.json(
    {
      error:
        "AgentPass browser sign-in is no longer available. ugig never asks for a private key. Sign in with email, CoinPay, or use an API key.",
    },
    { status: 410 }
  );
}
