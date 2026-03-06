/* global Peer */

const IDLE_TIMEOUT_MS = 20 * 60 * 1000;
const ROOM_PREFIX = "finger-";
const CODE_REGEX = /^[A-Z0-9]{6}$/;
const PAGE_STATE_POLL_MS = 200;
const HOST_SNAPSHOT_MS = 1000;
const RECONCILE_MS = 500;
const HARD_SEEK_THRESHOLD_SEC = 2.5;
const PLAYING_ALLOWED_LAG_SEC = 2.0;
const PLAYING_ALLOWED_LEAD_SEC = 0.5;
const PAUSED_SEEK_THRESHOLD_SEC = 0.35;
const RECONCILE_SEEK_COOLDOWN_MS = 1500;
const PROBE_INTERVAL_MS = 2000;
const RTT_EWMA_ALPHA = 0.25;
const DELAY_SAFETY_MS = 60;
const DELAY_MIN_MS = 80;
const DELAY_MAX_MS = 1200;
const NO_SAMPLE_WARMUP_MAX_MS = 300;

const state = {
  sessionState: "idle",
  role: null,
  code: null,
  peer: null,
  conn: null,
  peerConnected: false,
  seq: 0,
  lastRemoteSeq: 0,
  lastActivityAt: Date.now(),
  localAdState: false,
  remoteAdState: false,
  adLocked: false,
  mediaReady: false,
  lastError: null,
  pagePlayerState: null,
  hostSyncState: null,
  latencyRttMs: null,
  latencyDelayMs: null,
  latencyReady: false,
  pendingPlayStartAtMs: null
};

let videoEl = null;
let remoteApplyInProgress = false;
let seekDebounceTimer = null;
let suppressLocalEventsUntil = 0;
let lastReconcileSeekAt = 0;
let probeTimer = null;
let pendingPlayTimer = null;
const pendingPings = new Map();

boot();

function injectPageBridge() {
  const script = document.createElement("script");
  script.src = chrome.runtime.getURL("peacock_injected.js");
  script.async = false;
  (document.head || document.documentElement).appendChild(script);
  script.remove();
}

function requestPageState() {
  window.postMessage({ type: "FINGER_TO_PAGE", kind: "GetState" }, "*");
}

function onPageBridgeMessage(event) {
  if (event.source !== window || !event.data || event.data.type !== "FINGER_FROM_PAGE") return;
  if (event.data.kind !== "UpdateState") return;
  state.pagePlayerState = {
    playbackPosition: Number(event.data.playbackPosition) || 0,
    duration: Number(event.data.duration) || 0,
    playerState: event.data.playerState || "Buffering",
    updatedAt: Number(event.data.updatedAt) || Date.now()
  };
}

