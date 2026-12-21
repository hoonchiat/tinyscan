# Bytecode image and link protocol

## Image (little endian)

| Offset | Size | Field |
|---|---|---|
| 0 | 2 | magic `"TS"` |
| 2 | 1 | image version (1) |
| 3 | 1 | number of IO map entries *n* |
| 4 | 2 | cycle time, ms |
| 6 | 2 | variable slots used |
| 8 | 2 | init section length |
| 10 | 2 | loop section length |
| 12 | 1 | maximum stack depth (computed by the compiler) |
| 13 | 3 | reserved (0) |
| 16 | 4·*n* | IO map: `kind u8` (0 DI, 1 DO, 2 AI, 3 AO), `channel u8`, `slot u16` |
| … | | init code, then loop code |
| end−4 | 4 | CRC-32 (IEEE) of everything before it |

The compiler puts variable initial values at the start of the init section,
before the user's `init` block.

## Instructions

Stack machine with 32-bit cells. Operands follow the opcode.

| Op | Hex | Operand | Stack |
|---|---|---|---|
| END | 00 | | stop the section |
| PUSH0 / PUSH1 | 01 / 02 | | → 0 / 1 |
| PUSH8 / PUSH16 / PUSH32 | 03 / 04 / 05 | i8 / i16 / i32 | → v |
| LOAD / LOADW | 06 / 07 | u8 / u16 slot | → var |
| STORE / STOREW | 08 / 09 | u8 / u16 slot | v → |
| ADD SUB MUL DIV MOD | 10–14 | | a b → r |
| NEG | 15 | | a → −a |
| BAND BOR BXOR | 16–18 | | a b → r |
| BNOT | 19 | | a → ~a |
| SHL SHR | 1A 1B | | a b → r |
| NOT | 1C | | a → (a == 0) |
| EQ NE LT LE GT GE | 20–25 | | a b → 0/1 |
| JMP | 28 | i16 ≥ 0 | relative to the next instruction |
| JZ | 29 | i16 ≥ 0 | c → ; jump if c == 0 |
| MIN MAX | 30 31 | | a b → r |
| ABS | 32 | | a → \|a\| |
| CLAMP | 33 | | x lo hi → r |
| RISE FALL | 38 39 | u16 slot | x → edge |
| TON TOF | 3A 3B | u16 slot (2 slots) | in pt → q |
| BLINK | 3C | u16 slot (2 slots) | period → q |

Before running an image, the loader verifies: magic, version, lengths, CRC,
slot and stack needs against the buffers it was given, the IO map against the
board's channel counts, and that every instruction, slot index and (forward)
jump target is valid.

## Serial link

Frames in both directions: `A5 | cmd | len | payload[len] | crc8`, where the
CRC-8 (polynomial 0x07, init 0) covers `cmd`, `len` and the payload, and len ≤
128. Each reply has `cmd | 0x80`, and `payload[0]` is a status code (0 = OK,
other values as in `tinyscan.h`).

| Cmd | Name | Request | Reply data (after status) |
|---|---|---|---|
| 01 | INFO | – | proto, image ver, prog_max u16, vars_max u16, stack u8, DI DO AI AO counts, state |
| 02 | STOP | – | – |
| 03 | RUN | – | – (restarts from init after a fault) |
| 04 | STEP | – | – (one cycle, only while stopped) |
| 05 | WRITE | offset u16, bytes… | – (stops the program and invalidates it) |
| 06 | COMMIT | length u16, run u8 | – (verify, store, reset, optionally run) |
| 07 | READ | first slot u16, count u8 ≤ 31 | count × i32 |
| 08 | FORCE | slot u16, value i32 | – (applied after inputs and before outputs, every cycle) |
| 09 | UNFORCE | slot u16 (FFFF = all) | – |
| 0A | STATUS | – | state, fault, cycles u32, last scan µs u32, max scan µs u32, cycle ms u16 |
| 0B | SETVAR | slot u16, value i32 | – (one-time write) |
| 0C | RESET | – | – (clear variables, run init) |

States: 0 empty, 1 stopped, 2 running, 3 fault.
