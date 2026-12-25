const statusPill = document.getElementById("status-pill");
const activeAttachBtn = document.getElementById("active-attach-btn");
const activeTitle = document.getElementById("active-title");
const activeUrl = document.getElementById("active-url");
const allowRemoteCheckbox = document.getElementById("allow-remote");
const profileIdEl = document.getElementById("profile-id");
const transportModeEl = document.getElementById("transport-mode");
const activeTransportEl = document.getElementById("active-transport");
const transportModeSelect = document.getElementById("transport-mode-select");
const attachedCount = document.getElementById("attached-count");
const attachedList = document.getElementById("attached-list");
const reconnectBtn = document.getElementById("reconnect-btn");
const configDetails = document.getElementById("config-details");
const wsPortInput = document.getElementById("ws-port");
const tokenInput = document.getElementById("token-input");
const saveConfigBtn = document.getElementById("save-config-btn");
const feedback = document.getElementById("feedback");

let currentState = null;

function showFeedback(text) {
  if (!text) {
    feedback.hidden = true;
    feedback.textContent = "";
    return;
  }
  feedback.hidden = false;
  feedback.textContent = text;
}

async function sendMessage(payload) {
  return await chrome.runtime.sendMessage(payload);
}

function render(state) {
  currentState = state;
  if (state.wsConnected || state.activeTransport === "native") {
    statusPill.textContent = "Connected";
    statusPill.className = "pill pill-ok";
  } else if (!state.tokenSet) {
    statusPill.textContent = "Waiting for KXMD";
    statusPill.className = "pill pill-warn";
  } else {
    statusPill.textContent = "Disconnected";
    statusPill.className = "pill pill-bad";
  }

  if (profileIdEl) profileIdEl.textContent = state.profileId || "-";
  const mode = state.transportMode || "auto";
  if (transportModeEl) transportModeEl.textContent = mode;
  if (transportModeSelect) transportModeSelect.value = mode;
  if (activeTransportEl) {
    const active = state.activeTransport || (state.wsConnected ? "websocket" : "none");
    activeTransportEl.textContent = active;
    activeTransportEl.className = active === "none" ? "pill pill-warn" : "pill pill-ok";
  }

  if (state.lastError && !state.wsConnected && state.activeTransport !== "native") {
    showFeedback(state.lastError);
  } else {
    showFeedback("");
  }

  wsPortInput.value = String(state.wsPort || 17339);
  allowRemoteCheckbox.checked = Boolean(state.allowRemoteAttach);

  if (state.activeTab && typeof state.activeTab.tabId === "number") {
    activeTitle.textContent = state.activeTab.title || "(untitled)";
    activeUrl.textContent = state.activeTab.url || "";
    activeAttachBtn.disabled = false;
    activeAttachBtn.textContent = state.activeTab.attached ? "Detach" : "Attach";
    activeAttachBtn.className = state.activeTab.attached ? "btn btn-ghost" : "btn btn-primary";
  } else {
    activeTitle.textContent = "No active tab";
    activeUrl.textContent = "";
    activeAttachBtn.disabled = true;
    activeAttachBtn.textContent = "Attach";
  }

  const tabs = Array.isArray(state.attachedTabs) ? state.attachedTabs : [];
  attachedCount.textContent = String(
    typeof state.attachedTabCount === "number" ? state.attachedTabCount : tabs.length,
  );
  attachedList.replaceChildren();

  if (tabs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "tab-url";
    empty.textContent = "No tabs currently attached.";
    attachedList.appendChild(empty);
    return;
  }

  for (const tab of tabs) {
    const item = document.createElement("div");
    item.className = "attached-item";

    const meta = document.createElement("div");
    meta.className = "attached-meta";

    const name = document.createElement("div");
    name.className = "attached-name";
    name.textContent = tab.title || tab.url || `Tab ${tab.tabId}`;

    const stats = document.createElement("div");
    stats.className = "attached-stats";
    stats.textContent = `log:${tab.consoleCount || 0} net:${tab.networkCount || 0}`;

    meta.append(name, stats);

    const detachBtn = document.createElement("button");
    detachBtn.className = "btn btn-ghost";
    detachBtn.textContent = "Detach";
    detachBtn.addEventListener("click", async () => {
      await sendMessage({ type: "detachTab", tabId: tab.tabId });
      await refresh();
    });

    item.append(meta, detachBtn);
    attachedList.appendChild(item);
  }
}

async function refresh() {
  const state = await sendMessage({ type: "getState" });
  render(state);
}

activeAttachBtn.addEventListener("click", async () => {
  if (!currentState?.activeTab?.tabId) return;
  const type = currentState.activeTab.attached ? "detachTab" : "attachTab";
  const res = await sendMessage({ type, tabId: currentState.activeTab.tabId });
  if (res?.error) showFeedback(res.error);
  await refresh();
});

allowRemoteCheckbox.addEventListener("change", async () => {
  await sendMessage({
    type: "setAllowRemoteAttach",
    allowRemoteAttach: allowRemoteCheckbox.checked,
  });
});

reconnectBtn.addEventListener("click", async () => {
  await sendMessage({ type: "reconnect" });
  setTimeout(() => void refresh(), 250);
});

saveConfigBtn.addEventListener("click", async () => {
  const stored = await chrome.storage.local.get({ token: "" });
  const enteredToken = tokenInput.value.trim();
  const tokenToSave = enteredToken || stored.token || "";
  await sendMessage({
    type: "saveConfig",
    wsPort: Number(wsPortInput.value) || 17339,
    token: tokenToSave,
    allowRemoteAttach: allowRemoteCheckbox.checked,
    transportMode: transportModeSelect?.value || "auto",
  });
  tokenInput.value = "";
  setTimeout(() => void refresh(), 250);
});

void refresh();
