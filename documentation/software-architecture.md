# AUTO-DIR operator software architecture

## 1. Purpose and release boundary

This design defines the first field-usable software increment: a single-rover, human-operated inspection workflow that remains usable when the tablet or laptop loses its network connection. The existing ROS 2 Jazzy drive, odometry, SLAM/Nav2, firmware, and simulation components remain the rover foundation.

The operator release records observations; it does not diagnose a pipe, assign an automated condition rating, geolocate underground assets, or make maintenance decisions. Reports are operator-authored evidence for engineering review.

### System requirements

| ID | Requirement | Verification |
|---|---|---|
| SYS-OP-01 | Show camera, odometry, battery and connection values when their configured ROS topics publish fresh data; show unavailable values as unavailable. | Bridge/UI integration test on ROS hardware |
| SYS-OP-02 | Permit deliberate, bounded manual drive commands and stop on release, lost command heartbeat, or bridge shutdown. | Command-limit tests and restrained-robot stop test |
| SYS-OP-03 | Save inspection metadata, odometry route, human-entered observations and captured evidence locally while offline. | Browser storage test and offline acceptance test |
| SYS-OP-04 | Record/replay available camera video and seek to an observation timestamp. | Camera-in-loop acceptance test |
| SYS-OP-05 | Generate a printable report and CSV/JSON inspection exports without a cloud connection. | Report/export test |
| SYS-OP-06 | Restrict rover control and live telemetry to an authenticated operator on a trusted network. | Authentication and deployment-security test |

## 2. Context and deployment

```text
 Raspberry Pi / ROS 2 Jazzy (trusted rover LAN)
 +---------------------------------------------------------------+
 | Existing drive stack                                          |
 | /cmd_vel (TwistStamped) -> diff_drive_controller -> MBP/Nano   |
 | /odom (Odometry)          <- wheel encoder feedback            |
 | /battery_state (optional) <- sensor_msgs/BatteryState          |
 | /camera/image_raw/compressed (optional)                         |
 |                                                               |
 | auto_dir_operator                                              |
 |  +-- ROS node: topic adapter, odometry and image cache         |
 |  +-- command validation + 350 ms drive watchdog                |
 |  +-- authenticated FastAPI HTTP/WebSocket + static PWA         |
 +-----------------------------+---------------------------------+
                               | HTTPS/WSS on a trusted local LAN
                               v
 Laptop / tablet browser
 +---------------------------------------------------------------+
 | Installable offline app shell (service worker cache)           |
 | IndexedDB: inspections, route points, evidence, video chunks   |
 | Operator controls, human annotations, replay, print/CSV/JSON   |
 +---------------------------------------------------------------+
```

The bridge is a separate `ament_python` package, `auto_dir_operator`, installed beside the existing rover packages. It is launched independently so it can be restarted without restarting motor control. The default bind address is loopback. A non-loopback bind is rejected unless a TLS certificate and private key are configured; use a certificate trusted by the operator device for service-worker/offline support.

### Runtime and external interfaces

| Interface | Direction | Type / protocol | Notes |
|---|---|---|---|
| `cmd_vel_topic` (default `/cmd_vel`) | Bridge → rover | `geometry_msgs/TwistStamped` | Matches the existing Jazzy diff-drive controller. |
| `odom_topic` (default `/odom`) | Rover → bridge | `nav_msgs/Odometry` | Relative route only; wheel odometry drifts and is not GIS/GPS positioning. |
| `battery_topic` (default `/battery_state`) | Rover → bridge | `sensor_msgs/BatteryState` | Optional. The current hardware stack does not yet publish this topic; UI shows N/A. |
| `camera_topic` (default `/camera/image_raw/compressed`) | Rover → bridge | `sensor_msgs/CompressedImage` | Optional; default compressed-image topic is configurable for the installed camera driver. |
| `GET /api/v1/status` | Browser → bridge | HTTPS JSON | Requires a bearer token. |
| `POST /api/v1/drive`, `/api/v1/stop` | Browser → bridge | HTTPS JSON | Token required; strict finite-number and configured speed-limit validation. |
| `POST /api/v1/auth` | Browser → bridge | HTTPS JSON | Verifies the operator token. |
| `WS /api/v1/ws` | Browser ↔ bridge | WSS JSON + binary image frames | Token is the first message; drive heartbeat/STOP commands share this connection, telemetry is 4 Hz and latest camera frames are forwarded. Disconnect stops motion. |
| `/`, `/assets/*`, `/sw.js` | Bridge → browser | HTTPS | Static offline app shell; API paths are never service-worker cached. |

The ROS topic names, command timeout and maximum speed are ROS parameters in `auto_dir_operator/config/operator.yaml`. Limits may be reduced for commissioning but cannot be configured above the repository's existing real-robot caps (0.11 m/s linear, 0.95 rad/s angular).

## 3. Software decomposition

