import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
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
      if (depth === 0) {
        return css.slice(openBrace + 1, i);
      }
    }
  }
  assert.fail(`Unclosed CSS block for ${selectorHeader}`);
}

describe("Pass 50: Seamless Are.na desktop canvas header & subtle frosted-glass mobile pill dock", () => {
  it("renders a seamless, borderless pure-matte desktop canvas header with Logo + Search left and direct + New channel, New + dropdown & Avatar orb right", () => {
    const topBar = readSrc("src/components/TopBar.tsx");
    const headerStart = topBar.indexOf("<header");
    const headerEnd = topBar.indexOf("</header>");
    assert.notEqual(headerStart, -1);
    assert.notEqual(headerEnd, -1);

    const headerTagOpen = topBar.slice(headerStart, topBar.indexOf(">", headerStart) + 1);
    const headerBody = topBar.slice(headerStart, headerEnd);

    // Seamless matte canvas header: bg-arena-bg, zero bottom border bar, zero glass/blur
    assert.match(headerTagOpen, /\bbg-arena-bg\b/);
    assert.doesNotMatch(headerTagOpen, /\bborder-b\b/);
    assert.doesNotMatch(headerTagOpen, /border-arena-border/);
    assert.doesNotMatch(headerTagOpen, /backdrop-blur|arena-spec-surface|arena-liquid-glass/);

    // Left: Are.na mark + borderless Search
    assert.match(headerBody, /ArenaIcon name="ArenaLogo"/);
    assert.match(headerBody, /<TopBarSearchBox/);

    // Right: direct + New channel button + quiet New + dropdown + circular Avatar orb
    assert.match(headerBody, /onClick=\{handleOpenNewChannel\}[\s\S]*?aria-label="New channel"[\s\S]*?<span>New channel<\/span>/);
    assert.match(headerBody, /aria-label="Create new block or channel"/);
    assert.match(headerBody, /aria-label="Create menu"/);
    assert.match(headerBody, /aria-label="Profile and settings menu"/);

    // Zero boxed rectangular border chrome on the New + trigger
    const createBtnStart = headerBody.indexOf('aria-label="Create new block or channel"');
    assert.notEqual(createBtnStart, -1);
    const createBtnClose = headerBody.indexOf("</button>", createBtnStart);
    const createBtnMarkup = headerBody.slice(createBtnStart, createBtnClose);
    assert.doesNotMatch(createBtnMarkup, /\bborder-arena-border\b/);
    assert.doesNotMatch(topBar, /rotate-45/);
  });

  it("removes the heavy bottom gradient vignette and keeps a clean 4-slot floating mobile pill dock with >=44px targets and safe-area clearance", () => {
    const topBar = readSrc("src/components/TopBar.tsx");

    // No heavy bottom-edge gradient scrim behind the pill dock
    assert.doesNotMatch(topBar, /from-arena-bg\/75/);
    assert.doesNotMatch(topBar, /bg-gradient-to-t/);

    // Compact 4-slot floating pill dock with safe-area padding & >=44px targets
    const navStart = topBar.indexOf('aria-label="Mobile navigation"');
    assert.notEqual(navStart, -1);
    const navEnd = topBar.indexOf("</nav>", navStart);
    assert.notEqual(navEnd, -1);
    const mobileNav = topBar.slice(navStart, navEnd);

    assert.match(mobileNav, /env\(safe-area-inset-bottom\)/);
    assert.match(mobileNav, /variant="pill"/);
    assert.match(mobileNav, /specularSheen/);
    assert.match(mobileNav, /grid-cols-4/);
    assert.match(mobileNav, /min-h-\[44px\]/);
    assert.match(mobileNav, /aria-label="loc\.al Home"/);
    assert.match(mobileNav, /aria-label="Search loc\.al"/);
    assert.match(mobileNav, /aria-label="Add block or channel"/);
    assert.match(mobileNav, /aria-label="Account and settings menu"/);
    assert.doesNotMatch(mobileNav, /Notifications/i);
  });

  it("calibrates subtler pill frosted-glass tokens across all 4 themes while preserving popover-safe containment and reduced-transparency fallback", () => {
    const css = readSrc("src/app/globals.css");

    for (const selector of [
      ":root,",
      ".dark,",
      '[data-theme="dawn"]',
      '[data-theme="dusk"]',
    ]) {
      const block = extractCssBlock(css, selector);
      assert.match(block, /--spec-pill-bg:/, `${selector} must define --spec-pill-bg`);
      assert.match(block, /--spec-pill-filter:\s*blur\(12px\)\s*saturate\(108%\);/, `${selector} must use subtle 12px pill frost`);
      assert.match(block, /--spec-pill-border:/, `${selector} must define --spec-pill-border`);
      assert.match(block, /--spec-pill-rim-top:/, `${selector} must define --spec-pill-rim-top`);
      assert.match(block, /--spec-pill-rim-side:/, `${selector} must define --spec-pill-rim-side`);
      assert.match(block, /--spec-pill-rim-bottom:/, `${selector} must define --spec-pill-rim-bottom`);
    }

    const pillBlock = extractCssBlock(css, ".arena-spec-pill {");
    assert.match(pillBlock, /background-color:\s*var\(--spec-pill-bg\);/);
    assert.match(pillBlock, /border-color:\s*var\(--spec-pill-border,\s*var\(--spec-border\)\);/);
    assert.match(pillBlock, /backdrop-filter:\s*var\(--spec-pill-filter\);/);
    assert.match(pillBlock, /contain:\s*style;/);
    assert.doesNotMatch(pillBlock, /contain:\s*[^;]*paint/);

    const pillRimBlock = extractCssBlock(css, ".arena-spec-pill::before {");
    assert.match(pillRimBlock, /var\(--spec-pill-rim-top/);

    const reducedTransparency = extractCssBlock(css, "@media (prefers-reduced-transparency: reduce)");
    assert.match(reducedTransparency, /\.arena-spec-pill,/);
    assert.match(reducedTransparency, /background-color:\s*var\(--arena-bg\);/);
  });
});
