import { getDb } from "@/server/db";
import { handleSync, SyncValidationError } from "@/server/sync-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 1_000_000;

export async function POST(request: Request): Promise<Response> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) {
    return Response.json({ error: "request too large" }, { status: 413 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "body must be valid JSON" }, { status: 400 });
  }

  try {
    const db = await getDb();
    const result = await handleSync(db, body);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof SyncValidationError) {
      return Response.json({ error: err.message }, { status: 400 });
    }
    console.error("[sync] failed", err);
    return Response.json({ error: "sync failed, please retry" }, { status: 500 });
  }
}
