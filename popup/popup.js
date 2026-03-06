const statusEl = document.getElementById("status");
const createRoomPanel = document.getElementById("createRoomPanel");
const joinRoomPanel = document.getElementById("joinRoomPanel");
const createRoomBtn = document.getElementById("createRoomBtn");
const joinRoomBtn = document.getElementById("joinRoomBtn");
const leaveRoomBtn = document.getElementById("leaveRoomBtn");
const roomCodeInput = document.getElementById("roomCodeInput");
const activeRoomEl = document.getElementById("activeRoom");
const roleLabel = document.getElementById("roleLabel");
const codeLabel = document.getElementById("codeLabel");

createRoomBtn.addEventListener("click", async () => {
  const res = await sendToPeacockTab({ type: "CREATE_ROOM" });
  if (!res.ok) {
    renderStatus({ lastError: res.error, noPeacockTab: res.noPeacockTab });
    return;
  }
  renderStatus(res.status || {});
});

joinRoomBtn.addEventListener("click", async () => {
  const code = roomCodeInput.value.trim().toUpperCase();
  if (!code) {
    renderStatus({ lastError: "Enter a room code first." });
    return;
  }

  const res = await sendToPeacockTab({ type: "JOIN_ROOM", code });
  if (!res.ok) {
    renderStatus({ lastError: res.error, noPeacockTab: res.noPeacockTab });
    return;
  }
  renderStatus(res.status || {});
});

leaveRoomBtn.addEventListener("click", async () => {
  const res = await sendToPeacockTab({ type: "LEAVE_ROOM" });
  if (!res.ok) {
    renderStatus({ lastError: res.error, noPeacockTab: res.noPeacockTab });
    return;
  }
  renderStatus(res.status || {});
});

setInterval(() => {
  refreshStatus();
}, 1200);

refreshStatus();

async function refreshStatus() {
  const res = await sendToPeacockTab({ type: "GET_STATUS" });
  if (!res.ok) {
    renderStatus({ lastError: res.error, noPeacockTab: res.noPeacockTab });
    return;
  }
  renderStatus(res.status || {});
}

function renderStatus(status) {
  const sessionState = status.sessionState || "idle";
  const hasSession = sessionState !== "idle";

  activeRoomEl.classList.toggle("hidden", !hasSession);
  createRoomPanel.classList.toggle("hidden", hasSession);
  joinRoomPanel.classList.toggle("hidden", hasSession);
  roleLabel.textContent = status.role || "-";
  codeLabel.textContent = status.code || "-";

  const lines = [];

  if (status.lastError) lines.push(status.lastError);
  if (status.noPeacockTab) lines.push("Open a Peacock playback tab, then retry.");

  if (sessionState === "idle") {
    lines.push("No active room.");
  } else if (sessionState === "connecting") {
    lines.push("Connecting...");
  } else if (sessionState === "waiting_peer") {
    lines.push("Room ready. Waiting for friend to join.");
  } else if (sessionState === "connected") {
    lines.push(status.peerConnected ? "Connected." : "Peer reconnecting...");
  }

  if (status.role === "host" && sessionState === "connected" && status.peerConnected) {
    if (status.latencyReady && Number.isFinite(status.latencyDelayMs)) {
      lines.push(`Auto start delay: ~${status.latencyDelayMs}ms.`);
    } else {
      lines.push("Measuring network delay...");
    }
  }

  if (Number.isFinite(status.pendingPlayStartAtMs) && status.pendingPlayStartAtMs > Date.now()) {
    lines.push("Starting playback shortly...");
  }

  if (status.adLocked) {
    lines.push("Ad break detected. Sync controls are temporarily locked.");
  }

  statusEl.textContent = lines.join(" ");
}

async function sendToPeacockTab(message) {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const activeTab = tabs[0];

  if (!activeTab || !activeTab.id || !isPeacockUrl(activeTab.url)) {
    return { ok: false, noPeacockTab: true, error: "Open Peacock in the active tab." };
  }

  return new Promise((resolve) => {
    chrome.tabs.sendMessage(activeTab.id, message, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: "Peacock page not ready. Refresh tab and retry." });
        return;
      }
      resolve(response || { ok: false, error: "No response from Peacock tab." });
    });
  });
}

function isPeacockUrl(url) {
  return typeof url === "string" && /https?:\/\/([^/]+\.)?peacocktv\.com\//i.test(url);
}