function boot() {
  injectPageBridge();
  window.addEventListener("message", onPageBridgeMessage);
  bindToBestVideo();

  const observer = new MutationObserver(() => {
    if (!videoEl || !document.contains(videoEl)) {
      bindToBestVideo();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  setInterval(() => {
    requestPageState();
  }, PAGE_STATE_POLL_MS);

  setInterval(() => {
    if (state.sessionState !== "idle" && Date.now() - state.lastActivityAt > IDLE_TIMEOUT_MS) {
      endSession("Session expired after 20 minutes of inactivity.");
      return;
    }

    sendSnapshot();
    evaluateAdState();
  }, HOST_SNAPSHOT_MS);

  setInterval(() => {
    reconcileToHostState();
  }, RECONCILE_MS);

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    handleMessage(message)
      .then((res) => sendResponse(res))
      .catch((err) => {
        state.lastError = err && err.message ? err.message : "Unexpected error";
        sendResponse({ ok: false, error: state.lastError });
      });

    return true;
  });
}

async function handleMessage(message) {
  if (!message || typeof message !== "object") return { ok: false };

  switch (message.type) {
    case "GET_STATUS":
      return { ok: true, status: getStatus() };
    case "CREATE_ROOM":
      await startHost();
      return { ok: true, status: getStatus() };
    case "JOIN_ROOM":
      await joinRoom(message.code);
      return { ok: true, status: getStatus() };
    case "LEAVE_ROOM":
      endSession("You left the room.");
      return { ok: true, status: getStatus() };
    default:
      return { ok: false, error: "Unknown message type" };
  }
}

async function startHost() {
  if (!isMediaReady()) {
    throw new Error("Open a Peacock playback tab, then try again.");
  }

  resetSessionState();
  state.role = "host";
  state.sessionState = "connecting";
  touchActivity();

  let attempts = 0;
  while (attempts < 5) {
    attempts += 1;
    const code = generateCode();
    try {
      await createHostPeer(code);
      state.code = code;
      state.lastError = null;
      return;
    } catch (err) {
      if (!String((err && err.message) || "").includes("unavailable-id")) {
        throw err;
      }
    }
  }

  throw new Error("Could not allocate a room code. Try again.");
}

async function joinRoom(rawCode) {
  if (!isMediaReady()) {
    throw new Error("Open a Peacock playback tab, then try again.");
  }

  const code = normalizeCode(rawCode);
  if (!CODE_REGEX.test(code)) {
    throw new Error("Code must be 6 letters/numbers.");
  }

  resetSessionState();
  state.role = "guest";
  state.code = code;
  state.sessionState = "connecting";
  touchActivity();

  await createGuestPeerAndConnect(code);
  state.lastError = null;
}

function resetSessionState() {
  clearPendingPlay();
  stopLatencyProbes();
  pendingPings.clear();
  state.sessionState = "idle";
  state.role = null;
  state.code = null;
  state.peerConnected = false;
  state.seq = 0;
  state.lastRemoteSeq = 0;
  state.localAdState = false;
  state.remoteAdState = false;
  state.adLocked = false;
  state.hostSyncState = null;
  state.latencyRttMs = null;
  state.latencyDelayMs = null;
  state.latencyReady = false;
  state.pendingPlayStartAtMs = null;
}

function endSession(reason) {
  clearPendingPlay();
  safeCloseConn();
  safeDestroyPeer();
  resetSessionState();
  state.lastError = reason || null;
  setSyncLock(false);
}

function createHostPeer(code) {
  return new Promise((resolve, reject) => {
    safeDestroyPeer();

    const peerId = `${ROOM_PREFIX}${code}`;
    const peer = new Peer(peerId, peerOptions());
    state.peer = peer;

    let settled = false;
    const settleResolve = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const settleReject = (err) => {
      if (settled) return;
      settled = true;
      safeDestroyPeer();
      reject(err);
    };

    peer.on("open", () => {
      touchActivity();
      state.sessionState = "waiting_peer";
      settleResolve();
    });

    peer.on("connection", (conn) => {
      if (state.conn && state.conn.open) {
        conn.close();
        return;
      }
      attachConnection(conn);
    });

    peer.on("error", (err) => {
      if (!settled) {
        settleReject(err);
        return;
      }
      state.lastError = err.message || "Peer error";
    });
  });
}

function createGuestPeerAndConnect(code) {
  return new Promise((resolve, reject) => {
    safeDestroyPeer();

    const peer = new Peer(undefined, peerOptions());
    state.peer = peer;

    let settled = false;
    const settleResolve = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const settleReject = (err) => {
      if (settled) return;
      settled = true;
      safeDestroyPeer();
      reject(err);
    };

    peer.on("open", () => {
      const conn = peer.connect(`${ROOM_PREFIX}${code}`, { reliable: true });
      attachConnection(conn, settleResolve, settleReject);
    });

    peer.on("error", (err) => {
      if (!settled) {
        settleReject(err);
        return;
      }
      state.lastError = err.message || "Peer error";
    });
  });
}

function attachConnection(conn, onOpenResolve, onOpenReject) {
  state.conn = conn;

  conn.on("open", () => {
    state.peerConnected = true;
    state.sessionState = "connected";
    touchActivity();
    startLatencyProbes();
    sendSnapshot();
    if (onOpenResolve) onOpenResolve();
  });

  conn.on("data", (data) => {
    touchActivity();
    handlePeerData(data);
  });

  conn.on("error", (err) => {
    state.lastError = err.message || "Connection error";
    if (onOpenReject) onOpenReject(err);
  });

  conn.on("close", () => {
    clearPendingPlay();
    stopLatencyProbes();
    pendingPings.clear();
    state.latencyRttMs = null;
    state.latencyDelayMs = null;
    state.latencyReady = false;
    state.peerConnected = false;
    if (state.sessionState !== "idle") state.sessionState = "waiting_peer";
  });
}

function handlePeerData(packet) {
  if (!packet || packet.v !== 1 || packet.roomCode !== state.code) return;

  if (packet.kind === "PING") {
    const pingId = packet.data && packet.data.pingId ? String(packet.data.pingId) : "";
    const sentAtMs = Number(packet.data && packet.data.sentAtMs) || Number(packet.sentAt) || Date.now();
    sendPeer("PONG", { pingId, echoedSentAtMs: sentAtMs });
    return;
  }

  if (packet.kind === "PONG") {
    recordLatencySample(packet.data || {}, Number(packet.sentAt) || Date.now());
    return;
  }

  if (packet.kind === "AD_STATE") {
    state.remoteAdState = Boolean(packet.data && packet.data.adState);
    updateAdLock();
    return;
  }

  if (packet.kind === "CONTROL_PLAY" || packet.kind === "CONTROL_PAUSE" || packet.kind === "CONTROL_SEEK" || packet.kind === "STATE_SNAPSHOT") {
    applyRemoteEvent({
      kind: packet.kind,
      payload: packet.data || {},
      seq: Number(packet.seq) || 0,
      senderRole: packet.senderRole || "unknown",
      sentAt: Number(packet.sentAt) || Date.now()
    });
  }
}

function sendPeer(kind, data = {}, sentAt) {
  if (!state.conn || !state.conn.open || !state.code) return;

  state.conn.send({
    v: 1,
    roomCode: state.code,
    senderRole: state.role,
    seq: ++state.seq,
    sentAt: sentAt || Date.now(),
    kind,
    data
  });
}

function bindToBestVideo() {
  const candidates = Array.from(document.querySelectorAll("video"));
  if (candidates.length === 0) return;

  const best = candidates.sort((a, b) => videoScore(b) - videoScore(a))[0];
  if (best === videoEl) return;

  if (videoEl) unbindVideo(videoEl);
  videoEl = best;
  bindVideo(videoEl);
  state.mediaReady = isMediaReady();
}

function videoScore(video) {
  const area = (video.videoWidth || 0) * (video.videoHeight || 0);
  return area + (video.readyState >= 2 ? 100000 : 0);
}

function bindVideo(video) {
  video.addEventListener("play", onLocalPlay);
  video.addEventListener("pause", onLocalPause);
  video.addEventListener("seeking", onLocalSeek);
  video.addEventListener("loadedmetadata", onMediaReady);
  video.addEventListener("canplay", onMediaReady);
}

function unbindVideo(video) {
  video.removeEventListener("play", onLocalPlay);
  video.removeEventListener("pause", onLocalPause);
  video.removeEventListener("seeking", onLocalSeek);
  video.removeEventListener("loadedmetadata", onMediaReady);
  video.removeEventListener("canplay", onMediaReady);
}

function onMediaReady() {
  state.mediaReady = isMediaReady();
}

function onLocalPlay() {
  if (remoteApplyInProgress || state.adLocked || Date.now() < suppressLocalEventsUntil) return;
  if (state.role === "host" && state.peerConnected) {
    void scheduleHostDelayedPlay();
    return;
  }
  emitLocalEvent("CONTROL_PLAY", {
    ...buildNormalizedPayload(videoEl),
    paused: false
  });
}

function onLocalPause() {
  if (remoteApplyInProgress || state.adLocked || Date.now() < suppressLocalEventsUntil) return;
  clearPendingPlay();
  emitLocalEvent("CONTROL_PAUSE", {
    ...buildNormalizedPayload(videoEl),
    paused: true
  });
}

function onLocalSeek() {
  if (remoteApplyInProgress || state.adLocked || !videoEl || Date.now() < suppressLocalEventsUntil) return;
  clearPendingPlay();

  if (seekDebounceTimer) clearTimeout(seekDebounceTimer);
  seekDebounceTimer = setTimeout(() => {
    if (!videoEl) return;
    emitLocalEvent("CONTROL_SEEK", {
      ...buildNormalizedPayload(videoEl),
      paused: Boolean(videoEl.paused)
    });
  }, 150);
}

function emitLocalEvent(kind, payload) {
  touchActivity();
  if (state.peerConnected && !state.adLocked) {
    sendPeer(kind, payload, Date.now());
  }
}

async function scheduleHostDelayedPlay() {
  if (!videoEl || state.role !== "host" || !state.peerConnected || state.adLocked) return;

  clearPendingPlay();

  const local = getPlaybackSnapshot();
  if (!local) return;

  suppressLocalEventsUntil = Date.now() + 700;
  videoEl.pause();

  let delayMs = computeAutoDelayMs();
  if (!Number.isFinite(delayMs)) {
    await waitForLatencySample(NO_SAMPLE_WARMUP_MAX_MS);
    delayMs = computeAutoDelayMs();
  }
  if (!Number.isFinite(delayMs)) delayMs = 0;

  const executeAtMs = Date.now() + delayMs;
  schedulePendingPlay(executeAtMs, local.time, true);

  emitLocalEvent("CONTROL_PLAY", {
    ...buildNormalizedPayload(videoEl),
    paused: false,
    state: "playing",
    time: local.time,
    baseTimeSec: local.time,
    executeAtMs,
    delayMsUsed: delayMs
  });
}

function scheduleGuestPlayFromHost(payload) {
  if (!videoEl) return;
  const executeAtMs = Number(payload && payload.executeAtMs) || Date.now();
  const baseTime = Number(payload && payload.baseTimeSec);
  const fallbackTime = resolveRawRemoteTime(payload);
  const targetBaseTime = Number.isFinite(baseTime) ? baseTime : fallbackTime;
  if (!Number.isFinite(targetBaseTime)) return;
  schedulePendingPlay(executeAtMs, targetBaseTime, false);
}

function schedulePendingPlay(executeAtMs, baseTimeSec, isHostSchedule) {
  clearPendingPlay();
  state.pendingPlayStartAtMs = executeAtMs;
  const waitMs = Math.max(0, executeAtMs - Date.now());

  pendingPlayTimer = setTimeout(() => {
    pendingPlayTimer = null;
    state.pendingPlayStartAtMs = null;
    if (!videoEl || state.adLocked) return;

    const targetTime = Math.max(0, baseTimeSec + Math.max(0, Date.now() - executeAtMs) / 1000);
    setPlaybackTime(targetTime);
    suppressLocalEventsUntil = Date.now() + 700;
    videoEl.play().catch(() => {});
    if (isHostSchedule) sendSnapshot();
  }, waitMs);
}

function clearPendingPlay() {
  if (pendingPlayTimer) clearTimeout(pendingPlayTimer);
  pendingPlayTimer = null;
  state.pendingPlayStartAtMs = null;
}

function applyRemoteEvent(message) {
  if (!videoEl || state.adLocked) return;

  if (message.seq > 0) {
    if (message.seq <= state.lastRemoteSeq) return;
    state.lastRemoteSeq = message.seq;
  }

  remoteApplyInProgress = true;
  try {
    switch (message.kind) {
      case "CONTROL_PLAY":
        if (state.role === "guest" && message.senderRole === "host") {
          scheduleGuestPlayFromHost(message.payload || {});
          break;
        }
        clearPendingPlay();
        applyRemoteControl(message.payload, message.senderRole, message.sentAt, message.kind);
        videoEl.play().catch(() => {});
        if (state.role === "host") sendSnapshot();
        break;
      case "CONTROL_PAUSE":
        if (state.role === "guest") {
          if (message.senderRole === "host") clearPendingPlay();
          break;
        }
        clearPendingPlay();
        applyRemoteControl(message.payload, message.senderRole, message.sentAt, message.kind);
        videoEl.pause();
        if (state.role === "host") sendSnapshot();
        break;
      case "CONTROL_SEEK":
        // Guest follows host snapshots/reconcile loop only (host-authoritative model).
        if (state.role === "guest") break;
        clearPendingPlay();
        applyRemoteControl(message.payload, message.senderRole, message.sentAt, message.kind);
        if (state.role === "host") sendSnapshot();
        break;
      case "STATE_SNAPSHOT":
        applySnapshot(message.payload || {}, message.senderRole, message.sentAt);
        break;
      default:
        break;
    }
  } finally {
    setTimeout(() => {
      remoteApplyInProgress = false;
    }, 0);
  }
}

function applyRemoteControl(payload, senderRole, sentAtMs, kind) {
  void senderRole;
  void sentAtMs;
  void kind;
  const targetTime = resolveRawRemoteTime(payload);

  if (Number.isFinite(targetTime)) {
    setPlaybackTime(targetTime);
  }
}

function applySnapshot(snapshot, senderRole, sentAtMs) {
  void sentAtMs;
  if (!videoEl || snapshot.adState) return;
  if (!(state.role === "guest" && senderRole === "host")) return;
  state.hostSyncState = {
    lastKnownTime: Number(snapshot.lastKnownTime),
    lastKnownTimeUpdatedAt: Number(snapshot.lastKnownTimeUpdatedAt),
    state: String(snapshot.state || ""),
    adState: Boolean(snapshot.adState)
  };
  reconcileToHostState();
}

function sendSnapshot() {
  if (!videoEl || !state.peerConnected || state.role !== "host") return;
  const local = getPlaybackSnapshot();
  if (!local) return;

  sendPeer("STATE_SNAPSHOT", {
    lastKnownTime: local.time,
    lastKnownTimeUpdatedAt: Date.now(),
    state: local.playbackState,
    adState: state.localAdState,
    mediaReady: isMediaReady()
  });
}

function evaluateAdState() {
  if (!videoEl || !isMediaReady()) return;
  const inAdCountdown = isPeacockCountdownVisible();
  if (inAdCountdown === state.localAdState) return;

  state.localAdState = inAdCountdown;
  touchActivity();
  if (state.peerConnected) sendPeer("AD_STATE", { adState: inAdCountdown });
  updateAdLock();

  // Teleparty-style behavior: immediately re-sync once countdown/ad ends.
  if (!inAdCountdown) sendSnapshot();
}

function startLatencyProbes() {
  stopLatencyProbes();
  pendingPings.clear();
  state.latencyRttMs = null;
  state.latencyDelayMs = null;
  state.latencyReady = false;
  if (state.role !== "host" || !state.peerConnected) return;

  sendLatencyPing();
  probeTimer = setInterval(() => {
    sendLatencyPing();
  }, PROBE_INTERVAL_MS);
}

function stopLatencyProbes() {
  if (!probeTimer) return;
  clearInterval(probeTimer);
  probeTimer = null;
}

function sendLatencyPing() {
  if (state.role !== "host" || !state.peerConnected) return;
  const now = Date.now();
  const pingId = `${now}-${Math.random().toString(36).slice(2, 8)}`;
  pendingPings.set(pingId, now);
  pruneStalePings();
  sendPeer("PING", { pingId, sentAtMs: now }, now);
}

function pruneStalePings() {
  const cutoff = Date.now() - 15000;
  for (const [pingId, sentAtMs] of pendingPings.entries()) {
    if (sentAtMs < cutoff) pendingPings.delete(pingId);
  }
}

function recordLatencySample(data, fallbackSentAtMs) {
  if (state.role !== "host") return;

  const pingId = data && data.pingId ? String(data.pingId) : "";
  const echoedSentAtMs = Number(data && data.echoedSentAtMs);
  const sentAtMsFromId = pingId ? pendingPings.get(pingId) : null;
  if (pingId) pendingPings.delete(pingId);

  let sentAtMs = Number.isFinite(sentAtMsFromId) ? sentAtMsFromId : echoedSentAtMs;
  if (!Number.isFinite(sentAtMs)) sentAtMs = fallbackSentAtMs;
  const rtt = Date.now() - sentAtMs;
  if (!Number.isFinite(rtt) || rtt < 0 || rtt > 10000) return;

  const prev = state.latencyRttMs;
  state.latencyRttMs = Number.isFinite(prev) ? prev + RTT_EWMA_ALPHA * (rtt - prev) : rtt;
  state.latencyReady = true;
  state.latencyDelayMs = computeAutoDelayMs();
}

function computeAutoDelayMs() {
  if (!Number.isFinite(state.latencyRttMs)) return null;
  const delay = state.latencyRttMs / 2 + DELAY_SAFETY_MS;
  return Math.round(Math.min(DELAY_MAX_MS, Math.max(DELAY_MIN_MS, delay)));
}

async function waitForLatencySample(maxWaitMs) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    if (state.latencyReady) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return state.latencyReady;
}

