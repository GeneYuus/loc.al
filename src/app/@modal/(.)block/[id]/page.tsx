import React from "react";
import { InterceptingBlockModal } from "@/components/InterceptingBlockModal";

export default async function InterceptedBlockPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <InterceptingBlockModal blockId={id} />;
}
