import { Suspense } from "react";
import type { Metadata } from "next";
import { ProfileWorkspace } from "@/components/ProfileWorkspace";
import { safeDecodeParam } from "@/lib/url-utils";

export const metadata: Metadata = {
  title: "Following · loc.al",
  description:
    "Browse followed Are.na users, channels, and groups in loc.al.",
};

export default async function FollowingPage({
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
      <ProfileWorkspace
        key={decodedUsername}
        username={decodedUsername}
        initialTab="following"
      />
    </Suspense>
  );
}
