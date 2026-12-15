import { BlockLightbox } from "@/components/BlockLightbox";

export default async function BlockPage(props: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await props.params;
  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <BlockLightbox blockId={id} mode="page" />
    </div>
  );
}
