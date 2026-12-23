/*
 * TinyScan runtime for ESP32 chips (ESP-IDF 5.x).
 *
 * - IO: GPIO digital in/out, ADC1 oneshot analog in, LEDC PWM analog out,
 *   BOOT button and on-board WS2812 RGB LED (pin map in board.h), and an
 *   optional I2C I/O expander (runtime/src/ts_xio.h).
 * - Host link: UART, USB Serial/JTAG, or both (menuconfig -> TinyScan).
 * - The program is stored in NVS and starts again at power-up.
 */
#include <stdbool.h>
#include <string.h>

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/gpio.h"
#include "driver/ledc.h"
#include "esp_adc/adc_oneshot.h"
#include "esp_timer.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "sdkconfig.h"

#if defined(CONFIG_TINYSCAN_LINK_UART) || defined(CONFIG_TINYSCAN_LINK_BOTH)
#define HAS_UART 1
#else
#define HAS_UART 0
#endif
#if defined(CONFIG_TINYSCAN_LINK_USB_SERIAL_JTAG) || defined(CONFIG_TINYSCAN_LINK_BOTH)
#define HAS_USB 1
#else
#define HAS_USB 0
#endif
#if HAS_USB
#include "driver/usb_serial_jtag.h"
#endif
#if HAS_UART
#include "driver/uart.h"
#endif

#include "ts_runtime.h"
#include "ts_xio.h"
#include "board.h"
#ifdef XIO_SDA
#include "driver/i2c_master.h"
#endif


#define COUNT(a) (sizeof(a) / sizeof((a)[0]))
#define N_DI COUNT(DI_PINS)
#define N_DO COUNT(DO_PINS)
#define N_AI COUNT(AI_PINS)
#define N_AO COUNT(AO_PINS)
#ifdef PWM_PIN_LIST
static const int PWM_PINS[] = { PWM_PIN_LIST };
#define N_PWM COUNT(PWM_PINS)
#else
#define N_PWM 0
#endif

/* DAC_PINS: the AO slots after AO_PINS (true analog outputs, classic ESP32). */
#if CONFIG_IDF_TARGET_ESP32
#define HAS_DAC 1
#include "driver/dac_oneshot.h"
#define N_DAC COUNT(DAC_PINS)
#else
#define HAS_DAC 0
#define N_DAC 0
#endif

/* RGB_PINS is a static const array, so the preprocessor can't test for it:
 * each target that has one says so here. */
#if CONFIG_IDF_TARGET_ESP32S3 || CONFIG_IDF_TARGET_ESP32C3 || CONFIG_IDF_TARGET_ESP32C6
#define HAS_RGB 1
#include "driver/rmt_tx.h"
#define N_RGB 3          /* AO slots after the others: red, green, blue */
#define N_RGB_PINS COUNT(RGB_PINS)
#else
#define HAS_RGB 0
#define N_RGB 0
#endif

_Static_assert(N_DI + TS_XIO_DI <= 255 && N_DO + TS_XIO_DO <= 255 && N_AI + TS_XIO_AI <= 255 && N_AO + N_DAC + N_RGB <= 255, "too many pins");
_Static_assert(N_AO + N_PWM <= LEDC_CHANNEL_MAX, "more AO and PWM pins than LEDC channels");
_Static_assert(N_PWM <= 3, "each PWM pin needs its own LEDC timer (1..3)");
_Static_assert(CONFIG_TINYSCAN_STACK_MAX <= 255, "stack too deep");

static uint8_t prog[CONFIG_TINYSCAN_PROG_MAX];
static int32_t vars[CONFIG_TINYSCAN_VARS_MAX];
static int32_t stack_mem[CONFIG_TINYSCAN_STACK_MAX];

