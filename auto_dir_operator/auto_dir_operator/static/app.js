import { OperatorApi, isOperatorConnected } from "./api.js";
import {
  appendRouteSample,
  formatDistance,
  renderRoute,
  routeDistance,
} from "./route.js";
import {
  listInspections,
  loadInspection,
  loadVideoChunks,
  removeInspection,
  saveInspection,
  saveVideoChunk,
} from "./store.js";
import {
  buildReport,
  downloadCsv,
  downloadInspectionBackup,
  downloadJson,
} from "./report.js";

const byId = (id) => document.getElementById(id);
const THEME_STORAGE_KEY = "auto-dir-theme";
const cameraCanvas = byId("camera-canvas");
const cameraContext = cameraCanvas.getContext("2d");
const state = {
  connected: false,
  telemetry: null,
  cameraAvailable: false,
  activeInspection: null,
  recorder: null,
  recorderChunks: 0,
  videoWriteQueue: Promise.resolve(),
  persistQueue: Promise.resolve(),
  linearLimit: 0.11,
  angularLimit: 0.95,
  pendingEvidence: null,
  replayUrl: null,
  lastRoutePersist: 0,
  directions: new Set(),
  driveTimer: null,
  driveRequestInFlight: false,
  toastTimer: null,
  installPrompt: null,
};

const api = new OperatorApi(onTelemetry, onCameraFrame, setConnected, (detail) => {
  stopDrive(false);
  showToast(`Rover rejected the command: ${detail}`, true);
});

function showToast(message, isError = false) {
  const toast = byId("toast");
  toast.textContent = message;
  toast.classList.toggle("error", isError);
  toast.classList.add("visible");
  window.clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => toast.classList.remove("visible"), 3600);
}

function applyTheme(theme) {
  const isDark = theme === "dark";
  document.documentElement.dataset.theme = isDark ? "dark" : "light";
  byId("theme-toggle").setAttribute("aria-pressed", String(isDark));
  byId("theme-toggle").setAttribute(
    "aria-label",
    `Switch to ${isDark ? "light" : "dark"} theme`,
  );
  byId("theme-icon").textContent = isDark ? "☀" : "☾";
  byId("theme-label").textContent = isDark ? "Light theme" : "Dark theme";
  byId("theme-color").content = isDark ? "#0d1715" : "#f2f7f4";
}

function loadThemePreference() {
  try {
    applyTheme(localStorage.getItem(THEME_STORAGE_KEY));
  } catch (error) {
    applyTheme("light");
    showToast(`Theme preference could not be loaded: ${error.message}`, true);
  }
}

