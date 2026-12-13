/* global chrome */
/* loc.al Web Clipper — Popup Controller */
"use strict";

const DEFAULT_SERVER_URL = "http://100.78.162.22:3080";
const SETTINGS_KEY = "locAlSettings";
const LEGACY_SETTINGS_KEY = "localnaSettings";
const PENDING_CLIP_KEY = "pendingClip";

const els = {
  toggleSettings: document.getElementById("toggle-settings"),
  settingsPanel: document.getElementById("settings-panel"),
  serverUrl: document.getElementById("server-url"),
  apiKey: document.getElementById("api-key"),
  saveSettings: document.getElementById("save-settings"),
  refreshChannels: document.getElementById("refresh-channels"),
  clipContext: document.getElementById("clip-context"),
  tabUrl: document.getElementById("tab-url"),
  tabText: document.getElementById("tab-text"),
  urlFieldGroup: document.getElementById("url-field-group"),
  textFieldGroup: document.getElementById("text-field-group"),
  clipForm: document.getElementById("clip-form"),
  clipUrl: document.getElementById("clip-url"),
  clipContent: document.getElementById("clip-content"),
  clipTitle: document.getElementById("clip-title"),
  clipDescription: document.getElementById("clip-description"),
  channelSelect: document.getElementById("channel-select"),
  saveBtn: document.getElementById("save-btn"),
  statusBox: document.getElementById("status-box"),
};

let currentKind = "url";
let settings = {
  serverUrl: DEFAULT_SERVER_URL,
  apiKey: "",
  lastChannelId: "",
};
let channels = [];

function normalizeBaseUrl(raw) {
  const trimmed = (raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_SERVER_URL;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return DEFAULT_SERVER_URL;
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    return DEFAULT_SERVER_URL;
  }
}

function setStatus(message, variant = "info", linkHref = null, linkLabel = null) {
  if (!message) {
    els.statusBox.classList.add("hidden");
    els.statusBox.textContent = "";
    return;
  }
  els.statusBox.classList.remove("hidden", "error", "success");
  if (variant === "error") els.statusBox.classList.add("error");
  if (variant === "success") els.statusBox.classList.add("success");
  els.statusBox.textContent = message;

  if (linkHref && linkLabel) {
    els.statusBox.appendChild(document.createTextNode(" "));
    const anchor = document.createElement("a");
    anchor.href = linkHref;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    anchor.textContent = linkLabel;
    els.statusBox.appendChild(anchor);
  }
}

function setKind(kind) {
  currentKind = kind === "text" ? "text" : "url";
  const isUrl = currentKind === "url";
  els.tabUrl.classList.toggle("active", isUrl);
  els.tabUrl.setAttribute("aria-selected", String(isUrl));
  els.tabText.classList.toggle("active", !isUrl);
  els.tabText.setAttribute("aria-selected", String(!isUrl));
  els.urlFieldGroup.classList.toggle("hidden", !isUrl);
  els.textFieldGroup.classList.toggle("hidden", isUrl);
}

function buildAuthHeaders(extra = {}) {
  const headers = { ...extra };
  if (settings.apiKey && settings.apiKey.trim()) {
    headers["X-Local-Api-Key"] = settings.apiKey.trim();
  }
  return headers;
}

function renderChannelOptions() {
  els.channelSelect.textContent = "";

  const standaloneOpt = document.createElement("option");
  standaloneOpt.value = "";
  standaloneOpt.textContent = "Standalone block (no channel)";
  els.channelSelect.appendChild(standaloneOpt);

  for (const ch of channels) {
    const opt = document.createElement("option");
    opt.value = ch.id;
    opt.textContent = `${ch.title} (${ch.visibility} · ${ch.blockCount ?? 0})`;
    els.channelSelect.appendChild(opt);
  }

  if (
    settings.lastChannelId &&
    channels.some((c) => c.id === settings.lastChannelId)
  ) {
    els.channelSelect.value = settings.lastChannelId;
  } else if (channels.length > 0) {
    els.channelSelect.value = channels[0].id;
  }
}

async function fetchChannels() {
  const baseUrl = normalizeBaseUrl(settings.serverUrl);
  els.channelSelect.disabled = true;
  els.channelSelect.textContent = "";
  const loadingOpt = document.createElement("option");
  loadingOpt.value = "";
  loadingOpt.textContent = "Loading channels...";
  els.channelSelect.appendChild(loadingOpt);

  try {
    const res = await fetch(`${baseUrl}/api/channels`, {
      method: "GET",
      headers: buildAuthHeaders(),
    });
    const data = await res.json().catch(() => ({}));

    if (res.status === 401) {
      els.settingsPanel.classList.remove("hidden");
      setStatus(
        data.error || "Unauthorized: check X-Local-Api-Key in Server Settings.",
        "error"
      );
      channels = [];
      renderChannelOptions();
      return;
    }

    if (!res.ok) {
      setStatus(
        data.error || `Server returned HTTP ${res.status} at ${baseUrl}.`,
        "error"
      );
      channels = [];
      renderChannelOptions();
      return;
    }

    channels = Array.isArray(data.channels) ? data.channels : [];
    renderChannelOptions();
    setStatus("");
  } catch {
    els.settingsPanel.classList.remove("hidden");
    setStatus(
      `Unable to reach ${baseUrl}. Check Server Settings or Tailscale connectivity.`,
      "error"
    );
    channels = [];
    renderChannelOptions();
  } finally {
    els.channelSelect.disabled = false;
  }
}

