cmake_minimum_required(VERSION 3.16)

# The TinyScan runtime (../../runtime) is used as an ESP-IDF component
# named "runtime".
set(EXTRA_COMPONENT_DIRS "${CMAKE_CURRENT_LIST_DIR}/../../runtime")

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(tinyscan_esp)