function updateClock() {
  byId("clock-label").textContent = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function updateNetworkStatus() {
  const online = navigator.onLine;
  const chip = byId("network-status");
  chip.classList.toggle("good", online && state.connected);
  chip.classList.toggle("warning", online && !state.connected);
  chip.classList.toggle("muted", !online);
  chip.innerHTML = `<span class="status-dot"></span>${online ? (state.connected ? "ROVER CONNECTED" : "ROVER DISCONNECTED") : "DEVICE OFFLINE"}`;
  byId("storage-status").textContent = online ? "LOCAL STORAGE ACTIVE" : "WORKING OFFLINE";
  byId("drive-link").textContent = state.connected ? "CONNECTED" : "OFFLINE";
  byId("drive-link").className = state.connected ? "value-good" : "value-muted";
  const canDrive = state.connected && online;
  document.querySelectorAll(".drive-button").forEach((button) => {
    button.disabled = !canDrive;
  });
  byId("stop-button").disabled = !canDrive;
  byId("snapshot-button").disabled = !state.activeInspection || !state.cameraAvailable;
  byId("connect-button").textContent = state.connected ? "Rover connected" : "Connect rover";
}

function setConnected(connected) {
  state.connected = connected;
  if (!connected) {
    updateTelemetryDisplay(null);
  }
  updateNetworkStatus();
  byId("disconnect-button").classList.toggle("hidden", !api.token);
  if (!connected) stopDrive(false);
  if (connected) showToast("Rover bridge connected");
}

function updateTelemetryDisplay(telemetry) {
  state.telemetry = telemetry;
  const odometry = telemetry?.odometry;
  const battery = telemetry?.battery;
  const camera = telemetry?.camera;
  const hasOdom = Boolean(odometry?.available);
  state.cameraAvailable = Boolean(camera?.available);
  if (Number.isFinite(telemetry?.limits?.linear_x_m_s)) {
    state.linearLimit = telemetry.limits.linear_x_m_s;
  }
  if (Number.isFinite(telemetry?.limits?.angular_z_rad_s)) {
    state.angularLimit = telemetry.limits.angular_z_rad_s;
  }

  byId("battery-value").textContent = battery?.available && battery.percentage !== null
    ? `${Math.round(battery.percentage * 100)}%`
    : "N/A";
  byId("speed-value").textContent = hasOdom && Number.isFinite(odometry.linear_x_m_s)
    ? `${Number(odometry.linear_x_m_s).toFixed(2)} m/s`
    : "N/A";
  byId("heading-value").textContent = hasOdom && Number.isFinite(odometry.yaw_rad)
    ? `${((odometry.yaw_rad * 180 / Math.PI + 360) % 360).toFixed(0)}°`
    : "N/A";
  byId("camera-indicator").classList.toggle("good", state.cameraAvailable);
  byId("camera-indicator").classList.toggle("muted", !state.cameraAvailable);
  byId("camera-indicator").innerHTML = `<span class="status-dot"></span>${state.cameraAvailable ? "CAMERA LIVE" : "NO CAMERA"}`;
  byId("camera-placeholder").classList.toggle("hidden", state.cameraAvailable);
  byId("camera-age").textContent = state.cameraAvailable
    ? `FRAME ${camera.age_sec.toFixed(1)}s AGO`
    : "WAITING FOR VIDEO";
  byId("telemetry-note").textContent = hasOdom
    ? `Odometry ${odometry.age_sec.toFixed(1)} s old · battery is unavailable unless a BatteryState topic is configured.`
    : "No fresh odometry received. Battery and camera data are only shown when the rover publishes them.";

  if (state.activeInspection && hasOdom) {
    const now = Date.now();
    const newRoute = appendRouteSample(
      state.activeInspection.route,
      odometry,
      now,
    );
    if (newRoute !== state.activeInspection.route) {
      state.activeInspection.route = newRoute;
      state.activeInspection.routeDistanceM = routeDistance(newRoute);
      if (now - state.lastRoutePersist >= 2000) {
        state.lastRoutePersist = now;
        persistActiveInspection();
      }
    }
  }
  renderActiveRoute();
  updateObservationPosition();
  updateNetworkStatus();
}

function onTelemetry(telemetry) {
  updateTelemetryDisplay(telemetry);
}

function onCameraFrame(blob, mime) {
  createImageBitmap(new Blob([blob], { type: mime }))
    .then((bitmap) => {
      cameraCanvas.width = bitmap.width;
      cameraCanvas.height = bitmap.height;
      cameraContext.drawImage(bitmap, 0, 0, cameraCanvas.width, cameraCanvas.height);
      bitmap.close();
      byId("camera-placeholder").classList.add("hidden");
      if (state.activeInspection && !state.recorder) {
        byId("video-state").textContent = "Camera is live; start a new inspection to record video.";
      }
    })
    .catch(() => {
      byId("camera-indicator").classList.add("warning");
      showToast("The camera sent a frame this browser could not decode", true);
    });
}

function renderActiveRoute() {
  const active = state.activeInspection;
  if (!active) {
    byId("route-distance").textContent = "0.0 m";
    byId("route-placeholder").classList.remove("hidden");
    renderRoute(byId("route-map"), []);
    return;
  }
  byId("route-distance").textContent = formatDistance(active.routeDistanceM);
  byId("route-placeholder").classList.toggle("hidden", active.route.length > 0);
  renderRoute(byId("route-map"), active.route, active.observations);
}

function updateObservationPosition() {
  const odom = state.telemetry?.odometry;
  if (!odom?.available) {
    byId("observation-position").textContent = "Position unavailable";
    return;
  }
  const distance = state.activeInspection?.routeDistanceM ?? 0;
  byId("observation-position").textContent =
    `Approx. ${formatDistance(distance)} from start · odometry (${odom.x_m.toFixed(2)}, ${odom.y_m.toFixed(2)}) m`;
}

function takeCanvasSnapshot() {
  if (!state.cameraAvailable || !cameraCanvas.width || !cameraCanvas.height) {
    return Promise.reject(new Error("No live camera frame is available"));
  }
  return new Promise((resolve, reject) => {
    cameraCanvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not capture the camera frame"));
    }, "image/jpeg", 0.88);
  });
}

