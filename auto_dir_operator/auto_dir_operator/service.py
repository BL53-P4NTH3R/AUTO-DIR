"""Start the ROS 2 bridge and local operator web service."""

import argparse
import os
import threading
import time

import rclpy
import uvicorn
from rclpy.executors import MultiThreadedExecutor

from .bridge_node import AutoDirBridgeNode
from .http_server import create_app


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the AUTO-DIR edge operator service")
    parser.add_argument("--host", default="127.0.0.1", help="Bind address (default: local device only)")
    parser.add_argument("--port", type=int, default=8080, help="HTTP port")
    parser.add_argument(
        "--token",
        default=os.environ.get("AUTO_DIR_OPERATOR_TOKEN"),
        help="operator access token (or AUTO_DIR_OPERATOR_TOKEN environment variable)",
    )
    parser.add_argument(
        "--ssl-certfile",
        default=os.environ.get("AUTO_DIR_OPERATOR_SSL_CERTFILE"),
        help="trusted TLS certificate (or AUTO_DIR_OPERATOR_SSL_CERTFILE)",
    )
    parser.add_argument(
        "--ssl-keyfile",
        default=os.environ.get("AUTO_DIR_OPERATOR_SSL_KEYFILE"),
        help="TLS private key (or AUTO_DIR_OPERATOR_SSL_KEYFILE)",
    )
    args, ros_args = parser.parse_known_args()

    if bool(args.ssl_certfile) != bool(args.ssl_keyfile):
        parser.error("--ssl-certfile and --ssl-keyfile must be supplied together")
    if args.host not in ("127.0.0.1", "localhost", "::1") and not args.ssl_certfile:
        parser.error("Network binds require a trusted TLS certificate; supply --ssl-certfile and --ssl-keyfile")

    rclpy.init(args=ros_args or None)
    node = AutoDirBridgeNode()
    executor = MultiThreadedExecutor()
    executor.add_node(node)
    ros_thread = threading.Thread(target=executor.spin, name="auto-dir-ros", daemon=True)
    ros_thread.start()

    try:
        uvicorn.run(
            create_app(node, args.token),
            host=args.host,
            port=args.port,
            ssl_certfile=args.ssl_certfile,
            ssl_keyfile=args.ssl_keyfile,
        )
    finally:
        node.set_command(0.0, 0.0)
        time.sleep(0.1)
        executor.shutdown(timeout_sec=1.0)
        executor.remove_node(node)
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()
        ros_thread.join(timeout=1.0)
