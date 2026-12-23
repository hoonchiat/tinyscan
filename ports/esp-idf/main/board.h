/*
 * IO map: TinyScan slot number -> GPIO. Edit for your board, and its profile
 * in ide/js/boards.js to match (the tests check; docs/IO_MAP.md lists them).
 *
 * DI: digital inputs, internal pull-up enabled; with DI_ACTIVE_LEVEL 0 a
 *     button to GND reads as true.
 * DO: digital outputs.
 * AI: analog inputs, 0..1000 (the 12-bit ADC value scaled). Use ADC1 pins: ADC2
 *     cannot be read while Wi-Fi is on.
 * AO: analog outputs, made with PWM (LEDC, 1 kHz). Value 0..1000 = 0..100 % duty.
 * DAC: true analog outputs (the classic ESP32 only: GPIO25 = DAC1, GPIO26 =
 *     DAC2), 8-bit, 0..1000 = 0 .. ~3.3 V: a steady voltage, no filter needed.
 *     They are the AO slots after AO_PINS, named DAC0, DAC1 in programs.
 * PWM: PWM outputs with their own frequency (`output m : pwm @ PWM0`):
 *     duty 0..1000 and a frequency set by the program (pwm_freq), 0 =
 *     PWM_FREQ_HZ. Each has its own LEDC timer (1, 2, 3), so at most 3.
 *     PWM_PIN_LIST is a plain list so a board can have none.
 *
 * On-board extras, after the pins above:
 * - BOOT button: the last DI slot (active low, like the other inputs).
 * - RGB LED (WS2812): RGB_PINS, if defined. It takes the three AO slots after
 *   the PWM outputs: red, green, blue, each 0..1000. Several pins can be
 *   listed: the same colour is sent to each (covers board revisions that moved
 *   the LED).
 *
 * I/O expander (XIO_SDA, XIO_SCL, if defined): an I2C bus where the firmware
 * looks for an MCP23017 (0x20) and an ADS1115 (0x48) at start-up
 * (runtime/src/ts_xio.h). If both answer, it adds 8 DI, 8 DO and 4 AI slots
 * after the ones above (named XI0..XI7, XO0..XO7, XA0..XA3 in programs);
 * if not, the pins go back to what they were. A DI slot on one of the two
 * pins reads false while the expander is used.
 */
#pragma once
#include "sdkconfig.h"

#if CONFIG_IDF_TARGET_ESP32
/* ESP32-DevKitC: avoids strapping pins and the flash pins (6..11). */
static const int DI_PINS[] = { 13, 14, 27, 32, 0 };  /* DI4 = BOOT button (GPIO0); DI3 was GPIO26 before 1.2 */
static const int DO_PINS[] = { 2, 4, 16, 17 };      /* GPIO2 = on-board LED on many boards */
static const int AI_PINS[] = { 36, 39, 34, 35 };    /* ADC1 CH0, CH3, CH6, CH7 (input only) */
static const int AO_PINS[] = { 18, 19 };
/* AO2 = DAC1 (GPIO25), AO3 = DAC2 (GPIO26) */
static const int DAC_PINS[] = { 25, 26 };
#define PWM_PIN_LIST 21, 22

#elif CONFIG_IDF_TARGET_ESP32S3
/* ESP32-S3-DevKitC-1. The RGB LED is on GPIO48 (board v1.0) or GPIO38 (v1.1). */
static const int DI_PINS[] = { 4, 5, 6, 7, 0 };     /* DI4 = BOOT button (GPIO0) */
static const int DO_PINS[] = { 15, 16, 17, 18 };
static const int AI_PINS[] = { 1, 2 };              /* ADC1 CH0, CH1 */
static const int AO_PINS[] = { 39, 40 };
#define PWM_PIN_LIST 10, 11
static const int RGB_PINS[] = { 38, 48 };           /* AO2..AO4 = red, green, blue */
#define XIO_SDA 8                                   /* I/O expander: free pins */
#define XIO_SCL 9

#elif CONFIG_IDF_TARGET_ESP32C3
/* ESP32-C3-DevKitM-1: GPIO18/19 are the USB pins, 2/8/9 are strapping pins
 * (GPIO8 drives the RGB LED, GPIO9 is the BOOT button). */
static const int DI_PINS[] = { 5, 6, 9 };          /* DI2 = BOOT button (GPIO9) */
static const int DO_PINS[] = { 7, 10 };
static const int AI_PINS[] = { 0, 1, 3 };           /* ADC1 CH0, CH1, CH3 */
static const int AO_PINS[] = { 4 };
/* no PWM: the free pins left are strapping, USB or console pins */
static const int RGB_PINS[] = { 8 };                /* AO1..AO3 = red, green, blue */

#elif CONFIG_IDF_TARGET_ESP32C6
/* ESP32-C6-DevKitC-1: GPIO12/13 are the USB pins, 4/5/8/9/15 are strapping
 * pins (GPIO8 drives the RGB LED, GPIO9 is the BOOT button), 16/17 are UART0. */
static const int DI_PINS[] = { 18, 19, 20, 21, 9 }; /* DI4 = BOOT button (GPIO9) */
static const int DO_PINS[] = { 22, 23, 10, 11 };
static const int AI_PINS[] = { 0, 1, 2, 3 };        /* ADC1 CH0..CH3 */
static const int AO_PINS[] = { 6, 7 };
#define PWM_PIN_LIST 4, 5                           /* strapping pins: fine as outputs after boot */
static const int RGB_PINS[] = { 8 };                /* AO2..AO4 = red, green, blue */
/* I/O expander: GPIO15 is the one free pin; SCL shares the BOOT button
 * (DI4), which is never wired to the field. Both are pulled up, so the chip
 * boots normally. */
#define XIO_SDA 15
#define XIO_SCL 9

#else
#error "No default pin map for this target: add one to main/board.h"
#endif

#define DI_ACTIVE_LEVEL 0 /* 0: active low (pull-up + button to GND); 1: active high */
#define DO_ACTIVE_LEVEL 1 /* level written for 'true'                                 */

#define AO_FREQ_HZ 1000
#define PWM_FREQ_HZ 1000   /* PWM frequency when the program sets none */
#define PWM_FREQ_MAX 40000 /* highest frequency at 10-bit duty resolution */
