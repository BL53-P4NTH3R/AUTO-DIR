"""Launch the operator edge bridge and local browser application."""

from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument
from launch.substitutions import LaunchConfiguration, PathJoinSubstitution
from launch_ros.actions import Node
from launch_ros.substitutions import FindPackageShare


def generate_launch_description():
    parameters = PathJoinSubstitution(
        [FindPackageShare("auto_dir_operator"), "config", "operator.yaml"]
    )
    return LaunchDescription(
        [
            DeclareLaunchArgument(
                "host",
                default_value="127.0.0.1",
                description="Bind address; use a trusted TLS certificate before binding to the rover network",
            ),
            DeclareLaunchArgument("port", default_value="8080", description="Operator app HTTPS port"),
            Node(
                package="auto_dir_operator",
                executable="auto_dir_operator",
                name="auto_dir_operator_bridge",
                output="screen",
                emulate_tty=True,
                arguments=["--host", LaunchConfiguration("host"), "--port", LaunchConfiguration("port")],
                parameters=[parameters],
            ),
        ]
    )
