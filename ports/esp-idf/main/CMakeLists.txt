# "driver" pulls in GPIO, LEDC, UART and USB Serial/JTAG on ESP-IDF 5.x.
idf_component_register(SRCS "main.c"
                       INCLUDE_DIRS "."
                       REQUIRES runtime driver esp_adc esp_timer nvs_flash)
