import { Suspense } from "react";
import type { Metadata } from "next";
import { GroupDetailWorkspace } from "@/components/GroupDetailWorkspace";

export const metadata: Metadata = {
  title: "Group · loc.al",
  description: "Inspect Are.na group channels, blocks, members, and invite link.",
};

export default async function GroupDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return (
    <Suspense>
      <GroupDetailWorkspace slug={slug} />
    </Suspense>
  );
}
