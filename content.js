/* global Peer */

const IDLE_TIMEOUT_MS = 20 * 60 * 1000;
const ROOM_PREFIX = "finger-";
const CODE_REGEX = /^[A-Z0-9]{6}$/;

const state = {
  sessionState: "idle",
  role: null,
  code: null,
  peer: null,
  conn: null,
  peerConnected: false,
  seq: 0,
  lastActivityAt: Date.now(),
  localAdState: false,
  remoteAdState: false,
  adLocked: false,
  mediaReady: false,
  lastError: null
};

let videoEl = null;
let remoteApplyInProgress = false;
let latestEventAt = 0;
let nonSeekableChecks = 0;
let seekableChecks = 0;
let seekDebounceTimer = null;

boot();

function boot() {
  bindToBestVideo();

  const observer = new MutationObserver(() => {
    if (!videoEl || !document.contains(videoEl)) {
      bindToBestVideo();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  setInterval(() => {
    if (state.sessionState !== "idle" && Date.now() - state.lastActivityAt > IDLE_TIMEOUT_MS) {
      endSession("Session expired after 20 minutes of inactivity.");
      return;
    }

    sendSnapshot();
    evaluateAdState();
  }, 2000);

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
  state.sessionState = "idle";
  state.role = null;
  state.code = null;
  state.peerConnected = false;
  state.seq = 0;
  state.localAdState = false;
  state.remoteAdState = false;
  state.adLocked = false;
}

function endSession(reason) {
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
    sendPeer("PING", {});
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
    state.peerConnected = false;
    if (state.sessionState !== "idle") state.sessionState = "waiting_peer";
  });
}

function handlePeerData(packet) {
  if (!packet || packet.v !== 1 || packet.roomCode !== state.code) return;

  if (packet.kind === "PING") {
    sendPeer("PONG", {});
    return;
  }

  if (packet.kind === "AD_STATE") {
    state.remoteAdState = Boolean(packet.data && packet.data.adState);
    updateAdLock();
    return;
  }

  if (
    packet.kind === "CONTROL_PLAY" ||
    packet.kind === "CONTROL_PAUSE" ||
    packet.kind === "CONTROL_SEEK" ||
    packet.kind === "STATE_SNAPSHOT"
  ) {
    applyRemoteEvent({
      kind: packet.kind,
      payload: packet.data || {},
      sentAt: packet.sentAt || Date.now()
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
  if (remoteApplyInProgress || state.adLocked) return;
  emitLocalEvent("CONTROL_PLAY", {});
}

function onLocalPause() {
  if (remoteApplyInProgress || state.adLocked) return;
  emitLocalEvent("CONTROL_PAUSE", {});
}

function onLocalSeek() {
  if (remoteApplyInProgress || state.adLocked || !videoEl) return;

  if (seekDebounceTimer) clearTimeout(seekDebounceTimer);
  seekDebounceTimer = setTimeout(() => {
    if (!videoEl) return;
    emitLocalEvent("CONTROL_SEEK", buildPositionPayload(videoEl));
  }, 150);
}

function emitLocalEvent(kind, payload) {
  const sentAt = Date.now();
  latestEventAt = Math.max(latestEventAt, sentAt);
  touchActivity();

  if (state.peerConnected && !state.adLocked) {
    sendPeer(kind, payload, sentAt);
  }
}

function applyRemoteEvent(message) {
  if (!videoEl || state.adLocked) return;

  const sentAt = Number(message.sentAt) || Date.now();
  if (sentAt < latestEventAt) return;

  remoteApplyInProgress = true;
  try {
    switch (message.kind) {
      case "CONTROL_PLAY":
        videoEl.play().catch(() => {});
        break;
      case "CONTROL_PAUSE":
        videoEl.pause();
        break;
      case "CONTROL_SEEK": {
        const time = resolveRemoteTime(message.payload || {}, videoEl);
        if (Number.isFinite(time)) {
          videoEl.currentTime = Math.max(0, time);
        }
        break;
      }
      case "STATE_SNAPSHOT":
        applySnapshot(message.payload || {});
        break;
      default:
        break;
    }

    latestEventAt = sentAt;
  } finally {
    setTimeout(() => {
      remoteApplyInProgress = false;
    }, 0);
  }
}

function applySnapshot(snapshot) {
  if (!videoEl || snapshot.adState) return;

  const remoteTime = resolveRemoteTime(snapshot, videoEl);
  if (!Number.isFinite(remoteTime)) return;

  if (Math.abs(videoEl.currentTime - remoteTime) > 0.5) {
    videoEl.currentTime = Math.max(0, remoteTime);
  }

  if (snapshot.paused && !videoEl.paused) videoEl.pause();
  if (!snapshot.paused && videoEl.paused) {
    videoEl.play().catch(() => {});
  }
}

function sendSnapshot() {
  if (!videoEl || !state.peerConnected) return;

  const position = buildPositionPayload(videoEl);
  sendPeer("STATE_SNAPSHOT", {
    currentTime: Number(videoEl.currentTime) || 0,
    progress: position.progress,
    rangeStart: position.rangeStart,
    rangeEnd: position.rangeEnd,
    paused: Boolean(videoEl.paused),
    rate: Number(videoEl.playbackRate) || 1,
    adState: state.localAdState,
    mediaReady: isMediaReady()
  });
}

function evaluateAdState() {
  if (!videoEl || !isMediaReady()) return;

  const seekable = videoEl.seekable;
  let seemsNonSeekable = false;

  if (!seekable || seekable.length === 0) {
    seemsNonSeekable = true;
  } else {
    const span = seekable.end(seekable.length - 1) - seekable.start(0);
    if (span < 1) seemsNonSeekable = true;
  }

  if (seemsNonSeekable) {
    nonSeekableChecks += 1;
    seekableChecks = 0;
  } else {
    seekableChecks += 1;
    nonSeekableChecks = 0;
  }

  if (!state.localAdState && nonSeekableChecks >= 3) {
    state.localAdState = true;
    touchActivity();
    if (state.peerConnected) sendPeer("AD_STATE", { adState: true });
    updateAdLock();
    return;
  }

  if (state.localAdState && seekableChecks >= 3) {
    state.localAdState = false;
    touchActivity();
    if (state.peerConnected) sendPeer("AD_STATE", { adState: false });
    updateAdLock();
    sendSnapshot();
  }
}

function updateAdLock() {
  const next = state.localAdState || state.remoteAdState;
  if (state.adLocked === next) return;
  setSyncLock(next);
}

function setSyncLock(locked) {
  state.adLocked = Boolean(locked);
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
    mediaReady: state.mediaReady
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

function buildPositionPayload(video) {
  const range = getTimelineRange(video);
  const currentTime = Number(video.currentTime) || 0;
  let progress = 0;

  if (range.valid) {
    progress = clamp01((currentTime - range.start) / (range.end - range.start));
  }

  return {
    time: currentTime,
    progress,
    rangeStart: range.start,
    rangeEnd: range.end
  };
}

function resolveRemoteTime(payload, video) {
  const remoteProgress = Number(payload.progress);
  if (Number.isFinite(remoteProgress)) {
    const localRange = getTimelineRange(video);
    if (localRange.valid) {
      return localRange.start + clamp01(remoteProgress) * (localRange.end - localRange.start);
    }
  }

  const fallbackTime = Number(payload.time ?? payload.currentTime);
  if (Number.isFinite(fallbackTime)) return fallbackTime;
  return NaN;
}

function getTimelineRange(video) {
  const seekable = video && video.seekable;
  if (seekable && seekable.length > 0) {
    const start = Number(seekable.start(0));
    const end = Number(seekable.end(seekable.length - 1));
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      return { start, end, valid: true };
    }
  }

  const duration = Number(video && video.duration);
  if (Number.isFinite(duration) && duration > 0) {
    return { start: 0, end: duration, valid: true };
  }

  return { start: 0, end: 0, valid: false };
}

function clamp01(value) {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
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
