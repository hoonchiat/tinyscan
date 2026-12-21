# Host builds of the TinyScan runtime: test runner and link emulator.
CC ?= cc
CFLAGS ?= -std=c99 -O2 -Wall -Wextra -Werror -pedantic -Wconversion -Wno-sign-conversion
SRC = ../runtime/src
INC = -I$(SRC)

all: tsrun tsdev

tsrun: tsrun.c $(SRC)/tinyscan_vm.c $(SRC)/tinyscan.h
	$(CC) $(CFLAGS) $(INC) -o $@ tsrun.c $(SRC)/tinyscan_vm.c -lm

tsdev: tsdev.c $(SRC)/tinyscan_vm.c $(SRC)/ts_runtime.c $(SRC)/ts_runtime.h
	$(CC) $(CFLAGS) $(INC) -o $@ tsdev.c $(SRC)/tinyscan_vm.c $(SRC)/ts_runtime.c -lm

# Size of the device-side code, as a rough guide (host compiler, -Os).
size:
	$(CC) -std=c99 -Os $(INC) -c $(SRC)/tinyscan_vm.c -o /tmp/ts_vm.o
	$(CC) -std=c99 -Os $(INC) -c $(SRC)/ts_runtime.c -o /tmp/ts_rt.o
	size /tmp/ts_vm.o /tmp/ts_rt.o

clean:
	rm -f tsrun tsdev

.PHONY: all size clean
