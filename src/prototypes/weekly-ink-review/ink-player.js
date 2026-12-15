(() => {
  const scene = document.querySelector(".ink-frame");
  const video = document.querySelector("#ink-motion");
  const canvas = document.querySelector("#ink-live");
  const still = document.querySelector("#ink-still");
  const adjustments = document.querySelector("#ink-adjustments");
  const toggle = document.querySelector("#ink-toggle");
  const file = document.querySelector("#ink-file");
  const notice = document.querySelector("#ink-notice");
  const buttons = {
    live: document.querySelector("#ink-show-live"),
    adopted: document.querySelector("#ink-show-adopted"),
    enhanced: document.querySelector("#ink-show-enhanced"),
    original: document.querySelector("#ink-show-original"),
    still: document.querySelector("#ink-show-still")
  };
  const ranges = [
    { input: document.querySelector("#ink-body-gain"), value: document.querySelector("#ink-body-gain-value") },
    { input: document.querySelector("#ink-wind-gain"), value: document.querySelector("#ink-wind-gain-value") }
  ];
  const videos = {
    adopted: { source: "ink-adopted.mp4", poster: "assets/ink-adopted-poster.webp", label: "采纳版" },
    enhanced: { source: "ink-enhanced.mp4", poster: "assets/ink-enhanced-poster.webp", label: "增强" },
    original: { source: "ink.mp4", poster: "assets/ink-poster.webp", label: "原版" }
  };
  const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
  const artwork = window.inkArtwork;
  const enhanced = [artwork?.enhanced.body ?? 1.8, artwork?.enhanced.wind ?? 1.8];
  const adopted = [artwork?.adopted.body ?? 1.5, artwork?.adopted.wind ?? 2];
  const canObserve = "IntersectionObserver" in window;
  const webDownload = location.protocol === "http:" || location.protocol === "https:";

  let mode;
  let currentVideo = "adopted";
  let explicitMode = false;
  let inView = !canObserve;
  let resumeVideo = false;
  let render;
  let playLive = true;
  let phase = 0;
  let frameId = 0;
  let lastFrame;
  let lastDraw;
  let resolution = 1;
  let slowFrames = 0;

  function syncVideo(visible) {
    if (!videos[mode] || !visible) {
      if (!video.paused) {
        resumeVideo = Boolean(videos[mode]);
        video.pause();
      }
    } else if (resumeVideo) {
      resumeVideo = false;
      video.play().catch(() => {
        // Native controls stay available when the browser requires a gesture.
      });
    }
  }

  function sizeCanvas() {
    const style = getComputedStyle(scene);
    const innerWidth = scene.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const width = Math.max(1, Math.round(Math.min(1280, innerWidth * dpr) * resolution));
    if (canvas.width !== width) {
      canvas.width = width;
      canvas.height = Math.max(1, Math.round(width * 835 / 1920));
    }
  }

  function currentGains() {
    return ranges.map(({ input }) => input.valueAsNumber / 100);
  }

  function updateRangeLabels() {
    for (const { input, value } of ranges) {
      const label = input.value + "%";
      value.value = label;
      input.setAttribute("aria-valuetext", label);
    }
  }

  function redraw() {
    if (mode === "live" && render) render(phase, ...currentGains());
  }

  function fallbackToVideo() {
    render = undefined;
    buttons.live.disabled = true;
    notice.textContent = "当前浏览器使用视频预览。";
    notice.hidden = false;
    if (mode === "live" || (!explicitMode && !motionPreference.matches)) setMode("adopted");
  }

  function tick(timestamp) {
    if (lastFrame !== undefined) {
      const delta = timestamp - lastFrame;
      slowFrames = delta > 70 ? slowFrames + 1 : 0;
      if (slowFrames >= 10) {
        if (resolution <= 0.58) {
          fallbackToVideo();
          return;
        }
        resolution *= 0.75;
        slowFrames = 0;
        sizeCanvas();
      }
    }
    lastFrame = timestamp;
    const elapsed = lastDraw === undefined ? 0 : timestamp - lastDraw;
    if (lastDraw === undefined || elapsed >= 31) {
      phase = (phase + Math.min(elapsed, 100) / 1000) % artwork.duration;
      redraw();
      lastDraw = timestamp;
    }
    frameId = requestAnimationFrame(tick);
  }

  function syncPlayback() {
    const visible = !document.hidden && inView;
    syncVideo(visible);
    const hasMotion = ranges.some(({ input }) => input.valueAsNumber > 0);
    const liveActive = render && mode === "live" && playLive && visible && hasMotion;
    if (liveActive && !frameId) {
      frameId = requestAnimationFrame(tick);
    } else if (!liveActive && frameId) {
      cancelAnimationFrame(frameId);
      frameId = 0;
      lastFrame = undefined;
      lastDraw = undefined;
      slowFrames = 0;
    }
  }

  function selectClip(name) {
    const clip = videos[name];
    if (currentVideo !== name && videos[mode]) {
      currentVideo = name;
      video.poster = clip.poster;
      video.src = clip.source;
    }
    file.href = clip.source;
    file.textContent = (webDownload ? "下载" : "打开") + clip.label + " MP4";
    if (webDownload) file.download = clip.source;
  }

  function setMode(next) {
    mode = next;
    canvas.hidden = next !== "live";
    video.hidden = !videos[next];
    still.hidden = next !== "still";
    adjustments.hidden = next !== "live";
    for (const [key, control] of Object.entries(buttons)) {
      control.setAttribute("aria-pressed", String(key === next));
    }
    resumeVideo = Boolean(videos[next]);
    selectClip(videos[next] ? next : "adopted");
    if (next === "live") {
      sizeCanvas();
      redraw();
    }
    syncPlayback();
  }

  function updateGains() {
    updateRangeLabels();
    redraw();
    syncPlayback();
  }

  function applyPreset(gains) {
    ranges.forEach(({ input }, index) => { input.valueAsNumber = Math.round(gains[index] * 100); });
    updateGains();
  }

  for (const [key, control] of Object.entries(buttons)) {
    control.addEventListener("click", () => {
      explicitMode = true;
      setMode(key);
    });
  }
  for (const { input } of ranges) input.addEventListener("input", updateGains);
  document.querySelector("#ink-reset-adopted").addEventListener("click", () => applyPreset(adopted));
  document.querySelector("#ink-reset-original").addEventListener("click", () => applyPreset([1, 1]));
  document.querySelector("#ink-reset-enhanced").addEventListener("click", () => applyPreset(enhanced));
  toggle.addEventListener("click", () => {
    playLive = !playLive;
    toggle.textContent = playLive ? "暂停" : "继续";
    syncPlayback();
  });
  video.addEventListener("play", syncPlayback);
  video.addEventListener("error", () => {
    if (!videos[mode]) return;
    notice.textContent = "视频暂时无法在此播放，可用本机播放器打开 MP4。";
    notice.hidden = false;
  });
  document.addEventListener("visibilitychange", syncPlayback);
  motionPreference.addEventListener("change", ({ matches }) => {
    if (matches) setMode("still");
  });
  if (canObserve) {
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting && entry.intersectionRatio > 0;
      syncPlayback();
    });
    observer.observe(scene);
  }
  if ("ResizeObserver" in window) {
    const observer = new ResizeObserver(() => {
      if (mode !== "live") return;
      sizeCanvas();
      redraw();
    });
    observer.observe(scene);
  }

  async function initializeLive() {
    try {
      if (!artwork || !window.inkFileSource) throw new Error("Missing live artwork.");
      const source = new Image();
      source.src = window.inkFileSource;
      await source.decode();
      sizeCanvas();
      render = artwork.createInkRenderer(canvas, source, fallbackToVideo);
    } catch {
      fallbackToVideo();
      return;
    }
    buttons.live.disabled = false;
    if (!explicitMode && !motionPreference.matches) setMode("live");
  }

  buttons.live.disabled = true;
  setMode("still");
  applyPreset(adopted);
  buttons.live.parentElement.hidden = false;
  void initializeLive();
})();
