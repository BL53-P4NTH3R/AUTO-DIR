cmake_minimum_required(VERSION 3.10)
project(auto_dir_bringup)

find_package(ament_cmake REQUIRED)

install(DIRECTORY launch config
  DESTINATION share/${PROJECT_NAME})

ament_package()