| Module | Responsibility |
|---|---|
| `bridge_node.py` | ROS subscriptions, telemetry snapshots, compressed-image cache and stamped drive publisher. ROS callbacks run under a `MultiThreadedExecutor`. |
| `operator_logic.py` | ROS-independent numeric validation and the shared maximum-speed contract; used by unit tests. |
| `http_server.py` | Token-protected HTTP/WebSocket endpoints and static asset hosting. Uses constant-time token comparison. |
| `service.py` | Process lifecycle, ROS executor thread, bind/TLS configuration, and zero-command shutdown. |
| `static/api.js` | Authenticated edge communication, connection state and reconnection. |
| `static/store.js` | IndexedDB schema and durable inspection/video operations. |
| `static/route.js` | Odometry sampling, relative distance and local SVG route trace. |
| `static/app.js` | Operator workflow, dead-man controls, camera capture, recording, replay and local record management. |
| `static/report.js` | Human-reviewed print report and CSV/JSON export. |
| `static/sw.js` | Cache-first app-shell support for an already-installed browser app; does not cache telemetry or commands. |

## 4. Data and offline behavior

An inspection record contains an ID, site/access-point text, start/end timestamps, status, route samples, estimated route distance and an ordered observation list. Route samples use odometry-frame `x/y/yaw` plus a browser timestamp. Each observation contains the operator-selected issue type and severity, free-text note, elapsed video time, relative distance, optional odometry coordinates and optional image Blob.

Video is recorded in browser-supported WebM chunks and committed to a separate IndexedDB object store as they arrive. Reports and local replay use those chunks without uploading footage. The interface does not send local inspection data to the bridge. Browser storage quotas and device loss remain operator responsibilities; export records regularly and verify free storage before long recordings.

Offline mode requires a first successful app load over HTTPS so the service worker can cache the app shell. IndexedDB records remain local on that device. If a browser does not support service workers, the already-open app still functions offline, but a reload requires reconnecting to the edge service.

CSV and JSON exports include inspection metadata, route and annotations. JSON intentionally omits binary video and evidence images; the print/PDF workflow includes captured evidence images. The per-inspection full-backup action creates a single TAR archive containing the JSON manifest, captured evidence images and recorded WebM video for offline transfer/back-up.

## 5. Safety, security and failure behavior

- The browser sends a velocity heartbeat while a drive control is held. Releasing controls, changing tabs, losing browser focus, or pressing STOP sends zero. The bridge independently publishes zero after 350 ms without a fresh browser command. The existing controller and firmware watchdogs remain additional layers; this app is not an emergency-stop circuit.
- Commands must be finite numeric values and remain inside configured limits. Invalid commands are rejected with an explicit HTTP error rather than silently clamped.
- The operator should test on a restrained/raised rover before a field trial. Keep a physical means of cutting motor power available. Do not rely on the browser for a safety-rated stop.
- An operator token is generated at service startup unless `AUTO_DIR_OPERATOR_TOKEN` is configured. The generated token is shown once in service logs; protect those logs. Keep a configured token out of source control and use a unique high-entropy value.
- Non-loopback service binds require TLS certificate and key. Use a certificate trusted by the tablet/laptop and a private, access-controlled rover network. Do not expose this service to the public internet. The single-token MVP has no user roles, revocation UI, audit server or fleet isolation.
- If odometry, battery or camera data is stale/unavailable, the app labels it unavailable. A missing camera or battery topic does not prevent route notes and observations, but it does prevent video/battery reporting. No value is fabricated.
- Network loss leaves the local app and inspection records available once cached. Drive controls are disabled when the live authenticated bridge connection drops; a bridge-side watchdog stops stale commands.
- `battery_state` is not present in the existing rover stack and a camera device/topic is not established by the current hardware description. Confirm each real driver topic and message QoS before field commissioning.

## 6. Verification and acceptance

### Automated checks

- Python unit tests cover speed-limit boundaries, non-finite inputs, booleans and out-of-range commands.
- Node tests cover odometry sample freshness and route-distance calculation.
- Run the web tests from `auto_dir_operator/`: `npm test`.
- Run Python tests from `auto_dir_operator/`: `python -m unittest discover -s test` (on the ROS host, source the Jazzy environment first).
- Build the ROS workspace on Ubuntu 24.04 / ROS 2 Jazzy with `colcon build --packages-up-to auto_dir_operator` and run `colcon test --packages-select auto_dir_operator`.

### Hardware acceptance checks (not replaceable by unit tests)

1. Verify the actual camera, battery and odometry topics/types/QoS using `ros2 topic list -t`, `ros2 topic echo`, and `ros2 topic hz`.
2. With wheels raised and physical power isolation available, connect over trusted TLS, verify forward/reverse/turn caps, release-to-stop, tab-close stop and the 350 ms bridge timeout.
3. Disconnect the operator network during a held command and confirm the rover stops. Then reconnect and verify telemetry recovers without losing local inspection data.
4. Record a short video with two marked observations; reload offline, replay both timestamps, print a report and inspect CSV/JSON exports.
5. Confirm local storage quota, camera placement/lighting and odometry drift are acceptable for the intended drain and inspection duration.

## 7. Deferred platform increment

GIS basemaps and manhole asset identity, georeferencing, cloud synchronization, multi-rover fleet/mission management, role-based access, automatic defect inference/severity scoring, predictive maintenance, fleet health and centralized analytics are intentionally not implemented in this single-rover offline release. The edge boundary and inspection record are the integration seam for a later sync service; any upload must be explicit, resumable, authenticated and consented by the operator.
