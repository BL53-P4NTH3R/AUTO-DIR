// Which ros2_control hardware API this build uses.
#ifndef AUTO_DIR_HARDWARE__ROS2_CONTROL_COMPAT_HPP_
#define AUTO_DIR_HARDWARE__ROS2_CONTROL_COMPAT_HPP_

#if __has_include("hardware_interface/version.h")
#  include "hardware_interface/version.h"
#endif

#ifdef HARDWARE_INTERFACE_VERSION_GTE
#  define AUTO_DIR_RC_GTE(a, b, c) HARDWARE_INTERFACE_VERSION_GTE(a, b, c)
#else
#  define AUTO_DIR_RC_GTE(a, b, c) 0
#endif

#ifndef AUTO_DIR_HANDLE_API
#  if AUTO_DIR_RC_GTE(4, 40, 0)
#    define AUTO_DIR_HANDLE_API 1
#  else
#    define AUTO_DIR_HANDLE_API 0
#  endif
#endif

#if AUTO_DIR_RC_GTE(4, 34, 0)
#  define AUTO_DIR_PARAMS_INIT 1
#else
#  define AUTO_DIR_PARAMS_INIT 0
#endif

#endif  // AUTO_DIR_HARDWARE__ROS2_CONTROL_COMPAT_HPP_
