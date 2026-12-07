import math
import unittest

from auto_dir_operator.operator_logic import (
    DriveCommandWatchdog,
    MAX_ANGULAR_RAD_S,
    MAX_LINEAR_M_S,
    validate_drive_command,
)


class ValidateDriveCommandTests(unittest.TestCase):
    def test_accepts_commands_at_rover_speed_limits(self):
        self.assertEqual(
            validate_drive_command(
                {"linear_x": MAX_LINEAR_M_S, "angular_z": -MAX_ANGULAR_RAD_S}
            ),
            (MAX_LINEAR_M_S, -MAX_ANGULAR_RAD_S),
        )

    def test_rejects_non_finite_values(self):
        for value in (math.nan, math.inf, -math.inf):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "finite"):
                validate_drive_command({"linear_x": value, "angular_z": 0.0})

    def test_rejects_boolean_and_out_of_range_commands(self):
        invalid = (
            {"linear_x": True, "angular_z": 0.0},
            {"linear_x": MAX_LINEAR_M_S + 0.001, "angular_z": 0.0},
            {"linear_x": 0.0, "angular_z": MAX_ANGULAR_RAD_S + 0.001},
        )
        for command in invalid:
            with self.subTest(command=command), self.assertRaises(ValueError):
                validate_drive_command(command)


class DriveCommandWatchdogTests(unittest.TestCase):
    def test_publishes_zero_once_when_idle_and_stale(self):
        watchdog = DriveCommandWatchdog(0.35)
        self.assertEqual(watchdog.command_at(0.0), (0.0, 0.0))
        self.assertIsNone(watchdog.command_at(0.1))

        watchdog.update(0.05, 0.0, 1.0)
        self.assertEqual(watchdog.command_at(1.34), (0.05, 0.0))
        self.assertEqual(watchdog.command_at(1.36), (0.0, 0.0))
        self.assertIsNone(watchdog.command_at(1.4))

    def test_fresh_command_restarts_watchdog_after_stop(self):
        watchdog = DriveCommandWatchdog(0.35)
        watchdog.command_at(0.0)
        watchdog.update(0.0, 0.4, 1.0)
        self.assertEqual(watchdog.command_at(1.1), (0.0, 0.4))
        self.assertEqual(watchdog.command_at(1.36), (0.0, 0.0))
        self.assertIsNone(watchdog.command_at(1.4))
        watchdog.update(-0.02, 0.0, 2.0)
        self.assertEqual(watchdog.command_at(2.1), (-0.02, 0.0))

    def test_rejects_non_finite_timeout(self):
        with self.assertRaisesRegex(ValueError, "positive finite"):
            DriveCommandWatchdog(math.nan)


if __name__ == "__main__":
    unittest.main()
