/*
 * TinyScan firmware for STM32F103 / GD32F303 class chips, bare metal: no
 * vendor library, only the registers below. See board.h for the IO map and
 * README.md to build and flash.
 *
 * - Link to the IDE: USART1 (PA9 TX, PA10 RX), 115200 8N1, received by
 *   interrupt into a ring buffer.
 * - Time: SysTick, 1 ms.
 * - The program is kept in the last pages of flash and starts at power-up.
 */
#include <stdint.h>
#include <string.h>
#include "tinyscan.h"
#include "ts_runtime.h"
#include "board.h"

#define REG(a) (*(volatile uint32_t *)(uintptr_t)(a))
#define COUNT(a) (sizeof(a) / sizeof((a)[0]))

#define RCC 0x40021000u
#define FLASHC 0x40022000u
#define AFIO 0x40010000u
#define GPIO(port) (0x40010800u + 0x400u * (port))
#define ADC1 0x40012400u
#define USART1 0x40013800u
#define IWDG 0x40003000u
#define SYST 0xE000E010u
#define NVIC_ISER1 0xE000E104u
#define USART1_IRQ 37u

#define N_DI COUNT(DI_PINS)
#define N_DO COUNT(DO_PINS)
#define N_AI COUNT(AI_PINS)
#define N_AO COUNT(AO_PINS)
#define N_PWM COUNT(PWM_OUT)

static uint8_t prog[PROG_MAX];
static int32_t vars[VARS_MAX];
static int32_t stack_mem[STACK_MAX];

static volatile uint32_t ms;
static volatile uint8_t rx_buf[256];
static volatile uint8_t rx_head; /* written by the interrupt */
static uint8_t rx_tail;

/* libm reports domain errors in errno; keep it here instead of pulling in
 * newlib's whole reentrancy structure (and its stdio). */
int *__errno(void);
int *__errno(void)
{
    static int e;
    return &e;
}

/* ------------------------------------------------------------------ GPIO */

/* mode nibble (CNF:MODE) of an F1-style GPIO */
#define M_IN_PULL 0x8u   /* input with pull-up/down (ODR picks)   */
#define M_OUT 0x2u       /* push-pull output, 2 MHz               */
#define M_AF 0xBu        /* alternate function push-pull, 50 MHz  */
#define M_ANALOG 0x0u

static void pin_mode(uint8_t pin, uint32_t mode)
{
    uint32_t g = GPIO(pin >> 4), n = pin & 15u;
    uint32_t r = g + (n < 8u ? 0x00u : 0x04u), sh = (n & 7u) * 4u;
    REG(r) = (REG(r) & ~(0xFu << sh)) | (mode << sh);
}
static void pin_set(uint8_t pin, int on)
{
    REG(GPIO(pin >> 4) + 0x10u) = 1u << ((pin & 15u) + (on ? 0u : 16u)); /* BSRR */
}
static int pin_get(uint8_t pin) { return (REG(GPIO(pin >> 4) + 0x08u) >> (pin & 15u)) & 1u; }

/* ------------------------------------------------------------------ timers (PWM) */

static void tim_start(uint32_t t, uint32_t psc, uint32_t arr)
{
    REG(t + 0x28u) = psc;
    REG(t + 0x2Cu) = arr;
    if (t == TIM1) REG(t + 0x44u) |= 1u << 15; /* advanced timer: main output enable */
    REG(t + 0x00u) = 1u << 7;                  /* auto-reload preload */
    REG(t + 0x14u) = 1u;                       /* load PSC/ARR now */
    REG(t + 0x00u) |= 1u;                      /* count */
}
static void tim_channel(uint32_t t, uint8_t ch)
{
    uint32_t r = t + (ch <= 2u ? 0x18u : 0x1Cu), sh = ((ch - 1u) & 1u) * 8u;
    REG(r) = (REG(r) & ~(0xFFu << sh)) | (0x68u << sh); /* PWM mode 1, preload */
    REG(t + 0x34u + 4u * (ch - 1u)) = 0;
    REG(t + 0x20u) |= 1u << (4u * (ch - 1u));          /* output on */
}
static void tim_duty(uint32_t t, uint8_t ch, uint32_t ccr) { REG(t + 0x34u + 4u * (ch - 1u)) = ccr; }

