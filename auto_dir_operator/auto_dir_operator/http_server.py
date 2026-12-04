"""Authenticated HTTP and WebSocket interface for the browser operator application."""

import asyncio
import json
import logging
import secrets
from pathlib import Path
from typing import Any, Protocol

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .operator_logic import validate_drive_command


LOGGER = logging.getLogger("auto_dir_operator")
STATIC_DIR = Path(__file__).resolve().parent / "static"


class OperatorBridge(Protocol):
    @property
    def command_limits(self) -> tuple[float, float]: ...

    def set_command(self, linear_x: float, angular_z: float) -> None: ...

    def snapshot(self) -> dict[str, object]: ...

    def camera_frame(self) -> tuple[int, bytes | None, str]: ...


def create_app(node: OperatorBridge, access_token: str | None = None) -> FastAPI:
    token = access_token or secrets.token_urlsafe(32)
    if not access_token:
        LOGGER.warning(
            "No AUTO_DIR_OPERATOR_TOKEN configured. Use this one-time operator token: %s",
            token,
        )

    app = FastAPI(title="AUTO-DIR Operator", docs_url=None, redoc_url=None)

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self'; "
            "img-src 'self' blob: data:; media-src 'self' blob:; "
            "connect-src 'self' ws: wss:; object-src 'none'; "
            "base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
        )
        if request.url.scheme == "https":
            response.headers["Strict-Transport-Security"] = "max-age=31536000"
        return response

    def is_authorized(supplied: str | None) -> bool:
        return supplied is not None and secrets.compare_digest(supplied, token)

    def require_authorization(request: Request) -> None:
        scheme, separator, supplied = request.headers.get("authorization", "").partition(" ")
        if not separator or scheme.lower() != "bearer" or not is_authorized(supplied):
            raise HTTPException(status_code=401, detail="Operator token required")

    @app.get("/")
    async def index() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html")

    @app.get("/sw.js")
    async def service_worker() -> FileResponse:
        return FileResponse(
            STATIC_DIR / "sw.js",
            media_type="application/javascript",
            headers={"Service-Worker-Allowed": "/"},
        )

    @app.post("/api/v1/auth")
    async def authenticate(request: Request) -> dict[str, bool]:
        try:
            payload: Any = await request.json()
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise HTTPException(status_code=400, detail="Expected a JSON body") from exc
        supplied = payload.get("token") if isinstance(payload, dict) else None
        if not isinstance(supplied, str) or not is_authorized(supplied):
            raise HTTPException(status_code=401, detail="Invalid operator token")
        return {"authenticated": True}

    @app.get("/api/v1/status")
    async def status(request: Request) -> dict[str, object]:
        require_authorization(request)
        return node.snapshot()

    @app.post("/api/v1/drive", status_code=202)
    async def drive(request: Request) -> dict[str, object]:
        require_authorization(request)
        try:
            payload: Any = await request.json()
            if not isinstance(payload, dict):
                raise ValueError("drive command must be a JSON object")
            max_linear, max_angular = node.command_limits
            linear_x, angular_z = validate_drive_command(
                payload,
                max_linear_m_s=max_linear,
                max_angular_rad_s=max_angular,
            )
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise HTTPException(status_code=400, detail="Expected a JSON body") from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        node.set_command(linear_x, angular_z)
        return {"accepted": True, "linear_x": linear_x, "angular_z": angular_z}

    @app.post("/api/v1/stop", status_code=202)
    async def stop(request: Request) -> dict[str, bool]:
        require_authorization(request)
        node.set_command(0.0, 0.0)
        return {"accepted": True}

    app.mount("/assets", StaticFiles(directory=STATIC_DIR), name="assets")

    @app.websocket("/api/v1/ws")
    async def telemetry(websocket: WebSocket) -> None:
        await websocket.accept()
        authenticated = False
        receiver: asyncio.Task[None] | None = None
        try:
            raw_auth = await asyncio.wait_for(websocket.receive_text(), timeout=5.0)
            auth_message = json.loads(raw_auth)
            supplied = auth_message.get("token") if isinstance(auth_message, dict) else None
            if not isinstance(supplied, str) or not is_authorized(supplied):
                await websocket.close(code=1008, reason="Invalid operator token")
                return

            authenticated = True
            await websocket.send_json({"type": "authenticated"})
            command_responses: asyncio.Queue[dict[str, str]] = asyncio.Queue()
            disconnected = asyncio.Event()

            async def receive_commands() -> None:
                while True:
                    try:
                        raw_command = await websocket.receive_text()
                    except WebSocketDisconnect:
                        disconnected.set()
                        return
                    try:
                        command: Any = json.loads(raw_command)
                        if not isinstance(command, dict):
                            raise ValueError("command must be a JSON object")
                        if command.get("type") == "stop":
                            node.set_command(0.0, 0.0)
                            await command_responses.put({"type": "command_accepted"})
                        elif command.get("type") == "drive":
                            max_linear, max_angular = node.command_limits
                            linear_x, angular_z = validate_drive_command(
                                command,
                                max_linear_m_s=max_linear,
                                max_angular_rad_s=max_angular,
                            )
                            node.set_command(linear_x, angular_z)
                            await command_responses.put({"type": "command_accepted"})
                        else:
                            raise ValueError("command type must be drive or stop")
                    except (json.JSONDecodeError, ValueError) as exc:
                        node.set_command(0.0, 0.0)
                        await command_responses.put(
                            {"type": "command_error", "detail": str(exc)}
                        )

            receiver = asyncio.create_task(receive_commands())
            last_telemetry = 0.0
            last_camera_sequence = -1
            while not disconnected.is_set():
                while not command_responses.empty():
                    await websocket.send_json(command_responses.get_nowait())
                now = asyncio.get_running_loop().time()
                if now - last_telemetry >= 0.25:
                    await websocket.send_json({"type": "telemetry", "data": node.snapshot()})
                    last_telemetry = now

                sequence, frame, mime = node.camera_frame()
                if frame is not None and sequence != last_camera_sequence:
                    await websocket.send_json(
                        {"type": "camera", "mime": mime, "sequence": sequence}
                    )
                    await websocket.send_bytes(frame)
                    last_camera_sequence = sequence
                await asyncio.sleep(0.05)
        except (asyncio.TimeoutError, json.JSONDecodeError):
            await websocket.close(code=1008, reason="Authentication required")
        except WebSocketDisconnect:
            return
        finally:
            if receiver is not None:
                receiver.cancel()
                try:
                    await receiver
                except asyncio.CancelledError:
                    pass
            if authenticated:
                node.set_command(0.0, 0.0)

    return app
