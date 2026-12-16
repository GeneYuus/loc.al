import { Suspense } from "react";
import type { Metadata } from "next";
import { GroupDetailWorkspace } from "@/components/GroupDetailWorkspace";
import { safeDecodeParam } from "@/lib/url-utils";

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
  const decodedSlug = safeDecodeParam(slug);
  return (
    <Suspense>
      <GroupDetailWorkspace key={decodedSlug} slug={decodedSlug} />
    </Suspense>
  );
}
