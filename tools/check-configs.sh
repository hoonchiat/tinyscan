#!/bin/sh
# Compile the runtime with every combination of the TS_CFG_* build options,
# warnings as errors, for the host and (when installed) Cortex-M and AVR.
#   sh tools/check-configs.sh
set -e
cd "$(dirname "$0")/.."
out=$(mktemp -d)
n=0
for i64 in 0 1; do for f in 0 1; do for d in 0 1; do for m in 0 1; do
  if [ $m = 1 ] && [ $f = 0 ] && [ $d = 0 ]; then continue; fi  # math needs a float type
  cfg="-DTS_CFG_INT64=$i64 -DTS_CFG_FLOAT=$f -DTS_CFG_DOUBLE=$d -DTS_CFG_MATH=$m"
  ${CC:-cc} -std=c99 -Os -Wall -Wextra -Werror -pedantic -Wconversion -Wno-sign-conversion -Iruntime/src $cfg \
    -c runtime/src/tinyscan_vm.c -o "$out/vm.o"
  if command -v arm-none-eabi-gcc >/dev/null; then
    arm-none-eabi-gcc -std=c99 -Os -mthumb -mcpu=cortex-m4 -mfloat-abi=hard -mfpu=fpv4-sp-d16 -Wall -Wextra -Werror \
      -Iruntime/src $cfg -c runtime/src/tinyscan_vm.c -o "$out/vm-m4.o"
  fi
  if command -v avr-gcc >/dev/null && [ $d = 0 ]; then  # AVR has no 64-bit double
    avr-gcc -mmcu=atmega328p -std=c99 -Os -Wall -Wextra -Werror -Iruntime/src $cfg -c runtime/src/tinyscan_vm.c -o "$out/vm-avr.o"
  fi
  n=$((n + 1))
done; done; done; done
rm -rf "$out"
echo "$n build configurations compiled cleanly"