static adc_oneshot_unit_handle_t adc_unit[2];
static adc_unit_t ai_unit[N_AI];
static adc_channel_t ai_chan[N_AI];
static bool ai_ok[N_AI];
static int32_t ao_last[N_AO];
#if HAS_DAC
static dac_oneshot_handle_t dac_ch[N_DAC];
static int32_t dac_last[N_DAC];
#endif
#ifdef PWM_PIN_LIST
static int32_t pwm_duty[N_PWM], pwm_hz[N_PWM];
static uint32_t pwm_max[N_PWM]; /* largest duty count at the timer's resolution */
#endif
static nvs_handle_t nvs;

#define LEDC_RES LEDC_TIMER_10_BIT
#define LEDC_MAXDUTY ((1u << 10) - 1u)
/* Below about 77 Hz a 10-bit timer needs a divider over 1023 from the 80 MHz
 * clock, which LEDC can't do: slow PWM (a servo's 50 Hz) uses 14 bits, which
 * reach down to about 5 Hz. */
#define PWM_SLOW_HZ 100
#define PWM_SLOW_RES LEDC_TIMER_14_BIT

/* ------------------------------------------------------------------ IO */

/* ------------------------------------------------------------------ I/O expander */
#ifdef XIO_SDA
#if CONFIG_TINYSCAN_PROTECT_GPIO == XIO_SDA || CONFIG_TINYSCAN_PROTECT_GPIO == XIO_SCL
#error "the write-protect pin is an I/O expander pin: choose another"
#endif
static i2c_master_bus_handle_t xio_bus;
static i2c_master_dev_handle_t xio_mcp, xio_ads;
static bool xio_on;

static i2c_master_dev_handle_t xio_dev(uint8_t addr) { return addr == TS_XIO_MCP_ADDR ? xio_mcp : xio_ads; }

static int xio_write(uint8_t addr, const uint8_t *buf, uint8_t n)
{
    return i2c_master_transmit(xio_dev(addr), buf, n, 20) == ESP_OK ? 0 : -1;
}

static int xio_read(uint8_t addr, uint8_t reg, uint8_t *buf, uint8_t n)
{
    return i2c_master_transmit_receive(xio_dev(addr), &reg, 1, buf, n, 20) == ESP_OK ? 0 : -1;
}

static const ts_xio_bus_t XIO_BUS = { xio_write, xio_read };

static bool xio_pin(int pin) { return xio_on && (pin == XIO_SDA || pin == XIO_SCL); }

static void di_pin_init(int pin);

/* Look for the expander. If it isn't there, give the pins back (one of them
 * may be a DI slot, the BOOT button). */
static void xio_init(void)
{
    const i2c_master_bus_config_t bc = {
        .i2c_port = I2C_NUM_0, .sda_io_num = XIO_SDA, .scl_io_num = XIO_SCL,
        .clk_source = I2C_CLK_SRC_DEFAULT, .glitch_ignore_cnt = 7,
        .flags.enable_internal_pullup = true, /* the expander board has 4.7 kohm ones */
    };
    if (i2c_new_master_bus(&bc, &xio_bus) != ESP_OK) return;
    if (i2c_master_probe(xio_bus, TS_XIO_MCP_ADDR, 20) == ESP_OK && i2c_master_probe(xio_bus, TS_XIO_ADS_ADDR, 20) == ESP_OK) {
        i2c_device_config_t dc = { .dev_addr_length = I2C_ADDR_BIT_LEN_7, .device_address = TS_XIO_MCP_ADDR, .scl_speed_hz = 400000 };
        if (i2c_master_bus_add_device(xio_bus, &dc, &xio_mcp) == ESP_OK) {
            dc.device_address = TS_XIO_ADS_ADDR;
            if (i2c_master_bus_add_device(xio_bus, &dc, &xio_ads) == ESP_OK)
                xio_on = ts_xio_begin(&XIO_BUS) == 1;
        }
    }
    if (xio_on) return;
    if (xio_ads) i2c_master_bus_rm_device(xio_ads);
    if (xio_mcp) i2c_master_bus_rm_device(xio_mcp);
    i2c_del_master_bus(xio_bus);
    gpio_reset_pin(XIO_SDA);
    gpio_reset_pin(XIO_SCL);
    for (size_t i = 0; i < N_DI; i++)
        if (DI_PINS[i] == XIO_SDA || DI_PINS[i] == XIO_SCL) di_pin_init(DI_PINS[i]);
}
#define N_XDI (xio_on ? TS_XIO_DI : 0)
#define N_XDO (xio_on ? TS_XIO_DO : 0)
#define N_XAI (xio_on ? TS_XIO_AI : 0)
#else
#define xio_pin(p) false
#define N_XDI 0
#define N_XDO 0
#define N_XAI 0
#endif

