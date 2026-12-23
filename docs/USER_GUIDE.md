# TinyScan user guide

For TinyScan 1.3.0-dev.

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
10. [Fractions and big numbers: float, double, int64](#10-fractions-and-big-numbers-float-double-int64)
11. [Choosing by value: switch](#11-choosing-by-value-switch)
12. [Functions](#12-functions)
13. [PWM outputs](#13-pwm-outputs)
14. [Lists of values: arrays and for](#14-lists-of-values-arrays-and-for)
15. [Values that survive a power cut: retain](#15-values-that-survive-a-power-cut-retain)
16. [HVAC: air handlers and chiller plants](#16-hvac-air-handlers-and-chiller-plants)
17. [Common patterns](#17-common-patterns)
18. [Using the IDE](#18-using-the-ide)
19. [Running on a board](#19-running-on-a-board)
20. [Common mistakes and error messages](#20-common-mistakes-and-error-messages)
21. [Limits and sizes](#21-limits-and-sizes)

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

There are no `while` loops, and a `for` loop runs a fixed number of times
(see [section 14](#14-lists-of-values-arrays-and-for)). Every cycle always
finishes, so a program can't hang the controller. To do something over time,
spread it across cycles: count, use timers, or keep a state variable (see
[section 17](#17-common-patterns)).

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
| `AI0`, `AI1`, … | analog input | `int` | 0..1000 = 0 V .. the ADC's full scale, on every board |
| `AO0`, `AO1`, … | analog output | `int` | 0..1000 = 0..100 % (PWM at a fixed frequency) |
| `PWM0`, `PWM1`, … | PWM output | `pwm` | duty 0..1000, with a frequency you set ([chapter 13](#13-pwm-outputs)) |

These slot names are a standard: every board's firmware maps them to its own
pins, and scales values the same way (an analog input is 0..1000 whether the
board's ADC has 10 or 12 bits). For example, the Arduino sketch maps `DI0` to
pin 2 and an ESP32-S3 maps it to GPIO4. Your program only names slots, so it
runs unchanged on any board that has those slots. The [IO map](IO_MAP.md)
lists the pin behind every slot on every supported board, and
[Wiring](WIRING.md) shows how to connect buttons, sensors, relays, 0–10 V
signals and servos to them.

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
| `BOOT` | the BOOT button (`true` while pressed) | ESP8266 (FLASH button, D3), ESP32, ESP32-S3, ESP32-C3, ESP32-C6 |
| `KEY` | the USR key (`true` while pressed) | YD-RP2040 (GP24) |
| `LED_R`, `LED_G`, `LED_B` | the RGB LED, 0..1000 per colour | ESP32-S3, ESP32-C3, ESP32-C6, YD-RP2040 (GP23) |
| `LED` | the on-board LED | Arduino Uno (pin 13), Raspberry Pi Pico, Pico 2 and YD-RP2040 (GP25), ESP8266 D1 mini (GPIO2, D4), STM32F103 Blue Pill and GD32F303 (PC13) |
| `DAC0`, `DAC1` | true analog outputs (DAC): a steady voltage, no filter needed | ESP32 (GPIO25 = `AO2`, GPIO26 = `AO3`) |

Choose the board in the IDE's **Board** list first: on *Generic* the names
don't exist. The RGB LED is very bright: 200–300 is plenty indoors. The
**rgb** example cycles through colours with the BOOT button, and
**yd_rgb** does the same on a YD-RP2040 with its KEY.

```tinyscan
program io_demo
cycle 50ms

input  pot    : int  @ AI0     // potentiometer
output dimmer : int  @ AO0     // LED brightness
output bright : bool @ DO0     // on when more than half way

loop
  dimmer = pot                  // both are 0..1000
  bright = pot > 500
end
```

## 4. Variables, constants and types

The two everyday types are:

- `int`: whole numbers, 32-bit signed (−2 147 483 648 … 2 147 483 647).
- `bool`: `true` or `false`.

For fractions and very large numbers there are also `float`, `double`,
`uint`, `int64` and `uint64`: see [chapter 10](#10-fractions-and-big-numbers-float-double-int64).
On the smallest chips, **scaled integers** are often still the better
choice: store 21.5 °C as `215` (tenths of a degree) or 3.25 V as `3250`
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

**No silent conversion.** `int` and `bool` never mix by themselves:

```
var n = 5
var on = false
on = n != 0          // int -> bool: compare it (or bool(n))
n = int(on)          // bool -> int: 1 or 0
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
  `pot * 1000 / 1023` is fine; `pot * 10000000` overflows (use `int64` or
  `float` for big intermediate values).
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

### Pulses, test waves and random numbers

These need no timer:

```tinyscan
cycle 100ms
input  alarm : bool @ DI0
output horn  : bool @ DO0
var test, sway : float
var dice : int

loop
  horn = pulse(alarm, 2s, 1s)          // 2 s on, 1 s off while alarm is true
  test = saw(1m, 0.0, 100.0)           // 0 → 100 once a minute, to try a loop
  sway = sinewave(10s, 20.0, 24.0)     // a smooth fake room temperature
  dice = random(1, 6)                  // a new number every cycle
end
```

`triangle(period, lo, hi)` and `randomf(lo, hi)` (a `float`) work the same
way. Like timers, call them every cycle, not inside an `if`. The
[language reference](LANGUAGE.md#hvac-library) has the details.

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

## 10. Fractions and big numbers: float, double, int64

| Type | Holds | Use it for |
|---|---|---|
| `int` | whole numbers, ±2.1 billion | most things |
| `uint` | whole numbers, 0 … 4.29 billion | counters that must not go negative, bit patterns |
| `int64`, `uint64` | whole numbers up to ±9.2·10¹⁸ / 1.8·10¹⁹ | totals that outgrow `int`, e.g. energy in mWh, milliseconds over weeks |
| `float` | fractions, about 7 digits | measurements, filters, physics |
| `double` | fractions, about 16 digits | long sums, high precision (not on Arduino Uno) |

```tinyscan
program filter
cycle 100ms

input  raw    : int @ AI0
output level  : int @ AO0

const  K = 0.1                  // a decimal number: float
var    smooth : float           // starts at 0.0
var    total  : int64           // 64-bit: won't overflow for years
var    volts  : double

loop
  smooth = smooth + (float(raw) - smooth) * K   // low-pass filter
  total = total + raw                            // int -> int64: automatic
  volts = double(smooth) * 3.3 / 1000.0
  level = int(round(smooth))                     // float -> int: say how
end
```

Types mix only where nothing can be lost: an `int` becomes an `int64` or a
`double` by itself, a `float` becomes a `double`. The other way, you convert
with a function named after the type: `int(x)`, `uint(x)`, `int64(x)`,
`float(x)`, `double(x)`. `int(x)` of a float drops the fraction and stops at
the int limits (it never wraps); use `round(x)` first to round to the
nearest.

The math library works on `float` and `double`: `sqrt`, `pow`, `exp`, `ln`,
`log10`, `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `floor`,
`ceil`, `round`, `trunc`, plus `min`, `max`, `abs`, `clamp` and the constants
`PI` and `E`. Angles are in radians.

```tinyscan
program pendulum
cycle 20ms

output x : int @ AO0
output y : int @ AO1
var    t     : float
const  SWING = 0.5              // radians

loop
  t = t + 0.02
  // a point swinging on a circle: 0..1000 on both outputs
  x = int(500.0 + 450.0 * sin(SWING * sin(2.0 * PI * t)))
  y = int(500.0 + 450.0 * cos(SWING * sin(2.0 * PI * t)))
end
```

`map(x, in_lo, in_hi, out_lo, out_hi)` rescales an `int` and `mapf(…)` a
`float`: `map(pot, 0, 1000, 0, 255)`.

On small chips each type costs flash: a firmware can be built without
`double`, 64-bit integers or the math library (see
[PORTING.md](PORTING.md#build-options-and-size)). The IDE shows what a
program uses in the status bar, and refuses to upload a program the
connected board can't run.

## 11. Choosing by value: switch

When one value picks between several actions, `switch` is clearer than a
chain of `elsif`s:

```tinyscan
program modes
cycle 100ms

input  sel   : int  @ AI0       // a selector knob, 0..1000
output heat  : bool @ DO0
output fan   : bool @ DO1
var    mode = 0

loop
  mode = sel / 250              // 0, 1, 2, 3 (4 at the very end)
  switch mode
  case 0:                       // off
    heat = false
    fan = false
  case 1, 2:                    // two values
    heat = true
    fan = mode == 2
  case 3 .. 4:                  // a range, both ends included
    heat = false
    fan = true
  else                          // anything else
    heat = false
    fan = false
  end
end
```

Only the first matching case runs; there is no fall-through and no `break`.
Case values are constants, and two cases may not cover the same value (the
compiler says which ones overlap). `switch` works on any integer type.

## 12. Functions

A function gives a name to a calculation you use more than once:

```tinyscan
program thermo
cycle 500ms

input  ntc1 : int  @ AI0
input  ntc2 : int  @ AI1
output hot  : bool @ DO0

// reading of a 10k NTC on a 10k divider -> degrees C
func celsius(raw: int): float
  var r = float(clamp(raw, 1, 999))
  var ohms = 10000.0 * r / (1000.0 - r)
  return 1.0 / (ln(ohms / 10000.0) / 3950.0 + 1.0 / 298.15) - 273.15
end

func too_hot(t: float): bool
  return t > 60.0
end

loop
  hot = too_hot(celsius(ntc1)) or too_hot(celsius(ntc2))
end
```

- Functions come after the declarations, before `init` and `loop`.
- Every parameter has a type, and so does the result (`: float`). A
  function without a result leaves out `: type` and is called as a
  statement: `log_alarm(3)`.
- `var` inside a function is local, and starts afresh at every call. To keep
  something between calls, use a global variable. A `timer` inside a function
  keeps running between calls.
- A function can read and write global variables and outputs.
- A function can call other functions, but not itself, directly or through
  another one. Every scan must finish, so the compiler refuses recursion.
  Calls can nest 8 deep.
- In the simulator you can set breakpoints inside functions; the status bar
  shows *paused in celsius()*. The watch list shows parameters and locals as
  `celsius.raw`, `celsius.r` … They have a value only while the function
  (or one it called) runs, so they show `–` otherwise and cannot be forced:
  functions that never run at once share that memory.

## 13. PWM outputs

An `AO` output is enough to dim an LED or set a motor's speed: the board
makes PWM at a fixed frequency. When the frequency matters (a 4-pin PC fan
wants 25 kHz, a buzzer a tone, a servo 50 Hz), use a `pwm` output on a
`PWM` slot:

```tinyscan
program buzzer
cycle 50ms

input  button : bool @ DI0
output beep   : pwm  @ PWM0
var    tone = 440

loop
  if rise(button) then
    tone = tone * 2             // an octave up per press
    if tone > 3520 then
      tone = 440
    end
  end
  pwm_freq(beep, tone)          // frequency in Hz
  if button then
    beep = 500                  // 50 % duty while pressed
  else
    beep = 0
  end
end
```

The output's value is the duty, 0..1000 = 0..100 %. `pwm_freq(out, hz)` sets
the frequency; it stays until you change it, so set it once in `init` if it
never changes. 0 means the board's default (1 kHz). The IO panel shows the
duty and the frequency.

Which boards have `PWM` slots, and on which pins, is in the
[IO map](IO_MAP.md). On the Arduino sketch there are none, because Arduino
cores have no portable way to set one pin's frequency; use `AO` there.

## 14. Lists of values: arrays and for

*Needs TinyScan 1.1 firmware.*

An **array** is a numbered list of values of one type. Give the number of
elements in brackets:

```tinyscan
program average
cycle 100ms

input  level  : int @ AI0
output smooth : int @ AO0

const  N = 8
var    samples : int[N]          // N ints, all 0 at start
var    next = 0
var    total = 0

loop
  samples[next] = level          // overwrite the oldest reading
  next = (next + 1) % N
  total = 0
  for i = 0 to N - 1             // i = 0, 1, … 7
    total = total + samples[i]
  end
  smooth = total / N
end
```

- Elements are numbered from 0: `samples[0]` … `samples[N - 1]`.
- Any integer expression can be the index. A constant index outside the
  array is an error. An index computed while running that is outside the
  array reads 0, and a write to it does nothing, so a wrong index can't
  damage other variables.
- Give start values as a list with one constant per element:
  `var gain : float[3] = [0.5, 1.0, 2.0]`. Without a list, every element
  starts at 0.
- Arrays are declared at the top of the program, not inside a function.
  Every element uses a variable slot (2 for `int64`, `uint64` and
  `double`).
- In the watch list an array opens into its elements, `samples[0]`,
  `samples[1]` …, which you can change and force one by one.

A **for loop** runs its body a fixed number of times, all within one scan:

```
for i = 0 to 9            // 0, 1, … 9 (both ends included)
for i = 10 to 0 step -2   // 10, 8, … 0
```

- The start, end and step are constants, so the number of passes is
  fixed and every scan still finishes. The compiler counts the passes when
  it checks how long a scan can take.
- `i` is a new `int` that exists only inside the loop, and the loop body
  can't change it.
- `for` is for working through arrays. To do something *over time*, spread
  it across cycles as before (see [section 17](#17-common-patterns)).
- `rise`, `fall` and timers inside a for loop share one memory for all
  passes, so they rarely do what you want; the compiler warns.

### Grouping values: struct

When several values belong together, such as each zone's setpoint,
temperature and heating demand, a `struct` keeps them together instead of
in separate arrays:

```
struct Zone
  sp   : float = 21.0   // every Zone starts with this setpoint
  temp : float
  heat : float
end

var zones : Zone[4]
var raw : int[4]        // readings in tenths of a degree

func demand(z: Zone): float
  return clamp(z.sp - z.temp, 0.0, 5.0) * 20.0
end

loop
  for i = 0 to 3
    zones[i].temp = float(raw[i]) / 10.0
    zones[i].heat = demand(zones[i])
  end
end
```

- `zones[i].temp` is one field of one element. Fields can be arrays or
  other structs: `plant.chillers[2].hours`.
- A struct can be copied whole (`a = b`), passed to a function and
  returned from one. To let a function change the caller's struct, mark the
  parameter `inout`: `func warm(inout z: Zone, d: float)` and call
  `warm(zones[i], 0.5)`.
- The watch list shows every field on its own row (`zones[2].temp`), and
  hovering over a struct variable shows its first fields.
- A struct with `retain var` keeps all its fields through a power cut.
  Renaming or retyping a field changes the layout, so the saved values are
  not restored into it (it starts at its defaults).

## 15. Values that survive a power cut: retain

*Needs TinyScan 1.1 firmware.*

Normally every variable starts again from its start value at power-up. Put
`retain` in front of a `var` to keep its value through a power cut or a
reset:

```tinyscan
program hourmeter
cycle 100ms

input  running : bool @ DI0
output service : bool @ DO0

retain var runMs  : int64        // kept in flash / EEPROM
retain var starts : int

loop
  if rise(running) then
    starts = starts + 1
  end
  if running then
    runMs = runMs + 100
  end
  service = runMs > 3600000000   // more than 1000 hours
end
```

- The start value (`= 0` if none) is used only the first time, when nothing
  is saved yet.
- The device saves the values once they have changed and then stayed the
  same for a few seconds (5 s on the ESP32, 10 s on the others), so a
  setpoint you are adjusting is saved once, at its final value. To spare
  the flash it saves at most once a minute on the ESP32, ESP8266 and
  Raspberry Pi Pico and Pico 2, and once every 5 minutes on the STM32/GD32 and Arduino Uno.
  Values that never stay the same (a run-time counter) are saved every 4
  of those intervals: every 4 minutes or every 20 minutes. It also saves
  when you stop the program, reset it or upload a new one. A power cut
  loses the changes since the last save.
- **⟲ Reset** keeps retained values; **⟲ Cold** sets them back to their
  start values too.
- When you upload a program with different retained variables (other names,
  types or sizes), they start from their start values. Adding or changing
  other code keeps them.
- Retained arrays work too. A device keeps up to 64 retained cells (16 on an
  Arduino Uno); `int64`, `uint64` and `double` take 2.
- The simulator keeps retained values in the browser, so you can try a
  power cut with **⟲ Reset**.

Every save wears the flash or EEPROM a little. The boards spread the saves
over several flash sectors (banks): each save adds a small record to the
current one, and a sector is erased only when the log moves on to it. With
the save intervals above, and when the values change all the time:

| Board | 4 retained cells | 16 cells | 64 cells |
|---|---|---|---|
| ESP32 (NVS) | decades | decades | about 40 years |
| ESP8266, Raspberry Pi Pico and Pico 2 (8 × 4 KB of flash) | centuries | centuries | about 90 years |
| GD32F303 (8 KB of flash) | about 95 years | about 38 years | about 10 years |
| STM32F103 (4 KB of flash) | about 48 years | about 18 years | about 4 years |
| Arduino Uno (EEPROM) | about 26 years | about 26 years | — |

(STM32 and GD32 figures count on 10 000 erases per flash page, the ESP8266
and Pico on 100 000 per sector, the EEPROM 100 000 writes per cell.) A board
that keeps its values unchanged most of the time saves less often and lasts
longer.

On the ESP8266, Pico and Pico 2 the 8 sectors are just below the flash area the
Arduino core keeps for a file system (or, with none, below its EEPROM
sector): flash an upload never writes as long as the sketch is smaller. If
you use over-the-air updates there, pick a flash layout (*Tools → Flash
Size*) with a file system, so the update area ends below them.

## 16. HVAC: air handlers and chiller plants

TinyScan has a library for building services: PID control, staging,
lead/lag, anti-short-cycle timers, reset schedules, trim & respond, an
economizer switch and psychrometrics. The whole list is in the
[language reference](LANGUAGE.md#hvac-library); the IDE's **Language** tab
has it too. Open the **ahu** and **chiller** examples to see them at work,
and the four optimised ones below for complete sequences.

Two kinds of function:

- **Blocks** (`pid`, `hyst`, `ramp`, `lag`, `minrun`, `stage`,
  `trim_respond`, `econ`) remember things between scans, like a timer. Each
  call is its own block: two `pid(…)` lines are two controllers. Call them on
  every scan, at the top level of `loop`, and switch them off with their
  enable or limits, not by putting them in an `if` (a block stands still in
  a scan that doesn't call it). A failed sensor (NaN) doesn't spoil them:
  they hold their output until it reads again.
- **Functions** (`reset_sched`, `dewpoint`, `enthalpy`, `seq_on`, `chw_kw`, …)
  only calculate, and can go anywhere.

Times are milliseconds, so `30s`, `5m` and `2h` work. Blocks work in any
units. Inputs arrive as `int` (0..1000, or tenths of a degree from a
transmitter scaled that way): turn them into `float` first.

### Metric or imperial

The psychrometric functions come in two sets: `dewpoint`, `wetbulb`,
`humratio`, `enthalpy`, … take °C and give SI units; `dewpoint_ip`,
`wetbulb_ip`, `humratio_ip`, `enthalpy_ip`, … take °F and give I-P units
(grains/lb, Btu/lb, ft³/lb). The load functions are `chw_kw`/`air_kw`
(L/s, °C) and `chw_tons`/`air_btuh` (gpm, cfm, °F). Conversion functions
named `a_to_b` change a value from one unit to another, in both directions:
`c_to_f`, `pa_to_inwc`, `lps_to_cfm`, `gpm_to_lps`, `kw_to_tons` and more.

```
input  oatRaw : int @ AI0          // outdoor air, tenths of a degree F
input  rhRaw  : int @ AI1          // outdoor humidity, 0..1000 = 0..100 %
input  dpRaw  : int @ AI2          // duct static, 0..1000 = 0..500 Pa
var    oat, rh, h, dp, ws : float
loop
  oat = float(oatRaw) / 10.0
  rh  = float(rhRaw) / 10.0
  h   = enthalpy_ip(oat, rh)                    // Btu/lb
  dp  = dewpoint_ip(oat, rh)                    // F
  ws  = pa_to_inwc(float(dpRaw) * 0.5)          // inches of water
end
```

The first call of a block brings its code (a `pid` 18 slots and about
300 bytes); each further call adds only its memory (a `pid` 3 slots). A
full air handler or chiller plant needs about 60 variables and 1.1 to 1.3 KB
of program: fine on the ESP32 and STM32/GD32 boards, too much for an
Arduino Uno.

### A supply air temperature loop

```
input  satRaw : int @ AI0      // supply air, tenths of a degree
input  oatRaw : int @ AI1      // outdoor air
input  fanOn  : bool @ DI0     // fan proven
output valve  : int @ AO0      // chilled water valve 0..1000
var    sat, oat, sp, y : float
loop
  sat = lag(float(satRaw) / 10.0, 5s)              // smooth the sensor
  oat = float(oatRaw) / 10.0
  sp  = reset_sched(oat, 10.0, 25.0, 18.0, 13.0)   // 18 C at 10 C outside, 13 C at 25 C
  y   = pid(fanOn, sp, sat, -8.0, 2m, 0, 0.0, 100.0)
  valve = int(y * 10.0)
end
```

`pid(en, sp, pv, kp, ti, td, lo, hi)`: the sign of `kp` says which way it
acts. A cooling valve opens when the air is too warm, so `kp` is negative; a
heating valve uses a positive `kp`. Start with a small `kp` and an integral
time `ti` of one to a few minutes. `td = 0` (no derivative) suits almost every
HVAC loop. While `fanOn` is false the output is `lo`, and the controller
starts afresh when the fan runs again.

One controller can drive heating, economizer and cooling in sequence: give it
the range −100..100 and split it, as the **ahu** example does.

### Staging chillers with lead/lag

```
var k : int
var lead = 0                    // keep this in a retain var to survive power cuts
loop
  k = 1 + stage(demand, 2, 90.0, 40.0, 10m)   // lead chiller always on, up to 2 more
  ch1 = minrun(seq_on(0, k, lead, 3), 10m, 5m)
  ch2 = minrun(seq_on(1, k, lead, 3), 10m, 5m)
  ch3 = minrun(seq_on(2, k, lead, 3), 10m, 5m)
end
```

`stage` adds a stage after the demand stays above 90 % for 10 minutes and
drops one after it stays below 40 % for 10 minutes. `seq_on` says which
chillers those are, counting from the lead: changing `lead` rotates the
duty. `minrun` keeps a chiller on for at least 10 minutes and off for at least
5 (also after power-up), so it never short-cycles. The **chiller** example
adds the load calculation, a weekly rotation, chilled water reset and a
low-flow cut-out.

### Optimised examples: AHU, rooftop unit, fan coil, two-chiller plant

Four examples show complete sequences with the usual energy-saving
measures. Each fits the standard slots of the **Generic** board (8 DI,
8 DO, 4 AI, 4 AO) and every board but the Arduino Uno; on a smaller board,
move or drop inputs to match. The test suite runs each one through
scenarios and checks safety rules on every scan: never heating and cooling
together, no stage without its fan, no chiller without its pumps.

| Example | What it controls | What makes it efficient |
|---|---|---|
| **ahu_opt** | VAV air handler: supply fan VFD, heating and cooling valves, outdoor air damper | Duct static pressure and supply air temperature both reset by trim & respond from the VAV boxes' requests (ASHRAE Guideline 36); the coldest supply air only in warm weather; demand-controlled ventilation from CO2; economizer before mechanical cooling; one loop for heating, economizer and cooling, so they never fight |
| **rtu** | Rooftop unit: two-speed fan, two DX compressors, two gas heat stages, economizer | Setback setpoints with a dead band and a slow morning ramp; compressors only after the economizer has been fully open for 5 min; compressor lockout below 10 °C and heat lockout above 18 °C outside; low fan speed except for stage 2; dehumidification at low speed; lead/lag by run hours |
| **fcu** | Four-pipe fan coil: three-speed fan, heating and cooling valves | Guideline 36 zone modes: occupied, occupied-standby (nobody seen for 15 min: wider dead band, fan off with no load), unoccupied and window open; fan speed follows the load and runs on 2 min; setpoint knob limited to ±2 °C; condensate and discharge-air protection |
| **chiller2** | Two chillers with their chilled water and condenser water pumps, cooling tower fan and bypass | Chilled water reset by trim & respond from air handler valve requests; staging on measured load (second chiller above 90 % of one, back to one below 40 % of two); lead by run hours, instant standby on a fault; condenser water at wet bulb + approach; pumps before and after each chiller |

The sensor scalings follow the comments at the top of each program (tenths
of a degree, outdoor air as −40…+60 °C over 0…1000, and so on): adjust them,
the setpoints and the constants (`CAP`, `FLOW`, `OA_MIN` …) to the real
plant before using one. They are starting points for your own sequence,
not tested on a real plant.

### Testing it in the simulator

Set the analog inputs in the **IO** panel and watch the outputs move. A PID
controller with a 2-minute integral time takes minutes to settle, so use the
speed selector (×20, ×100) to run faster than real time. The library's
internal variables don't appear in the watch list; watch your own variables
(`y`, `k`, `sp`).

## 17. Common patterns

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

input  raw  : int @ AI0        // 0..1000 from a 0..3.3 V sensor
output temp : int @ AO0        // here just shown on an output for the demo
const  RAW_LO = 100            // reading at 0.0 C
const  RAW_HI = 900            // reading at 100.0 C

loop
  // linear map to tenths of a degree: 0..1000
  temp = clamp(map(raw, RAW_LO, RAW_HI, 0, 1000), 0, 1000)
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

## 18. Using the IDE

Start the IDE as described in the [installation guide](INSTALL.md#2-start-the-ide).

The screen has five areas:

- **Toolbar** (top): examples and files, the **Board** list, the
  **Simulator / Device** switch, run controls, **Connect / Upload** in
  Device mode, and **Flash…** to install the firmware on a board.
- **Editor** (centre): your program. The line numbers on the left are also
  where you set breakpoints.
- **IO panel and Watch list** (right): the inputs and outputs, and every
  variable's current value.
- **Bottom tabs**: Problems, Trace, Bytecode, Device log, Language, ✦ AI.
  Drag the bar above the tabs to give the editor or the tabs more room
  (double-click it for the default size).
- **Status bar**: run state, cycle count, time, program size and RAM use.

### Writing code

- The program compiles as you type. Errors are underlined in red and listed
  under **Problems**. Click a problem to jump to it. Warnings, shown in
  yellow, don't stop the program from running.
- The status bar shows the compiled size and RAM use, which is useful on
  small boards.
- **Autocomplete**: while you type a name, a list shows the variables,
  functions and built-ins that match; after `@` it lists the board's IO
  slots, after `:` the types, and at the start of a line snippets such as
  `if`, `for` and `switch`. **↑/↓** choose, **Tab** or **Enter** accepts,
  **Esc** closes, **Ctrl+Space** opens it anywhere.
- **Tab** indents, **Shift+Tab** outdents. **Enter** keeps the indentation
  and indents after `then`, `loop`, `init` and `else`.
- **Undo** (Ctrl+Z or ↶) and **Redo** (Ctrl+Y, Ctrl+Shift+Z or ↷) step back
  and forward through your edits, a word at a time while typing. Opening a
  file, an example or **New** is one step too, so Undo brings back what you
  had before.
- Your work is saved in the browser automatically. **Save** (Ctrl+S)
  downloads a `.tsn` file; **Open** loads one.
- The **Language** tab has a quick reference.
- The **✦ AI** tab lets Claude, Gemini or ChatGPT write or fix the program,
  with your own API key: see [Writing TinyScan with AI](AI.md). ↑/↓ in its
  input box recall earlier prompts, **Recent** lists them, and each sent
  message has **Edit** and **Resend** to change or repeat it.

### Simulating

With **Simulator** selected:

1. Set inputs in the **IO** panel:
   - digital inputs have a switch (click to toggle) and a **push** button that
     is on only while you hold it;
   - analog inputs have a slider and a number box (0..1000).
2. Press **▶ Run** (F5). Outputs light up in the IO panel, and the
   **Watch** list shows every variable.
3. Change the speed with **×0.1 … ×100** to test long timers quickly.
4. **❚❚ Pause** (F6) stops. **⟲ Reset** (Ctrl+R) clears all variables and
   runs `init` again, like switching the board off and on: retained
   variables keep their values. **⟲ Cold** resets those too.

If you edit the program while it's running, the status shows *edited, reset
to reload*. Press Reset to load the new version.

### Debugging

| Tool | How |
|---|---|
| Breakpoint | Click a line number (a red dot appears). The simulator stops *before* that line runs, also inside functions. Click again to remove it. |
| Step line (F11) | Run to the next statement. The current line is highlighted. |
| Step cycle (F10) | Run exactly one scan cycle. |
| See a value | Hover over a variable name in the editor, or look at the Watch list. Values that changed in the last update are shown in yellow. |
| Change a value | Click a value in the Watch list and type a new one (for example a setpoint, or `21.5` for a float). It's written once; the program can change it again. |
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

## 19. Running on a board

A board needs the TinyScan firmware once. For an **ESP32**, **ESP32-S3** or
**ESP32-C6**, click **Flash…** in the toolbar, then **Flash**, and pick the
board's port: the IDE installs the firmware and connects. For an
**STM32F103** or **GD32F303**, pick the chip in the dialog, set BOOT0 to 1
and press RESET first (the dialog lists the steps). For a **Raspberry Pi
Pico** or **Pico 2**, pick it in the dialog and click **Save firmware**, then
drag the file onto the board's drive in BOOTSEL mode. For other boards,
see the [installation guide](INSTALL.md). Then:

1. Select **Device** and press **Connect**, then choose the board's serial
   port.
2. The **Board** list switches to the profile that matches the board's slot
   counts (keeping its named slots, such as `BOOT` or `LED`), or to
   *Connected device* if none does. The program is now checked against the
   board's real slots and memory.
3. Press **Upload**. The board checks the program, stores it permanently and
   starts it. The Device log says *upload OK*.
4. The Watch list and IO panel now show live values from the board, updated
   about 3 times a second, and the Trace tab plots them.
5. **▶ Run**, **❚❚ Pause**, **Step cycle**, **⟲ Reset** and **⟲ Cold**
   control the board.
   **Force** and value changes are sent to it.

The program keeps running after you disconnect, and starts automatically at
the next power-up.

**Safety:** if the program faults, or while a new program is being uploaded,
the board switches every output to off / 0. Forced values are cleared when
you upload. Still, be careful about uploading to a board connected to
machinery that is running.

## 20. Common mistakes and error messages

| Message | Cause and fix |
|---|---|
| `'=' is assignment; use '==' to compare` | You wrote `if x = 1 then`. Use `==`. |
| `'x' is not declared` | Add a `var`, `input`, `output` or `const` for it, or check the spelling. Names are case-sensitive. |
| `'button' is an input; inputs are read-only` | Inputs come from the pin. Copy the value into a `var` if you need to change it. |
| `the 'if' condition needs a bool, got int` | Write a comparison: `if count != 0 then`. |
| `assignment to bool 'x' needs a bool, got int` (or `got an integer constant`) | The types differ; see [section 4](#4-variables-constants-and-types). |
| `output 'led' is bool, so it must use a DO slot, not AO0` | `bool` goes with DI/DO, `int` with AI/AO. |
| `DI9 does not exist on board 'Arduino Uno'` | Pick the right **Board**, or use a lower slot number. |
| `DO0 is already used by 'pump'` | Each slot can be used by one variable only. |
| `chained comparison like a < b < c is not allowed` | Write `(a < b) and (b < c)`. |
| `statements must be inside the loop ... end` | A statement was written outside a block, often because an `end` closes the loop too early. |
| `missing 'end'` | Every `if`, `init` and `loop` needs its own `end`. |
| `argument 1 of ton must be a timer` | Declare it with `timer name` and pass that. |
| `index 8 is outside 't' (0..7)` | Array elements are numbered from 0, so an array of 8 ends at `t[7]`. |
| `'t' is an array: use one element, e.g. t[0]` | Arrays are used one element at a time. |
| `'i' is the variable of a for loop: it can't be changed inside the loop` | Use another variable if you need to count differently, or change the `step`. |
| `the end of a for loop must be a constant, so the number of passes is fixed` | Use a `const`, or loop to the largest value and skip the rest with `if`. |
| `the device's firmware is too old for this program` | Arrays with a computed index, `for` and `retain` need TinyScan 1.1 firmware: install it with **Flash…**. |
| `retained variables take 80 cells; the limit is 64` | Retain fewer or smaller variables (`int64`, `uint64`, `double` take 2 cells). |
| warning: `timer 't' is used by more than one ton/tof/blink call` | Give each call its own timer. |
| warning: `condition is always true` | The condition only uses constants; check for a typo. |
| warning: `rise() inside a for loop has one memory for all passes` | Move the `rise`/`fall` or timer call out of the loop. |

Problems that don't produce an error:

- **The output never changes.** Check that the code setting it actually runs.
  Put a breakpoint on the line, or force the inputs.
- **A timer never fires, or a `rise` fires late.** The call is probably
  inside an `if`/`elsif` that skips it, so it isn't evaluated every cycle.
  See [section 7](#7-buttons-and-edges-rise-and-fall).
- **A press counts many times.** Use `rise(button)` instead of `button`.
- **A value jumps to a huge negative number.** That's integer overflow:
  divide earlier, or use smaller units.

## 21. Limits and sizes

| Item | Limit |
|---|---|
| Cycle time | 1 ms – 65 535 ms |
| Integer range | `int` −2 147 483 648 … 2 147 483 647; `int64` ±9.2·10¹⁸ |
| Function calls | 8 deep; no recursion |
| Instructions per scan | 1 000 000 (the compiler checks the worst case) |
| IO variables | 255 per program; slot numbers depend on the board |
| Program size | set by the firmware: 384 bytes on an Arduino Uno, 4 KB on other Arduino boards and the STM32F103, 8 KB with the ESP32 IDF port and on the GD32F303 (all configurable) |
| Variable slots | 48 on Uno, 512 on other Arduino boards and the STM32F103, 1024 on ESP32 and GD32F303 (configurable). Each `var`/IO uses 1 slot (`int64`, `uint64`, `double` and `pwm` outputs 2), each `timer` 2, each `rise`/`fall` call 1. Function parameters and locals use slots too, shared by functions that never run at the same time. |
| Expression depth | set by the firmware's stack: 16 (Arduino), 32 (ESP32, STM32F103) or 64 (GD32F303) |
| Forced variables | 8 at a time |
| Arrays | 1 – 65 535 elements, each using variable slots like a `var` |
| Structs | up to 65 535 slots each: the sum of the fields, wide fields on an even slot |
| Retained variables | 64 cells (16 on an Arduino Uno); `int64`, `uint64` and `double` take 2 |

The smaller examples compile to 44–335 bytes, so even an Uno (384 bytes)
has room for real programs; `holiday` is about 490 bytes and the HVAC ones
1.1–2.2 KB (`rtu`, the largest, uses 120 variable slots).
