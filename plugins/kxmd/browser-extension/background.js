const DEFAULT_PORT = 17339;
const MAX_CONSOLE_LOGS = 500;
const MAX_NETWORK_REQUESTS = 500;
const SESSION_MAX_CONSOLE_LOGS = 100;
const SESSION_MAX_NETWORK_REQUESTS = 100;
const KEEPALIVE_ALARM = "kxmd-browser-bridge-keepalive";
const PROFILE_ID_RE = /^prof_[0-9a-f]{16}$/;
const TRANSPORT_MODES = new Set(["auto", "native", "websocket"]);

export const NATIVE_HOST_NAME = "com.kontextmind.kxmd.bridge";
export const SESSION_STATE_KEY = "kxmdSessionState";

/** @type {WebSocket | null} */
let ws = null;
let nativePort = null;
let wsConnected = false;
let activeTransport = "none";
let lastError = "";
let reconnectDelayMs = 1000;
let reconnectTimer = null;
let heartbeatTimer = null;
let cachedProfileId = "";
let rehydrated = false;
let rehydratePromise = null;
let listenersRegistered = false;

/**
 * Per-tab debugger state and ring buffers.
 * @type {Map<number, { consoleLogs: any[], networkRequests: Map<string, any> }>}
 */
const attachedTabs = new Map();

function generateProfileId() {
  const bytes = new Uint8Array(8);
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `prof_${hex}`;
}

export async function ensureProfileId() {
  if (cachedProfileId && PROFILE_ID_RE.test(cachedProfileId)) {
    return cachedProfileId;
  }
  const stored = await chrome.storage.local.get({ profileId: "" });
  const existing = typeof stored.profileId === "string" ? stored.profileId.trim() : "";
  if (PROFILE_ID_RE.test(existing)) {
    cachedProfileId = existing;
    return existing;
  }
  const created = generateProfileId();
  cachedProfileId = created;
  await chrome.storage.local.set({ profileId: created });
  return created;
}

function normalizeTransportMode(raw) {
  const text = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return TRANSPORT_MODES.has(text) ? text : "auto";
}

async function getConfig() {
  const stored = await chrome.storage.local.get({
    wsPort: DEFAULT_PORT,
    token: "",
    allowRemoteAttach: true,
    transportMode: "auto",
  });
  const profileId = await ensureProfileId();
  return {
    wsPort: Number(stored.wsPort) || DEFAULT_PORT,
    token: typeof stored.token === "string" ? stored.token.trim() : "",
    allowRemoteAttach: Boolean(stored.allowRemoteAttach),
    transportMode: normalizeTransportMode(stored.transportMode),
    profileId,
  };
}

function hasSessionStorage() {
  return typeof chrome !== "undefined" && Boolean(chrome?.storage?.session?.get && chrome?.storage?.session?.set);
}

export async function persistSessionState() {
  if (!hasSessionStorage()) return;
  const tabs = {};
  for (const [tabId, state] of attachedTabs.entries()) {
    tabs[String(tabId)] = {
      consoleLogs: state.consoleLogs.slice(-SESSION_MAX_CONSOLE_LOGS),
      networkRequests: Array.from(state.networkRequests.entries()).slice(-SESSION_MAX_NETWORK_REQUESTS),
    };
  }
  const payload = {
    updatedAt: Date.now(),
    attachedTabIds: Array.from(attachedTabs.keys()),
    tabs,
  };
  try {
    await chrome.storage.session.set({ [SESSION_STATE_KEY]: payload });
  } catch {
    // Ignore storage quota or unavailable session storage errors.
  }
}

export async function rehydrateSessionState() {
  let saved = null;
  if (hasSessionStorage()) {
    try {
      const stored = await chrome.storage.session.get({ [SESSION_STATE_KEY]: null });
      saved = stored?.[SESSION_STATE_KEY] || null;
    } catch {
      saved = null;
    }
  }

  let discoveredIds = null;
  if (typeof chrome !== "undefined" && typeof chrome?.debugger?.getTargets === "function") {
    try {
      const targets = await chrome.debugger.getTargets();
      if (Array.isArray(targets)) {
        discoveredIds = new Set();
        for (const target of targets) {
          if (target && target.attached && typeof target.tabId === "number") {
            discoveredIds.add(target.tabId);
          }
        }
      }
    } catch {
      discoveredIds = null;
    }
  }

  const savedTabs = saved && typeof saved === "object" && saved.tabs && typeof saved.tabs === "object"
    ? saved.tabs
    : {};
  const candidateIds = new Set();
  if (discoveredIds !== null) {
    for (const id of discoveredIds) candidateIds.add(id);
    // Drop stale in-memory tabs that are no longer attached according to debugger.getTargets().
    for (const id of Array.from(attachedTabs.keys())) {
      if (!discoveredIds.has(id)) attachedTabs.delete(id);
    }
  } else if (Array.isArray(saved?.attachedTabIds)) {
    for (const id of saved.attachedTabIds) {
      if (typeof id === "number") candidateIds.add(id);
    }
  }

  for (const tabId of candidateIds) {
    const existing = attachedTabs.get(tabId);
    if (!existing) {
      const savedEntry = savedTabs[String(tabId)];
      const consoleLogs = Array.isArray(savedEntry?.consoleLogs)
        ? savedEntry.consoleLogs.slice(-MAX_CONSOLE_LOGS)
        : [];
      const networkRequests = new Map();
      if (Array.isArray(savedEntry?.networkRequests)) {
        for (const pair of savedEntry.networkRequests.slice(-MAX_NETWORK_REQUESTS)) {
          if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string") {
            networkRequests.set(pair[0], pair[1]);
          }
        }
      }
      attachedTabs.set(tabId, { consoleLogs, networkRequests });
    }
    await updateTabBadge(tabId, true);
  }

  rehydrated = true;
  await persistSessionState();
  return Array.from(attachedTabs.keys());
}