int32_t ts_hal_read(uint8_t kind, uint8_t ch)
{
#ifdef XIO_SDA
    if (kind == TS_IO_DI && ch >= N_DI) return ts_xio_di((uint8_t)(ch - N_DI));
    if (kind == TS_IO_AI && ch >= N_AI) return ts_xio_ai((uint8_t)(ch - N_AI));
#endif
    if (kind == TS_IO_DI)
        return !xio_pin(DI_PINS[ch]) && gpio_get_level(DI_PINS[ch]) == DI_ACTIVE_LEVEL;
    if (kind == TS_IO_AI && ai_ok[ch]) {
        int raw = 0;
        if (adc_oneshot_read(adc_unit[ai_unit[ch]], ai_chan[ch], &raw) == ESP_OK)
            return (raw * 1000 + 2047) / 4095; /* standard range 0..1000 */
    }
    return 0;
}

/* ------------------------------------------------------------------ RGB LED */
#if HAS_RGB
/* WS2812: 24 bits, GRB, MSB first. At 10 MHz: 0 = 0.3 us high + 0.9 us low,
 * 1 = 0.9 us high + 0.3 us low. The line then idles low, which latches the
 * colour; scans are at least 1 ms apart, far more than the 50 us needed. */
static rmt_channel_handle_t rgb_ch[N_RGB_PINS];
static rmt_encoder_handle_t rgb_enc[N_RGB_PINS];
static int32_t rgb_val[N_RGB];
static uint8_t rgb_buf[3];
static bool rgb_dirty;

static void rgb_init(void)
{
    const rmt_bytes_encoder_config_t ec = {
        .bit0 = { .level0 = 1, .duration0 = 3, .level1 = 0, .duration1 = 9 },
        .bit1 = { .level0 = 1, .duration0 = 9, .level1 = 0, .duration1 = 3 },
        .flags.msb_first = 1,
    };
    for (size_t i = 0; i < N_RGB_PINS; i++) {
        const rmt_tx_channel_config_t cc = {
            .gpio_num = RGB_PINS[i], .clk_src = RMT_CLK_SRC_DEFAULT,
            .resolution_hz = 10 * 1000 * 1000, .mem_block_symbols = SOC_RMT_MEM_WORDS_PER_CHANNEL,
            .trans_queue_depth = 2,
        };
        ESP_ERROR_CHECK(rmt_new_tx_channel(&cc, &rgb_ch[i]));
        ESP_ERROR_CHECK(rmt_new_bytes_encoder(&ec, &rgb_enc[i]));
        ESP_ERROR_CHECK(rmt_enable(rgb_ch[i]));
    }
    rgb_dirty = true; /* start dark, whatever the LED powered up as */
}

