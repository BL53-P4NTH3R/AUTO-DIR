function addText(parent, tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = value;
  parent.append(element);
  return element;
}

export function buildReport(inspection) {
  const report = document.createElement("article");
  report.id = "print-report";
  report.className = "print-report";

  addText(report, "p", "eyebrow", "AUTO-DIR / DRAINAGE INSPECTION REPORT");
  addText(report, "h1", "", inspection.name || "Drainage inspection");
  addText(report, "p", "report-subtitle", `${inspection.site || "Site not recorded"} · ${inspection.accessPoint || "Access point not recorded"}`);
  const metadata = document.createElement("div");
  metadata.className = "report-metadata";
  addText(metadata, "p", "", `Started: ${new Date(inspection.startedAt).toLocaleString()}`);
  addText(metadata, "p", "", `Finished: ${inspection.endedAt ? new Date(inspection.endedAt).toLocaleString() : "Not finished"}`);
  addText(metadata, "p", "", `Route distance: ${Number(inspection.routeDistanceM || 0).toFixed(1)} m (wheel-odometry estimate)`);
  addText(metadata, "p", "", "Review status: Operator observations; human review required");
  report.append(metadata);

  const map = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  map.setAttribute("viewBox", "0 0 640 220");
  map.setAttribute("class", "report-route");
  report.append(map);
  const route = inspection.route || [];
  if (route.length) {
    const minX = Math.min(...route.map((point) => point.x));
    const maxX = Math.max(...route.map((point) => point.x));
    const minY = Math.min(...route.map((point) => point.y));
    const maxY = Math.max(...route.map((point) => point.y));
    const scale = Math.min(580 / Math.max(maxX - minX, 0.2), 180 / Math.max(maxY - minY, 0.2), 70);
    const points = route.map((point) => {
      const x = 320 + (point.x - (minX + maxX) / 2) * scale;
      const y = 110 - (point.y - (minY + maxY) / 2) * scale;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(" ");
    const line = document.createElementNS(map.namespaceURI, "polyline");
    line.setAttribute("points", points);
    line.setAttribute("class", "route-line");
    map.append(line);
  } else {
    addText(report, "p", "hint", "No odometry route was available during this inspection.");
  }

  addText(report, "h2", "", `Observations (${(inspection.observations || []).length})`);
  const observations = inspection.observations || [];
  if (!observations.length) addText(report, "p", "hint", "No observations were recorded.");
  for (const observation of observations) {
    const card = document.createElement("section");
    card.className = `report-observation severity-${observation.severity}`;
    addText(card, "h3", "", `${observation.type.replaceAll("_", " ")} · ${observation.severity}`);
    addText(card, "p", "", observation.notes || "No operator note.");
    addText(card, "p", "hint", `${new Date(observation.createdAt).toLocaleString()} · ${Number(observation.distanceM || 0).toFixed(1)} m from start`);
    if (observation.evidenceBlob) {
      const image = document.createElement("img");
      image.src = URL.createObjectURL(observation.evidenceBlob);
      image.alt = "Operator-captured inspection evidence";
      card.append(image);
    }
    report.append(card);
  }
  addText(report, "p", "report-disclaimer", "Inspection observations are recorded by a human operator. This report is not an automated structural assessment or a substitute for engineering review.");
  return report;
}

export function downloadCsv(inspection) {
  const quote = (value) => {
    const text = String(value ?? "");
    const safeText = typeof value === "string" && /^[\s]*[=+\-@]/.test(text)
      ? `'${text}`
      : text;
    return `"${safeText.replaceAll('"', '""')}"`;
  };
  const rows = [
    ["inspection_id", "inspection_name", "site", "access_point", "started_at", "finished_at", "route_distance_m", "observation_type", "severity", "distance_from_start_m", "x_odom_m", "y_odom_m", "observed_at", "notes"],
  ];
  for (const observation of inspection.observations || []) {
    rows.push([
      inspection.id,
      inspection.name,
      inspection.site,
      inspection.accessPoint,
      inspection.startedAt,
      inspection.endedAt,
      inspection.routeDistanceM,
      observation.type,
      observation.severity,
      observation.distanceM,
      observation.x_m,
      observation.y_m,
      observation.createdAt,
      observation.notes,
    ]);
  }
  if (!(inspection.observations || []).length) {
    rows.push([inspection.id, inspection.name, inspection.site, inspection.accessPoint, inspection.startedAt, inspection.endedAt, inspection.routeDistanceM]);
  }
  const csv = rows.map((row) => row.map(quote).join(",")).join("\r\n");
  download(new Blob([csv], { type: "text/csv;charset=utf-8" }), `${safeName(inspection.name)}.csv`);
}

export function downloadJson(inspection) {
  const data = {
    ...inspection,
    observations: (inspection.observations || []).map((observation) => ({
      ...observation,
      evidenceBlob: undefined,
    })),
    evidence_note: "Evidence images and recorded video remain in local browser storage and are not included in this JSON export.",
  };
  download(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
    `${safeName(inspection.name)}.json`,
  );
}

export function downloadInspectionBackup(inspection, videoChunks) {
  const entries = [];
  const observations = (inspection.observations || []).map((observation) => {
    const evidenceFile = observation.evidenceBlob
      ? `evidence/${safeName(observation.id)}.jpg`
      : null;
    if (evidenceFile) entries.push({ name: evidenceFile, content: observation.evidenceBlob });
    const { evidenceBlob, ...metadata } = observation;
    return { ...metadata, evidence_file: evidenceFile };
  });
  const videoFile = videoChunks.length ? "inspection.webm" : null;
  if (videoFile) entries.push({ name: videoFile, content: new Blob(videoChunks, { type: "video/webm" }) });
  const manifest = {
    schema_version: 1,
    ...inspection,
    observations,
    video_file: videoFile,
    evidence_note: "This archive contains the inspection evidence images and video captured on this device.",
  };
  entries.unshift({
    name: "manifest.json",
    content: new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" }),
  });
  download(createTarArchive(entries), `${safeName(inspection.name)}-backup.tar`);
}

export function createTarArchive(entries) {
  const parts = [];
  for (const entry of entries) {
    const size = entry.content instanceof Blob ? entry.content.size : entry.content.byteLength;
    parts.push(tarHeader(entry.name, size), entry.content);
    const paddingLength = (512 - (size % 512)) % 512;
    if (paddingLength) parts.push(new Uint8Array(paddingLength));
  }
  parts.push(new Uint8Array(1024));
  return new Blob(parts, { type: "application/x-tar" });
}

function tarHeader(name, size) {
  const header = new Uint8Array(512);
  const writeText = (offset, length, value) => {
    const bytes = new TextEncoder().encode(value);
    if (bytes.length > length) throw new Error(`Archive path is too long: ${name}`);
    header.set(bytes, offset);
  };
  const writeOctal = (offset, length, value) => {
    const bytes = new TextEncoder().encode(`${value.toString(8).padStart(length - 1, "0")}\0`);
    header.set(bytes, offset);
  };

  writeText(0, 100, name);
  writeOctal(100, 8, 0o644);
  writeOctal(108, 8, 0);
  writeOctal(116, 8, 0);
  writeOctal(124, 12, size);
  writeOctal(136, 12, Math.floor(Date.now() / 1000));
  header.fill(0x20, 148, 156);
  header[156] = "0".charCodeAt(0);
  writeText(257, 6, "ustar\0");
  writeText(263, 2, "00");
  writeText(265, 32, "auto-dir");
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  const checksumText = `${checksum.toString(8).padStart(6, "0")}\0 `;
  header.set(new TextEncoder().encode(checksumText), 148);
  return header;
}

function safeName(value) {
  return (value || "auto-dir-inspection").trim().replace(/[^a-z0-9-_]+/gi, "-").replace(/^-|-$/g, "") || "auto-dir-inspection";
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
