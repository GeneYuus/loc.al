import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Pass 58 — Airy Detail Views, Guaranteed Media Fit & Eliminating Nested Scroll Windows", () => {
  it("prevents desktop flex top-clipping, locks mode='page' split height, and restores mobile matte padding for Link & Channel blocks in BlockLightbox", () => {
    const lightbox = readSrc("src/components/BlockLightbox.tsx");

    // Stage container must NOT pair justify-center with min-[521px]:overflow-y-auto
    const stageMarker = "Left / Top Stage: Borderless Are.na Gallery Canvas";
    const stageStart = lightbox.indexOf(stageMarker);
    assert.notEqual(stageStart, -1, "Expected stage comment in BlockLightbox");
    const stageSnippet = lightbox.slice(stageStart, stageStart + 2400);

    const stageClassMatch = stageSnippet.match(
      /className=\{cn\(\s*"([^"]+)"/
    );
    assert.ok(stageClassMatch, "Expected stage container className string");
    const stageBaseClasses = stageClassMatch[1];
    assert.match(stageBaseClasses, /min-\[521px\]:overflow-y-auto/);
    assert.doesNotMatch(
      stageBaseClasses,
      /\bjustify-center\b/,
      "Scrollable desktop stage must not pair justify-center with overflow-y-auto"
    );
    assert.match(stageBaseClasses, /min-\[521px\]:px-12/);
    assert.match(stageBaseClasses, /min-\[521px\]:py-10/);

    // Inner stage wrapper uses min-[521px]:my-auto for safe optical centering
    assert.match(
      stageSnippet,
      /min-\[521px\]:my-auto/,
      "Inner stage wrapper should use min-[521px]:my-auto"
    );

    // Mobile stage padding keeps clean 12px matte margins (no px-0 clipping)
    assert.match(stageSnippet, /max-\[520px\]:px-3 max-\[520px\]:py-3/);
    assert.doesNotMatch(stageSnippet, /max-\[520px\]:px-0/);

    // mode="page" locks desktop height to viewport split while remaining fluid on mobile
    assert.match(
      lightbox,
      /max-\[520px\]:min-h-\[calc\(100dvh-58px\)\]\s+min-\[521px\]:h-\[calc\(100dvh-58px\)\]\s+min-\[521px\]:overflow-hidden/
    );

    // isAutoHeightStageType includes Link and Channel so only Image uses fixed 50dvh pinch stage
    const autoHeightMatch = lightbox.match(
      /const isAutoHeightStageType\s*=([\s\S]*?);/
    );
    assert.ok(autoHeightMatch, "Expected isAutoHeightStageType declaration");
    const autoHeightExpr = autoHeightMatch[1];
    assert.match(autoHeightExpr, /displayType === "Text"/);
    assert.match(autoHeightExpr, /displayType === "Media"/);
    assert.match(autoHeightExpr, /displayType === "Attachment"/);
    assert.match(autoHeightExpr, /displayType === "Link"/);
    assert.match(autoHeightExpr, /displayType === "Channel"/);
  });

  it("guarantees viewport fit in ZoomPanImageStage and deduplicates the quiet spec readout line", () => {
    const zoomStage = readSrc("src/components/viewers/ZoomPanImageStage.tsx");
    const lightbox = readSrc("src/components/BlockLightbox.tsx");

    // Exact desktop & mobile reserved viewport heights (no legacy 8.5rem / 3.5rem)
    assert.match(zoomStage, /min-\[521px\]:h-\[calc\(100dvh-13rem\)\]/);
    assert.match(zoomStage, /min-\[521px\]:max-h-\[calc\(100dvh-13rem\)\]/);
    assert.match(zoomStage, /h-\[calc\(50dvh-4\.5rem\)\]/);
    assert.match(zoomStage, /max-\[520px\]:max-h-\[calc\(50dvh-4\.5rem\)\]/);
    assert.doesNotMatch(zoomStage, /100dvh-8\.5rem/);
    assert.doesNotMatch(zoomStage, /50dvh-3\.5rem/);

    // ZoomPanImageStage accepts fileSizeBytes & mimeType for unified single-line readout
    assert.match(zoomStage, /mimeType\?:\s*string \| null/);
    assert.match(zoomStage, /fileSizeBytes\?:\s*number \| null/);
    assert.match(zoomStage, /formatFileSize\(fileSizeBytes\)/);

    // BlockLightbox forwards fileSizeBytes and suppresses duplicate spec line when ZoomPanImageStage is active
    assert.match(lightbox, /fileSizeBytes=\{block\?\.fileSizeBytes \?\? null\}/);
    assert.match(
      lightbox,
      /const hasZoomPanImageStage\s*=\s*displayType === "Image" && Boolean\(lightboxImageUrl \|\| previewImageUrl\)/
    );
    assert.match(
      lightbox,
      /\{!hasZoomPanImageStage && block && \(block\.mimeType \|\| block\.fileSizeBytes\) && \(/
    );
  });

  it("eliminates competing nested scrollboxes across PDF, Archive, Data viewers and short inline channel pickers", () => {
    const pdf = readSrc("src/components/viewers/InlinePdfViewer.tsx");
    const archive = readSrc("src/components/viewers/ArchiveTreeViewer.tsx");
    const dataDoc = readSrc("src/components/viewers/DataDocumentViewer.tsx");
    const connectPopover = readSrc("src/components/ConnectPopover.tsx");
    const lightbox = readSrc("src/components/BlockLightbox.tsx");
    const addBlock = readSrc("src/components/AddBlockModal.tsx");

    // InlinePdfViewer: desktop calc(100dvh-14rem), mobile 52dvh cap, cover-first mobile default
    assert.match(pdf, /min-\[521px\]:h-\[calc\(100dvh-14rem\)\]/);
    assert.match(pdf, /min-\[521px\]:min-h-\[380px\]/);
    assert.match(pdf, /min-\[521px\]:max-h-\[820px\]/);
    assert.match(pdf, /h-\[52dvh\] min-h-\[300px\]/);
    assert.match(pdf, /isCompactViewport && activeCover \? "cover" : "inline"/);

    // ArchiveTreeViewer: lift mobile vertical scroll cap & tie desktop to calc(100dvh-15rem)
    assert.match(archive, /max-\[520px\]:max-h-none/);
    assert.match(archive, /max-\[520px\]:overflow-y-visible/);
    assert.match(archive, /min-\[521px\]:max-h-\[calc\(100dvh-15rem\)\]/);
    assert.doesNotMatch(archive, /max-h-\[58dvh\]/);

    // DataDocumentViewer: preserve overflow-x-auto, lift mobile vertical cap & tie desktop to calc(100dvh-15rem)
    assert.match(dataDoc, /overflow-x-auto/);
    assert.match(dataDoc, /max-\[520px\]:max-h-none/);
    assert.match(dataDoc, /max-\[520px\]:overflow-y-visible/);
    assert.match(dataDoc, /min-\[521px\]:max-h-\[calc\(100dvh-15rem\)\]/);
    assert.doesNotMatch(dataDoc, /max-h-\[66dvh\]/);

    // Inline channel pickers: omit tight scroll boxes for <= 16 channels, use max-h-72 only when > 16
    assert.match(
      connectPopover,
      /surface === "matte"\s*\?\s*filteredChannels\.length > 16 && "max-h-72 overflow-y-auto"/
    );
    assert.match(
      lightbox,
      /filteredDiscChannels\.length > 16 &&\s*"max-h-72 overflow-y-auto"/
    );
    assert.match(
      addBlock,
      /filteredChannels\.length > 16 && "max-h-72 overflow-y-auto"/
    );
  });
});