/* timer clock / f -> prescaler and period, as fine as 16 bits allow */
static void pwm_period(uint32_t f, uint32_t *psc, uint32_t *arr)
{
    uint32_t ticks = CPU_HZ / f;
    *psc = (ticks - 1u) / 65536u;
    *arr = ticks / (*psc + 1u) - 1u;
}

static struct { int32_t duty, hz; uint32_t arr; } pwm[N_PWM];

/* ------------------------------------------------------------------ HAL */

static uint16_t ai_read(uint8_t pin)
{
    /* ADC channel: PA0..7 = 0..7, PB0/1 = 8/9, PC0..5 = 10..15 */
    uint32_t ch = pin < PB(0) ? pin : pin < PC(0) ? 8u + (pin & 15u) : 10u + (pin & 15u);
    uint32_t n;
    REG(ADC1 + 0x34u) = ch;          /* SQR3: one conversion of ch */
    REG(ADC1 + 0x08u) |= 1u << 22;   /* SWSTART */
    for (n = 0; !(REG(ADC1) & 2u) && n < 20000u; n++) { }
    return (uint16_t)(REG(ADC1 + 0x4Cu) & 0xFFFu);
}

int32_t ts_hal_read(uint8_t kind, uint8_t ch)
{
    if (kind == TS_IO_DI) return !pin_get(DI_PINS[ch]);
    if (kind == TS_IO_AI) return ((int32_t)ai_read(AI_PINS[ch]) * 1000 + 2047) / 4095; /* standard 0..1000 */
    return 0;
}

void ts_hal_write(uint8_t kind, uint8_t ch, int32_t v)
{
    if (kind == TS_IO_DO) {
        pin_set(DO_PINS[ch], (v != 0) != (((DO_INVERT >> ch) & 1u) != 0));
        return;
    }
    if (v < 0) v = 0;
    if (v > 1000) v = 1000;
    tim_duty(TIM3, (uint8_t)(ch + 1u), (uint32_t)v); /* period is 1000 counts */
}

void ts_hal_pwm(uint8_t ch, int32_t duty, int32_t hz)
{
    if (ch >= N_PWM) return;
    if (hz <= 0) hz = (int32_t)PWM_FREQ_HZ;
    if (hz > (int32_t)PWM_FREQ_MAX) hz = (int32_t)PWM_FREQ_MAX;
    if (duty < 0) duty = 0;
    if (duty > 1000) duty = 1000;
    if (hz != pwm[ch].hz) {
        uint32_t psc, arr;
        pwm_period((uint32_t)hz, &psc, &arr);
        pwm[ch].hz = hz;
        pwm[ch].arr = arr;
        pwm[ch].duty = -1;
        REG(PWM_OUT[ch].tim + 0x28u) = psc;
        REG(PWM_OUT[ch].tim + 0x2Cu) = arr;
        REG(PWM_OUT[ch].tim + 0x14u) = 1u; /* apply now */
    }
    if (duty == pwm[ch].duty) return;
    pwm[ch].duty = duty;
    tim_duty(PWM_OUT[ch].tim, PWM_OUT[ch].ch, (uint32_t)(((uint64_t)pwm[ch].arr + 1u) * (uint32_t)duty / 1000u));
}

uint32_t ts_hal_millis(void) { return ms; }
uint32_t ts_hal_micros(void)
{
    uint32_t m, v;
    do { m = ms; v = REG(SYST + 8u); } while (m != ms);
    return m * 1000u + (CPU_HZ / 1000u - 1u - v) / (CPU_HZ / 1000000u);
}

void ts_hal_tx(const uint8_t *buf, uint16_t len)
{
    while (len--) {
        while (!(REG(USART1) & (1u << 7))) { } /* TXE */
        REG(USART1 + 4u) = *buf++;
    }
}

/* ------------------------------------------------------------------ program store */

