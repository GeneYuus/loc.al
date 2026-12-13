import { BlockLightbox } from "@/components/BlockLightbox";
import { TopBar } from "@/components/TopBar";

export default async function BlockPage(props: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await props.params;
  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <TopBar />
      <BlockLightbox blockId={id} mode="page" />
    </div>
  );
}