/* Send the colour once per scan, after the outputs are written. */
static void rgb_flush(void)
{
    if (!rgb_dirty) return;
    const rmt_transmit_config_t tc = { .loop_count = 0 };
    for (size_t i = 0; i < N_RGB_PINS; i++) /* rgb_buf may still be in use: if so, retry next scan */
        if (rmt_tx_wait_all_done(rgb_ch[i], 0) != ESP_OK) return;
    rgb_dirty = false;
    rgb_buf[0] = (uint8_t)((rgb_val[1] * 255 + 500) / 1000); /* G */
    rgb_buf[1] = (uint8_t)((rgb_val[0] * 255 + 500) / 1000); /* R */
    rgb_buf[2] = (uint8_t)((rgb_val[2] * 255 + 500) / 1000); /* B */
    for (size_t i = 0; i < N_RGB_PINS; i++) {
        rmt_encoder_reset(rgb_enc[i]);
        rmt_transmit(rgb_ch[i], rgb_enc[i], rgb_buf, sizeof rgb_buf, &tc);
    }
}
#else
static void rgb_init(void) {}
static void rgb_flush(void) {}
#endif

void ts_hal_write(uint8_t kind, uint8_t ch, int32_t v)
{
    if (kind == TS_IO_DO) {
#ifdef XIO_SDA
        if (ch >= N_DO) { ts_xio_do((uint8_t)(ch - N_DO), v); return; }
#endif
        gpio_set_level(DO_PINS[ch], v ? DO_ACTIVE_LEVEL : !DO_ACTIVE_LEVEL);
        return;
    }
    if (v < 0) v = 0;
    if (v > 1000) v = 1000;
#if HAS_DAC
    if (ch >= N_AO && ch < N_AO + N_DAC) {
        if (dac_ch[ch - N_AO] && v != dac_last[ch - N_AO]) {
            dac_last[ch - N_AO] = v;
            dac_oneshot_output_voltage(dac_ch[ch - N_AO], (uint8_t)((v * 255 + 500) / 1000));
        }
        return;
    }
#endif
#if HAS_RGB
    if (ch >= N_AO + N_DAC) {
        if (rgb_val[ch - N_AO - N_DAC] != v) { rgb_val[ch - N_AO - N_DAC] = v; rgb_dirty = true; }
        return;
    }
#endif
    if (v == ao_last[ch]) return; /* LEDC updates are not free: skip repeats */
    ao_last[ch] = v;
    ledc_set_duty(LEDC_LOW_SPEED_MODE, (ledc_channel_t)ch, (uint32_t)v * LEDC_MAXDUTY / 1000u);
    ledc_update_duty(LEDC_LOW_SPEED_MODE, (ledc_channel_t)ch);
}

/* PWM channel ch: LEDC channel N_AO + ch on timer 1 + ch, so each has its own frequency */
void ts_hal_pwm(uint8_t ch, int32_t duty, int32_t freq_hz)
{
#ifdef PWM_PIN_LIST
    ledc_channel_t lc = (ledc_channel_t)(N_AO + ch);
    if (freq_hz <= 0) freq_hz = PWM_FREQ_HZ;
    if (freq_hz > PWM_FREQ_MAX) freq_hz = PWM_FREQ_MAX;
    if (freq_hz != pwm_hz[ch]) {
        /* remembered even if refused (too low for the clock), so it's tried once */
        pwm_hz[ch] = freq_hz;
        ledc_timer_bit_t res = freq_hz < PWM_SLOW_HZ ? PWM_SLOW_RES : LEDC_RES;
        ledc_timer_config_t t = {
            .speed_mode = LEDC_LOW_SPEED_MODE, .duty_resolution = res,
            .timer_num = (ledc_timer_t)(LEDC_TIMER_1 + ch), .freq_hz = (uint32_t)freq_hz, .clk_cfg = LEDC_AUTO_CLK,
        };
        if (ledc_timer_config(&t) == ESP_OK) {
            pwm_max[ch] = (1u << res) - 1u;
            pwm_duty[ch] = -1; /* the duty count changes with the resolution */
        }
    }
    if (duty < 0) duty = 0;
    if (duty > 1000) duty = 1000;
    if (duty == pwm_duty[ch]) return;
    pwm_duty[ch] = duty;
    ledc_set_duty(LEDC_LOW_SPEED_MODE, lc, (uint32_t)((uint64_t)duty * pwm_max[ch] / 1000u));
    ledc_update_duty(LEDC_LOW_SPEED_MODE, lc);
#else
    (void)ch; (void)duty; (void)freq_hz;
#endif
}

