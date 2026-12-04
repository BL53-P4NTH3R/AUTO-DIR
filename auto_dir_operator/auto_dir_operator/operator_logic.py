"""ROS-independent validation and limits for operator-issued drive commands."""

import math
import threading
from collections.abc import Mapping


MAX_LINEAR_M_S = 0.11
MAX_ANGULAR_RAD_S = 0.95


class DriveCommandWatchdog:
    """Keep a target alive only while browser commands are refreshed."""

    def __init__(self, timeout_sec: float) -> None:
        if not math.isfinite(timeout_sec) or timeout_sec <= 0.0:
            raise ValueError("watchdog timeout must be a positive finite number")
        self._timeout_sec = timeout_sec
        self._lock = threading.Lock()
        self._target = (0.0, 0.0)
        self._received_at: float | None = None
        self._stopped = False

    def update(self, linear_x: float, angular_z: float, received_at: float) -> None:
        with self._lock:
            self._target = (linear_x, angular_z)
            self._received_at = received_at
            self._stopped = False

    def command_at(self, now: float) -> tuple[float, float] | None:
        with self._lock:
            fresh = (
                self._received_at is not None
                and now - self._received_at <= self._timeout_sec
            )
            if fresh:
                return self._target
            if self._stopped:
                return None
            self._stopped = True
            return (0.0, 0.0)


def validate_drive_command(
    payload: Mapping[str, object],
    *,
    max_linear_m_s: float = MAX_LINEAR_M_S,
    max_angular_rad_s: float = MAX_ANGULAR_RAD_S,
) -> tuple[float, float]:
    """Validate a drive command without silently clamping or coercing its values."""
    if (
        not math.isfinite(max_linear_m_s)
        or not math.isfinite(max_angular_rad_s)
        or max_linear_m_s <= 0.0
        or max_angular_rad_s <= 0.0
    ):
        raise ValueError("drive limits must be positive finite numbers")

    linear = payload.get("linear_x")
    angular = payload.get("angular_z")
    if isinstance(linear, bool) or not isinstance(linear, (int, float)):
        raise ValueError("linear_x must be a number")
    if isinstance(angular, bool) or not isinstance(angular, (int, float)):
        raise ValueError("angular_z must be a number")

    linear_value = float(linear)
    angular_value = float(angular)
    if not math.isfinite(linear_value) or not math.isfinite(angular_value):
        raise ValueError("drive values must be finite")
    if abs(linear_value) > max_linear_m_s:
        raise ValueError(f"linear_x must be within +/-{max_linear_m_s} m/s")
    if abs(angular_value) > max_angular_rad_s:
        raise ValueError(f"angular_z must be within +/-{max_angular_rad_s} rad/s")
    return linear_value, angular_value
