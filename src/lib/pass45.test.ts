import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import * as motionCore from "@/lib/motion";
import {
  attachSpecularSheen,
  computeSpecularCoords,
  supportsPointerSpecular,
  type SpecularMediaMatcher,
} from "@/lib/specular-fx";

const REPO_ROOT = process.cwd();
const SRC_ROOT = path.join(REPO_ROOT, "src");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function listTsFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listTsFilesRecursive(full));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      results.push(full);
    }
  }
  return results;
}

function extractCssBlock(css: string, selectorHeader: string): string {
  const start = css.indexOf(selectorHeader);
  assert.notEqual(start, -1, `Expected CSS block starting with ${selectorHeader}`);
  const openBrace = css.indexOf("{", start);
  assert.notEqual(openBrace, -1, `Missing opening brace for ${selectorHeader}`);
  let depth = 0;
  for (let i = openBrace; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  assert.fail(`Unclosed CSS block for ${selectorHeader}`);
}

function makeMediaMatcher(overrides: Record<string, boolean>): SpecularMediaMatcher {
  return {
    matchMedia(query: string) {
      return { matches: Boolean(overrides[query]) };
    },
  };
}

describe("Pass 45 — Stationary Opacity-Only Motion, Glass Restraint & Specular FX Library", () => {
  it("enforces 100% stationary opacity-only motion across every exported variant in src/lib/motion.ts", () => {
    assert.deepEqual(motionCore.FADE_EASE, [0.22, 1, 0.36, 1]);
    assert.deepEqual(motionCore.FADE_INSTANT, { duration: 0.14, ease: [0.22, 1, 0.36, 1] });
    assert.deepEqual(motionCore.FADE_FAST, { duration: 0.19, ease: [0.22, 1, 0.36, 1] });
    assert.deepEqual(motionCore.FADE_SURFACE, { duration: 0.22, ease: [0.22, 1, 0.36, 1] });
    assert.deepEqual(motionCore.FADE_EXIT, { duration: 0.16, ease: [0.22, 1, 0.36, 1] });

    const forbiddenKeys = new Set([
      "x",
      "y",
      "scale",
      "scaleX",
      "scaleY",
      "rotate",
      "rotateX",
      "rotateY",
      "stiffness",
      "damping",
      "bounce",
    ]);

    const variantEntries = Object.entries(motionCore).filter(([name]) =>
      name.endsWith("Variants")
    );
    assert.ok(
      variantEntries.length >= 8,
      `Expected at least 8 exported *Variants objects, got ${variantEntries.length}`
    );

    const inspectObject = (obj: unknown, label: string) => {
      if (!obj || typeof obj !== "object") return;
      for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
        assert.equal(
          forbiddenKeys.has(key),
          false,
          `${label} contains forbidden spatial/spring key "${key}"`
        );
        if (key === "type") {
          assert.notEqual(
            value,
            "spring",
            `${label} must never use type: "spring"`
          );
        }
        if (key === "duration") {
          assert.equal(typeof value, "number");
          assert.ok(
            (value as number) <= 0.24,
            `${label}.duration (${value}) exceeds 0.24s stationary fade ceiling`
          );
        }
        if (value && typeof value === "object" && !Array.isArray(value)) {
          inspectObject(value, `${label}.${key}`);
        }
      }
    };

    for (const [name, variants] of variantEntries) {
      inspectObject(variants, name);
    }

    // Legacy spring exports and liquid-glass-engine must be deleted
    assert.equal("IOS_SPRING_SNAPPY" in motionCore, false);
    assert.equal("IOS_SPRING_TAB" in motionCore, false);
    assert.equal("IOS_SPRING_SLIDE" in motionCore, false);
    assert.equal("drawerLeftVariants" in motionCore, false);
    assert.equal("lightboxSlideVariants" in motionCore, false);
    assert.equal(
      fs.existsSync(path.join(SRC_ROOT, "lib", "liquid-glass-engine.ts")),
      false,
      "src/lib/liquid-glass-engine.ts must be deleted"
    );
  });

  it("enforces repo-wide static cleanliness across src/components/** (zero springs, zero spatial hovers, zero blocking mode=wait, zero pulse/bounce, reduced-motion spinners)", () => {
    const componentFiles = listTsFilesRecursive(path.join(SRC_ROOT, "components"));
    assert.ok(componentFiles.length > 0);

    const forbiddenPatterns: Array<[RegExp, string]> = [
      [/IOS_SPRING_/, "legacy IOS_SPRING_* import or usage"],
      [/type:\s*["']spring["']/, 'inline type: "spring" transition'],
      [/\banimate-bounce\b/, "animate-bounce utility"],
      [/\banimate-pulse\b/, "animate-pulse skeleton utility"],
      [/group-hover:translate-/, "spatial group-hover:translate-* transform"],
      [/\btransition-all\b/, "layout-thrashing transition-all"],
      [/\btransition-\[width\]/, "layout-thrashing transition-[width]"],
      [/mode="wait"/, 'blocking AnimatePresence mode="wait"'],
      [/\bbackdrop-blur-/, "ad-hoc Tailwind backdrop-blur-* utility"],
    ];

    for (const file of componentFiles) {
      const content = fs.readFileSync(file, "utf8");
      const rel = path.relative(REPO_ROOT, file);

      for (const [regex, desc] of forbiddenPatterns) {
        assert.doesNotMatch(content, regex, `Found forbidden ${desc} in ${rel}`);
      }

      // Every animate-spin usage must pair with motion-reduce:animate-none nearby
      const lines = content.split("\n");
      lines.forEach((line, idx) => {
        if (/\banimate-spin\b/.test(line)) {
          const windowText = lines
            .slice(Math.max(0, idx - 2), Math.min(lines.length, idx + 3))
            .join(" ");
          assert.match(
            windowText,
            /motion-reduce:animate-none/,
            `${rel}:${idx + 1} uses animate-spin without motion-reduce:animate-none`
          );
        }
      });
    }

    // MotionShell uses stationary FADE_FAST
    const motionShell = readSrc("src/components/MotionShell.tsx");
    assert.match(motionShell, /transition=\{FADE_FAST\}/);
    assert.doesNotMatch(motionShell, /IOS_SPRING/);

    // LightboxNavProvider wraps BlockLightbox mounts in AnimatePresence with stable keys
    const lightboxNav = readSrc("src/components/LightboxNavProvider.tsx");
    assert.match(lightboxNav, /<AnimatePresence>[\s\S]*?key="local-lightbox"/);
    assert.match(lightboxNav, /<AnimatePresence>[\s\S]*?key="discovery-lightbox"/);

    // BlockCardActionMenu & BridgeConnectPopover wrap in AnimatePresence + glassPopoverVariants
    const actionMenu = readSrc("src/components/BlockCardActionMenu.tsx");
    assert.match(actionMenu, /<AnimatePresence>/);
    assert.match(actionMenu, /variants=\{glassPopoverVariants\}/);

    const bridgePopover = readSrc("src/components/BridgeConnectPopover.tsx");
    assert.match(bridgePopover, /<AnimatePresence>/);
    assert.match(bridgePopover, /variants=\{glassPopoverVariants\}/);

    // GPU-composited scaleX progress bars
    for (const meterFile of [
      "src/components/UploadProgressToast.tsx",
      "src/components/DiscoveryCacheSettingsPanel.tsx",
      "src/components/settings/AutoPruneQuotaSection.tsx",
    ]) {
      const src = readSrc(meterFile);
      assert.match(src, /scaleX\(/, `${meterFile} must use GPU scaleX() progress bar`);
    }

    // tw-animate-css removed from package.json
    const pkg = readSrc("package.json");
    assert.doesNotMatch(pkg, /"tw-animate-css"/);
  });

  it("enforces two-tier matte vs. restrained frosted glass hierarchy and opt-in specularSheen placement", () => {
    // Tier 0 Matte: Desktop TopBar <header>, BlockLightbox, DesignSystemSpecimen
    const topBar = readSrc("src/components/TopBar.tsx");
    const headerStart = topBar.indexOf("<header");
    const headerEnd = topBar.indexOf("</header>");
    assert.notEqual(headerStart, -1);
    assert.notEqual(headerEnd, -1);
    const headerTagOpen = topBar.slice(headerStart, topBar.indexOf(">", headerStart) + 1);
    assert.match(headerTagOpen, /\bbg-arena-bg\b/);
    assert.doesNotMatch(headerTagOpen, /\bborder-b\b/);
    assert.doesNotMatch(headerTagOpen, /arena-liquid-glass|arena-spec-surface|backdrop-blur/);
    assert.doesNotMatch(topBar, /rotate-45/);

    const lightbox = readSrc("src/components/BlockLightbox.tsx");
    assert.doesNotMatch(lightbox, /LiquidGlassSurface/);
    assert.doesNotMatch(lightbox, /arena-liquid-glass|arena-spec-surface/);
    assert.doesNotMatch(lightbox, /slideDirection/);
    assert.match(lightbox, /surface="matte"/);
    assert.match(lightbox, /variants=\{lightboxCrossfadeVariants\}/);

    const connectPopover = readSrc("src/components/ConnectPopover.tsx");
    assert.match(connectPopover, /surface\?:\s*"glass"\s*\|\s*"matte"/);
    assert.match(connectPopover, /surface === "matte"/);
    assert.doesNotMatch(connectPopover, /specularSheen/);

    const specimen = readSrc("src/components/DesignSystemSpecimen.tsx");
    assert.doesNotMatch(specimen, /backdrop-blur|arena-liquid-glass|arena-spec-surface/);

    // Tier 1 Floating Frosted: PresentationMode caption uses arena-spec-popover
    const presentation = readSrc("src/components/PresentationMode.tsx");
    assert.match(presentation, /arena-spec-surface arena-spec-popover/);

    // Opt-in specularSheen enabled on ephemeral modals & floating mobile dock pill
    const reactiveFiles = [
      "src/components/NewChannelModal.tsx",
      "src/components/AddBlockModal.tsx",
      "src/components/GuestAuthPromptModal.tsx",
      "src/components/EditToggleModal.tsx",
      "src/components/ArenaConnectModal.tsx",
      "src/components/VaultOverlayProvider.tsx",
      "src/components/settings/AutoPruneQuotaSection.tsx",
      "src/components/TopBar.tsx",
    ];
    for (const file of reactiveFiles) {
      assert.match(
        readSrc(file),
        /\bspecularSheen\b/,
        `${file} must opt into specularSheen on its floating modal or mobile dock pill`
      );
    }

    // Popovers & toasts keep static 1px Fresnel rim only (no pointer-tracking specularSheen)
    for (const staticFile of [
      "src/components/ConnectPopover.tsx",
      "src/components/BridgeConnectPopover.tsx",
      "src/components/BlockCardActionMenu.tsx",
      "src/components/QuietInfoPopover.tsx",
      "src/components/SyncToastProvider.tsx",
      "src/components/UploadProgressToast.tsx",
    ]) {
      assert.doesNotMatch(
        readSrc(staticFile),
        /\bspecularSheen\b/,
        `${staticFile} must keep static Fresnel rim without pointer specularSheen`
      );
    }
  });

  it("validates specular-fx.ts coordinate normalization, clamping, zero-size safety, and capability gating", () => {
    const rect = { left: 100, top: 200, width: 400, height: 200 };

    // Center & corners
    assert.deepEqual(computeSpecularCoords(300, 300, rect), { xPct: 50, yPct: 50 });
    assert.deepEqual(computeSpecularCoords(100, 200, rect), { xPct: 0, yPct: 0 });
    assert.deepEqual(computeSpecularCoords(500, 400, rect), { xPct: 100, yPct: 100 });

    // Clamping outside bounds
    assert.deepEqual(computeSpecularCoords(0, 50, rect), { xPct: 0, yPct: 0 });
    assert.deepEqual(computeSpecularCoords(999, 999, rect), { xPct: 100, yPct: 100 });

    // 2-decimal precision
    assert.deepEqual(
      computeSpecularCoords(100 + 400 / 3, 200 + 200 / 3, rect),
      { xPct: 33.33, yPct: 33.33 }
    );

    // Zero-size & non-finite safety
    assert.deepEqual(
      computeSpecularCoords(50, 50, { left: 0, top: 0, width: 0, height: 100 }),
      { xPct: 50, yPct: 0 }
    );
    assert.deepEqual(
      computeSpecularCoords(50, 50, { left: 0, top: 0, width: 100, height: 0 }),
      { xPct: 50, yPct: 0 }
    );
    assert.deepEqual(
      computeSpecularCoords(Number.NaN, 50, rect),
      { xPct: 50, yPct: 0 }
    );

    // Capability gating
    assert.equal(supportsPointerSpecular(null), false);
    assert.equal(
      supportsPointerSpecular(makeMediaMatcher({ "(pointer: fine)": true })),
      true
    );
    assert.equal(
      supportsPointerSpecular(makeMediaMatcher({ "(pointer: fine)": false })),
      false
    );
    assert.equal(
      supportsPointerSpecular(
        makeMediaMatcher({ "(pointer: fine)": true, "(hover: none)": true })
      ),
      false
    );
    assert.equal(
      supportsPointerSpecular(
        makeMediaMatcher({
          "(pointer: fine)": true,
          "(prefers-reduced-motion: reduce)": true,
        })
      ),
      false
    );
    assert.equal(
      supportsPointerSpecular(
        makeMediaMatcher({
          "(pointer: fine)": true,
          "(prefers-reduced-transparency: reduce)": true,
        })
      ),
      false
    );

    // Null element safe no-op cleanup
    const cleanup = attachSpecularSheen(null, { enabled: true });
    assert.equal(typeof cleanup, "function");
    assert.doesNotThrow(() => cleanup());
  });

  it("defines 4-theme Specular FX CSS tokens, 1px directional Fresnel rim, reactive sheen, and reduced-motion/transparency fallbacks", () => {
    const css = readSrc("src/app/globals.css");

    // Deprecated legacy tokens & classes must be gone
    for (const removed of [
      "--arena-blur-1",
      "--arena-glass-veil",
      "--arena-glass-bevel-top",
      "--arena-glass-bar-bg",
      "--arena-glass-bar-filter",
      "--arena-glass-sheen",
      ".arena-liquid-glass-veil",
      ".arena-liquid-glass-bar",
      ".arena-liquid-glass-menu",
    ]) {
      assert.equal(
        css.includes(removed),
        false,
        `Deprecated glass token/class "${removed}" must be removed from globals.css`
      );
    }

    // All 4 themes define neutral monochrome Specular FX tokens
    for (const selector of [
      '[data-theme="light"]',
      '[data-theme="dark"]',
      '[data-theme="dawn"]',
      '[data-theme="dusk"]',
    ]) {
      const block = extractCssBlock(css, selector);
      assert.match(block, /--spec-popover-filter:\s*blur\(14px\)\s+saturate\(11[0-5]%\);/);
      assert.match(block, /--spec-modal-filter:\s*blur\(18px\)\s+saturate\(11[0-5]%\);/);
      assert.match(block, /--spec-rim-top:/);
      assert.match(block, /--spec-rim-side:/);
      assert.match(block, /--spec-rim-bottom:/);
      assert.match(block, /--spec-sheen-peak:/);
      assert.match(block, /--spec-sheen-mid:/);
    }

    // .arena-spec-surface lives inside @layer components and uses opacity-only will-change
    const componentsLayer = extractCssBlock(css, "@layer components");
    assert.match(componentsLayer, /\.arena-spec-surface\s*\{/);

    const surfaceBlock = extractCssBlock(css, ".arena-spec-surface {");
    assert.match(surfaceBlock, /will-change:\s*opacity;/);
    assert.doesNotMatch(surfaceBlock, /will-change:\s*transform|translateZ\(0\)/);

    // 1px directional monochrome Fresnel rim
    const rimBlock = extractCssBlock(css, ".arena-spec-surface::before {");
    assert.match(rimBlock, /padding:\s*1px;/);
    assert.match(rimBlock, /-webkit-mask-composite:\s*xor;/);
    assert.match(rimBlock, /mask-composite:\s*exclude;/);
    assert.match(rimBlock, /var\(--spec-rim-top\)/);
    assert.match(rimBlock, /var\(--spec-rim-side\)/);
    assert.match(rimBlock, /var\(--spec-rim-bottom\)/);

    // Opt-in reactive pointer sheen
    const sheenBlock = extractCssBlock(
      css,
      '.arena-spec-surface[data-spec-reactive="true"]::after {'
    );
    assert.match(sheenBlock, /var\(--spec-x,\s*50%\)\s+var\(--spec-y,\s*0%\)/);
    assert.match(sheenBlock, /opacity:\s*var\(--spec-active,\s*0\);/);

    // Reduced motion
    const reducedMotion = extractCssBlock(css, "@media (prefers-reduced-motion: reduce)");
    assert.match(reducedMotion, /will-change:\s*auto;/);
    assert.match(reducedMotion, /\[data-spec-reactive="true"\]::after/);
    assert.match(reducedMotion, /transition-duration:\s*0\.01ms\s*!important;/);

    // Reduced transparency
    const reducedTransparency = extractCssBlock(
      css,
      "@media (prefers-reduced-transparency: reduce)"
    );
    assert.match(reducedTransparency, /\.arena-spec-surface,/);
    assert.match(reducedTransparency, /background-color:\s*var\(--arena-bg\);/);
    assert.match(reducedTransparency, /backdrop-filter:\s*none;/);
    assert.match(reducedTransparency, /\.arena-spec-surface::before,\s*\.arena-spec-surface::after\s*\{\s*display:\s*none;\s*\}/);
  });
});