static void di_pin_init(int pin)
{
    gpio_reset_pin(pin);
    gpio_set_direction(pin, GPIO_MODE_INPUT);
    gpio_set_pull_mode(pin, DI_ACTIVE_LEVEL ? GPIO_PULLDOWN_ONLY : GPIO_PULLUP_ONLY);
}

static void io_init(void)
{
    size_t i;
    for (i = 0; i < N_DI; i++) di_pin_init(DI_PINS[i]);
    for (i = 0; i < N_DO; i++) {
        gpio_reset_pin(DO_PINS[i]);
        gpio_set_direction(DO_PINS[i], GPIO_MODE_OUTPUT);
        gpio_set_level(DO_PINS[i], !DO_ACTIVE_LEVEL);
    }
    for (i = 0; i < N_AI; i++) {
        adc_oneshot_chan_cfg_t cc = { .atten = ADC_ATTEN_DB_12, .bitwidth = ADC_BITWIDTH_12 };
        if (adc_oneshot_io_to_channel(AI_PINS[i], &ai_unit[i], &ai_chan[i]) != ESP_OK) continue;
        if (!adc_unit[ai_unit[i]]) {
            adc_oneshot_unit_init_cfg_t uc = { .unit_id = ai_unit[i] };
            if (adc_oneshot_new_unit(&uc, &adc_unit[ai_unit[i]]) != ESP_OK) continue;
        }
        ai_ok[i] = adc_oneshot_config_channel(adc_unit[ai_unit[i]], ai_chan[i], &cc) == ESP_OK;
    }
    if (N_AO) {
        ledc_timer_config_t t = {
            .speed_mode = LEDC_LOW_SPEED_MODE, .duty_resolution = LEDC_RES,
            .timer_num = LEDC_TIMER_0, .freq_hz = AO_FREQ_HZ, .clk_cfg = LEDC_AUTO_CLK,
        };
        ESP_ERROR_CHECK(ledc_timer_config(&t));
    }
    for (i = 0; i < N_AO; i++) {
        ledc_channel_config_t c = {
            .gpio_num = AO_PINS[i], .speed_mode = LEDC_LOW_SPEED_MODE,
            .channel = (ledc_channel_t)i, .timer_sel = LEDC_TIMER_0, .duty = 0, .hpoint = 0,
        };
        ESP_ERROR_CHECK(ledc_channel_config(&c));
    }
#if HAS_DAC
    for (i = 0; i < N_DAC; i++) { /* GPIO25 = DAC_CHAN_0, GPIO26 = DAC_CHAN_1; 0 V at start */
        dac_oneshot_config_t dc = { .chan_id = DAC_PINS[i] == 26 ? DAC_CHAN_1 : DAC_CHAN_0 };
        dac_last[i] = 0;
        if (DAC_PINS[i] != 25 && DAC_PINS[i] != 26) continue; /* not a DAC pin: the slot does nothing */
        if (dac_oneshot_new_channel(&dc, &dac_ch[i]) == ESP_OK) dac_oneshot_output_voltage(dac_ch[i], 0);
        else dac_ch[i] = NULL;
    }
#endif
#ifdef PWM_PIN_LIST
    for (i = 0; i < N_PWM; i++) {
        ledc_timer_config_t t = {
            .speed_mode = LEDC_LOW_SPEED_MODE, .duty_resolution = LEDC_RES,
            .timer_num = (ledc_timer_t)(LEDC_TIMER_1 + i), .freq_hz = PWM_FREQ_HZ, .clk_cfg = LEDC_AUTO_CLK,
        };
        ESP_ERROR_CHECK(ledc_timer_config(&t));
        ledc_channel_config_t c = {
            .gpio_num = PWM_PINS[i], .speed_mode = LEDC_LOW_SPEED_MODE,
            .channel = (ledc_channel_t)(N_AO + i), .timer_sel = (ledc_timer_t)(LEDC_TIMER_1 + i),
            .duty = 0, .hpoint = 0,
        };
        ESP_ERROR_CHECK(ledc_channel_config(&c));
        pwm_hz[i] = PWM_FREQ_HZ;
        pwm_max[i] = LEDC_MAXDUTY;
    }
#endif
}