export async function ensureRehydrated() {
  if (rehydrated) return Array.from(attachedTabs.keys());
  if (rehydratePromise) return await rehydratePromise;
  rehydratePromise = rehydrateSessionState().finally(() => {
    rehydratePromise = null;
  });
  return await rehydratePromise;
}

export function getAttachedTabIds() {
  return Array.from(attachedTabs.keys());
}

export function resetStateForTests() {
  stopTimers();
  if (ws) {
    const oldWs = ws;
    ws = null;
    oldWs.onopen = null;
    oldWs.onmessage = null;
    oldWs.onerror = null;
    oldWs.onclose = null;
    try { oldWs.close(); } catch { /* ignore */ }
  }
  if (nativePort) {
    const oldPort = nativePort;
    nativePort = null;
    try { oldPort.disconnect(); } catch { /* ignore */ }
  }
  wsConnected = false;
  activeTransport = "none";
  lastError = "";
  reconnectDelayMs = 1000;
  cachedProfileId = "";
  rehydrated = false;
  rehydratePromise = null;
  attachedTabs.clear();
}

function getOrCreateTabState(tabId) {
  let state = attachedTabs.get(tabId);
  if (!state) {
    state = {
      consoleLogs: [],
      networkRequests: new Map(),
    };
    attachedTabs.set(tabId, state);
  }
  return state;
}

function pushConsoleLog(tabId, entry) {
  const state = getOrCreateTabState(tabId);
  state.consoleLogs.push(entry);
  if (state.consoleLogs.length > MAX_CONSOLE_LOGS) {
    state.consoleLogs.splice(0, state.consoleLogs.length - MAX_CONSOLE_LOGS);
  }
}

function setNetworkEntry(tabId, requestId, updater) {
  const state = getOrCreateTabState(tabId);
  const existing = state.networkRequests.get(requestId) || { requestId };
  const updated = updater(existing);
  state.networkRequests.delete(requestId);
  state.networkRequests.set(requestId, updated);
  if (state.networkRequests.size > MAX_NETWORK_REQUESTS) {
    const oldestKey = state.networkRequests.keys().next().value;
    if (oldestKey !== undefined) state.networkRequests.delete(oldestKey);
  }
}

export async function updateTabBadge(tabId, attached) {
  try {
    if (attached) {
      await chrome.action.setBadgeText({ tabId, text: "ON" });
      await chrome.action.setBadgeBackgroundColor({ tabId, color: "#16a34a" });
    } else {
      await chrome.action.setBadgeText({ tabId, text: "" });
    }
  } catch {
    // Tab may have closed.
  }
}

export async function attachTab(tabId) {
  await ensureRehydrated();
  if (attachedTabs.has(tabId)) {
    const tab = await chrome.tabs.get(tabId);
    await persistSessionState();
    return { tabId, attached: true, url: tab.url || "", title: tab.title || "" };
  }
  await chrome.debugger.attach({ tabId }, "1.3");
  getOrCreateTabState(tabId);
  try {
    await chrome.debugger.sendCommand({ tabId }, "Runtime.enable");
    await chrome.debugger.sendCommand({ tabId }, "Log.enable");
    await chrome.debugger.sendCommand({ tabId }, "Network.enable");
    await chrome.debugger.sendCommand({ tabId }, "Page.enable");
    await chrome.debugger.sendCommand({ tabId }, "DOM.enable");
  } catch (err) {
    attachedTabs.delete(tabId);
    try {
      await chrome.debugger.detach({ tabId });
    } catch {
      // Ignore detach cleanup error.
    }
    throw err;
  }
  await updateTabBadge(tabId, true);
  await persistSessionState();
  const tab = await chrome.tabs.get(tabId);
  return { tabId, attached: true, url: tab.url || "", title: tab.title || "" };
}

export async function detachTab(tabId) {
  await ensureRehydrated();
  attachedTabs.delete(tabId);
  try {
    await chrome.debugger.detach({ tabId });
  } catch {
    // Already detached.
  }
  await updateTabBadge(tabId, false);
  await persistSessionState();
  return { tabId, attached: false };
}