#ifdef TARGET_QEMU
/* QEMU doesn't model the flash controller: keep the program in RAM. */
static uint8_t store[PROG_MAX];
static uint16_t store_len;
int ts_hal_store(const uint8_t *img, uint16_t len)
{
    memcpy(store, img, len);
    store_len = len;
    return 0;
}
uint16_t ts_hal_load(uint8_t *buf, uint16_t max)
{
    if (!store_len || store_len > max) return 0;
    memcpy(buf, store, store_len);
    return store_len;
}
/* retained variables: in RAM too (kept across a link RESET, not a power cycle) */
static int32_t kept[TS_RETAIN_MAX];
static uint16_t kept_n;
static uint32_t kept_key;
int ts_hal_retain_load(int32_t *cells, uint16_t n, uint32_t key)
{
    if (!kept_n || n != kept_n || key != kept_key) return 0;
    memcpy(cells, kept, 4u * n);
    return 1;
}
int ts_hal_retain_save(const int32_t *cells, uint16_t n, uint32_t key)
{
    if (n > TS_RETAIN_MAX) return -1;
    memcpy(kept, cells, 4u * n);
    kept_n = n;
    kept_key = key;
    return 0;
}
#else
/* In flash at __store_start (linker script): a 4-byte header (magic, length),
 * then the image. The image has its own CRC, checked when it is loaded. */
extern const uint8_t __store_start[], __store_end[];
#define STORE_MAGIC 0x5354u /* "TS" */

static int flash_wait(void)
{
    uint32_t n, sr;
    for (n = 0; (REG(FLASHC + 0x0Cu) & 1u) && n < 4000000u; n++) { } /* BSY */
    sr = REG(FLASHC + 0x0Cu);
    REG(FLASHC + 0x0Cu) = 0x34u; /* clear EOP, WRPRTERR, PGERR */
    return (sr & 0x14u) ? -1 : 0;
}
static int flash_halfword(uint32_t a, uint16_t v)
{
    int r;
    REG(FLASHC + 0x10u) = 1u; /* PG */
    *(volatile uint16_t *)(uintptr_t)a = v;
    r = flash_wait();
    REG(FLASHC + 0x10u) = 0;
    return r || *(volatile uint16_t *)(uintptr_t)a != v ? -1 : 0;
}

static void flash_unlock(void)
{
    REG(FLASHC + 0x04u) = 0x45670123u;
    REG(FLASHC + 0x04u) = 0xCDEF89ABu;
}
static void flash_lock(void) { REG(FLASHC + 0x10u) = 1u << 7; }
static int flash_erase(uint32_t a)
{
    int r;
    REG(FLASHC + 0x10u) = 2u;       /* PER */
    REG(FLASHC + 0x14u) = a;
    REG(FLASHC + 0x10u) = 2u | (1u << 6); /* STRT */
    r = flash_wait();
    REG(FLASHC + 0x10u) = 0;
    REG(IWDG) = 0xAAAAu;            /* erasing takes a while */
    return r;
}

int ts_hal_store(const uint8_t *img, uint16_t len)
{
    uint32_t base = (uint32_t)(uintptr_t)__store_start, a;
    uint16_t i;
    int r = 0;
    if ((uint32_t)len + 4u > (uint32_t)(__store_end - __store_start)) return -1;
    flash_unlock();
    for (a = base; a < base + 4u + len && !r; a += FLASH_PAGE)
        r = flash_erase(a);
    /* the image first, the header last: a power cut leaves no valid header */
    for (i = 0; i < len && !r; i += 2u)
        r = flash_halfword(base + 4u + i, (uint16_t)(img[i] | (i + 1u < len ? (unsigned)img[i + 1u] << 8 : 0xFF00u)));
    if (!r) r = flash_halfword(base + 2u, len);
    if (!r) r = flash_halfword(base, STORE_MAGIC);
    flash_lock();
    return r;
}

uint16_t ts_hal_load(uint8_t *buf, uint16_t max)
{
    const volatile uint16_t *h = (const volatile uint16_t *)(uintptr_t)__store_start;
    uint16_t len = h[1];
    if (h[0] != STORE_MAGIC || len == 0 || len > max || (uint32_t)len + 4u > (uint32_t)(__store_end - __store_start)) return 0;
    memcpy(buf, __store_start + 4, len);
    return len;
}

