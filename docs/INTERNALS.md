# Bytecode image and link protocol

## Image (little endian)

| Offset | Size | Field |
|---|---|---|
| 0 | 2 | magic `"TS"` |
| 2 | 1 | image version (2) |
| 3 | 1 | number of IO map entries *n* |
| 4 | 2 | cycle time, ms |
| 6 | 2 | variable slots used |
| 8 | 2 | init section length |
| 10 | 2 | loop section length |
| 12 | 1 | maximum stack depth in cells (computed by the compiler) |
| 13 | 1 | features the program needs: 1 int64/uint64, 2 float, 4 double, 8 math library |
| 14 | 1 | number of functions *f* |
| 15 | 1 | deepest call chain (0 = no calls; at most 8) |
| 16 | 4·*n* | IO map: `kind u8` (0 DI, 1 DO, 2 AI, 3 AO, 4 PWM), `channel u8`, `slot u16` |
| … | 2·*f* | function code lengths, u16 each |
| … | | init code, loop code, then each function's code in order |
| end−4 | 4 | CRC-32 (IEEE) of everything before it |

The compiler puts variable initial values at the start of the init section,
before the user's `init` block. A PWM entry uses two slots: duty at `slot`,
frequency (Hz, 0 = the port's default) at `slot + 1`.

### Values

Every value lives in 32-bit cells (stack) and slots (variables). `int`,
`uint`, `bool` and `float` take one (a float as its IEEE bit pattern);
`int64`, `uint64` and `double` take two, low word first (the high word is
on top of the stack). NaN results are stored as one canonical pattern
(float `7FC00000`, double `7FF80000 00000000`) so that every device and the
simulator agree bit for bit.

### Functions

`CALL f` runs function *f* with its arguments on the stack; the function's
code starts by storing them into its parameter slots, in reverse order.
Parameters and locals are fixed slots, like globals. A function returns at
the end of its code, leaving its result (if any) on the stack. The loader
checks that function *f* calls only functions below *f*, so there is no
recursion, and that the call depth fits `TS_CALL_MAX` (8). Each section
(init, or one scan of loop) may run at most `TS_STEP_MAX` (1,000,000)
instructions; more is a runtime fault, so a scan always ends.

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
| PUSH64 | 0A | 8 bytes | → lo hi |
| LOAD2 / STORE2 | 0B / 0C | u16 slot | → lo hi / lo hi → |
| DROP | 0D | u8 n | discard n cells |
| XBIN | 40 | u8 `type<<5 \| op` | a b → r (typed binary operation) |
| XUN | 41 | u8 `type<<5 \| op` | a → r (typed unary operation) |
| CVT | 42 | u8 `from<<4 \| to` | a → r (type conversion) |
| CALL | 43 | u8 function | args → result |

The plain ops (10–33) work on `int`. XBIN, XUN and CVT carry a value type:
0 int, 1 uint, 2 int64, 3 uint64, 4 float, 5 double.

- XBIN ops: 0 add, 1 sub, 2 mul, 3 div, 4 mod, 5 and, 6 or, 7 xor, 8 shl,
  9 shr, 10 eq, 11 ne, 12 lt, 13 le, 14 gt, 15 ge (these give a one-cell
  bool), 16 min, 17 max, 18 pow, 19 atan2. Bit ops are for integer types,
  pow and atan2 for float types.
- XUN ops: 0 neg, 1 abs, 2 bitwise not (integers), 3 sqrt, 4 sin, 5 cos, 6 tan,
  7 asin, 8 acos, 9 atan, 10 exp, 11 ln, 12 log10, 13 floor, 14 ceil,
  15 round (halves away from zero), 16 trunc (float types).
- CVT between integer types keeps the low bits (sign- or zero-extending);
  float to integer truncates toward zero and saturates, NaN gives 0.

The loader refuses an image whose typed operations need a type or the math
library the firmware was built without (error 13), so a program never
reaches an operation the device can't do.

Before running an image, the loader verifies: magic, version, lengths, CRC,
slot and stack needs against the buffers it was given, the features and call
depth, the IO map against the board's channel counts, and that every
instruction, slot index, type code, call target and (forward) jump target is
valid.

## Serial link

Frames in both directions: `A5 | cmd | len | payload[len] | crc8`, where the
CRC-8 (polynomial 0x07, init 0) covers `cmd`, `len` and the payload, and len ≤
128. Each reply has `cmd | 0x80`, and `payload[0]` is a status code (0 = OK,
other values as in `tinyscan.h`).

| Cmd | Name | Request | Reply data (after status) |
|---|---|---|---|
| 01 | INFO | – | proto (2), image ver (2), prog_max u16, vars_max u16, stack u8, DI DO AI AO counts, state, flags, PWM count, features, call depth limit |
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

States: 0 empty, 1 stopped, 2 running, 3 fault. INFO flags: bit 0 = the
device has a write-protect input, bit 1 = it is locked now. While locked,
every command except INFO, STATUS and READ is answered with status 12.