function updateAdLock() {
  const next = state.localAdState || state.remoteAdState;
  if (state.adLocked === next) return;
  setSyncLock(next);
}

function setSyncLock(locked) {
  state.adLocked = Boolean(locked);
  if (state.adLocked) clearPendingPlay();
}

function getStatus() {
  state.mediaReady = isMediaReady();
  return {
    sessionState: state.sessionState,
    role: state.role,
    code: state.code,
    peerConnected: state.peerConnected,
    adLocked: state.adLocked,
    lastError: state.lastError,
    mediaReady: state.mediaReady,
    latencyRttMs: Number.isFinite(state.latencyRttMs) ? Math.round(state.latencyRttMs) : null,
    latencyDelayMs: Number.isFinite(state.latencyDelayMs) ? Math.round(state.latencyDelayMs) : null,
    latencyReady: Boolean(state.latencyReady),
    pendingPlayStartAtMs: Number.isFinite(state.pendingPlayStartAtMs) ? state.pendingPlayStartAtMs : null
  };
}

function normalizeCode(code) {
  return String(code || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function generateCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 6; i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function peerOptions() {
  return {
    host: "0.peerjs.com",
    secure: true,
    port: 443,
    path: "/",
    debug: 1
  };
}

function buildNormalizedPayload(video) {
  const snap = getPlaybackSnapshot();
  const currentTime = snap ? snap.time : Number(video.currentTime) || 0;
  return {
    time: currentTime,
    duration: Number(video.duration) || 0,
    state: snap ? snap.playbackState : "paused"
  };
}

function resolveRawRemoteTime(payload) {
  const t = Number(payload && (payload.time ?? payload.currentTime));
  return Number.isFinite(t) ? t : NaN;
}

function getPlaybackSnapshot() {
  const fallbackState = !videoEl
    ? "loading"
    : videoEl.readyState < 2
      ? "loading"
      : videoEl.paused
        ? "paused"
        : "playing";

  const page = state.pagePlayerState;
  if (page && Number.isFinite(page.playbackPosition) && Date.now() - page.updatedAt < 1500) {
    return {
      time: page.playbackPosition,
      // Trust internal position, but keep state from the real media element to avoid oscillation.
      playbackState: fallbackState
    };
  }

  if (!videoEl) return null;
  return {
    time: Number(videoEl.currentTime) || 0,
    playbackState: fallbackState
  };
}

function setPlaybackTime(seconds) {
  const target = Math.max(0, Number(seconds) || 0);
  suppressLocalEventsUntil = Date.now() + 700;
  window.postMessage({ type: "FINGER_TO_PAGE", kind: "Seek", time: target }, "*");
  if (videoEl) videoEl.currentTime = target;
}

function reconcileToHostState() {
  if (!videoEl || state.role !== "guest" || !state.peerConnected || state.adLocked) return;
  const host = state.hostSyncState;
  if (!host) return;
  if (!Number.isFinite(host.lastKnownTime) || !Number.isFinite(host.lastKnownTimeUpdatedAt)) return;

  let targetTime = host.lastKnownTime;
  if (host.state === "playing") {
    targetTime += Math.max(0, Date.now() - host.lastKnownTimeUpdatedAt) / 1000;
  }

  const local = getPlaybackSnapshot();
  if (!local) return;
  const drift = targetTime - local.time;
  const now = Date.now();
  let shouldSeek = false;

  if (host.state === "paused") {
    shouldSeek = Math.abs(drift) > PAUSED_SEEK_THRESHOLD_SEC;
  } else if (host.state === "playing") {
    if (Math.abs(drift) > HARD_SEEK_THRESHOLD_SEC) {
      shouldSeek = true;
    } else if (drift < -PLAYING_ALLOWED_LEAD_SEC) {
      // Guest ran ahead of host; pull back.
      shouldSeek = true;
    } else if (drift > PLAYING_ALLOWED_LAG_SEC) {
      // Guest is too far behind host.
      shouldSeek = true;
    }
  }

  if (shouldSeek && now - lastReconcileSeekAt >= RECONCILE_SEEK_COOLDOWN_MS) {
    lastReconcileSeekAt = now;
    setPlaybackTime(targetTime);
  }

  if (host.state === "paused" && !videoEl.paused) {
    suppressLocalEventsUntil = Date.now() + 700;
    videoEl.pause();
  } else if (host.state === "playing" && videoEl.paused) {
    suppressLocalEventsUntil = Date.now() + 700;
    videoEl.play().catch(() => {});
  }
}

function isPeacockCountdownVisible() {
  const countdown = document.querySelector('[data-testid="countdown"]');
  if (!countdown) return false;
  return window.getComputedStyle(countdown).display !== "none";
}

function isMediaReady() {
  return Boolean(videoEl && videoEl.readyState >= 2);
}

function touchActivity() {
  state.lastActivityAt = Date.now();
}

function safeCloseConn() {
  if (!state.conn) return;
  try {
    state.conn.close();
  } catch (_) {
    // Ignore close failures.
  }
  state.conn = null;
}

function safeDestroyPeer() {
  if (!state.peer) return;
  try {
    state.peer.destroy();
  } catch (_) {
    // Ignore destroy failures.
  }
  state.peer = null;
}