/* ------------------------------------------------------------------ time */

uint32_t ts_hal_millis(void) { return (uint32_t)(esp_timer_get_time() / 1000); }
uint32_t ts_hal_micros(void) { return (uint32_t)esp_timer_get_time(); }

/* ------------------------------------------------------------------ link */

/* With both links enabled, replies go back on the link the request came in on. */
enum { SRC_UART = 0, SRC_USB = 1 };
static uint8_t link_src = HAS_UART ? SRC_UART : SRC_USB;

static void link_init(void)
{
#if HAS_USB
    usb_serial_jtag_driver_config_t uc = USB_SERIAL_JTAG_DRIVER_CONFIG_DEFAULT();
    uc.rx_buffer_size = 1024;
    uc.tx_buffer_size = 1024;
    ESP_ERROR_CHECK(usb_serial_jtag_driver_install(&uc));
#endif
#if HAS_UART
    uart_config_t c = {
        .baud_rate = CONFIG_TINYSCAN_UART_BAUD, .data_bits = UART_DATA_8_BITS,
        .parity = UART_PARITY_DISABLE, .stop_bits = UART_STOP_BITS_1,
        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE, .source_clk = UART_SCLK_DEFAULT,
    };
    ESP_ERROR_CHECK(uart_driver_install(CONFIG_TINYSCAN_UART_NUM, 1024, 1024, 0, NULL, 0));
    ESP_ERROR_CHECK(uart_param_config(CONFIG_TINYSCAN_UART_NUM, &c));
#endif
}

/* Feed received bytes to the runtime. Waits at most `wait` ticks in total. */
static void link_poll(TickType_t wait)
{
    uint8_t buf[64];
    int n;
#if HAS_USB
    n = usb_serial_jtag_read_bytes(buf, sizeof buf, HAS_UART ? 0 : wait);
    if (n > 0) {
        link_src = SRC_USB;
        for (int i = 0; i < n; i++) ts_rt_rx(buf[i]);
    }
#endif
#if HAS_UART
    n = uart_read_bytes(CONFIG_TINYSCAN_UART_NUM, buf, sizeof buf, wait);
    if (n > 0) {
        link_src = SRC_UART;
        for (int i = 0; i < n; i++) ts_rt_rx(buf[i]);
    }
#endif
}

void ts_hal_tx(const uint8_t *buf, uint16_t len)
{
#if HAS_USB
    if (link_src == SRC_USB) {
        usb_serial_jtag_write_bytes(buf, len, pdMS_TO_TICKS(100));
        return;
    }
#endif
#if HAS_UART
    uart_write_bytes(CONFIG_TINYSCAN_UART_NUM, buf, len);
#endif
}

/* ------------------------------------------------------------------ storage */

int ts_hal_store(const uint8_t *img, uint16_t len)
{
    if (nvs_set_blob(nvs, "prog", img, len) != ESP_OK) return -1;
    return nvs_commit(nvs) == ESP_OK ? 0 : -1;
}

uint16_t ts_hal_load(uint8_t *buf, uint16_t max)
{
    size_t len = max;
    if (nvs_get_blob(nvs, "prog", buf, &len) != ESP_OK) return 0;
    return (uint16_t)len; /* the VM checks the CRC before running it */
}

/* Retained variables: an NVS blob of the key, then the cells. NVS spreads
 * its writes over the partition's pages and survives a power cut. */
