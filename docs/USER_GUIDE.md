# TinyScan user guide

This guide teaches the TinyScan language step by step, then shows how to test
and debug programs in the IDE. For exact rules, see the
[language reference](LANGUAGE.md). To set up the IDE and a board, see the
[installation guide](INSTALL.md).

Contents

1. [How a TinyScan program runs](#1-how-a-tinyscan-program-runs)
2. [Your first program](#2-your-first-program)
3. [Inputs and outputs](#3-inputs-and-outputs)
4. [Variables, constants and types](#4-variables-constants-and-types)
5. [Expressions](#5-expressions)
6. [Making decisions: if / elsif / else](#6-making-decisions-if--elsif--else)
7. [Buttons and edges: rise and fall](#7-buttons-and-edges-rise-and-fall)
8. [Timers](#8-timers)
9. [The init block](#9-the-init-block)
10. [Common patterns](#10-common-patterns)
11. [Using the IDE](#11-using-the-ide)
12. [Running on a board](#12-running-on-a-board)
13. [Common mistakes and error messages](#13-common-mistakes-and-error-messages)
14. [Limits and sizes](#14-limits-and-sizes)

---

## 1. How a TinyScan program runs

TinyScan works like the controllers in factories (PLCs). Your program doesn't
wait for events and doesn't call `delay()`. Instead, the device repeats a
**scan cycle** at a fixed interval that you choose:

```
 every cycle (e.g. every 50 ms)
 ┌───────────────────────────────────────────────────────────┐
 │ 1. read all input pins   → input variables                │
 │ 2. run the loop block once, top to bottom                 │
 │ 3. write output variables → output pins                   │
 └───────────────────────────────────────────────────────────┘
```

Three things follow from this:

- **Inputs don't change while the loop block runs.** Within one cycle, every
  line sees the same snapshot of the pins.
- **Outputs change only at the end of the cycle.** If you set an output twice
  in one cycle, only the last value reaches the pin.
- **Variables keep their values** from one cycle to the next. That's how a
  program remembers things: counts, modes, whether a motor is running.

There are no `while` or `for` loops. Every cycle always finishes, so a
program can't hang the controller. To do something over time, spread it
across cycles: count, use timers, or keep a state variable (see
[section 10](#10-common-patterns)).

## 2. Your first program

```tinyscan
program first
cycle 100ms

input  button : bool @ DI0
output lamp   : bool @ DO0

loop
  lamp = button
end
```

Line by line:

- `program first` names the program. It's optional; the IDE uses it for
  file names.
- `cycle 100ms` runs a scan every 100 milliseconds.
- `input button : bool @ DI0` makes a variable `button` that holds the
  value of digital input slot 0, refreshed every cycle.
- `output lamp : bool @ DO0` makes a variable `lamp` whose value is written
  to digital output slot 0 at the end of every cycle.
- `loop ... end` holds the statements that run once per cycle.

The lamp follows the button, with at most 100 ms delay.

Comments start with `//` and run to the end of the line, or go between
`/*` and `*/`. Indentation and line breaks don't matter to the compiler,
but they make programs easier to read.

## 3. Inputs and outputs

Each IO variable is mapped to a **slot**. A slot has a kind and a number:

| Slot | Kind | Variable type | Value |
|---|---|---|---|
| `DI0`, `DI1`, … | digital input | `bool` | `true` / `false` |
| `DO0`, `DO1`, … | digital output | `bool` | `true` / `false` |
| `AI0`, `AI1`, … | analog input | `int` | raw ADC reading, e.g. 0..1023 (Uno) or 0..4095 (ESP32) |
| `AO0`, `AO1`, … | analog/PWM output | `int` | 0..1000 = 0..100 % duty on the supplied ports |

The firmware on the board maps slots to pins. For example, the Arduino sketch
maps `DI0` to pin 2 by default. Your program only names slots, so it runs
unchanged on any board that has those slots.

Rules:

- `input` variables are **read-only**. Assigning to one is an error.
- `output` variables can be read too, which is handy for "keep the motor on if
  it's already on".
- Each slot can be used by only one variable.
- The slot must exist on the selected board. The IDE's **Board** list sets how
  many of each kind exist. When a board is connected, its real counts are
  used.
- An output can have a start value: `output speed : int @ AO0 = 500`.

**Named slots.** Parts that are on the board itself have names, so you don't
need to know their slot numbers:

```tinyscan
program onboard
cycle 20ms

input  boot  : bool @ BOOT     // the BOOT button
output red   : int  @ LED_R    // the RGB LED, 0..1000 per colour
output green : int  @ LED_G
output blue  : int  @ LED_B

loop
  red   = 0
  green = 0
  blue  = 0
  if boot then
    blue = 300                 // blue while BOOT is held
  end
end
```

| Name | What | Boards |
|---|---|---|
| `BOOT` | the BOOT button (`true` while pressed) | ESP32, ESP32-S3, ESP32-C3, ESP32-C6 |
| `LED_R`, `LED_G`, `LED_B` | the RGB LED, 0..1000 per colour | ESP32-S3, ESP32-C3, ESP32-C6 |
| `LED` | the LED on pin 13 | Arduino Uno |

Choose the board in the IDE's **Board** list first: on *Generic* the names
don't exist. The RGB LED is very bright: 200–300 is plenty indoors. The
**rgb** example cycles through colours with the BOOT button.

```tinyscan
program io_demo
cycle 50ms

input  pot    : int  @ AI0     // potentiometer
output dimmer : int  @ AO0     // LED brightness
output bright : bool @ DO0     // on when more than half way

loop
  dimmer = pot * 1000 / 4095    // scale 0..4095 to 0..1000
  bright = pot > 2047
end
```

## 4. Variables, constants and types

TinyScan has two types:

- `int`: whole numbers, 32-bit signed (−2 147 483 648 … 2 147 483 647).
- `bool`: `true` or `false`.

There are no floating-point numbers. To work with fractions, use **scaled
integers**: store 21.5 °C as `215` (tenths of a degree) or 3.25 V as `3250`
(millivolts).

```tinyscan
program vars_demo
cycle 100ms

output o : int @ AO0

var count    : int           // starts at 0
var running  : bool          // starts at false
var setpoint = 215           // type taken from the value: int
var a, b     : bool          // several at once
const MAX    = 10 * 100      // a constant, uses no RAM
const DEBUG  = false

loop
  count = count + 1
  if count > MAX then
    count = 0
  end
  running = count > 500
  a = running
  b = not a
  o = setpoint + count
end
```

- `var` declares a variable that keeps its value between cycles. Without an
  initial value it starts at `0` / `false`.
- `const` gives a name to a value that never changes. Its value must be
  computable when compiling (numbers, other constants, operators, `min`,
  `max`, `abs`, `clamp`).
- Names are case-sensitive and can't be keywords (`loop`, `if`, `end`, …) or
  built-in function names (`ton`, `min`, …).

**Number formats:** `42`, `0x2A` (hex), `0b101010` (binary), `1_000_000`
(underscores for readability).

**Time literals** are ints in milliseconds: `250ms`, `2s` (= 2000), `5m`
(= 300000), `1h` (= 3600000). Use them anywhere an int is allowed.

**No automatic conversion.** `int` and `bool` never mix silently:

```
var n = 5
var on = false
on = n != 0          // int -> bool: compare it
if on then n = 1 else n = 0 end   // bool -> int: choose a value
```

## 5. Expressions

From lowest to highest precedence:

| Operators | Works on | Example |
|---|---|---|
| `or` | bool | `stop or alarm` |
| `and` | bool | `ready and not busy` |
| `not` | bool | `not done` |
| `==` `!=` `<` `<=` `>` `>=` | int (`==`, `!=` also bool) | `temp >= 300` |
| `\|` `^` | int, bitwise OR / XOR | `flags \| 4` |
| `&` | int, bitwise AND | `flags & 1` |
| `<<` `>>` | int, shifts | `x >> 2` |
| `+` `-` | int | `a + b` |
| `*` `/` `%` | int | `(a * 3) / 2` |
| `-x` `~x` | int, negate / bitwise NOT | `-offset` |

Use parentheses whenever the order isn't obvious.

Things to know:

- **Division** truncates toward zero: `7 / 2` is `3`, `-7 / 2` is `-3`.
  Dividing by zero gives `0` and doesn't stop the program.
- **Overflow wraps around** like C: `2147483647 + 1` is `-2147483648`.
  Multiply before dividing for precision, but watch for overflow:
  `pot * 1000 / 4095` is fine; `pot * 1000000` could overflow.
- **No chained comparisons**: write `(a < x) and (x < b)`, not `a < x < b`.
- **Both sides of `and` / `or` are always evaluated.** This matters for
  `rise`, `fall` and the timers: they update their memory every cycle, even
  when the other side already decides the result.

**Built-in helper functions:** `min(a, b)`, `max(a, b)`, `abs(x)` and
`clamp(x, lo, hi)`, which limits `x` to the range lo..hi.

```
speed = clamp(target, 200, 1000)
```

## 6. Making decisions: if / elsif / else

```tinyscan
program fan
cycle 200ms

input  temp : int  @ AI0   // tenths of a degree
output fan1 : bool @ DO0
output fan2 : bool @ DO1

loop
  if temp > 350 then
    fan1 = true
    fan2 = true
  elsif temp > 280 then
    fan1 = true
    fan2 = false
  else
    fan1 = false
    fan2 = false
  end
end
```

- The condition must be a `bool`. `if count then` is an error; write
  `if count != 0 then`.
- `elsif` and `else` are optional. Every `if` ends with `end`.
- `if` blocks can be nested.

**Hysteresis.** If you switch something on above a level and off below the
*same* level, it chatters when the value sits near that level. Use two
levels and leave the output alone in between:

```tinyscan
program hysteresis
cycle 100ms

input  temp   : int  @ AI0
output heater : bool @ DO0
const  SET  = 215
const  BAND = 5

loop
  if temp < SET - BAND then
    heater = true
  elsif temp > SET + BAND then
    heater = false
  end
  // between the two levels the heater keeps its last state
end
```

## 7. Buttons and edges: rise and fall

`button` is true for as long as the button is held, which could be many
cycles. To react **once per press**, detect the moment it changes:

- `rise(x)` is true for exactly one cycle when `x` goes from false to true.
- `fall(x)` is true for exactly one cycle when `x` goes from true to false.

```tinyscan
program toggle
cycle 20ms

input  button : bool @ DI0
output lamp   : bool @ DO0
var    presses = 0

loop
  if rise(button) then
    lamp = not lamp          // toggle on every press
    presses = presses + 1
  end
end
```

Each `rise(...)` / `fall(...)` call keeps its own memory of the previous
value. Two calls on the same input are independent, and each one works.

At start-up the "previous value" is false. If the input is already true when
the program starts, `rise` fires on the first cycle.

**Evaluate `rise`/`fall` every cycle.** A `rise` call updates its memory only
when it actually runs. If it sits in an `elsif` condition or inside an `if`
body, it is skipped on some cycles, and its memory goes stale. It can then
fire late, for a press that happened while it was skipped. The safe habit:
compute edges at the top of `loop` and use the result.

```tinyscan
program edges_first
cycle 20ms

input  start : bool @ DI0
input  stop  : bool @ DI1
output motor : bool @ DO0
var    startPressed : bool

loop
  startPressed = rise(start)     // evaluated every cycle
  if stop then
    motor = false
  elsif startPressed then
    motor = true
  end
end
```

The first condition of an `if` always runs, so `if rise(button) then` on its
own is fine.

## 8. Timers

Declare timers with `timer`, then pass them to a timer function. A timer
remembers how long its condition has lasted. Times are in milliseconds, so
time literals read naturally.

```
timer t1, t2, blinker
```

| Function | Returns |
|---|---|
| `ton(t, in, time)` | **On-delay**: true once `in` has been true continuously for `time`. False as soon as `in` is false. |
| `tof(t, in, time)` | **Off-delay**: true while `in` is true, and stays true for `time` after `in` goes false. |
| `blink(t, time)` | A square wave: true for `time`, false for `time`, and so on, starting with true. |
| `elapsed(t)` | How many ms the timer has counted so far (an int). |

```tinyscan
program timers_demo
cycle 10ms

input  door    : bool @ DI0
input  motion  : bool @ DI1
output alarm   : bool @ DO0
output light   : bool @ DO1
output led     : bool @ DO2
var    openFor = 0
timer  doorTimer, lightTimer, flash

loop
  alarm   = ton(doorTimer, door, 30s)        // door open more than 30 s
  light   = tof(lightTimer, motion, 2m)      // light stays on 2 minutes after motion
  led     = blink(flash, 500ms)              // 1 Hz blink
  openFor = elapsed(doorTimer)               // how long the door has been open, in ms
end
```

Rules and tips:

- **Use one timer per timer call.** A timer stores the state of one call.
  Two calls with the same timer disturb each other, and the compiler warns
  about it.
- **Call each timer every cycle**, for the same reason as `rise`/`fall`
  ([section 7](#7-buttons-and-edges-rise-and-fall)): not inside an `if`
  body or an `elsif` condition that is sometimes skipped. Call it at the top
  of `loop`, keep the result in a variable, and use that variable in the
  `if`.
- Timers count the **real time between cycles**, so they stay accurate even
  if a cycle runs a little late. Their resolution is one cycle: with
  `cycle 100ms`, a `ton(..., 250ms)` turns true after 300 ms.

## 9. The init block

`init ... end` is optional. It runs once, before the first cycle, every time
the program starts or is reset: after upload, power-up, or **Reset** in the
IDE.

```tinyscan
program with_init
cycle 100ms

input  mode   : bool @ DI0
output ready  : bool @ DO0
var    level  = 0

init
  if mode then
    level = 100
  else
    level = 50
  end
  ready = true
end

loop
  ready = level > 0
end
```

The inputs are read before `init` runs, so `init` can look at them. Initial
values from `var x = ...` are set before `init` runs.

## 10. Common patterns

### Start/stop latch (motor control)

```tinyscan
program latch
cycle 20ms

input  start : bool @ DI0
input  stop  : bool @ DI1
output motor : bool @ DO0
var    startPressed : bool

loop
  startPressed = rise(start)
  if stop then
    motor = false           // stop always wins
  elsif startPressed then
    motor = true
  end
end
```

### Debouncing a noisy switch

A mechanical contact can flicker for a few milliseconds. Accept it only once
it has been stable:

```tinyscan
program debounce
cycle 5ms

input  raw     : bool @ DI0
output clean   : bool @ DO0
timer  onT, offT

loop
  if ton(onT, raw, 30ms) then
    clean = true
  end
  if ton(offT, not raw, 30ms) then
    clean = false
  end
end
```

### Counting with a limit and a reset

```tinyscan
program counter
cycle 10ms

input  pulse : bool @ DI0
input  reset : bool @ DI1
output full  : bool @ DO0
var    count = 0
var    newPulse : bool
const  LIMIT = 12

loop
  newPulse = rise(pulse)
  if reset then
    count = 0
  elsif newPulse and count < LIMIT then
    count = count + 1
  end
  full = count >= LIMIT
end
```

### A sequence (state machine)

Name each step with a constant, and keep the current step in an int. Each
cycle, the program does what the current step needs and decides whether to
move on.

```tinyscan
program washer
cycle 100ms

input  startBtn : bool @ DI0
input  full     : bool @ DI1
output valve    : bool @ DO0
output motor    : bool @ DO1
output drain    : bool @ DO2

const IDLE  = 0
const FILL  = 1
const WASH  = 2
const EMPTY = 3

var   step = 0
var   washDone, emptyDone, startPressed : bool
timer washT, emptyT

loop
  // timers and edges first, so they run every cycle
  washDone     = ton(washT, step == WASH, 10m)
  emptyDone    = ton(emptyT, step == EMPTY, 2m)
  startPressed = rise(startBtn)

  if step == IDLE then
    if startPressed then
      step = FILL
    end
  elsif step == FILL then
    if full then
      step = WASH
    end
  elsif step == WASH then
    if washDone then
      step = EMPTY
    end
  elsif step == EMPTY then
    if emptyDone then
      step = IDLE
    end
  end

  valve = step == FILL
  motor = step == WASH
  drain = step == EMPTY
end
```

### Scaling an analog reading

```tinyscan
program scaling
cycle 100ms

input  raw  : int @ AI0        // 0..4095 from a 0..3.3 V sensor
output temp : int @ AO0        // here just shown on an output for the demo
const  RAW_LO = 410            // raw value at 0.0 C
const  RAW_HI = 3686           // raw value at 100.0 C

loop
  // linear map to tenths of a degree: 0..1000
  temp = clamp((raw - RAW_LO) * 1000 / (RAW_HI - RAW_LO), 0, 1000)
end
```

### Ramping an output smoothly

```tinyscan
program ramp
cycle 10ms

input  run   : bool @ DI0
output speed : int  @ AO0
const  STEP = 5                 // per cycle: 0..1000 in 2 s

loop
  if run then
    speed = min(speed + STEP, 1000)
  else
    speed = max(speed - STEP, 0)
  end
end
```

## 11. Using the IDE

Start the IDE as described in the [installation guide](INSTALL.md#2-start-the-ide).

The screen has five areas:

- **Toolbar** (top): examples and files, the **Board** list, the
  **Simulator / Device** switch, run controls, **Connect / Upload** in
  Device mode, and **Flash…** to install the firmware on a board.
- **Editor** (centre): your program. The line numbers on the left are also
  where you set breakpoints.
- **IO panel and Watch list** (right): the inputs and outputs, and every
  variable's current value.
- **Bottom tabs**: Problems, Trace, Bytecode, Device log, Language.
- **Status bar**: run state, cycle count, time, program size and RAM use.

### Writing code

- The program compiles as you type. Errors are underlined in red and listed
  under **Problems**. Click a problem to jump to it. Warnings, shown in
  yellow, don't stop the program from running.
- The status bar shows the compiled size and RAM use, which is useful on
  small boards.
- **Tab** indents, **Shift+Tab** outdents. **Enter** keeps the indentation
  and indents after `then`, `loop`, `init` and `else`.
- Your work is saved in the browser automatically. **Save** (Ctrl+S)
  downloads a `.tsn` file; **Open** loads one.
- The **Language** tab has a quick reference.

### Simulating

With **Simulator** selected:

1. Set inputs in the **IO** panel:
   - digital inputs have a switch (click to toggle) and a **push** button that
     is on only while you hold it;
   - analog inputs have a slider and a number box.
2. Press **▶ Run** (F5). Outputs light up in the IO panel, and the
   **Watch** list shows every variable.
3. Change the speed with **×0.1 … ×100** to test long timers quickly.
4. **❚❚ Pause** (F6) stops. **⟲ Reset** (Ctrl+R) clears all variables and
   runs `init` again.

If you edit the program while it's running, the status shows *edited, reset
to reload*. Press Reset to load the new version.

### Debugging

| Tool | How |
|---|---|
| Breakpoint | Click a line number (a red dot appears). The simulator stops *before* that line runs. Click again to remove it. |
| Step line (F11) | Run to the next statement. The current line is highlighted. |
| Step cycle (F10) | Run exactly one scan cycle. |
| See a value | Hover over a variable name in the editor, or look at the Watch list. Values that changed in the last update are shown in yellow. |
| Change a value | Click a value in the Watch list and type a new one (for example a setpoint). It's written once; the program can change it again. |
| Force a value | Tick **Force** and enter a value. The variable is held at that value every cycle, even if it's an input or the program writes it. Untick to release it. |
| Plot | Tick 📈 next to variables and open the **Trace** tab to see them over time. |
| Bytecode | The **Bytecode** tab shows the compiled instructions, with source line numbers. |

Breakpoints and Step line work in the simulator only. On a real board you
can pause, step cycles, watch, write and force values.

### Exporting

**Export → Bytecode (.tsb)** saves the compiled program. **Export → C header
(.h)** saves it as a C array, with `#define`s for each variable's slot
number, for building a fixed program into your own firmware (see
[PORTING.md](PORTING.md)).

## 12. Running on a board

A board needs the TinyScan firmware once. For an **ESP32-S3** or
**ESP32-C6**, click **Flash…** in the toolbar, then **Flash**, and pick the
board's port: the IDE installs the firmware and connects. For other boards,
see the [installation guide](INSTALL.md). Then:

1. Select **Device** and press **Connect**, then choose the board's serial
   port.
2. The **Board** list switches to *Connected device*, and the program is
   checked against the board's real slots and memory.
3. Press **Upload**. The board checks the program, stores it permanently and
   starts it. The Device log says *upload OK*.
4. The Watch list and IO panel now show live values from the board, updated
   about 3 times a second, and the Trace tab plots them.
5. **▶ Run**, **❚❚ Pause**, **Step cycle** and **⟲ Reset** control the board.
   **Force** and value changes are sent to it.

The program keeps running after you disconnect, and starts automatically at
the next power-up.

**Safety:** if the program faults, or while a new program is being uploaded,
the board switches every output to off / 0. Forced values are cleared when
you upload. Still, be careful about uploading to a board connected to
machinery that is running.

## 13. Common mistakes and error messages

| Message | Cause and fix |
|---|---|
| `'=' is assignment; use '==' to compare` | You wrote `if x = 1 then`. Use `==`. |
| `'x' is not declared` | Add a `var`, `input`, `output` or `const` for it, or check the spelling. Names are case-sensitive. |
| `'button' is an input; inputs are read-only` | Inputs come from the pin. Copy the value into a `var` if you need to change it. |
| `the 'if' condition needs a bool, got int` | Write a comparison: `if count != 0 then`. |
| `assignment to bool 'x' needs a bool, got int` | The types differ; see [section 4](#4-variables-constants-and-types). |
| `output 'led' is bool, so it must use a DO slot, not AO0` | `bool` goes with DI/DO, `int` with AI/AO. |
| `DI9 does not exist on board 'Arduino Uno'` | Pick the right **Board**, or use a lower slot number. |
| `DO0 is already used by 'pump'` | Each slot can be used by one variable only. |
| `chained comparison like a < b < c is not allowed` | Write `(a < b) and (b < c)`. |
| `statements must be inside the loop ... end` | A statement was written outside a block, often because an `end` closes the loop too early. |
| `missing 'end'` | Every `if`, `init` and `loop` needs its own `end`. |
| `argument 1 of ton must be a timer` | Declare it with `timer name` and pass that. |
| warning: `timer 't' is used by more than one ton/tof/blink call` | Give each call its own timer. |
| warning: `condition is always true` | The condition only uses constants; check for a typo. |

Problems that don't produce an error:

- **The output never changes.** Check that the code setting it actually runs.
  Put a breakpoint on the line, or force the inputs.
- **A timer never fires, or a `rise` fires late.** The call is probably
  inside an `if`/`elsif` that skips it, so it isn't evaluated every cycle.
  See [section 7](#7-buttons-and-edges-rise-and-fall).
- **A press counts many times.** Use `rise(button)` instead of `button`.
- **A value jumps to a huge negative number.** That's integer overflow:
  divide earlier, or use smaller units.

## 14. Limits and sizes

| Item | Limit |
|---|---|
| Cycle time | 1 ms – 65 535 ms |
| Integer range | −2 147 483 648 … 2 147 483 647 |
| IO variables | 255 per program; slot numbers depend on the board |
| Program size | set by the firmware: 384 bytes on an Arduino Uno, 4 KB on other Arduino boards, 8 KB with the ESP32 IDF port (all configurable) |
| Variable slots | 48 on Uno, 512 on other Arduino boards, 1024 on ESP32 (configurable). Each `var`/IO uses 1 slot, each `timer` 2, each `rise`/`fall` call 1. |
| Expression depth | set by the firmware's stack: 16 (Arduino) or 32 (ESP32) |
| Forced variables | 8 at a time |

The examples that come with the IDE compile to 44–146 bytes, so even an Uno
has room for real programs.
