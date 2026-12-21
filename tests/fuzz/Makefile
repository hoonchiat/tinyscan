# libFuzzer harnesses (clang). Run: make -C tests/fuzz run SECONDS=60
CC = clang
CFLAGS = -g -O1 -std=c99 -I../../runtime/src -fsanitize=fuzzer,address,undefined -fno-sanitize-recover=all
SRC = ../../runtime/src/tinyscan_vm.c
SECONDS ?= 30

all: fuzz_image fuzz_link
fuzz_image: fuzz_image.c $(SRC)
	$(CC) $(CFLAGS) $^ -o $@ -lm
fuzz_link: fuzz_link.c $(SRC) ../../runtime/src/ts_runtime.c
	$(CC) $(CFLAGS) $^ -o $@ -lm
run: all
	mkdir -p corpus/image corpus/link
	node make_seeds.mjs
	./fuzz_image -max_total_time=$(SECONDS) -max_len=4096 corpus/image
	./fuzz_link -max_total_time=$(SECONDS) -max_len=8192 corpus/link
clean:
	rm -rf fuzz_image fuzz_link corpus crash-* leak-* timeout-* oom-*
.PHONY: all run clean
