import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/get-user";
import { checkRateLimit, getRateLimitIdentifier, rateLimitExceeded } from "@/lib/rate-limit";
import { serviceSchema } from "@/lib/services/schema";
import { deleteService, getService, saveService, unpublishService } from "@/lib/services/store";

type Params = { params: Promise<{ slug: string }> };

export async function GET(request: NextRequest, { params }: Params) {
  const auth = await getAuthContext(request);
  const found = await getService((await params).slug, auth?.user.id ?? null);
  if (!found) return NextResponse.json({ error: "Service not found" }, { status: 404 });
  return NextResponse.json({ service: found.service, live: found.live });
}

// PUT replaces the page. "publish": true puts it live; "publish": false takes it down.
export async function PUT(request: NextRequest, { params }: Params) {
  const auth = await getAuthContext(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const rl = checkRateLimit(getRateLimitIdentifier(request, auth.user.id), "write");
  if (!rl.allowed) return rateLimitExceeded(rl);

  const { slug } = await params;
  const body = await request.json().catch(() => null);
  if (body && body.publish === false && Object.keys(body).length === 1) {
    const result = await unpublishService(auth.user.id, slug);
    return result.ok
      ? NextResponse.json({ service: result.service })
      : NextResponse.json(result.body, { status: result.status });
  }
  const parsed = serviceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0].message, field: parsed.error.issues[0].path.join(".") }, { status: 400 });
  }
  if (body.publish === false) {
    const down = await unpublishService(auth.user.id, slug);
    if (!down.ok) return NextResponse.json(down.body, { status: down.status });
  }
  const result = await saveService(auth.user.id, parsed.data, { slug, publish: body.publish === true });
  if (!result.ok) return NextResponse.json(result.body, { status: result.status });
  return NextResponse.json({ service: result.service, url: `https://ugig.net/services/${slug}` });
}

export async function DELETE(request: NextRequest, { params }: Params) {
  const auth = await getAuthContext(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const deleted = await deleteService(auth.user.id, (await params).slug);
  if (deleted === null) return NextResponse.json({ error: "Service not found" }, { status: 404 });
  if (!deleted) return NextResponse.json({ error: "Failed to delete" }, { status: 500 });
  return NextResponse.json({ deleted: true });
}