async function resolveTargetTabId(requestedTabId) {
  if (typeof requestedTabId === "number" && Number.isInteger(requestedTabId)) {
    if (!attachedTabs.has(requestedTabId)) {
      const cfg = await getConfig();
      if (!cfg.allowRemoteAttach) {
        throw new Error(`Tab ${requestedTabId} is not attached and remote attach is disabled in the extension popup.`);
      }
      await attachTab(requestedTabId);
    }
    return requestedTabId;
  }

  const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (activeTab && typeof activeTab.id === "number" && attachedTabs.has(activeTab.id)) {
    return activeTab.id;
  }

  if (attachedTabs.size > 0) {
    return attachedTabs.keys().next().value;
  }

  const cfg = await getConfig();
  if (cfg.allowRemoteAttach && activeTab && typeof activeTab.id === "number") {
    await attachTab(activeTab.id);
    return activeTab.id;
  }

  throw new Error("No attached tab available. Open the KXMD Browser Bridge popup and attach a tab.");
}

function sendCdp(tabId, method, params = {}) {
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

async function evalInTab(tabId, expression, awaitPromise = true) {
  const res = await sendCdp(tabId, "Runtime.evaluate", {
    expression,
    awaitPromise,
    returnByValue: true,
    userGesture: true,
  });
  if (res && res.exceptionDetails) {
    const desc =
      res.exceptionDetails.exception?.description
      || res.exceptionDetails.text
      || "Evaluation threw an exception";
    throw new Error(desc);
  }
  return res?.result?.value;
}

function formatRemoteArg(arg) {
  if (!arg || typeof arg !== "object") return String(arg);
  if ("value" in arg) {
    return typeof arg.value === "string" ? arg.value : JSON.stringify(arg.value);
  }
  if (arg.description) return String(arg.description);
  return arg.type || "[object]";
}

function handleDebuggerEvent(source, method, params) {
  const tabId = source.tabId;
  if (typeof tabId !== "number" || !attachedTabs.has(tabId)) return;

  if (method === "Runtime.consoleAPICalled") {
    const text = Array.isArray(params?.args) ? params.args.map(formatRemoteArg).join(" ") : "";
    const topFrame = params?.stackTrace?.callFrames?.[0];
    pushConsoleLog(tabId, {
      source: "console",
      level: params?.type || "log",
      text,
      timestamp: params?.timestamp || Date.now(),
      url: topFrame?.url,
      lineNumber: topFrame?.lineNumber,
    });
    void persistSessionState();
    return;
  }

  if (method === "Runtime.exceptionThrown") {
    const details = params?.exceptionDetails || {};
    const text = details.exception?.description || details.text || "Uncaught exception";
    pushConsoleLog(tabId, {
      source: "exception",
      level: "error",
      text,
      timestamp: params?.timestamp || Date.now(),
      url: details.url,
      lineNumber: details.lineNumber,
    });
    void persistSessionState();
    return;
  }

  if (method === "Log.entryAdded") {
    const entry = params?.entry || {};
    pushConsoleLog(tabId, {
      source: entry.source || "browser",
      level: entry.level || "info",
      text: entry.text || "",
      timestamp: entry.timestamp || Date.now(),
      url: entry.url,
      lineNumber: entry.lineNumber,
    });
    void persistSessionState();
    return;
  }

  if (method === "Network.requestWillBeSent") {
    const reqId = params?.requestId;
    if (!reqId) return;
    setNetworkEntry(tabId, reqId, (prev) => ({
      ...prev,
      requestId: reqId,
      url: params.request?.url || prev.url,
      method: params.request?.method || prev.method,
      resourceType: params.type || prev.resourceType,
      startedAt: params.wallTime || Date.now() / 1000,
      status: prev.status ?? null,
      failed: false,
    }));
    void persistSessionState();
    return;
  }

  if (method === "Network.responseReceived") {
    const reqId = params?.requestId;
    if (!reqId) return;
    setNetworkEntry(tabId, reqId, (prev) => ({
      ...prev,
      requestId: reqId,
      url: params.response?.url || prev.url,
      status: params.response?.status ?? prev.status,
      statusText: params.response?.statusText ?? prev.statusText,
      mimeType: params.response?.mimeType ?? prev.mimeType,
      resourceType: params.type || prev.resourceType,
      fromCache: Boolean(params.response?.fromDiskCache || params.response?.fromServiceWorker),
    }));
    void persistSessionState();
    return;
  }

  if (method === "Network.loadingFinished") {
    const reqId = params?.requestId;
    if (!reqId) return;
    setNetworkEntry(tabId, reqId, (prev) => ({
      ...prev,
      encodedDataLength: params.encodedDataLength,
      finished: true,
    }));
    void persistSessionState();
    return;
  }

  if (method === "Network.loadingFailed") {
    const reqId = params?.requestId;
    if (!reqId) return;
    setNetworkEntry(tabId, reqId, (prev) => ({
      ...prev,
      failed: true,
      errorText: params.errorText || "Failed",
      canceled: Boolean(params.canceled),
      finished: true,
    }));
    void persistSessionState();
  }
}

function handleDebuggerDetach(source) {
  if (typeof source.tabId === "number") {
    attachedTabs.delete(source.tabId);
    void updateTabBadge(source.tabId, false);
    void persistSessionState();
  }
}

function handleTabRemoved(tabId) {
  attachedTabs.delete(tabId);
  void persistSessionState();
}

async function waitForTabComplete(tabId, timeoutMs = 30000) {
  const existing = await chrome.tabs.get(tabId);
  if (existing.status === "complete") return existing;
  return await new Promise((resolveWait) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.get(tabId).then(resolveWait).catch(() => resolveWait(existing));
    }, timeoutMs);
    function onUpdated(updatedId, info, tab) {
      if (updatedId === tabId && info.status === "complete") {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolveWait(tab);
      }
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

export async function getStatusSnapshot() {
  await ensureRehydrated();
  const cfg = await getConfig();
  const attached = [];
  for (const [tabId, state] of attachedTabs.entries()) {
    try {
      const tab = await chrome.tabs.get(tabId);
      attached.push({
        tabId,
        title: tab.title || "",
        url: tab.url || "",
        active: Boolean(tab.active),
        consoleCount: state.consoleLogs.length,
        networkCount: state.networkRequests.size,
      });
    } catch {
      attachedTabs.delete(tabId);
    }
  }
  return {
    profileId: cfg.profileId,
    transportMode: cfg.transportMode,
    activeTransport,
    wsPort: cfg.wsPort,
    hasToken: Boolean(cfg.token),
    allowRemoteAttach: cfg.allowRemoteAttach,
    wsConnected,
    lastError,
    attachedTabCount: attached.length,
    attachedTabs: attached,
  };
}

function snapshotScript(maxTextChars, maxElements) {
  return `(() => {
    const maxText = ${Math.max(100, Number(maxTextChars) || 8000)};
    const maxEls = ${Math.max(1, Number(maxElements) || 120)};
    function isVisible(el) {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }
    function buildSelector(el) {
      if (el.id) return '#' + CSS.escape(el.id);
      const testId = el.getAttribute('data-testid') || el.getAttribute('data-test');
      if (testId) return '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
      const parts = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 5) {
        let part = cur.tagName.toLowerCase();
        const name = cur.getAttribute('name');
        if (name && (part === 'input' || part === 'select' || part === 'textarea')) {
          part += '[name="' + name.replace(/"/g, '\\\\"') + '"]';
          parts.unshift(part);
          break;
        }
        const parent = cur.parentElement;
        if (parent) {
          const siblings = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
          if (siblings.length > 1) {
            part += ':nth-of-type(' + (siblings.indexOf(cur) + 1) + ')';
          }
        }
        parts.unshift(part);
        cur = parent;
      }
      return parts.join(' > ');
    }
    const candidates = Array.from(document.querySelectorAll(
      'a[href], button, input, select, textarea, summary, [role="button"], [role="link"], [role="textbox"], [role="checkbox"], [role="menuitem"], [tabindex]'
    ));
    const elements = [];
    for (const el of candidates) {
      if (elements.length >= maxEls) break;
      if (!isVisible(el)) continue;
      const rect = el.getBoundingClientRect();
      const text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
      elements.push({
        selector: buildSelector(el),
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute('type') || undefined,
        role: el.getAttribute('role') || undefined,
        ariaLabel: el.getAttribute('aria-label') || undefined,
        placeholder: el.getAttribute('placeholder') || undefined,
        text: text || undefined,
        value: 'value' in el && typeof el.value === 'string' && el.type !== 'password' ? el.value.slice(0, 120) : undefined,
        disabled: Boolean(el.disabled),
        checked: 'checked' in el ? Boolean(el.checked) : undefined,
        href: el.tagName === 'A' ? el.href : undefined,
        rect: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
      });
    }
    const rawText = (document.body?.innerText || '').trim();
    return {
      url: window.location.href,
      title: document.title,
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
        scrollX: Math.round(window.scrollX),
        scrollY: Math.round(window.scrollY),
      },
      elementCount: elements.length,
      elements,
      text: rawText.slice(0, maxText),
      textTruncated: rawText.length > maxText,
    };
  })()`;
}

function modifierMask(modifiers = []) {
  let mask = 0;
  for (const mod of modifiers) {
    if (mod === "Alt") mask |= 1;
    else if (mod === "Control") mask |= 2;
    else if (mod === "Meta") mask |= 4;
    else if (mod === "Shift") mask |= 8;
  }
  return mask;
}

const KEY_CODES = {
  Enter: { keyCode: 13, code: "Enter", text: "\r" },
  Tab: { keyCode: 9, code: "Tab" },
  Escape: { keyCode: 27, code: "Escape" },
  Backspace: { keyCode: 8, code: "Backspace" },
  Delete: { keyCode: 46, code: "Delete" },
  ArrowUp: { keyCode: 38, code: "ArrowUp" },
  ArrowDown: { keyCode: 40, code: "ArrowDown" },
  ArrowLeft: { keyCode: 37, code: "ArrowLeft" },
  ArrowRight: { keyCode: 39, code: "ArrowRight" },
  Home: { keyCode: 36, code: "Home" },
  End: { keyCode: 35, code: "End" },
  PageUp: { keyCode: 33, code: "PageUp" },
  PageDown: { keyCode: 34, code: "PageDown" },
  " ": { keyCode: 32, code: "Space", text: " " },
};

async function dispatchKey(tabId, key, modifiers = []) {
  const mapped = KEY_CODES[key] || {
    keyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    text: key.length === 1 ? key : undefined,
  };
  const modMask = modifierMask(modifiers);
  await sendCdp(tabId, "Input.dispatchKeyEvent", {
    type: mapped.text ? "keyDown" : "rawKeyDown",
    key,
    code: mapped.code,
    windowsVirtualKeyCode: mapped.keyCode,
    nativeVirtualKeyCode: mapped.keyCode,
    modifiers: modMask,
    ...(mapped.text ? { text: mapped.text, unmodifiedText: mapped.text } : {}),
  });
  await sendCdp(tabId, "Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code: mapped.code,
    windowsVirtualKeyCode: mapped.keyCode,
    nativeVirtualKeyCode: mapped.keyCode,
    modifiers: modMask,
  });
}

export async function handleAction(action, params = {}) {
  await ensureRehydrated();
  switch (action) {
    case "status":
      return await getStatusSnapshot();

    case "list_tabs": {
      const tabs = await chrome.tabs.query({});
      return {
        tabs: tabs.map((t) => ({
          tabId: t.id,
          windowId: t.windowId,
          active: Boolean(t.active),
          title: t.title || "",
          url: t.url || "",
          attached: typeof t.id === "number" ? attachedTabs.has(t.id) : false,
        })),
      };
    }

    case "attach_tab": {
      let tabId = params.tabId;
      if (typeof tabId !== "number") {
        const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        if (!active || typeof active.id !== "number") throw new Error("No active tab found to attach");
        tabId = active.id;
      }
      return await attachTab(tabId);
    }

    case "detach_tab": {
      if (typeof params.tabId !== "number") throw new Error("tabId is required");
      return await detachTab(params.tabId);
    }

    case "open_tab": {
      if (typeof params.url !== "string" || !params.url.trim()) throw new Error("url is required");
      const tab = await chrome.tabs.create({
        url: params.url.trim(),
        active: params.active !== false,
      });
      if (typeof tab.id !== "number") throw new Error("Created tab has no ID");
      await waitForTabComplete(tab.id);
      const shouldAttach = params.attach !== false;
      if (shouldAttach) await attachTab(tab.id);
      const refreshed = await chrome.tabs.get(tab.id);
      return {
        tabId: tab.id,
        url: refreshed.url || tab.url || "",
        title: refreshed.title || "",
        attached: shouldAttach,
      };
    }

    case "close_tab": {
      if (typeof params.tabId !== "number") throw new Error("tabId is required");
      if (attachedTabs.has(params.tabId)) await detachTab(params.tabId);
      await chrome.tabs.remove(params.tabId);
      return { tabId: params.tabId, closed: true };
    }

    case "navigate": {
      const tabId = await resolveTargetTabId(params.tabId);
      const navAction = params.action || "goto";
      if (navAction === "goto") {
        if (typeof params.url !== "string" || !params.url.trim()) throw new Error("url is required for goto");
        await chrome.tabs.update(tabId, { url: params.url.trim() });
      } else if (navAction === "back") {
        await chrome.tabs.goBack(tabId);
      } else if (navAction === "forward") {
        await chrome.tabs.goForward(tabId);
      } else if (navAction === "reload") {
        await chrome.tabs.reload(tabId);
      } else {
        throw new Error(`Unsupported navigate action: ${navAction}`);
      }
      const tab = params.waitUntilLoad !== false ? await waitForTabComplete(tabId) : await chrome.tabs.get(tabId);
      return { tabId, url: tab.url || "", title: tab.title || "" };
    }

    case "snapshot": {
      const tabId = await resolveTargetTabId(params.tabId);
      const snap = await evalInTab(tabId, snapshotScript(params.maxTextChars, params.maxElements), false);
      return { tabId, ...snap };
    }

    case "click": {
      const tabId = await resolveTargetTabId(params.tabId);
      let x = params.x;
      let y = params.y;
      if (typeof params.selector === "string" && params.selector.trim()) {
        const coords = await evalInTab(
          tabId,
          `(() => {
            const el = document.querySelector(${JSON.stringify(params.selector.trim())});
            if (!el) return null;
            el.scrollIntoView({ block: 'center', inline: 'center' });
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          })()`,
          false,
        );
        if (!coords) throw new Error(`Element not found for selector: ${params.selector}`);
        x = coords.x;
        y = coords.y;
      }
      if (typeof x !== "number" || typeof y !== "number") {
        throw new Error("Either selector or numeric (x, y) coordinates are required for click");
      }
      const button = params.button || "left";
      const clickCount = Number(params.clickCount) || 1;
      await sendCdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      for (let i = 1; i <= clickCount; i += 1) {
        await sendCdp(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount: i });
        await sendCdp(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount: i });
      }
      return { tabId, clicked: true, x: Math.round(x), y: Math.round(y), button, clickCount };
    }

    case "type": {
      const tabId = await resolveTargetTabId(params.tabId);
      if (typeof params.selector !== "string" || !params.selector.trim()) throw new Error("selector is required for type");
      if (typeof params.text !== "string") throw new Error("text is required for type");
      const clear = params.clear !== false;
      const focused = await evalInTab(
        tabId,
        `(() => {
          const el = document.querySelector(${JSON.stringify(params.selector.trim())});
          if (!el) return false;
          el.scrollIntoView({ block: 'center', inline: 'center' });
          el.focus();
          if (${Boolean(clear)}) {
            if ('value' in el) {
              const proto = el.tagName === 'TEXTAREA'
                ? HTMLTextAreaElement.prototype
                : HTMLInputElement.prototype;
              const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
              if (setter) setter.call(el, '');
              else el.value = '';
              el.dispatchEvent(new Event('input', { bubbles: true }));
            } else if (el.isContentEditable) {
              el.textContent = '';
            }
          }
          return true;
        })()`,
        false,
      );
      if (!focused) throw new Error(`Element not found for selector: ${params.selector}`);
      if (params.text.length > 0) {
        await sendCdp(tabId, "Input.insertText", { text: params.text });
      }
      if (params.submit) {
        await dispatchKey(tabId, "Enter");
      }
      return { tabId, typed: true, length: params.text.length, submitted: Boolean(params.submit) };
    }

    case "press_key": {
      const tabId = await resolveTargetTabId(params.tabId);
      if (typeof params.key !== "string" || !params.key) throw new Error("key is required");
      await dispatchKey(tabId, params.key, Array.isArray(params.modifiers) ? params.modifiers : []);
      return { tabId, key: params.key };
    }

    case "wait_for": {
      const tabId = await resolveTargetTabId(params.tabId);
      const timeoutMs = Math.min(60000, Math.max(100, Number(params.timeoutMs) || 10000));
      const state = params.state || "visible";
      const deadline = Date.now() + timeoutMs;
      const predicateExpr = `(() => {
        const selector = ${JSON.stringify(typeof params.selector === "string" ? params.selector.trim() : null)};
        const text = ${JSON.stringify(typeof params.text === "string" ? params.text : null)};
        const urlIncludes = ${JSON.stringify(typeof params.urlIncludes === "string" ? params.urlIncludes : null)};
        const targetState = ${JSON.stringify(state)};
        if (urlIncludes && !window.location.href.includes(urlIncludes)) return false;
        if (text && !(document.body?.innerText || '').includes(text)) return false;
        if (selector) {
          const el = document.querySelector(selector);
          if (targetState === 'attached') return Boolean(el);
          const visible = Boolean(el) && (() => {
            const s = window.getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0' && r.width > 0 && r.height > 0;
          })();
          if (targetState === 'visible') return visible;
          if (targetState === 'hidden') return !visible;
        }
        return Boolean(urlIncludes || text || selector);
      })()`;
      while (Date.now() < deadline) {
        const ok = await evalInTab(tabId, predicateExpr, false);
        if (ok) {
          const tab = await chrome.tabs.get(tabId);
          return { tabId, matched: true, url: tab.url || "" };
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error(`wait_for timed out after ${timeoutMs}ms`);
    }

    case "eval": {
      const tabId = await resolveTargetTabId(params.tabId);
      if (typeof params.expression !== "string") throw new Error("expression is required");
      const value = await evalInTab(tabId, params.expression, params.awaitPromise !== false);
      return { tabId, value };
    }

    case "screenshot": {
      const tabId = await resolveTargetTabId(params.tabId);
      const format = params.format === "jpeg" ? "jpeg" : "png";
      const cdpParams = {
        format,
        ...(format === "jpeg" && typeof params.quality === "number" ? { quality: params.quality } : {}),
        ...(params.fullPage ? { captureBeyondViewport: true } : {}),
      };
      if (params.fullPage) {
        const metrics = await sendCdp(tabId, "Page.getLayoutMetrics");
        const contentSize = metrics?.cssContentSize || metrics?.contentSize;
        if (contentSize) {
          cdpParams.clip = {
            x: 0,
            y: 0,
            width: Math.ceil(contentSize.width),
            height: Math.ceil(contentSize.height),
            scale: 1,
          };
        }
      }
      const res = await sendCdp(tabId, "Page.captureScreenshot", cdpParams);
      return {
        tabId,
        format,
        mimeType: `image/${format}`,
        data: res.data,
      };
    }

    case "console_logs": {
      const tabId = await resolveTargetTabId(params.tabId);
      const state = getOrCreateTabState(tabId);
      const level = params.level || "all";
      const limit = Math.min(500, Math.max(1, Number(params.limit) || 100));
      const filtered = level === "all"
        ? state.consoleLogs
        : state.consoleLogs.filter((entry) => entry.level === level);
      const entries = filtered.slice(-limit);
      if (params.clear) state.consoleLogs = [];
      return { tabId, count: entries.length, totalBuffered: state.consoleLogs.length, entries };
    }

    case "network_requests": {
      const tabId = await resolveTargetTabId(params.tabId);
      const state = getOrCreateTabState(tabId);
      const limit = Math.min(500, Math.max(1, Number(params.limit) || 100));
      let entries = Array.from(state.networkRequests.values());
      if (typeof params.urlIncludes === "string" && params.urlIncludes) {
        entries = entries.filter((e) => typeof e.url === "string" && e.url.includes(params.urlIncludes));
      }
      if (params.onlyFailed) {
        entries = entries.filter((e) => e.failed || (typeof e.status === "number" && e.status >= 400));
      }
      const sliced = entries.slice(-limit);
      if (params.clear) state.networkRequests.clear();
      return { tabId, count: sliced.length, totalBuffered: state.networkRequests.size, entries: sliced };
    }

    case "network_body": {
      const tabId = await resolveTargetTabId(params.tabId);
      if (typeof params.requestId !== "string" || !params.requestId) throw new Error("requestId is required");
      const maxBytes = Math.min(1048576, Math.max(1, Number(params.maxBytes) || 100000));
      const res = await sendCdp(tabId, "Network.getResponseBody", { requestId: params.requestId });
      const body = typeof res?.body === "string" ? res.body : "";
      const truncated = body.length > maxBytes;
      return {
        tabId,
        requestId: params.requestId,
        base64Encoded: Boolean(res?.base64Encoded),
        truncated,
        body: truncated ? body.slice(0, maxBytes) : body,
      };
    }

    case "cdp": {
      const tabId = await resolveTargetTabId(params.tabId);
      if (typeof params.method !== "string" || !params.method.trim()) throw new Error("method is required");
      const result = await sendCdp(tabId, params.method.trim(), params.params || {});
      return { tabId, method: params.method.trim(), result: result ?? null };
    }

    default:
      throw new Error(`Unknown action: ${action}`);
  }
}

function stopTimers() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connect();
  }, reconnectDelayMs);
  reconnectDelayMs = Math.min(reconnectDelayMs * 2, 15000);
}