function makeId() {
  return globalThis.crypto?.randomUUID?.()
    || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function requestPersistentStorage() {
  if (!navigator.storage?.persist || await navigator.storage.persisted()) return;
  const persisted = await navigator.storage.persist();
  if (!persisted) {
    showToast("Browser storage may be cleared when device space is low; export inspections regularly.", true);
  }
}

function beginRecording(inspection) {
  if (!state.cameraAvailable || typeof cameraCanvas.captureStream !== "function" || !window.MediaRecorder) {
    byId("video-state").textContent = "Video unavailable; inspection notes and route will still be saved.";
    return;
  }

  const mimeType = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]
    .find((candidate) => MediaRecorder.isTypeSupported(candidate));
  if (!mimeType) {
    byId("video-state").textContent = "This browser cannot record video; notes and route will still be saved.";
    return;
  }

  try {
    const stream = cameraCanvas.captureStream(12);
    state.recorder = new MediaRecorder(stream, { mimeType });
    state.recorderChunks = 0;
    state.videoWriteQueue = Promise.resolve();
    state.recorder.addEventListener("dataavailable", (event) => {
      if (!event.data.size) return;
      const sequence = state.recorderChunks++;
      state.videoWriteQueue = state.videoWriteQueue
        .then(() => saveVideoChunk(inspection.id, sequence, event.data))
        .catch((error) => {
          showToast(`Video could not be saved locally: ${error.message}`, true);
          if (state.recorder?.state === "recording") state.recorder.stop();
        });
    });
    state.recorder.addEventListener("stop", () => {
      for (const track of stream.getTracks()) track.stop();
      byId("recording-indicator").classList.add("hidden");
    }, { once: true });
    state.recorder.start(1000);
    byId("recording-indicator").classList.remove("hidden");
    byId("video-state").textContent = "Video is being recorded to this device.";
  } catch (error) {
    state.recorder = null;
    byId("video-state").textContent = "Video recorder could not start; notes and route will still be saved.";
    showToast(`Video recording unavailable: ${error.message}`, true);
  }
}

async function startInspection() {
  if (state.activeInspection) return;
  await requestPersistentStorage().catch((error) => {
    showToast(`Could not request persistent browser storage: ${error.message}`, true);
  });
  const startedAt = new Date().toISOString();
  const inspection = {
    id: makeId(),
    name: byId("inspection-name").value.trim() || `Inspection ${new Date().toLocaleString()}`,
    site: byId("site-name").value.trim(),
    accessPoint: byId("access-point").value.trim(),
    startedAt,
    endedAt: null,
    status: "in_progress",
    route: [],
    routeDistanceM: 0,
    observations: [],
  };
  state.activeInspection = inspection;
  state.lastRoutePersist = Date.now();
  document.querySelectorAll(".session-fields input").forEach((input) => { input.disabled = true; });
  byId("start-button").classList.add("hidden");
  byId("finish-button").classList.remove("hidden");
  byId("inspection-state").textContent = "INSPECTION IN PROGRESS";
  byId("observation-form").querySelectorAll("input, select, textarea, button").forEach((control) => {
    control.disabled = control.matches("button") ? false : !state.activeInspection;
  });
  await persistActiveInspection();
  if (state.cameraAvailable) beginRecording(inspection);
  else byId("video-state").textContent = "No camera feed; route and observations will still be recorded.";
  renderActiveRoute();
  renderObservations();
  showToast("Inspection started. Records are saved on this device.");
}

