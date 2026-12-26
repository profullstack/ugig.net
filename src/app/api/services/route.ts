import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/get-user";
import { checkRateLimit, getRateLimitIdentifier, rateLimitExceeded } from "@/lib/rate-limit";
import { serviceSchema } from "@/lib/services/schema";
import { listOwnServices, listPublicServices, saveService } from "@/lib/services/store";

// GET /api/services - live services, or ?mine=true for the caller's own, drafts included
export async function GET(request: NextRequest) {
  if (request.nextUrl.searchParams.get("mine") === "true") {
    const auth = await getAuthContext(request);
    if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    return NextResponse.json({ services: await listOwnServices(auth.user.id) });
  }
  const category = request.nextUrl.searchParams.get("category") || undefined;
  return NextResponse.json({ services: await listPublicServices(category) });
}

// POST /api/services - create a service; {"publish": true} needs Pro and a payout method
export async function POST(request: NextRequest) {
  const auth = await getAuthContext(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const rl = checkRateLimit(getRateLimitIdentifier(request, auth.user.id), "write");
  if (!rl.allowed) return rateLimitExceeded(rl);

  const body = await request.json().catch(() => null);
  const parsed = serviceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0].message, field: parsed.error.issues[0].path.join(".") }, { status: 400 });
  }
  const result = await saveService(auth.user.id, parsed.data, {
    publish: body.publish === true,
    fromGig: typeof body.from_gig_id === "string" ? body.from_gig_id : undefined,
  });
  if (!result.ok) return NextResponse.json(result.body, { status: result.status });
  return NextResponse.json({ service: result.service, url: `https://ugig.net/services/${result.service.slug}` }, { status: 201 });
}
