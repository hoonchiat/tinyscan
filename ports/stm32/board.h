/*
 * TinyScan bare-metal port for STM32F103 and GD32F303 (and their clones:
 * CKS32F103, APM32F103, GD32F103 …). These chips share one register map for
 * the parts used here (RCC/RCU, GPIO, AFIO, USART, ADC, timers, flash), so one
 * source builds for all of them. Pick the chip with `make TARGET=…`.
 *
 * IO map: TinyScan slot number -> pin. It is the same on every target, and
 * uses only pins of the 48-pin package, so it works on a "Blue Pill" board and
 * on 64/100-pin parts. Edit it for your board, and its profile in
 * ide/js/boards.js to match (the tests check; docs/IO_MAP.md lists them).
 *
 * DI:  inputs with pull-up, active low: a button to GND reads true.
 * DO:  push-pull outputs. DO0 is the LED of a Blue Pill (PC13), which is on
 *      when the pin is low: DO_INVERT has a bit for each inverted output.
 * AI:  ADC1, 0..1000 (the 12-bit value scaled), 0..3.3 V.
 * AO:  TIM3 channels 1..4, PWM at AO_FREQ_HZ; 0..1000 = 0..100 % duty.
 * PWM: one timer each, so each has its own frequency (pwm_freq).
 *
 * Kept free: PA9/PA10 (USART1: the link to the IDE, 115200 8N1), PA11/PA12
 * (USB), PA13/PA14 (SWD, for a debugger), PB2 (BOOT1), PA15/PB3/PB4 (JTAG).
 */
#pragma once
#include <stdint.h>

#define PA(n) (0x00u + (n))
#define PB(n) (0x10u + (n))
#define PC(n) (0x20u + (n))

static const uint8_t DI_PINS[] = { PB(12), PB(13), PB(14), PB(15) };
static const uint8_t DO_PINS[] = { PC(13), PB(5), PB(8), PB(9) };
#define DO_INVERT 0x1u                  /* DO0 = PC13 LED, lit when low */
static const uint8_t AI_PINS[] = { PA(0), PA(1), PA(4), PA(5) };  /* ADC1 IN0, IN1, IN4, IN5 */
static const uint8_t AO_PINS[] = { PA(6), PA(7), PB(0), PB(1) };  /* TIM3 CH1..CH4 */
#define AO_FREQ_HZ 1000u

/* PWM slots: pin, timer, channel (default pin mapping, no remap) */
#define TIM1 0x40012C00u
#define TIM2 0x40000000u
#define TIM3 0x40000400u
#define TIM4 0x40000800u
static const struct { uint8_t pin; uint32_t tim; uint8_t ch; } PWM_OUT[] = {
    { PB(6), TIM4, 1 },
    { PA(8), TIM1, 1 },
    { PA(2), TIM2, 3 },
};
#define PWM_FREQ_HZ 1000u               /* when the program sets none */
#define PWM_FREQ_MAX 100000u

/* Optional write protection: a pin that must be pulled low (a key switch or
 * jumper to GND) before the IDE may change anything. -1 = off. See SECURITY.md. */
#define PROTECT_PIN -1

/* Restart the chip if the main loop stops for this long (independent
 * watchdog). 0 = off. */
#define WATCHDOG_MS 2000u

/* ---- per chip: clock, memory, where the program is kept in flash ---- */
#if defined(TARGET_GD32F303)
/* GD32F303xC and up (256 KB flash, 48 KB RAM or more). The program is kept
 * in the last 16 KB of the first 256 KB (2 KB pages). 64 MHz from the
 * internal oscillator. */
#define CPU_HZ 64000000u
#define FLASH_PAGE 2048u
#define PROG_MAX 8192u
#define VARS_MAX 1024u
#define STACK_MAX 64u
#elif defined(TARGET_STM32F103)
/* STM32F103x8 ("Blue Pill"): 64 KB flash, 20 KB RAM, 1 KB pages. */
#define CPU_HZ 64000000u
#define FLASH_PAGE 1024u
#define PROG_MAX 4096u
#define VARS_MAX 512u
#define STACK_MAX 32u
#elif defined(TARGET_QEMU)
/* QEMU's stm32vldiscovery (STM32F100, 8 KB RAM) for the automated test. It
 * models the USART, SysTick and NVIC only, so the clock is left at reset and
 * the program is kept in RAM. */
#define CPU_HZ 24000000u
#define FLASH_PAGE 1024u
#define PROG_MAX 2048u
#define VARS_MAX 256u
#define STACK_MAX 32u
#else
#error "build with make TARGET=stm32f103, gd32f303 or qemu"
#endif