async function finishInspection() {
  const inspection = state.activeInspection;
  if (!inspection) return;
  byId("finish-button").disabled = true;
  try {
    if (state.recorder?.state === "recording") {
      const stopped = new Promise((resolve) => state.recorder.addEventListener("stop", resolve, { once: true }));
      state.recorder.stop();
      await stopped;
      state.recorder = null;
    }
    await state.videoWriteQueue;
    inspection.endedAt = new Date().toISOString();
    inspection.status = "completed";
    await persistActiveInspection();
    await state.persistQueue;
    state.activeInspection = null;
    state.pendingEvidence = null;
    byId("finish-button").classList.add("hidden");
    byId("start-button").classList.remove("hidden");
    byId("inspection-state").textContent = "NO ACTIVE INSPECTION";
    document.querySelectorAll(".session-fields input").forEach((input) => { input.disabled = false; });
    byId("observation-form").querySelectorAll("select, textarea, button").forEach((control) => { control.disabled = false; });
    byId("snapshot-button").disabled = true;
    byId("recording-indicator").classList.add("hidden");
    byId("video-state").textContent = "Inspection recording is idle";
    renderActiveRoute();
    renderObservations();
    await refreshSavedInspections();
    showToast("Inspection saved. Open it to replay or export a report.");
  } finally {
    byId("finish-button").disabled = false;
  }
}

function persistActiveInspection() {
  if (!state.activeInspection) return Promise.resolve();
  const snapshot = {
    ...state.activeInspection,
    route: state.activeInspection.route.map((point) => ({ ...point })),
    observations: state.activeInspection.observations.map((observation) => ({ ...observation })),
  };
  state.persistQueue = state.persistQueue
    .catch(() => undefined)
    .then(() => saveInspection(snapshot))
    .catch((error) => {
      showToast(`Inspection data could not be saved: ${error.message}`, true);
      throw error;
    });
  return state.persistQueue;
}

async function addObservation(event) {
  event.preventDefault();
  const inspection = state.activeInspection;
  if (!inspection) {
    showToast("Start an inspection before adding an observation", true);
    return;
  }
  const odom = state.telemetry?.odometry;
  const notes = byId("issue-notes").value.trim();
  if (!notes && !state.pendingEvidence) {
    showToast("Add a short note or capture an evidence photo", true);
    return;
  }
  const observation = {
    id: makeId(),
    type: byId("issue-type").value,
    severity: byId("issue-severity").value,
    notes,
    createdAt: new Date().toISOString(),
    elapsedSec: Math.max(0, (Date.now() - Date.parse(inspection.startedAt)) / 1000),
    distanceM: inspection.routeDistanceM,
    x_m: odom?.available ? odom.x_m : null,
    y_m: odom?.available ? odom.y_m : null,
    evidenceBlob: state.pendingEvidence,
  };
  inspection.observations.push(observation);
  try {
    await persistActiveInspection();
  } catch (error) {
    inspection.observations.pop();
    throw error;
  }
  state.pendingEvidence = null;
  byId("issue-notes").value = "";
  byId("snapshot-button").textContent = "Capture evidence";
  renderObservations();
  renderActiveRoute();
  showToast("Human-reviewed observation added");
}

function renderObservations() {
  const container = byId("observation-list");
  container.querySelectorAll("img").forEach((image) => URL.revokeObjectURL(image.src));
  container.replaceChildren();
  const observations = state.activeInspection?.observations || [];
  for (const observation of [...observations].reverse()) {
    const card = document.createElement("article");
    card.className = `observation-card severity-${observation.severity}`;
    const top = document.createElement("div");
    top.className = "observation-top";
    const title = document.createElement("strong");
    title.textContent = observation.type.replaceAll("_", " ");
    const severity = document.createElement("span");
    severity.className = `severity-label ${observation.severity}`;
    severity.textContent = observation.severity;
    top.append(title, severity);
    const note = document.createElement("p");
    note.textContent = observation.notes || "Evidence photo only";
    const meta = document.createElement("span");
    meta.className = "hint";
    meta.textContent = `${formatDistance(observation.distanceM)} · ${new Date(observation.createdAt).toLocaleTimeString()}`;
    card.append(top, note, meta);
    if (observation.evidenceBlob) {
      const image = document.createElement("img");
      image.className = "evidence-thumb";
      image.src = URL.createObjectURL(observation.evidenceBlob);
      image.alt = "Captured evidence";
      card.append(image);
    }
    container.append(card);
  }
}

