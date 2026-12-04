# Auto-DIR

**Autonomous Drainage Inspection Rover**

Auto-DIR is a compact, differential-drive ROS 2 rover for inspecting storm drains and culverts. It combines a modelled wheeled chassis, wheel encoders, an Arduino Nano motor controller, a Camsense X1 360-degree lidar, SLAM Toolbox, and Nav2.

The repository supports both Gazebo Harmonic simulation and operation on a real robot with a Raspberry Pi.

## Features

- Differential-drive base with encoder feedback
- Arduino Nano motor-control firmware using MBP v1
- `ros2_control` hardware interface for simulation and the real robot
- Camsense X1 lidar support
- 2D SLAM with `slam_toolbox`
- Autonomous navigation and RViz goals with Nav2
- Gazebo Harmonic simulation
- Persistent Arduino PID gains stored in EEPROM
- Udev rules for stable Nano and lidar device names
- Offline-first browser operator console with inspection recording, annotations, replay and reports

## Repository layout

| Path | Purpose |
|---|---|
| `auto_dir_description/` | Robot URDF/xacro model, meshes, Gazebo plugins, lidar model, wheel geometry and controller parameters |
| `auto_dir_hardware/` | `auto_dir_hardware/AutoDirSystem` `ros2_control` plugin for serial communication with the Nano |
| `auto_dir_bringup/` | Launch files and configuration for the real robot, SLAM and Nav2 |
| `auto_dir_operator/` | Authenticated edge bridge and installable offline browser operator app |
| `firmware/auto_dir_arduino/` | Arduino Nano firmware for motor control and wheel odometry |
| `auto_dir_CAD/` | FreeCAD source and STEP/STL exports for the mechanical chassis |

## System overview

```text
Teleop or Nav2
      |
      v
/cmd_vel (geometry_msgs/TwistStamped)
      |
      v
diff_drive_controller
      |
      v
AutoDirSystem -- MBP over serial --> Arduino Nano --> L298N --> motors
      |
      v
Encoder positions and wheel velocities
      |
      v
/odom and base_footprint TF

Camsense X1 -> /scan -> slam_toolbox -> map
                                  |
                                  +--> Nav2
```

## Software requirements

- Ubuntu with ROS 2 Jazzy
- Gazebo Harmonic
- `colcon`
- `xacro`
- `teleop_twist_keyboard`
- `slam_toolbox`
- `nav2_bringup`
- Gazebo packages: `ros_gz_sim`, `ros_gz_bridge`, `gz_ros2_control`
- `camsense_x1_ros2` for the real lidar

The laptop and Raspberry Pi must use the same `ROS_DOMAIN_ID`. Do not set `ROS_AUTOMATIC_DISCOVERY_RANGE=LOCALHOST` when connecting the Pi and laptop over the network.

## Operator application

The `auto_dir_operator` package adds a browser-based field console. Inspections, route samples, evidence photos and camera recordings are stored in the operator device's browser; no cloud upload is performed. The app is designed for human review and shows N/A when optional camera or battery telemetry is not being published. Export a full per-inspection TAR backup to carry the metadata, photos and recorded video off the device.

Build the package with the workspace, then launch it on the Pi after the real-robot driver:

```bash
ros2 launch auto_dir_operator operator.launch.py
```

The service binds to loopback by default. To allow a tablet/laptop on the rover LAN, configure a certificate trusted by that device and an operator token, then launch with:

```bash
export AUTO_DIR_OPERATOR_TOKEN='use-a-unique-high-entropy-token'
export AUTO_DIR_OPERATOR_SSL_CERTFILE=/etc/auto-dir/tls/operator.crt
export AUTO_DIR_OPERATOR_SSL_KEYFILE=/etc/auto-dir/tls/operator.key
ros2 launch auto_dir_operator operator.launch.py host:=0.0.0.0 port:=8080
```

Open `https://<pi-address>:8080` on the operator device and enter the token. Non-loopback binds without TLS are rejected. Install/use the app once while connected so its service worker can cache the offline shell. Keep the token and TLS private key out of source control. The app currently expects `/odom`, `/cmd_vel`, `/camera/image_raw/compressed`, and optional `/battery_state`; override topics in `auto_dir_operator/config/operator.yaml` for actual sensors.

See [documentation/software-architecture.md](documentation/software-architecture.md) for requirements, interfaces, safety constraints, deployment and acceptance checks.

