(function () {
  if (window.__fingerInjected) return;
  window.__fingerInjected = true;

  function getReactInternals(root) {
    if (!root) return null;
    const keys = Object.keys(root);
    for (let i = 0; i < keys.length; i += 1) {
      if (keys[i].startsWith("__reactFiber$")) return root[keys[i]];
    }
    return null;
  }

  function getInternalPlayerApi() {
    try {
      const el = document.querySelector('[data-testid="pips-wrapper"]');
      const fiber = getReactInternals(el);
      return fiber && fiber.return && fiber.return.return && fiber.return.return.return
        ? fiber.return.return.return.memoizedProps
        : null;
    } catch (_) {
      return null;
    }
  }

  function getFallbackVideoState() {
    const video = document.querySelector("video");
    if (!video) return null;
    let playerState = "Paused";
    if (video.readyState < 4) playerState = "Buffering";
    else if (!video.paused) playerState = "Playing";
    return {
      playbackPosition: Number(video.currentTime) || 0,
      duration: Number(video.duration) || 0,
      playerState
    };
  }

  function readState() {
    const internalApi = getInternalPlayerApi();
    if (internalApi) {
      return {
        playbackPosition: Number(internalApi.playbackPosition) || 0,
        duration: Number(internalApi.duration) || 0,
        playerState: internalApi.playerState || "Buffering"
      };
    }
    return getFallbackVideoState();
  }

  function seekTo(seconds) {
    const s = Number(seconds);
    if (!Number.isFinite(s)) return;
    const internalApi = getInternalPlayerApi();
    if (internalApi && typeof internalApi.seek === "function") {
      internalApi.seek(s);
      return;
    }
    const video = document.querySelector("video");
    if (video) video.currentTime = Math.max(0, s);
  }

  window.addEventListener("message", function (event) {
    if (event.source !== window || !event.data || event.data.type !== "FINGER_TO_PAGE") return;
    if (event.data.kind === "GetState") {
      const state = readState();
      if (!state) return;
      window.postMessage(
        {
          type: "FINGER_FROM_PAGE",
          kind: "UpdateState",
          playbackPosition: state.playbackPosition,
          duration: state.duration,
          playerState: state.playerState,
          updatedAt: Date.now()
        },
        "*"
      );
      return;
    }
    if (event.data.kind === "Seek") {
      seekTo(event.data.time);
    }
  });
})();

