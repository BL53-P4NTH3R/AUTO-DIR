import unittest

from fastapi.testclient import TestClient

from auto_dir_operator.http_server import create_app
from auto_dir_operator.operator_logic import MAX_ANGULAR_RAD_S, MAX_LINEAR_M_S


class FakeBridge:
    command_limits = (MAX_LINEAR_M_S, MAX_ANGULAR_RAD_S)

    def __init__(self):
        self.commands = []

    def set_command(self, linear_x, angular_z):
        self.commands.append((linear_x, angular_z))

    def snapshot(self):
        return {"bridge": "online"}

    def camera_frame(self):
        return (0, None, "image/jpeg")


class OperatorHttpTests(unittest.TestCase):
    def setUp(self):
        self.bridge = FakeBridge()
        self.client = TestClient(create_app(self.bridge, "test-operator-token"))

    def test_drive_endpoints_require_a_valid_token(self):
        response = self.client.post("/api/v1/drive", json={"linear_x": 0.05, "angular_z": 0})
        self.assertEqual(response.status_code, 401)

        response = self.client.post("/api/v1/auth", json={"token": "wrong"})
        self.assertEqual(response.status_code, 401)

    def test_drive_commands_are_checked_against_bridge_limits(self):
        headers = {"Authorization": "Bearer test-operator-token"}
        invalid = self.client.post(
            "/api/v1/drive",
            headers=headers,
            json={"linear_x": MAX_LINEAR_M_S + 0.01, "angular_z": 0},
        )
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(self.bridge.commands, [])

        valid = self.client.post(
            "/api/v1/drive",
            headers=headers,
            json={"linear_x": MAX_LINEAR_M_S, "angular_z": 0},
        )
        self.assertEqual(valid.status_code, 202)
        self.assertEqual(self.bridge.commands, [(MAX_LINEAR_M_S, 0.0)])

    def test_stop_and_status_require_token_and_dispatch_zero(self):
        headers = {"Authorization": "Bearer test-operator-token"}
        status = self.client.get("/api/v1/status", headers=headers)
        self.assertEqual(status.json(), {"bridge": "online"})
        self.assertEqual(status.headers["x-content-type-options"], "nosniff")
        self.assertEqual(status.headers["x-frame-options"], "DENY")
        stopped = self.client.post("/api/v1/stop", headers=headers)
        self.assertEqual(stopped.status_code, 202)
        self.assertEqual(self.bridge.commands, [(0.0, 0.0)])

    def test_websocket_authenticates_before_streaming_telemetry(self):
        with self.client.websocket_connect("/api/v1/ws") as socket:
            socket.send_json({"token": "test-operator-token"})
            self.assertEqual(socket.receive_json()["type"], "authenticated")
            self.assertEqual(socket.receive_json()["type"], "telemetry")

    def test_websocket_drive_is_validated_and_disconnect_sends_stop(self):
        with self.client.websocket_connect("/api/v1/ws") as socket:
            socket.send_json({"token": "test-operator-token"})
            self.assertEqual(socket.receive_json()["type"], "authenticated")
            socket.receive_json()
            socket.send_json({"type": "drive", "linear_x": 0.05, "angular_z": 0.2})
            while socket.receive_json()["type"] != "command_accepted":
                pass
            self.assertEqual(self.bridge.commands[-1], (0.05, 0.2))

            socket.send_json(
                {"type": "drive", "linear_x": MAX_LINEAR_M_S + 1, "angular_z": 0}
            )
            while socket.receive_json()["type"] != "command_error":
                pass
            self.assertEqual(self.bridge.commands[-1], (0.0, 0.0))
        self.assertEqual(self.bridge.commands[-1], (0.0, 0.0))

    def test_api_respects_a_reduced_configured_speed_limit(self):
        self.bridge.command_limits = (0.04, 0.3)
        headers = {"Authorization": "Bearer test-operator-token"}
        response = self.client.post(
            "/api/v1/drive",
            headers=headers,
            json={"linear_x": 0.05, "angular_z": 0},
        )
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.bridge.commands, [])


if __name__ == "__main__":
    unittest.main()