## Build

Place `AUTO-DIR` in a ROS 2 workspace:

```bash
cd ~/auto_dir_ws
rosdep install --from-paths src --ignore-src -y
colcon build --symlink-install
source install/setup.bash
```

To verify the model:

```bash
ros2 pkg prefix auto_dir_description
xacro $(ros2 pkg prefix auto_dir_description)/share/auto_dir_description/urdf/auto_dir.urdf.xacro \
  hardware:=sim > /tmp/auto_dir.urdf
check_urdf /tmp/auto_dir.urdf
```

## Simulation

Inspect the robot and joints in RViz:

```bash
source ~/auto_dir_ws/install/setup.bash
ros2 launch auto_dir_description display.launch.py
```

Start Gazebo:

```bash
ros2 launch auto_dir_description gazebo.launch.py
ros2 launch auto_dir_description gazebo.launch.py gui:=false
```

In another terminal:

```bash
source ~/auto_dir_ws/install/setup.bash
ros2 run teleop_twist_keyboard teleop_twist_keyboard --ros-args -p stamped:=true
```

The default wheel geometry is configured in `auto_dir_description/config/wheels/drive.yaml`.

## Hardware

### Main components

- Differential-drive robot with two encoder-equipped wheels
- Front caster
- Arduino Nano ATmega328P
- L298N motor driver
- Raspberry Pi 4
- Camsense X1 lidar
- 360-degree Dreame LDS represented in the model and CAD

The measured/modelled wheel radius is `0.0325 m`. The wheel separation used in the software is `0.222 m`, based on the CAD. This should be verified by physically measuring tyre centre to tyre centre.

### Arduino firmware

The firmware is under `firmware/auto_dir_arduino/`. It is not a ROS 2 package.

Configure the Arduino IDE for:

- Board: **Arduino Nano**
- Processor: **ATmega328P**
- Serial baud: `115200`

Use the old bootloader variant if a Nano with the old bootloader refuses to upload.

The standard motor and encoder pinout is defined in `config.h` and should not be changed unless the wiring is changed:

| Function | Pin |
|---|---|
| Left motor | D10/D6 |
| Right motor | D9/D5 |
| Left encoder | D2/D3 |
| Right encoder | A4/A5 |
| Serial | D0/D1 at 115200 baud |

Encoder values are expected to be `3960` counts per wheel revolution, and both motor direction flags are currently `0`.

Flash the firmware with USB power only. Disconnect the Pi serial wires while uploading; they can interfere with the Nano bootloader.

### Raspberry Pi serial setup

The real-robot launch file checks these locations in order:

1. `/dev/auto_dir_arduino`
2. `/dev/serial0`
3. `/dev/ttyAMA0`
4. USB serial devices

For a UART connection, disable Bluetooth on the Pi so that `/dev/ttyAMA0` is free, install the udev rule, and add the user to `dialout`:

```bash
sudo cp auto_dir_bringup/config/99-auto_dir.rules /etc/udev/rules.d/99-auto_dir.rules
sudo udevadm control --reload-rules
sudo udevadm trigger
sudo usermod -aG dialout "$USER"
```

If the Nano is connected to the Pi GPIO UART, `/boot/firmware/config.txt` should include:

```ini
dtoverlay=disable-bt
```

Remove the serial console from `cmdline.txt` and reboot before using `/dev/ttyAMA0`.

### Udev devices

The included rule creates:

- `/dev/auto_dir_arduino` for `ttyAMA0`
- `/dev/auto_dir_lidar` for Camsense X1 FTDI devices with VID `0403` and PID `6001`

Verify the lidar ID before relying on the rule:

```bash
udevadm info -a -n /dev/ttyUSB0 | grep -E "idVendor|idProduct"
ls -l /dev/auto_dir_arduino /dev/auto_dir_lidar
```

## Run the real robot

Keep the robot raised or restrained while the first motor commands are tested.

Launch the robot driver:

```bash
source ~/auto_dir_ws/install/setup.bash
ros2 launch auto_dir_bringup real_robot.launch.py
```

Options:

```bash
ros2 launch auto_dir_bringup real_robot.launch.py device:=/dev/ttyAMA0
ros2 launch auto_dir_bringup real_robot.launch.py lidar:=false
ros2 launch auto_dir_bringup real_robot.launch.py lidar_port:=/dev/ttyUSB0
```