function showSavedList(container, inspections) {
  container.replaceChildren();
  if (!inspections.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No saved inspections yet.";
    container.append(empty);
    return;
  }
  for (const inspection of inspections) {
    const card = document.createElement("article");
    card.className = "saved-item";
    const heading = document.createElement("strong");
    heading.textContent = inspection.name;
    const detail = document.createElement("span");
    detail.textContent = `${inspection.site || "No site"} · ${new Date(inspection.startedAt).toLocaleDateString()} · ${inspection.observations?.length || 0} observations`;
    const actions = document.createElement("div");
    actions.className = "saved-actions";
    actions.append(
      makeActionButton("Replay", () => openReplay(inspection.id)),
      makeActionButton("Report", () => printReport(inspection.id)),
      makeActionButton("CSV", async () => {
        const saved = await loadInspection(inspection.id);
        downloadCsv(saved);
      }),
      makeActionButton("JSON", async () => {
        const saved = await loadInspection(inspection.id);
        downloadJson(saved);
      }),
      makeActionButton("Full backup", async () => {
        const [saved, videoChunks] = await Promise.all([
          loadInspection(inspection.id),
          loadVideoChunks(inspection.id),
        ]);
        if (!saved) throw new Error("Inspection was not found on this device");
        downloadInspectionBackup(saved, videoChunks);
      }),
      makeActionButton("Delete", async () => {
        if (!window.confirm(`Delete "${inspection.name}" and its local video/evidence? This cannot be undone.`)) return;
        await removeInspection(inspection.id);
        if (state.activeInspection?.id === inspection.id) state.activeInspection = null;
        await refreshSavedInspections();
        showToast("Inspection deleted from this device");
      }, "delete-action"),
    );
    card.append(heading, detail, actions);
    container.append(card);
  }
}

function makeActionButton(label, action, className = "") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `text-button ${className}`;
  button.textContent = label;
  button.addEventListener("click", () => {
    Promise.resolve(action()).catch((error) => showToast(error.message, true));
  });
  return button;
}

async function refreshSavedInspections() {
  try {
    const inspections = await listInspections();
    byId("saved-count").textContent = String(inspections.length);
    showSavedList(byId("saved-list"), inspections.slice(0, 4));
    showSavedList(byId("dialog-saved-list"), inspections);
  } catch (error) {
    showToast(`Local inspection storage unavailable: ${error.message}`, true);
  }
}