async function autoPair(port) {
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/pair`, {
      method: "POST",
      headers: {
        "X-Kxmd-Extension-Id": chrome.runtime.id,
      },
    });
    if (!resp.ok) {
      let reason = `HTTP ${resp.status}`;
      try {
        const body = await resp.json();
        if (body?.error) reason = body.error;
      } catch {
        // Ignore JSON parse error.
      }
      lastError = `Auto-pairing refused (${reason})`;
      return "";
    }
    const data = await resp.json();
    if (data?.ok && typeof data.token === "string" && data.token.trim()) {
      const token = data.token.trim();
      await chrome.storage.local.set({ token });
      lastError = "";
      return token;
    }
  } catch {
    lastError = `Waiting for KXMD relay on 127.0.0.1:${port}...`;
  }
  return "";
}

function disconnectNative() {
  if (nativePort) {
    try {
      nativePort.disconnect();
    } catch {
      // Ignore disconnect error.
    }
    nativePort = null;
  }
  if (activeTransport === "native") {
    activeTransport = "none";
  }
}

function connectNativeHost(cfg) {
  if (typeof chrome?.runtime?.connectNative !== "function") {
    return false;
  }
  disconnectNative();
  try {
    const port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    nativePort = port;
    activeTransport = "native";
    lastError = "";
    reconnectDelayMs = 1000;

    port.onMessage.addListener(async (msg) => {
      if (msg?.type === "call" && typeof msg.id === "string" && typeof msg.action === "string") {
        try {
          const result = await handleAction(msg.action, msg.params || {});
          port.postMessage({ type: "response", id: msg.id, ok: true, result });
        } catch (err) {
          port.postMessage({
            type: "response",
            id: msg.id,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    });

    port.onDisconnect.addListener(() => {
      const errMsg = chrome.runtime?.lastError?.message || "Native host disconnected";
      if (nativePort === port) {
        nativePort = null;
        if (activeTransport === "native") activeTransport = "none";
        lastError = errMsg;
        if (cfg.transportMode === "auto") {
          void connectWebSocket(cfg, true);
        } else {
          scheduleReconnect();
        }
      }
    });

    port.postMessage({
      type: "hello",
      role: "extension",
      profileId: cfg.profileId,
      version: "0.2.0",
      attachedTabCount: attachedTabs.size,
    });
    return true;
  } catch (err) {
    nativePort = null;
    if (activeTransport === "native") activeTransport = "none";
    lastError = err instanceof Error ? err.message : String(err);
    return false;
  }
}

async function connectWebSocket(cfg, allowPairRetry = true) {
  let token = cfg.token;
  let pairedFresh = false;
  if (!token) {
    token = await autoPair(cfg.wsPort);
    pairedFresh = Boolean(token);
  }
  if (!token) {
    scheduleReconnect();
    return;
  }

  const url = `ws://127.0.0.1:${cfg.wsPort}/?role=extension&token=${encodeURIComponent(token)}&profile=${encodeURIComponent(cfg.profileId)}`;
  let opened = false;
  try {
    const socket = new WebSocket(url);
    ws = socket;

    socket.onopen = () => {
      opened = true;
      wsConnected = true;
      activeTransport = "websocket";
      lastError = "";
      reconnectDelayMs = 1000;
      socket.send(
        JSON.stringify({
          type: "hello",
          role: "extension",
          profileId: cfg.profileId,
          version: "0.2.0",
          attachedTabCount: attachedTabs.size,
        }),
      );
      heartbeatTimer = setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
        }
      }, 20000);
    };

    socket.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.type === "call" && typeof msg.id === "string" && typeof msg.action === "string") {
        try {
          const result = await handleAction(msg.action, msg.params || {});
          socket.send(JSON.stringify({ type: "response", id: msg.id, ok: true, result }));
        } catch (err) {
          socket.send(
            JSON.stringify({
              type: "response",
              id: msg.id,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      }
    };

    socket.onerror = () => {
      lastError = `Could not reach KXMD relay on ws://127.0.0.1:${cfg.wsPort}`;
    };

    socket.onclose = (ev) => {
      if (ws === socket) {
        ws = null;
        wsConnected = false;
        if (activeTransport === "websocket") activeTransport = "none";
        stopTimers();
        if (!opened && allowPairRetry && !pairedFresh) {
          void (async () => {
            const refreshed = await autoPair(cfg.wsPort);
            if (refreshed) {
              await connectWebSocket({ ...cfg, token: refreshed }, false);
            } else {
              scheduleReconnect();
            }
          })();
          return;
        }
        if (ev.code === 1008 || ev.code === 4003) {
          lastError = ev.reason || "Rejected by KXMD relay";
        }
        scheduleReconnect();
      }
    };
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    scheduleReconnect();
  }
}

export async function connect(allowPairRetry = true) {
  stopTimers();
  await ensureRehydrated();
  if (ws) {
    try {
      ws.close();
    } catch {
      // Ignore close error.
    }
    ws = null;
  }
  wsConnected = false;
  disconnectNative();

  const cfg = await getConfig();
  if (cfg.transportMode === "native" || cfg.transportMode === "auto") {
    const connected = connectNativeHost(cfg);
    if (connected) return;
    if (cfg.transportMode === "native") {
      scheduleReconnect();
      return;
    }
  }

  await connectWebSocket(cfg, allowPairRetry);
}

function handleRuntimeMessage(message, _sender, sendResponse) {
  (async () => {
    await ensureRehydrated();
    if (message?.type === "getState") {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const status = await getStatusSnapshot();
      const cfg = await getConfig();
      return {
        ...status,
        profileId: cfg.profileId,
        transportMode: cfg.transportMode,
        activeTransport,
        wsPort: cfg.wsPort,
        tokenSet: Boolean(cfg.token),
        activeTab: activeTab
          ? {
              tabId: activeTab.id,
              title: activeTab.title || "",
              url: activeTab.url || "",
              attached: typeof activeTab.id === "number" ? attachedTabs.has(activeTab.id) : false,
            }
          : null,
      };
    }
    if (message?.type === "saveConfig") {
      await chrome.storage.local.set({
        wsPort: Number(message.wsPort) || DEFAULT_PORT,
        token: typeof message.token === "string" ? message.token.trim() : "",
        allowRemoteAttach: Boolean(message.allowRemoteAttach),
        transportMode: normalizeTransportMode(message.transportMode),
      });
      await connect();
      return { ok: true };
    }
    if (message?.type === "setAllowRemoteAttach") {
      await chrome.storage.local.set({ allowRemoteAttach: Boolean(message.allowRemoteAttach) });
      return { ok: true };
    }
    if (message?.type === "attachTab") {
      return await attachTab(message.tabId);
    }
    if (message?.type === "detachTab") {
      return await detachTab(message.tabId);
    }
    if (message?.type === "reconnect") {
      await connect();
      return { ok: true };
    }
    return { ok: false, error: "Unknown popup message" };
  })()
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  return true;
}

export function registerExtensionListeners() {
  if (listenersRegistered) return;
  listenersRegistered = true;
  chrome.debugger.onEvent.addListener(handleDebuggerEvent);
  chrome.debugger.onDetach.addListener(handleDebuggerDetach);
  chrome.tabs.onRemoved.addListener(handleTabRemoved);
  chrome.runtime.onMessage.addListener(handleRuntimeMessage);
  chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 1 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== KEEPALIVE_ALARM) return;
    void (async () => {
      await ensureRehydrated();
      if (!nativePort && (!ws || ws.readyState !== WebSocket.OPEN)) {
        await connect();
      }
    })();
  });
  chrome.runtime.onInstalled.addListener(() => {
    void (async () => {
      await ensureRehydrated();
      await connect();
    })();
  });
  chrome.runtime.onStartup.addListener(() => {
    void (async () => {
      await ensureRehydrated();
      await connect();
    })();
  });
}

const IS_EXTENSION_ENV = typeof chrome !== "undefined" && Boolean(chrome?.runtime?.id);
if (IS_EXTENSION_ENV) {
  registerExtensionListeners();
  void connect();
}