The launch starts `robot_state_publisher`, the `controller_manager`, `joint_state_broadcaster`, `diff_drive_controller`, and the Camsense X1 node when available.

In another terminal:

```bash
source ~/auto_dir_ws/install/setup.bash
ros2 run teleop_twist_keyboard teleop_twist_keyboard --ros-args -p stamped:=true
```

### Useful ROS 2 checks

```bash
ros2 control list_controllers
ros2 topic echo /odom
ros2 topic echo /scan
ros2 topic hz /scan
ros2 topic echo /joint_states
```

## SLAM and Nav2

Run the real robot driver on the Raspberry Pi:

```bash
ros2 launch auto_dir_bringup real_robot.launch.py
```

Run SLAM and Nav2 on the laptop:

```bash
source ~/auto_dir_ws/install/setup.bash
ros2 launch auto_dir_bringup slam_nav.launch.py
```

For mapping only:

```bash
ros2 launch auto_dir_bringup slam_nav.launch.py nav:=false
```

Save a completed map:

```bash
ros2 run nav2_map_server map_saver_cli -f ~/maps/auto_dir_map
```

Use **Nav2 Goal** in RViz to send navigation goals. The launch merges the package-specific settings in `auto_dir_nav2.yaml` and `auto_dir_slam.yaml` with the installed Nav2 and SLAM Toolbox defaults.

## Current tuning and operating status

The following hardware tests have been completed:

- Nano firmware runs at `115200` baud.
- CPR is `3960` for both wheels.
- Wheel directions are forward with encoder counts increasing.
- The ROS 2 drive test produced wheel-speed agreement within `0.3%`.
- UART communication remained stable through an extended encoder/drive test.

An autotune run on 2 December 2026 passed with motor PWM capped at `150`. EEPROM gains found in that run were:

| Wheel | KP | KI | FF | FF speed term | FF speed-squared term |
|---|---:|---:|---:|---:|---:|
| Left | 20.6 | 130.8 | 33.0 | 15.6 | 1.77 |
| Right | 21.6 | 130.4 | 29.0 | 19.3 | 1.14 |

Until a separate 5 V supply is installed for the Raspberry Pi, the robot remains limited to:

- Maximum wheel speed: `3.4 rad/s`
- Maximum linear speed: `0.11 m/s`
- Maximum angular speed: `0.95 rad/s`

These limits are in:

- `auto_dir_description/urdf/ros2_control/auto_dir_ros2_control.xacro`
- `auto_dir_bringup/config/auto_dir_real_controllers.yaml`

The firmware gains are in the Nano EEPROM. Re-tune without the PWM cap and update the speed limits after providing the Pi with an independent 5 V supply.

## Known issues

- Supplying the Pi and motors from one battery can cause undervoltage warnings and brownouts under motor load.
- `/dev/ttyAMA0` serial stability depends on disabling the Bluetooth UART and removing the serial console.
- Some USB lidar rules assume the Camsense X1 is the only FTDI device with VID `0403` and PID `6001`.
- CAD wheel separation and real tyre-loaded geometry may differ; they must be measured and kept consistent.
- The mass in the model is for the plastic parts and may need to be updated after the battery and electronics are installed.

## Troubleshooting

### No serial device

```bash
ls -l /dev/ttyAMA0 /dev/serial0 /dev/ttyUSB* /dev/ttyACM*
sudo udevadm control --reload-rules
sudo udevadm trigger
```

Check that the Pi UART is enabled, Bluetooth is disabled, and the user belongs to `dialout`.

### Upload fails

- Disconnect the Pi UART wires from the Nano.
- Select the Nano board and the 115200 baud monitor.
- Try the **Old Bootloader** processor variant.
- Confirm that D0/D1 are not shorted while uploading.

### Motors move in the wrong direction

Confirm firmware flags in `config.h`, then repeat the bench direction test. Set `LEFT_MOTOR_INVERT` or `RIGHT_MOTOR_INVERT` only if one motor's physical direction is reversed.

### Robot odometry is incorrect

Check all of these values:

- `LEFT_ENC_CPR` and `RIGHT_ENC_CPR`
- `WHEEL_RADIUS_M`
- `WHEEL_SEPARATION_M`
- `wheel_separation`
- `wheel_radius`
- Motor encoder and motor direction flags

The wheel separation and radius should use the same numbers in the firmware, URDF, and real-controller configuration.
