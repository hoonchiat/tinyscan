# TinyScan for STM32F103 / GD32F303, bare metal. Needs only arm-none-eabi-gcc.
#   make TARGET=stm32f103      (Blue Pill and other F103x8/xB boards)
#   make TARGET=gd32f303       (GD32F303xC..xK)
#   make TARGET=qemu           (for the automated test: node qemu_test.mjs)
# Output: build/<target>/tinyscan.elf, .bin and .hex. See README.md to flash.
TARGET ?= stm32f103
RT := ../../runtime/src
OUT := build/$(TARGET)
CC := arm-none-eabi-gcc
OBJCOPY := arm-none-eabi-objcopy
SIZE := arm-none-eabi-size

ifeq ($(TARGET),gd32f303)
  CPU := -mcpu=cortex-m4 -mthumb -mfloat-abi=hard -mfpu=fpv4-sp-d16
  DEFS := -DTARGET_GD32F303
else ifeq ($(TARGET),stm32f103)
  CPU := -mcpu=cortex-m3 -mthumb
  # Every language feature fits in 64 KB. To save ~20 KB of flash, drop
  # 64-bit double: make TARGET=stm32f103 EXTRA=-DTS_CFG_DOUBLE=0
  DEFS := -DTARGET_STM32F103
else ifeq ($(TARGET),qemu)
  CPU := -mcpu=cortex-m3 -mthumb
  DEFS := -DTARGET_QEMU -DTS_RETAIN_MAX=16u # 8 KB of RAM
else
  $(error TARGET must be stm32f103, gd32f303 or qemu)
endif

CFLAGS := $(CPU) $(DEFS) $(EXTRA) -std=gnu99 -Os -g -Wall -Wextra -Werror \
  -ffunction-sections -fdata-sections -I. -I$(RT)
LDFLAGS := $(CPU) -nostartfiles --specs=nano.specs --specs=nosys.specs -Wl,--gc-sections \
  -Lld -Tld/$(TARGET).ld -Wl,-Map=$(OUT)/tinyscan.map

SRCS := startup.c main.c $(RT)/tinyscan_vm.c $(RT)/ts_runtime.c
OBJS := $(addprefix $(OUT)/,$(notdir $(SRCS:.c=.o)))
vpath %.c . $(RT)

all: $(OUT)/tinyscan.bin $(OUT)/tinyscan.hex
	@$(SIZE) $(OUT)/tinyscan.elf

$(OUT)/%.o: %.c board.h retain_log.h $(wildcard $(RT)/*.h) | $(OUT)
	$(CC) $(CFLAGS) -c $< -o $@

$(OUT)/tinyscan.elf: $(OBJS) $(wildcard ld/*.ld)
	$(CC) $(LDFLAGS) $(OBJS) -lm -o $@

$(OUT)/tinyscan.bin: $(OUT)/tinyscan.elf
	$(OBJCOPY) -O binary $< $@

$(OUT)/tinyscan.hex: $(OUT)/tinyscan.elf
	$(OBJCOPY) -O ihex $< $@

$(OUT):
	mkdir -p $@

clean:
	rm -rf build

.PHONY: all clean
