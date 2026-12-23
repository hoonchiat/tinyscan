# TinyScan runtime as an ESP-IDF component, or a plain CMake library.
# (The Arduino IDE ignores this file and uses library.properties.)
if(ESP_PLATFORM)
    idf_component_register(SRCS "src/tinyscan_vm.c" "src/ts_runtime.c" "src/ts_xio.c"
                           INCLUDE_DIRS "src")
else()
    cmake_minimum_required(VERSION 3.16)
    project(tinyscan C)
    add_library(tinyscan STATIC src/tinyscan_vm.c src/ts_runtime.c src/ts_xio.c)
    target_include_directories(tinyscan PUBLIC src)
endif()
