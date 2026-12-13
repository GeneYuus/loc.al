/* global chrome */
/* loc.al Web Clipper — Manifest V3 Background Service Worker */
"use strict";

const MENU_ID = "localna-save-to-channel";
const PENDING_CLIP_KEY = "pendingClip";

function registerContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: "Save to loc.al",
      contexts: ["link", "image", "selection", "page"],
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenus();
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenus();
});

function buildClipFromContext(info, tab) {
  const pageTitle = (tab && tab.title ? tab.title : "").trim();
  const pageUrl = (info.pageUrl || (tab && tab.url) || "").trim();

  if (info.mediaType === "image" && info.srcUrl) {
    return {
      kind: "url",
      sourceLabel: "Image",
      url: info.srcUrl,
      title: pageTitle || "Clipped Image",
      descriptionMd: pageUrl ? `Clipped from ${pageUrl}` : "",
      contentMd: "",
      capturedAt: Date.now(),
    };
  }

  if (info.linkUrl) {
    return {
      kind: "url",
      sourceLabel: "Link",
      url: info.linkUrl,
      title: (info.selectionText || pageTitle || "").trim(),
      descriptionMd: pageUrl && pageUrl !== info.linkUrl ? `Found on ${pageUrl}` : "",
      contentMd: "",
      capturedAt: Date.now(),
    };
  }

  if (info.selectionText && info.selectionText.trim()) {
    const selected = info.selectionText.trim();
    return {
      kind: "text",
      sourceLabel: "Highlighted Text",
      url: "",
      title: pageTitle ? `Excerpt — ${pageTitle}` : "Highlighted Excerpt",
      descriptionMd: pageUrl ? `Source: ${pageUrl}` : "",
      contentMd: selected,
      capturedAt: Date.now(),
    };
  }

  return {
    kind: "url",
    sourceLabel: "Page",
    url: pageUrl,
    title: pageTitle,
    descriptionMd: "",
    contentMd: "",
    capturedAt: Date.now(),
  };
}

async function openChannelPickerPopup() {
  if (chrome.action && typeof chrome.action.openPopup === "function") {
    try {
      await chrome.action.openPopup();
      return;
    } catch {
      // Fallback for browsers or contexts where openPopup() is restricted
    }
  }

  chrome.windows.create({
    url: chrome.runtime.getURL("popup.html?window=1"),
    type: "popup",
    width: 390,
    height: 600,
  });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID) return;

  const clip = buildClipFromContext(info, tab);
  chrome.storage.local.set({ [PENDING_CLIP_KEY]: clip }, () => {
    void openChannelPickerPopup();
  });
});