function loadStorage(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, (items) => resolve(items || {}));
  });
}

function saveStorage(obj) {
  return new Promise((resolve) => {
    chrome.storage.local.set(obj, () => resolve());
  });
}

function removeStorage(key) {
  return new Promise((resolve) => {
    chrome.storage.local.remove(key, () => resolve());
  });
}

function queryActiveTab() {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      resolve(tabs && tabs[0] ? tabs[0] : null);
    });
  });
}

async function init() {
  const stored = await loadStorage([
    SETTINGS_KEY,
    LEGACY_SETTINGS_KEY,
    PENDING_CLIP_KEY,
  ]);
  const savedSettings = stored[SETTINGS_KEY] || stored[LEGACY_SETTINGS_KEY];
  if (savedSettings) {
    settings = {
      serverUrl: normalizeBaseUrl(savedSettings.serverUrl),
      apiKey: savedSettings.apiKey || "",
      lastChannelId: savedSettings.lastChannelId || "",
    };
    if (!stored[SETTINGS_KEY] && stored[LEGACY_SETTINGS_KEY]) {
      await saveStorage({ [SETTINGS_KEY]: settings });
    }
  }

  els.serverUrl.value = settings.serverUrl;
  els.apiKey.value = settings.apiKey;

  const pendingClip = stored[PENDING_CLIP_KEY];
  if (pendingClip && Date.now() - (pendingClip.capturedAt || 0) < 10 * 60 * 1000) {
    setKind(pendingClip.kind || "url");
    els.clipUrl.value = pendingClip.url || "";
    els.clipContent.value = pendingClip.contentMd || "";
    els.clipTitle.value = pendingClip.title || "";
    els.clipDescription.value = pendingClip.descriptionMd || "";
    els.clipContext.textContent = `Staged from context menu (${pendingClip.sourceLabel || "Clip"})`;
  } else {
    const tab = await queryActiveTab();
    setKind("url");
    if (tab && tab.url && /^https?:\/\//i.test(tab.url)) {
      els.clipUrl.value = tab.url;
      els.clipTitle.value = tab.title || "";
      els.clipContext.textContent = "Current active tab";
    } else {
      els.clipContext.textContent = "Manual clip";
    }
  }

  await fetchChannels();
}

els.toggleSettings.addEventListener("click", () => {
  els.settingsPanel.classList.toggle("hidden");
});

els.saveSettings.addEventListener("click", async () => {
  settings.serverUrl = normalizeBaseUrl(els.serverUrl.value);
  settings.apiKey = els.apiKey.value.trim();
  els.serverUrl.value = settings.serverUrl;
  await saveStorage({ [SETTINGS_KEY]: settings });
  els.settingsPanel.classList.add("hidden");
  await fetchChannels();
});

els.refreshChannels.addEventListener("click", () => {
  void fetchChannels();
});

els.tabUrl.addEventListener("click", () => setKind("url"));
els.tabText.addEventListener("click", () => setKind("text"));

els.clipForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  setStatus("");

  const baseUrl = normalizeBaseUrl(settings.serverUrl);
  const channelId = els.channelSelect.value || null;
  const title = els.clipTitle.value.trim() || null;
  const descriptionMd = els.clipDescription.value.trim() || null;

  let body;
  if (currentKind === "text") {
    const contentMd = els.clipContent.value.trim();
    if (!contentMd) {
      setStatus("Enter text content to save.", "error");
      return;
    }
    body = { kind: "text", title, contentMd, descriptionMd, channelId };
  } else {
    const url = els.clipUrl.value.trim();
    if (!url) {
      setStatus("Enter a valid http(s) URL to save.", "error");
      return;
    }
    body = { kind: "url", url, title, descriptionMd, channelId };
  }

  els.saveBtn.disabled = true;
  els.saveBtn.textContent = "Saving...";

  try {
    const res = await fetch(`${baseUrl}/api/blocks`, {
      method: "POST",
      headers: buildAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(body),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setStatus(
        data.error || `Failed to save block (HTTP ${res.status}).`,
        "error"
      );
      return;
    }

    if (channelId) {
      settings.lastChannelId = channelId;
      await saveStorage({ [SETTINGS_KEY]: settings });
    }
    await removeStorage(PENDING_CLIP_KEY);

    const chosenChannel = channels.find((c) => c.id === channelId);
    const openHref = chosenChannel
      ? `${baseUrl}/${encodeURIComponent(chosenChannel.ownerUsername)}/${encodeURIComponent(chosenChannel.slug)}`
      : data.block && data.block.id
        ? `${baseUrl}/block/${encodeURIComponent(data.block.id)}`
        : baseUrl;

    setStatus("Saved to loc.al.", "success", openHref, "Open in loc.al");

    if (new URLSearchParams(window.location.search).get("window") === "1") {
      window.setTimeout(() => window.close(), 1100);
    }
  } catch {
    setStatus(
      `Network error posting to ${baseUrl}/api/blocks.`,
      "error"
    );
  } finally {
    els.saveBtn.disabled = false;
    els.saveBtn.textContent = "Save to loc.al";
  }
});

void init();