int ts_hal_retain_load(int32_t *cells, uint16_t n, uint32_t key)
{
    uint32_t buf[1 + TS_RETAIN_MAX];
    size_t len = sizeof buf;
    if (n > TS_RETAIN_MAX || nvs_get_blob(nvs, "retain", buf, &len) != ESP_OK) return 0;
    if (len != 4u * (1u + n) || buf[0] != key) return 0;
    memcpy(cells, buf + 1, 4u * n);
    return 1;
}

int ts_hal_retain_save(const int32_t *cells, uint16_t n, uint32_t key)
{
    uint32_t buf[1 + TS_RETAIN_MAX];
    if (n > TS_RETAIN_MAX) return -1;
    buf[0] = key;
    memcpy(buf + 1, cells, 4u * n);
    if (nvs_set_blob(nvs, "retain", buf, 4u * (1u + n)) != ESP_OK) return -1;
    return nvs_commit(nvs) == ESP_OK ? 0 : -1;
}

static void storage_init(void)
{
    esp_err_t e = nvs_flash_init();
    if (e == ESP_ERR_NVS_NO_FREE_PAGES || e == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        e = nvs_flash_init();
    }
    ESP_ERROR_CHECK(e);
    ESP_ERROR_CHECK(nvs_open("tinyscan", NVS_READWRITE, &nvs));
}

/* ------------------------------------------------------------------ protect */

#if CONFIG_TINYSCAN_PROTECT_GPIO >= 0
static int unlocked(void)
{
    return gpio_get_level(CONFIG_TINYSCAN_PROTECT_GPIO) == CONFIG_TINYSCAN_PROTECT_UNLOCK_LEVEL;
}

static void protect_init(void)
{
    /* No gpio_reset_pin: the pin may also be a DI slot (e.g. BOOT). */
    gpio_set_direction(CONFIG_TINYSCAN_PROTECT_GPIO, GPIO_MODE_INPUT);
    gpio_set_pull_mode(CONFIG_TINYSCAN_PROTECT_GPIO,
                       CONFIG_TINYSCAN_PROTECT_UNLOCK_LEVEL ? GPIO_PULLDOWN_ONLY : GPIO_PULLUP_ONLY);
}
#endif

/* ------------------------------------------------------------------ main */

void app_main(void)
{
    ts_rt_config_t cfg;

    storage_init();
    io_init();
#ifdef XIO_SDA
    xio_init();
#endif
    rgb_init();
    link_init();

    memset(&cfg, 0, sizeof cfg);
    cfg.mem.vars = vars;
    cfg.mem.vars_max = CONFIG_TINYSCAN_VARS_MAX;
    cfg.mem.stack = stack_mem;
    cfg.mem.stack_max = CONFIG_TINYSCAN_STACK_MAX;
    cfg.mem.n_ch[TS_IO_DI] = (uint8_t)(N_DI + N_XDI);
    cfg.mem.n_ch[TS_IO_DO] = (uint8_t)(N_DO + N_XDO);
    cfg.mem.n_ch[TS_IO_AI] = (uint8_t)(N_AI + N_XAI);
    cfg.mem.n_ch[TS_IO_AO] = N_AO + N_DAC + N_RGB;
    cfg.mem.n_ch[TS_IO_PWM] = N_PWM;
    cfg.prog = prog;
    cfg.prog_max = CONFIG_TINYSCAN_PROG_MAX;
#if CONFIG_TINYSCAN_PROTECT_GPIO >= 0
    protect_init();
    cfg.unlocked = unlocked;
#endif
    ts_rt_init(&cfg);

    /* Waiting at most one tick (1 ms) for link bytes keeps the scan on time
     * and lets the idle task run, so the task watchdog stays quiet. */
    for (;;) {
        link_poll(1);
        ts_rt_poll();
#ifdef XIO_SDA
        if (xio_on) ts_xio_poll(ts_hal_millis());
#endif
        rgb_flush();
    }
}