/* Retained variables: a log in a ring of flash pages (ts_retain_log.h). */
extern const uint8_t __retain_start[], __retain_end[];
#define RT_BASE ((uintptr_t)__retain_start)
#define RT_PAGE FLASH_PAGE
#define RT_PAGES ((uint32_t)(__retain_end - __retain_start) / FLASH_PAGE)
static int rt_begin(void) { flash_unlock(); return 0; }
static void rt_end(void) { flash_lock(); }
static int rt_prog(uintptr_t a, const uint8_t *p, uint32_t n)
{
    uint32_t i;
    int r = 0;
    for (i = 0; i < n && !r; i += 2u) r = flash_halfword((uint32_t)(a + i), (uint16_t)(p[i] | (p[i + 1u] << 8)));
    return r;
}
#define rt_erase flash_erase
#define RT_MAPPED
#include "ts_retain_log.h"

int ts_hal_retain_load(int32_t *cells, uint16_t n, uint32_t key) { return rt_load(cells, n, key); }
int ts_hal_retain_save(const int32_t *cells, uint16_t n, uint32_t key) { return rt_save(cells, n, key); }
#endif

#if PROTECT_PIN >= 0
static int unlocked(void) { return !pin_get(PROTECT_PIN); }
#endif

/* ------------------------------------------------------------------ interrupts */

void SysTick_Handler(void);
void SysTick_Handler(void) { ms++; }

void USART1_IRQHandler(void);
void USART1_IRQHandler(void)
{
    uint32_t sr = REG(USART1);
    if (sr & ((1u << 5) | (1u << 3))) {          /* RXNE or overrun: reading DR clears both */
        uint8_t b = (uint8_t)REG(USART1 + 4u);
        uint8_t h = rx_head;
        if ((uint8_t)(h + 1u) != rx_tail) { rx_buf[h] = b; rx_head = (uint8_t)(h + 1u); }
    }
}

/* ------------------------------------------------------------------ setup */

static void wait_for(uint32_t reg, uint32_t mask, uint32_t want)
{
    uint32_t n;
    for (n = 0; (REG(reg) & mask) != want && n < 1000000u; n++) { }
}

static void clock_init(void)
{
#if CPU_HZ == 64000000u
    /* internal 8 MHz / 2 x 16 = 64 MHz: the most both chip families reach
     * without a crystal. APB1 /2 (32 MHz), ADC /6 (10.7 MHz). */
    /* The ROM bootloader (Go command) leaves the chip on HSI; make sure. */
    REG(RCC + 0x04u) &= ~3u;                         /* system clock = HSI */
    wait_for(RCC + 0x04u, 0xCu, 0x0u);
    REG(RCC) &= ~(1u << 24);                         /* PLL off, to change it */
    wait_for(RCC, 1u << 25, 0);
    REG(FLASHC) = (REG(FLASHC) & ~7u) | 2u;          /* 2 wait states */
    REG(RCC + 0x04u) = (14u << 18) | (4u << 8) | (2u << 14);
    REG(RCC) |= 1u << 24;                            /* PLL on */
    wait_for(RCC, 1u << 25, 1u << 25);
    REG(RCC + 0x04u) |= 2u;                          /* system clock = PLL */
    wait_for(RCC + 0x04u, 0xCu, 0x8u);
#endif
}

