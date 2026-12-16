import { Suspense } from "react";
import { ChannelWorkspace } from "@/components/ChannelWorkspace";
import { safeDecodeParam } from "@/lib/url-utils";

export default async function ChannelPage(props: {
  params: Promise<{ username: string; slug: string }>;
}) {
  const { username, slug } = await props.params;
  const decodedUsername = safeDecodeParam(username);
  const decodedSlug = safeDecodeParam(slug);
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-arena-bg px-6 py-16 text-center text-sm text-arena-fg-muted">
          Loading channel...
        </div>
      }
    >
      <ChannelWorkspace
        key={decodedSlug}
        username={decodedUsername}
        slug={decodedSlug}
      />
    </Suspense>
  );
}

