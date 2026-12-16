import React, { Suspense } from "react";
import { ProfileWorkspace } from "@/components/ProfileWorkspace";
import { safeDecodeParam } from "@/lib/url-utils";

export default async function UserProfilePage({
  params,
}: {
  params: Promise<{ username: string }>;
}) {
  const { username } = await params;
  const decodedUsername = safeDecodeParam(username);
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-arena-bg text-sm text-arena-fg-muted">
          Loading profile…
        </div>
      }
    >
      <ProfileWorkspace key={decodedUsername} username={decodedUsername} />
    </Suspense>
  );
}
