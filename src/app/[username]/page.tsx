import React from "react";
import { ProfileWorkspace } from "@/components/ProfileWorkspace";

export default async function UserProfilePage({
  params,
}: {
  params: Promise<{ username: string }>;
}) {
  const { username } = await params;
  return <ProfileWorkspace username={decodeURIComponent(username)} />;
}
