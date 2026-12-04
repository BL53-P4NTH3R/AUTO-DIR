import assert from "node:assert/strict";
import test from "node:test";
import { appendRouteSample, formatDistance, routeDistance } from "../auto_dir_operator/static/route.js";
import { createTarArchive } from "../auto_dir_operator/static/report.js";

test("route records fresh odometry and accumulates travelled distance", () => {
  const first = appendRouteSample([], { available: true, x_m: 1, y_m: 2, yaw_rad: 0 }, 1000);
  const second = appendRouteSample(first, { available: true, x_m: 4, y_m: 6, yaw_rad: 1 }, 1600);
  assert.equal(routeDistance(second), 5);
  assert.equal(formatDistance(routeDistance(second)), "5.0 m");
});

test("route skips stale, invalid, and too-frequent odometry samples", () => {
  const route = appendRouteSample([], { available: true, x_m: 0, y_m: 0, yaw_rad: 0 }, 1000);
  assert.equal(appendRouteSample(route, { available: true, x_m: 1, y_m: 0, yaw_rad: 0 }, 1200), route);
  assert.equal(appendRouteSample(route, { available: false, x_m: 1, y_m: 0, yaw_rad: 0 }, 1700), route);
  assert.equal(appendRouteSample(route, { available: true, x_m: NaN, y_m: 0, yaw_rad: 0 }, 1700), route);
});

test("full backup archive uses valid tar headers and preserves binary entries", async () => {
  const archive = createTarArchive([
    { name: "manifest.json", content: new Blob(['{"schema_version":1}']) },
    { name: "evidence/photo.jpg", content: new Blob([new Uint8Array([0xff, 0xd8, 0xff])]) },
  ]);
  const bytes = new Uint8Array(await archive.arrayBuffer());
  const header = new TextDecoder().decode(bytes.slice(0, 100)).replace(/\0.*$/, "");
  const manifestSize = Number.parseInt(
    new TextDecoder().decode(bytes.slice(124, 136)).replace(/\0.*$/, "").trim(),
    8,
  );
  assert.equal(header, "manifest.json");
  assert.equal(new TextDecoder().decode(bytes.slice(512, 512 + manifestSize)), '{"schema_version":1}');

  const evidenceOffset = 512 + Math.ceil(manifestSize / 512) * 512;
  const evidenceHeader = new TextDecoder().decode(bytes.slice(evidenceOffset, evidenceOffset + 100)).replace(/\0.*$/, "");
  assert.equal(evidenceHeader, "evidence/photo.jpg");
  assert.deepEqual([...bytes.slice(evidenceOffset + 512, evidenceOffset + 515)], [0xff, 0xd8, 0xff]);
});
