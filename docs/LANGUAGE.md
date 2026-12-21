# TinyScan language reference

## Program layout

```
program <name>          // optional, used for file names
cycle <time>            // scan interval, 1ms … 65535ms (default 100ms)

<declarations>

init                    // optional, runs once at start and on Reset
  <statements>
end

loop                    // runs once per cycle
  <statements>
end
```

Comments: `// to end of line` and `/* block */`. Line breaks and indentation
carry no meaning.

## Declarations

| Form | Meaning |
|---|---|
| `input name : bool @ DI3` | Digital input, read from the pin at the start of every cycle. Read-only. |
| `input name : int @ AI0` | Analog input (raw ADC value). |
| `output name : bool @ DO1` | Digital output, written to the pin at the end of every cycle. |
| `output name : int @ AO0 = 0` | Analog/PWM output. Optional initial value. |
| `var name : int`, `var a, b : bool` | Variable, keeps its value from cycle to cycle. Starts at 0/false. |
| `var name = 10` | Type taken from the initial value. |
| `const NAME = 4 * 25` | Compile-time constant; uses no RAM. |
| `timer t1, t2` | Timer instances for `ton`, `tof`, `blink`, `elapsed`. |

Each IO slot (`DI0`, `DO2`, …) can be used once. The IDE checks slot numbers
against the selected board.

Some boards also have **named slots** for their on-board parts, e.g.
`input b : bool @ BOOT`. A named slot is another name for a numbered one,
given by the board profile, so the same program runs on every board that has
that part:

| Name | Kind | What | ESP32 | ESP32-S3 | ESP32-C3 | ESP32-C6 | Arduino Uno |
|---|---|---|---|---|---|---|---|
| `BOOT` | DI | BOOT button, `true` while pressed | DI4 | DI4 | DI2 | DI4 | |
| `LED_R`, `LED_G`, `LED_B` | AO | on-board RGB LED, 0..1000 each | | AO2..AO4 | AO1..AO3 | AO2..AO4 | |
| `LED` | DO | on-board LED (pin 13) | | | | | DO0 |

The IDE lists these in the board profiles (`ide/js/boards.js`). A named slot
and its number can't both be used in one program.

## Types and literals

- `int`: 32-bit signed. Arithmetic wraps around on overflow. `x / 0` and
  `x % 0` are 0.
- `bool`: `true` / `false`.
- Numbers: `42`, `-7`, `0x2A`, `0b1010`, `1_000`.
- Times are ints in milliseconds: `250ms`, `2s`, `5m`, `1h`.

`int` and `bool` don't convert automatically. Write `x != 0` to make a bool,
and `if b then x = 1 else x = 0 end` to go the other way.

## Statements

```
name = expression

if condition then
  …
elsif condition then
  …
else
  …
end
```

There are no loops. Each `loop` block runs once per cycle, so to repeat
something, count across cycles in a variable.

## Operators, lowest to highest precedence

| Operators | Types |
|---|---|
| `or` | bool |
| `and` | bool |
| `not` | bool |
| `==  !=  <  <=  >  >=` | int (`==`/`!=` also bool); no chaining |
| `\|  ^` | int, bitwise |
| `&` | int, bitwise |
| `<<  >>` | int (`>>` is arithmetic) |
| `+  -` | int |
| `*  /  %` | int (division truncates toward zero) |
| unary `-  ~` | int |

`and`/`or` always evaluate both sides. Stateful functions like `rise()`
therefore update their state every cycle, whatever the other side is.

## Built-in functions

| Function | Result |
|---|---|
| `rise(x)` | `true` for one cycle when bool `x` goes false → true |
| `fall(x)` | `true` for one cycle when `x` goes true → false |
| `ton(t, in, time)` | On-delay: true once `in` has been true for `time` ms |
| `tof(t, in, time)` | Off-delay: true while `in` is true and for `time` ms after it goes false |
| `blink(t, time)` | Square wave: true for `time`, false for `time`, … (starts true) |
| `elapsed(t)` | Elapsed ms of timer `t` |
| `min(a, b)`, `max(a, b)`, `abs(x)`, `clamp(x, lo, hi)` | int helpers |

Each `rise`/`fall` call keeps its own hidden state, which it updates only
when the call is evaluated. Calls inside an `if` body or an `elsif`
condition are skipped on some cycles, and can then fire late. Evaluate them
(and timers) at the top of `loop` and store the result in a variable. A timer should be used by
only one call: the compiler warns if two calls share one. Timers advance by
the real time measured between cycles, so they stay accurate if a cycle runs
late. A timer's elapsed time stops at its preset, so any preset up to
2147483647 ms works without overflowing; a preset of 0 or less is reached at
once.

## Errors and warnings

The compiler stops at the first error and points at its line and column.
Warnings cover variables that are never read, outputs that are never
assigned, unused or shared timers, and conditions that are always true or
always false.

To keep the compiler (and the IDE, which compiles as you type) safe from
pathological sources, brackets, unary operators and `if` blocks may nest at
most 100 deep, and one expression may chain at most 1000 binary operators.
Split longer expressions with a variable.
