import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { verifyAdminSession } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

const ASSET_ROOT = path.resolve(process.cwd(), "research-data", "assets");
const FILENAME_RE = /^[a-z0-9][a-z0-9-]{0,80}\.(webp|jpg|jpeg|png)$/;

const CONTENT_TYPES: Record<string, string> = {
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
};

/**
 * Authenticated private asset handler for `/admin/research`.
 * Research product imagery lives outside `web/public/` so unauthenticated
 * visitors cannot enumerate or download it.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ filename: string }> },
) {
  const session = await verifyAdminSession();
  if (!session) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const { filename } = await context.params;
  if (!FILENAME_RE.test(filename)) {
    return NextResponse.json({ error: "invalid asset filename" }, { status: 400 });
  }

  const resolved = path.resolve(ASSET_ROOT, filename);
  if (!resolved.startsWith(ASSET_ROOT + path.sep)) {
    return NextResponse.json({ error: "invalid asset path" }, { status: 400 });
  }

  const ext = path.extname(filename).toLowerCase();
  const contentType = CONTENT_TYPES[ext];
  if (!contentType) {
    return NextResponse.json({ error: "unsupported asset type" }, { status: 400 });
  }

  try {
    const stat = await lstat(resolved);
    if (!stat.isFile()) {
      return NextResponse.json({ error: "invalid asset" }, { status: 400 });
    }
    const [realRoot, realTarget] = await Promise.all([realpath(ASSET_ROOT), realpath(resolved)]);
    if (!realTarget.startsWith(realRoot + path.sep)) {
      return NextResponse.json({ error: "invalid asset path" }, { status: 400 });
    }
    const bytes = await readFile(realTarget);
    return new NextResponse(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "asset not found" }, { status: 404 });
  }
}
