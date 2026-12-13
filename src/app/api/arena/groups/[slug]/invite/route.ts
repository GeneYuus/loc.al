import { NextRequest, NextResponse } from "next/server";
import { formatArenaBridgeError } from "@/lib/arena-bridge";
import { normalizeArenaGroupInvite } from "@/lib/arena-mirror";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-zA-Z0-9._-]{1,160}$/;

async function authorizeInviteMutation(
  request: NextRequest,
  slug: string
) {
  const trimmedSlug = slug.trim();
  if (!SLUG_RE.test(trimmedSlug)) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { error: "Invalid Are.na group slug." },
        { status: 400 }
      ),
    };
  }

  const session = await getOptionalSession(request);
  if (!session) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { error: "Sign in to manage group invite links." },
        { status: 401 }
      ),
    };
  }

  if (!isAllowedCookieOrigin(request)) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { error: "Cross-origin cookie mutation blocked." },
        { status: 403 }
      ),
    };
  }

  const client = await createArenaV3ClientForUser(session.user.id);
  if (!client.isAuthenticated) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { error: "Connect your Are.na account first." },
        { status: 400 }
      ),
    };
  }

  if (!client.writeEnabled) {
    return {
      ok: false as const,
      response: NextResponse.json(
        {
          error:
            "Your connected Are.na token is read-only. Reconnect with Write scope to generate or revoke invite codes.",
        },
        { status: 403 }
      ),
    };
  }

  return { ok: true as const, client, slug: trimmedSlug };
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await context.params;
    const auth = await authorizeInviteMutation(request, slug);
    if (!auth.ok) return auth.response;

    const inviteRaw = await auth.client.groups.createInvite(auth.slug);
    return NextResponse.json({
      ok: true,
      invite: normalizeArenaGroupInvite(inviteRaw),
    });
  } catch (error) {
    const formatted = formatArenaBridgeError(error);
    return NextResponse.json(
      { error: formatted.message },
      { status: formatted.status }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await context.params;
    const auth = await authorizeInviteMutation(request, slug);
    if (!auth.ok) return auth.response;

    await auth.client.groups.deleteInvite(auth.slug);
    return NextResponse.json({ ok: true, invite: null });
  } catch (error) {
    const formatted = formatArenaBridgeError(error);
    return NextResponse.json(
      { error: formatted.message },
      { status: formatted.status }
    );
  }
}
