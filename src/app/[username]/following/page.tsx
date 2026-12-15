import { Suspense } from "react";
import type { Metadata } from "next";
import { FollowingWorkspace } from "@/components/FollowingWorkspace";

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
  return (
    <Suspense>
      <FollowingWorkspace username={username} />
    </Suspense>
  );
}