static void io_init(void)
{
    size_t i;
    /* clocks: AFIO, GPIOA..C, ADC1, TIM1, USART1; TIM2..4 */
    REG(RCC + 0x18u) |= (1u << 0) | (1u << 2) | (1u << 3) | (1u << 4) | (1u << 9) | (1u << 11) | (1u << 14);
    REG(RCC + 0x1Cu) |= (1u << 0) | (1u << 1) | (1u << 2);

    for (i = 0; i < N_DI; i++) { pin_mode(DI_PINS[i], M_IN_PULL); pin_set(DI_PINS[i], 1); }
    for (i = 0; i < N_DO; i++) { pin_set(DO_PINS[i], (DO_INVERT >> i) & 1u); pin_mode(DO_PINS[i], M_OUT); }
#if PROTECT_PIN >= 0
    pin_mode(PROTECT_PIN, M_IN_PULL);
    pin_set(PROTECT_PIN, 1);
#endif

    /* ADC1: software start, longest sample time, calibrate */
    for (i = 0; i < N_AI; i++) pin_mode(AI_PINS[i], M_ANALOG);
    REG(ADC1 + 0x0Cu) = 0x00FFFFFFu;                 /* SMPR1: 239.5 cycles */
    REG(ADC1 + 0x10u) = 0x3FFFFFFFu;                 /* SMPR2 */
    REG(ADC1 + 0x08u) = (7u << 17) | (1u << 20) | 1u; /* SWSTART trigger, on */
    for (i = 0; i < 1000u; i++) { (void)REG(ADC1); }  /* power-up time */
    REG(ADC1 + 0x08u) |= 1u << 3;                    /* reset calibration */
    wait_for(ADC1 + 0x08u, 1u << 3, 0);
    REG(ADC1 + 0x08u) |= 1u << 2;                    /* calibrate */
    wait_for(ADC1 + 0x08u, 1u << 2, 0);

    /* AO: TIM3, 1000 counts per period */
    tim_start(TIM3, CPU_HZ / (AO_FREQ_HZ * 1000u) - 1u, 999u);
    for (i = 0; i < N_AO; i++) { tim_channel(TIM3, (uint8_t)(i + 1u)); pin_mode(AO_PINS[i], M_AF); }

    /* PWM: a timer each */
    for (i = 0; i < N_PWM; i++) {
        uint32_t psc, arr;
        pwm_period(PWM_FREQ_HZ, &psc, &arr);
        tim_start(PWM_OUT[i].tim, psc, arr);
        tim_channel(PWM_OUT[i].tim, PWM_OUT[i].ch);
        pin_mode(PWM_OUT[i].pin, M_AF);
        pwm[i].hz = (int32_t)PWM_FREQ_HZ;
        pwm[i].arr = arr;
    }

    /* USART1: PA9 TX, PA10 RX (pull-up), 115200 8N1, receive interrupt */
    pin_mode(PA(9), M_AF);
    pin_mode(PA(10), M_IN_PULL);
    pin_set(PA(10), 1);
    REG(USART1 + 0x08u) = (CPU_HZ + 115200u / 2u) / 115200u;
    REG(USART1 + 0x0Cu) = (1u << 13) | (1u << 5) | (1u << 3) | (1u << 2); /* UE RXNEIE TE RE */
    REG(NVIC_ISER1) = 1u << (USART1_IRQ - 32u);

    /* SysTick: 1 ms */
    REG(SYST + 4u) = CPU_HZ / 1000u - 1u;
    REG(SYST + 8u) = 0;
    REG(SYST) = 7u;
}

int main(void)
{
    ts_rt_config_t cfg;
    clock_init();
    io_init();
#if WATCHDOG_MS
    REG(IWDG) = 0x5555u;                 /* unlock PR, RLR */
    REG(IWDG + 4u) = 4u;                 /* 40 kHz / 64 */
    REG(IWDG + 8u) = WATCHDOG_MS * 40u / 64u;
    REG(IWDG) = 0xCCCCu;                 /* start */
#endif

    memset(&cfg, 0, sizeof cfg);
    cfg.mem.vars = vars;
    cfg.mem.vars_max = VARS_MAX;
    cfg.mem.stack = stack_mem;
    cfg.mem.stack_max = STACK_MAX;
    cfg.mem.n_ch[TS_IO_DI] = N_DI;
    cfg.mem.n_ch[TS_IO_DO] = N_DO;
    cfg.mem.n_ch[TS_IO_AI] = N_AI;
    cfg.mem.n_ch[TS_IO_AO] = N_AO;
    cfg.mem.n_ch[TS_IO_PWM] = N_PWM;
    cfg.prog = prog;
    cfg.prog_max = PROG_MAX;
    cfg.retain_ms = 300000u;             /* retained values: at most one save per 5 min; values that */
    cfg.retain_settle = 10000u;          /* settle for 10 s are saved, ones that never do every 20 min */
#if PROTECT_PIN >= 0
    cfg.unlocked = unlocked;
#endif
    ts_rt_init(&cfg);

    __asm__ volatile("cpsie i");         /* in case a bootloader left them off */
    for (;;) {
        while (rx_tail != rx_head) {
            ts_rt_rx(rx_buf[rx_tail]);
            rx_tail = (uint8_t)(rx_tail + 1u);
        }
        ts_rt_poll();
        REG(IWDG) = 0xAAAAu;             /* still alive */
    }
}