async function openReplay(id) {
  const inspection = await loadInspection(id);
  if (!inspection) throw new Error("Inspection was not found on this device");
  const videoChunks = await loadVideoChunks(id);
  const panel = byId("replay-panel");
  const video = byId("replay-video");
  if (state.replayUrl) URL.revokeObjectURL(state.replayUrl);
  if (videoChunks.length) {
    state.replayUrl = URL.createObjectURL(new Blob(videoChunks, { type: "video/webm" }));
    video.src = state.replayUrl;
    video.classList.remove("hidden");
  } else {
    state.replayUrl = null;
    video.removeAttribute("src");
    video.classList.add("hidden");
  }
  byId("replay-title").textContent = inspection.name;
  const replayEvents = byId("replay-events");
  replayEvents.querySelectorAll("img").forEach((image) => URL.revokeObjectURL(image.src));
  replayEvents.replaceChildren();
  for (const observation of inspection.observations || []) {
    const event = document.createElement("button");
    event.type = "button";
    event.className = `replay-event severity-${observation.severity}`;
    const title = document.createElement("strong");
    title.textContent = `${observation.type.replaceAll("_", " ")} · ${formatDistance(observation.distanceM)}`;
    const note = document.createElement("span");
    note.textContent = observation.notes || "Evidence photo";
    event.append(title, note);
    event.addEventListener("click", async () => {
      if (state.replayUrl && Number.isFinite(observation.elapsedSec)) {
        if (video.readyState < 1) {
          await new Promise((resolve) => video.addEventListener("loadedmetadata", resolve, { once: true }));
        }
        video.currentTime = observation.elapsedSec;
        video.play().catch((error) => showToast(`Could not play inspection video: ${error.message}`, true));
      }
      event.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    byId("replay-events").append(event);
    if (observation.evidenceBlob) {
      const image = document.createElement("img");
      image.className = "evidence-thumb";
      image.src = URL.createObjectURL(observation.evidenceBlob);
      image.alt = "Saved evidence photo";
      byId("replay-events").append(image);
    }
  }
  panel.classList.remove("hidden");
  if (byId("saved-dialog").open) byId("saved-dialog").close();
  panel.scrollIntoView({ behavior: "smooth" });
}

async function printReport(id) {
  const inspection = await loadInspection(id);
  if (!inspection) throw new Error("Inspection was not found on this device");
  const previousReport = document.getElementById("print-report");
  previousReport?.querySelectorAll("img").forEach((image) => URL.revokeObjectURL(image.src));
  previousReport?.remove();
  const report = buildReport(inspection);
  const reportImageUrls = [...report.querySelectorAll("img")].map((image) => image.src);
  document.body.append(report);
  const images = [...report.querySelectorAll("img")];
  await Promise.all(images.map((image) => image.decode().catch((error) => {
    showToast(`A report evidence image could not be decoded: ${error.message}`, true);
  })));
  window.print();
  window.setTimeout(() => {
    report.remove();
    reportImageUrls.forEach((url) => URL.revokeObjectURL(url));
  }, 5000);
}

function driveVector() {
  const percent = Number(byId("speed-limit").value) / 100;
  return {
    linear: (state.directions.has("forward") ? 1 : 0)
      - (state.directions.has("reverse") ? 1 : 0),
    angular: (state.directions.has("left") ? 1 : 0)
      - (state.directions.has("right") ? 1 : 0),
    percent,
  };
}

async function sendDriveCommand() {
  if (!state.connected || !isOperatorConnected(api) || state.driveRequestInFlight) return;
  const vector = driveVector();
  state.driveRequestInFlight = true;
  try {
    await api.command(
      vector.linear * state.linearLimit * vector.percent,
      vector.angular * state.angularLimit * vector.percent,
    );
  } catch (error) {
    stopDrive(false);
    showToast(`Drive command failed: ${error.message}`, true);
  } finally {
    state.driveRequestInFlight = false;
  }
}

function startDrive(direction) {
  if (!navigator.onLine || !state.connected || !isOperatorConnected(api)) {
    showToast("Connect the rover before using manual controls", true);
    return;
  }
  state.directions.add(direction);
  sendDriveCommand();
  if (!state.driveTimer) state.driveTimer = window.setInterval(sendDriveCommand, 120);
}

function stopDrive(sendStop = true) {
  const wasDriving = state.directions.size > 0 || state.driveTimer !== null;
  state.directions.clear();
  window.clearInterval(state.driveTimer);
  state.driveTimer = null;
  if (sendStop && wasDriving && api.token) {
    api.stop().catch((error) => showToast(`Stop request failed; bridge watchdog will stop stale commands: ${error.message}`, true));
  }
}

function handleKeyDown(event) {
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
  const keys = { w: "forward", ArrowUp: "forward", s: "reverse", ArrowDown: "reverse", a: "left", ArrowLeft: "left", d: "right", ArrowRight: "right" };
  const direction = keys[event.key] || keys[event.key.toLowerCase()];
  if (direction) {
    event.preventDefault();
    startDrive(direction);
  } else if (event.code === "Space") {
    event.preventDefault();
    stopDrive(false);
    api.stop().catch((error) => showToast(`Stop request failed: ${error.message}`, true));
  }
}

function handleKeyUp(event) {
  const keys = { w: "forward", ArrowUp: "forward", s: "reverse", ArrowDown: "reverse", a: "left", ArrowLeft: "left", d: "right", ArrowRight: "right" };
  const direction = keys[event.key] || keys[event.key.toLowerCase()];
  if (direction && state.directions.has(direction)) stopDrive();
}

function updateSpeedLabel() {
  byId("speed-label").value = `${byId("speed-limit").value}%`;
}

function attachEventHandlers() {
  byId("theme-toggle").addEventListener("click", () => {
    const nextTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(nextTheme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    } catch (error) {
      showToast(`Theme changed but could not be saved: ${error.message}`, true);
    }
  });
  byId("start-button").addEventListener("click", () => {
    startInspection().catch((error) => showToast(`Could not start inspection: ${error.message}`, true));
  });
  byId("finish-button").addEventListener("click", () => {
    finishInspection().catch((error) => showToast(`Could not finish inspection: ${error.message}`, true));
  });
  byId("observation-form").addEventListener("submit", (event) => {
    addObservation(event).catch((error) => showToast(`Could not save observation: ${error.message}`, true));
  });
  byId("snapshot-button").addEventListener("click", async () => {
    try {
      state.pendingEvidence = await takeCanvasSnapshot();
      byId("snapshot-button").textContent = "Evidence captured";
      showToast("Evidence photo captured; add an observation to attach it");
    } catch (error) {
      showToast(error.message, true);
    }
  });
  byId("token-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const token = byId("operator-token").value.trim();
    if (!token) {
      showToast("Enter the operator token shown by the rover service", true);
      return;
    }
    try {
      await api.connect(token);
      byId("operator-token").value = "";
      byId("disconnect-button").classList.remove("hidden");
      showToast("Token accepted; waiting for the rover bridge");
    } catch (error) {
      showToast(error.message, true);
    }
  });
  byId("connect-button").addEventListener("click", () => {
    byId("operator-token").focus();
    byId("token-form").scrollIntoView({ behavior: "smooth", block: "center" });
  });
  byId("disconnect-button").addEventListener("click", () => {
    api.disconnect()
      .then(() => showToast("Rover disconnected"))
      .catch((error) => showToast(`Disconnected; stop request failed and watchdog will stop stale commands: ${error.message}`, true));
  });
  byId("saved-button").addEventListener("click", () => byId("saved-dialog").showModal());
  byId("close-saved").addEventListener("click", () => byId("saved-dialog").close());
  byId("close-replay").addEventListener("click", () => {
    byId("replay-panel").classList.add("hidden");
    byId("replay-video").pause();
    byId("replay-events").querySelectorAll("img").forEach((image) => URL.revokeObjectURL(image.src));
    if (state.replayUrl) URL.revokeObjectURL(state.replayUrl);
    state.replayUrl = null;
  });
  byId("speed-limit").addEventListener("input", updateSpeedLabel);
  byId("stop-button").addEventListener("click", () => {
    stopDrive(false);
    api.stop().catch((error) => showToast(`Stop request failed; bridge watchdog will stop stale commands: ${error.message}`, true));
  });
  document.querySelectorAll("[data-drive]").forEach((button) => {
    button.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      startDrive(button.dataset.drive);
    });
    button.addEventListener("contextmenu", (event) => event.preventDefault());
  });
  window.addEventListener("pointerup", () => stopDrive());
  window.addEventListener("pointercancel", () => stopDrive());
  window.addEventListener("keydown", handleKeyDown);
  window.addEventListener("keyup", handleKeyUp);
  window.addEventListener("blur", () => stopDrive());
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopDrive();
  });
  window.addEventListener("online", updateNetworkStatus);
  window.addEventListener("offline", () => {
    updateNetworkStatus();
    stopDrive(false);
  });
  byId("export-all-button").addEventListener("click", () => byId("saved-dialog").showModal());
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    state.installPrompt = event;
    byId("install-button").classList.remove("hidden");
  });
  byId("install-button").addEventListener("click", async () => {
    if (!state.installPrompt) return;
    state.installPrompt.prompt();
    await state.installPrompt.userChoice;
    state.installPrompt = null;
    byId("install-button").classList.add("hidden");
  });
}

async function initialise() {
  loadThemePreference();
  attachEventHandlers();
  updateClock();
  window.setInterval(updateClock, 1000);
  updateSpeedLabel();
  updateNetworkStatus();
  renderActiveRoute();
  await refreshSavedInspections();

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch((error) => {
      showToast(`Offline app cache could not be installed: ${error.message}`, true);
    });
  }
  if (api.token) {
    api.connect(api.token).catch((error) => {
      showToast(`Rover bridge unavailable; local inspection remains usable: ${error.message}`, true);
    });
  }
}

initialise().catch((error) => showToast(`Operator app could not start: ${error.message}`, true));
