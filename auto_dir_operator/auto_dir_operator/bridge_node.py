"""ROS 2 adapter used by the local operator web service."""

import math
import threading
import time

from geometry_msgs.msg import TwistStamped
from nav_msgs.msg import Odometry
from rclpy.node import Node
from rclpy.qos import HistoryPolicy, QoSProfile, ReliabilityPolicy
from sensor_msgs.msg import BatteryState, CompressedImage

from .operator_logic import (
    MAX_ANGULAR_RAD_S,
    MAX_LINEAR_M_S,
    DriveCommandWatchdog,
)


class AutoDirBridgeNode(Node):
    """Cache rover observations and publish bounded, watchdog-protected velocity commands."""

    def __init__(self) -> None:
        super().__init__("auto_dir_operator_bridge")
        self.declare_parameter("cmd_vel_topic", "/cmd_vel")
        self.declare_parameter("odom_topic", "/odom")
        self.declare_parameter("battery_topic", "/battery_state")
        self.declare_parameter("camera_topic", "/camera/image_raw/compressed")
        self.declare_parameter("control_timeout_sec", 0.35)
        self.declare_parameter("max_linear_m_s", MAX_LINEAR_M_S)
        self.declare_parameter("max_angular_rad_s", MAX_ANGULAR_RAD_S)

        self._control_timeout = float(self.get_parameter("control_timeout_sec").value)
        self._max_linear = float(self.get_parameter("max_linear_m_s").value)
        self._max_angular = float(self.get_parameter("max_angular_rad_s").value)
        if not math.isfinite(self._control_timeout) or self._control_timeout <= 0.0:
            raise ValueError("control_timeout_sec must be positive")
        if (
            not math.isfinite(self._max_linear)
            or self._max_linear <= 0.0
            or self._max_linear > MAX_LINEAR_M_S
        ):
            raise ValueError(f"max_linear_m_s must be within (0, {MAX_LINEAR_M_S}]")
        if (
            not math.isfinite(self._max_angular)
            or self._max_angular <= 0.0
            or self._max_angular > MAX_ANGULAR_RAD_S
        ):
            raise ValueError(f"max_angular_rad_s must be within (0, {MAX_ANGULAR_RAD_S}]")

        self._state_lock = threading.Lock()
        self._command_watchdog = DriveCommandWatchdog(self._control_timeout)
        self._state = {
            "odom": None,
            "battery": None,
            "camera_sequence": 0,
            "camera_frame": None,
            "camera_mime": "image/jpeg",
            "camera_received_at": None,
        }
        command_topic = str(self.get_parameter("cmd_vel_topic").value)
        odom_topic = str(self.get_parameter("odom_topic").value)
        battery_topic = str(self.get_parameter("battery_topic").value)
        camera_topic = str(self.get_parameter("camera_topic").value)

        self._command_publisher = self.create_publisher(TwistStamped, command_topic, 10)
        self.create_subscription(Odometry, odom_topic, self._on_odometry, 10)
        self.create_subscription(BatteryState, battery_topic, self._on_battery, 10)
        camera_qos = QoSProfile(
            history=HistoryPolicy.KEEP_LAST,
            depth=1,
            reliability=ReliabilityPolicy.BEST_EFFORT,
        )
        self.create_subscription(CompressedImage, camera_topic, self._on_camera, camera_qos)
        self.create_timer(0.05, self._publish_command)
        self.get_logger().info(
            "Operator bridge topics: "
            f"cmd_vel={command_topic}, odom={odom_topic}, "
            f"battery={battery_topic}, camera={camera_topic}"
        )

    @property
    def command_limits(self) -> tuple[float, float]:
        return self._max_linear, self._max_angular

    def set_command(self, linear_x: float, angular_z: float) -> None:
        self._command_watchdog.update(linear_x, angular_z, time.monotonic())

    def _publish_command(self) -> None:
        target = self._command_watchdog.command_at(time.monotonic())
        if target is None:
            return

        message = TwistStamped()
        message.header.stamp = self.get_clock().now().to_msg()
        message.twist.linear.x = target[0]
        message.twist.angular.z = target[1]
        self._command_publisher.publish(message)

    def _on_odometry(self, message: Odometry) -> None:
        position = message.pose.pose.position
        orientation = message.pose.pose.orientation
        yaw = math.atan2(
            2.0 * (orientation.w * orientation.z + orientation.x * orientation.y),
            1.0 - 2.0 * (orientation.y * orientation.y + orientation.z * orientation.z),
        )
        value = {
            "x_m": position.x,
            "y_m": position.y,
            "yaw_rad": yaw,
            "linear_x_m_s": message.twist.twist.linear.x,
            "angular_z_rad_s": message.twist.twist.angular.z,
            "received_at": time.monotonic(),
        }
        value["finite"] = all(
            math.isfinite(value[field])
            for field in ("x_m", "y_m", "yaw_rad", "linear_x_m_s", "angular_z_rad_s")
        )
        with self._state_lock:
            self._state["odom"] = value

    def _on_battery(self, message: BatteryState) -> None:
        percentage = message.percentage
        value = {
            "percentage": percentage if math.isfinite(percentage) and percentage >= 0.0 else None,
            "voltage_v": message.voltage if math.isfinite(message.voltage) else None,
            "received_at": time.monotonic(),
        }
        with self._state_lock:
            self._state["battery"] = value

    def _on_camera(self, message: CompressedImage) -> None:
        if not message.data:
            return
        fmt = message.format.lower()
        mime = "image/png" if "png" in fmt else "image/jpeg"
        with self._state_lock:
            self._state["camera_sequence"] += 1
            self._state["camera_frame"] = bytes(message.data)
            self._state["camera_mime"] = mime
            self._state["camera_received_at"] = time.monotonic()

    def camera_frame(self) -> tuple[int, bytes | None, str]:
        with self._state_lock:
            return (
                self._state["camera_sequence"],
                self._state["camera_frame"],
                self._state["camera_mime"],
            )

    def snapshot(self) -> dict[str, object]:
        now = time.monotonic()
        with self._state_lock:
            odom = self._state["odom"]
            battery = self._state["battery"]
            camera_received_at = self._state["camera_received_at"]
            odom_copy = dict(odom) if odom is not None else None
            battery_copy = dict(battery) if battery is not None else None

        if odom_copy is not None:
            age = now - float(odom_copy.pop("received_at"))
            odom_copy["age_sec"] = round(age, 2)
            finite = bool(odom_copy.pop("finite"))
            odom_copy["available"] = age <= 2.0 and finite
        if battery_copy is not None:
            age = now - float(battery_copy.pop("received_at"))
            battery_copy["age_sec"] = round(age, 2)
            battery_copy["available"] = age <= 10.0

        camera_age = (
            now - camera_received_at if camera_received_at is not None else None
        )
        return {
            "bridge": "online",
            "observed_at": time.time(),
            "odometry": odom_copy,
            "battery": battery_copy,
            "camera": {
                "available": camera_age is not None and camera_age <= 2.0,
                "age_sec": round(camera_age, 2) if camera_age is not None else None,
            },
            "limits": {
                "linear_x_m_s": self._max_linear,
                "angular_z_rad_s": self._max_angular,
                "watchdog_sec": self._control_timeout,
            },
        }
