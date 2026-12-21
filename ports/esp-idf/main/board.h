/*
 * IO map: TinyScan slot number -> GPIO. Edit for your board.
 *
 * DI: digital inputs, internal pull-up enabled; with DI_ACTIVE_LEVEL 0 a
 *     button to GND reads as true.
 * DO: digital outputs.
 * AI: analog inputs, raw 12-bit ADC value (0..4095). Use ADC1 pins: ADC2
 *     cannot be read while Wi-Fi is on.
 * AO: PWM outputs (LEDC, 1 kHz). TinyScan value 0..1000 = 0..100 % duty.
 *
 * On-board extras, after the pins above:
 * - BOOT button: the last DI slot (active low, like the other inputs).
 * - RGB LED (WS2812): RGB_PINS, if defined. It takes the three AO slots after
 *   the PWM outputs: red, green, blue, each 0..1000. Several pins can be
 *   listed: the same colour is sent to each (covers board revisions that moved
 *   the LED).
 */
#pragma once
#include "sdkconfig.h"

#if CONFIG_IDF_TARGET_ESP32
/* ESP32-DevKitC: avoids strapping pins and the flash pins (6..11). */
static const int DI_PINS[] = { 13, 14, 27, 26, 0 };  /* DI4 = BOOT button (GPIO0) */
static const int DO_PINS[] = { 2, 4, 16, 17 };      /* GPIO2 = on-board LED on many boards */
static const int AI_PINS[] = { 36, 39, 34, 35 };    /* ADC1 CH0, CH3, CH6, CH7 (input only) */
static const int AO_PINS[] = { 18, 19 };

#elif CONFIG_IDF_TARGET_ESP32S3
/* ESP32-S3-DevKitC-1. The RGB LED is on GPIO48 (board v1.0) or GPIO38 (v1.1). */
static const int DI_PINS[] = { 4, 5, 6, 7, 0 };     /* DI4 = BOOT button (GPIO0) */
static const int DO_PINS[] = { 15, 16, 17, 18 };
static const int AI_PINS[] = { 1, 2 };              /* ADC1 CH0, CH1 */
static const int AO_PINS[] = { 39, 40 };
static const int RGB_PINS[] = { 38, 48 };           /* AO2..AO4 = red, green, blue */

#elif CONFIG_IDF_TARGET_ESP32C3
/* ESP32-C3-DevKitM-1: GPIO18/19 are the USB pins, 2/8/9 are strapping pins
 * (GPIO8 drives the RGB LED, GPIO9 is the BOOT button). */
static const int DI_PINS[] = { 5, 6, 9 };          /* DI2 = BOOT button (GPIO9) */
static const int DO_PINS[] = { 7, 10 };
static const int AI_PINS[] = { 0, 1, 3 };           /* ADC1 CH0, CH1, CH3 */
static const int AO_PINS[] = { 4 };
static const int RGB_PINS[] = { 8 };                /* AO1..AO3 = red, green, blue */

#elif CONFIG_IDF_TARGET_ESP32C6
/* ESP32-C6-DevKitC-1: GPIO12/13 are the USB pins, 4/5/8/9/15 are strapping
 * pins (GPIO8 drives the RGB LED, GPIO9 is the BOOT button), 16/17 are UART0. */
static const int DI_PINS[] = { 18, 19, 20, 21, 9 }; /* DI4 = BOOT button (GPIO9) */
static const int DO_PINS[] = { 22, 23, 10, 11 };
static const int AI_PINS[] = { 0, 1, 2, 3 };        /* ADC1 CH0..CH3 */
static const int AO_PINS[] = { 6, 7 };
static const int RGB_PINS[] = { 8 };                /* AO2..AO4 = red, green, blue */

#else
#error "No default pin map for this target: add one to main/board.h"
#endif

#define DI_ACTIVE_LEVEL 0 /* 0: active low (pull-up + button to GND); 1: active high */
#define DO_ACTIVE_LEVEL 1 /* level written for 'true'                                 */

#define AO_FREQ_HZ 1000
