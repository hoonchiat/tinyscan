# TinyScan language reference

For TinyScan 1.1.0-dev. The [user guide](USER_GUIDE.md) teaches the same step by
step.

## Program layout

```
program <name>          // optional, used for file names
cycle <time>            // scan interval, 1ms … 65535ms (default 100ms)

<declarations>
<functions>             // optional: func … end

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
| `input name : int @ AI0` | Analog input, 0..1000 = 0 .. full scale on every board. |
| `output name : bool @ DO1` | Digital output, written to the pin at the end of every cycle. |
| `output name : int @ AO0 = 0` | Analog output, 0..1000 = 0..100 %. Optional initial value. |
| `output name : pwm @ PWM0` | PWM output: duty 0..1000, frequency set with `pwm_freq(name, hz)`. |
| `var name : int`, `var a, b : bool` | Variable, keeps its value from cycle to cycle. Starts at 0/false. |
| `var name = 10`, `var t = 21.5` | Type taken from the initial value (`int`, `float`). |
| `var big : int64 = 0` | Any type: `bool int uint int64 uint64 float double`. |
| `const NAME = 4 * 25` | Compile-time constant; uses no RAM. `const K : float = 0.5` gives a type. |
| `timer t1, t2` | Timer instances for `ton`, `tof`, `blink`, `elapsed`. |
| `var t : int[8]` | Array of 8 ints, `t[0]` … `t[7]`. Any type but timers and IO. The size is a constant (1 … 65535). |
| `var k : float[3] = [0.5, 1.0, 2.0]` | Array with initial values: a list of constants, one per element. |
| `retain var hours : int64` | Retained: keeps its value through a power cut and a reset (see below). Also for arrays and structs. |
| `struct Zone … end` | A record type with named fields (see below); then `var z : Zone`, `var zones : Zone[8]`. |

### Arrays

`t[i]` reads or writes one element. The index is an `int` or `uint`
expression. A constant index outside the array is a compile error; at run
time an index outside the array reads 0 and a write to it does nothing (no
fault, like `x / 0 = 0`). Arrays are declared at the top of the program, not
inside a `func`, and are used one element at a time: there is no whole-array
assignment and no array parameters (put an array in a struct to pass it).

### Structs

A `struct` groups values that belong together, like the setpoint,
temperature and output of one zone:

```
struct Damper
  pos : int
  cmd : int
end

struct Zone
  sp     : float = 21.0     // a default: every Zone starts with it
  temp   : float
  occ    : bool = true
  hist   : int[4]           // fields may be arrays …
  damper : Damper           // … or other structs, declared earlier
end

var zones : Zone[8]         // eight zones, each with its defaults
var spare : Zone
var raw : int[8]            // readings in tenths of a degree

loop
  for i = 0 to 7
    zones[i].temp = float(raw[i]) / 10.0
    zones[i].hist[0] = zones[i].hist[0] + 1
  end
  spare = zones[3]          // copies every field
end
```

- Structs are declared at the top of the program, before the variables that
  use them. A field may use only structs declared before it (so there is no
  recursion).
- Field types: any type, an array of one (`int[4]`), another struct or an
  array of structs. A field's default is a constant, or a list for an array
  field; fields without one start at 0/false.
- `z.f`, `zones[i].f`, `q[i].p[j].b[k]`: any mix of fields and indexes.
  Each index is checked as for arrays: a read outside any of them gives 0, a
  write does nothing.
- A whole struct can be assigned (`a = b`, both the same struct), passed to
  a function, returned from one, and declared as a local (`var r : Zone`
  starts at its defaults on every call).
- Not allowed: `==` on whole structs (compare fields), struct constants and
  initial values (`var z : Zone = …`: use the defaults), timer and IO
  fields, `input`/`output` of a struct type, and a field of a call's result
  (`f().x`: store it in a variable first).
- Memory: a struct takes the sum of its fields; an `int64`, `uint64` or
  `double` field sits on an even cell, so put wide fields together to save
  padding. Structs need no new firmware: TinyScan 1.1 for computed indexes,
  as for arrays.

### Retained variables

`retain var` declares a variable whose value survives a power cut, like a
PLC's retentive memory: hour meters, counters, setpoints. On start-up and on
**Reset**, a retained variable gets the value the device saved; its initial
value (`= …`) is used only when nothing was saved yet, after a **Cold**
reset, or when the program's retained variables changed (names, types or
sizes: saved values are only restored into the same layout, so you can edit
the rest of the program and upload it without losing them).

The device saves retained variables to flash or EEPROM when they have
changed: every minute on the ESP32, every ten minutes on the STM32/GD32 and
Arduino boards (a port can change this), and also when the program is stopped, reset or replaced. A power
cut loses the changes since the last save. Each save wears the flash or
EEPROM a little: how long it lasts depends on the board and on how many cells
are retained (the [user guide](USER_GUIDE.md#15-values-that-survive-a-power-cut-retain)
has a table). Values that change all the time are best kept small, or in a
normal `var` copied to a retained one now and then.

A program may retain at most 64 cells (`int64`, `uint64` and `double` take
two; 16 on an Arduino Uno). Retained variables need TinyScan 1.1 firmware.

## Standard IO slots

A program never names a pin: it names a standard slot, the same on every
board, and the board's firmware maps it to a pin. So a program runs on any
board that has the slots it uses.

| Slot | Type | Value |
|---|---|---|
| `DI0`, `DI1`, … | `bool` | `true` = active (input pulled to GND, e.g. a button pressed) |
| `DO0`, … | `bool` | `true` = on |
| `AI0`, … | `int` | 0..1000 = 0 .. the ADC's full scale, whatever its resolution |
| `AO0`, … | `int` | 0..1000 = 0..100 % (PWM at a fixed frequency) |
| `PWM0`, … | `pwm` | duty 0..1000; frequency in Hz with `pwm_freq` (0 = the board's default, 1 kHz) |

Each slot can be used once. The IDE checks slot numbers against the selected
board. Some boards also have **named slots** for their on-board parts, e.g.
`input b : bool @ BOOT` or `output r : int @ LED_R`. A named slot is another
name for a numbered one, so the program works on every board with that part.
A named slot and its number can't both be used in one program.

**[IO_MAP.md](IO_MAP.md)** lists every board's slots, named slots and the
pin behind each one.

A `pwm` output is used like an `int` (its duty); it takes two variable
slots, duty and frequency:

```
output fan : pwm @ PWM0
init
  pwm_freq(fan, 25000)    // 25 kHz
end
loop
  fan = 600               // 60 % duty
end
```

## Types and literals

| Type | Size | Range / behaviour |
|---|---|---|
| `bool` | 1 slot | `true` / `false` |
| `int` | 1 slot | 32-bit signed, −2147483648 … 2147483647 |
| `uint` | 1 slot | 32-bit unsigned, 0 … 4294967295 |
| `int64` | 2 slots | 64-bit signed |
| `uint64` | 2 slots | 64-bit unsigned |
| `float` | 1 slot | 32-bit IEEE 754 (about 7 digits) |
| `double` | 2 slots | 64-bit IEEE 754 (about 16 digits) |

- Integer arithmetic wraps around on overflow. `x / 0` and `x % 0` are 0.
  `>>` is arithmetic for signed types and logical for unsigned ones; the
  shift count is taken modulo 32 (64 for 64-bit types).
- Float arithmetic follows IEEE 754: `1.0 / 0.0` is infinity, `sqrt(-1.0)`
  is NaN. `%` on floats is the remainder with the sign of the left side.
- Numbers: `42`, `-7`, `0x2A`, `0b1010`, `1_000`, `1.5`, `2.5e-3`, `1e6`.
  `PI` and `E` are built-in constants.
- A number without a type takes the type its use needs: in `f * 2`, with
  `f` a float, `2` is a float. On its own, a whole number is an `int` (an
  `int64` if it doesn't fit) and a decimal one a `float`. A number that
  doesn't fit where it's used is an error; a constant expression that
  overflows (e.g. `100000 * 100000` assigned to an `int`) wraps, with a warning.
- Times are ints in milliseconds: `250ms`, `2s`, `1.5s`, `5m`, `1h`.

### Conversions

Values convert automatically only where nothing can be lost:
`int` → `int64` or `double`, `uint` → `int64`, `uint64` or `double`,
`float` → `double`. Everything else needs a conversion function, named
after the type:

```
int(x)  uint(x)  int64(x)  uint64(x)  float(x)  double(x)  bool(x)
```

- Between integer types the value wraps (keeps the low bits): `uint(-1)` is
  4294967295.
- Float to integer drops the fraction (rounds toward zero) and saturates at
  the type's limits: `int(-2.7)` is −2, `int(1e20)` is 2147483647, NaN
  gives 0. Use `round(x)` first to round to the nearest.
- `bool(x)` is `x != 0`; `int(b)` is 1 or 0.
- `int` and `uint` don't mix in one operation (`u > i` is an error): it is
  unclear which way to convert, so the program says so.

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

switch value              // an integer of any type
case 1:                   // the ':' is optional
  …
case 2, 3:                // several values
  …
case 10 .. 19:            // a range, both ends included
  …
else                      // none of the cases
  …
end

return                    // leaves init / loop (the cycle still ends normally)
f(a, b)                   // call a func for its effect; a result is dropped

for i = 0 to 9            // i = 0, 1 … 9
  …
end
for i = 10 to 0 step -2   // i = 10, 8 … 0
  …
end
```

`switch` runs the first matching case only (no fall-through). Case values
are constants and may not overlap.

`for` declares its own `int` variable, visible only inside the loop and
read-only there. The first value, the last value and the `step` (default 1,
may be negative, not 0) are constants, so the number of passes is fixed and
every scan still finishes: there is no `while`. A loop whose first value is
already past the last runs no pass (a warning). The compiler counts each
pass in its worst-case instruction count (limit 1,000,000 per scan). Inside a
loop, one `rise`/`fall` call or timer is one memory shared by all passes: the
compiler warns.

`to` and `step` are words only in a `for` line: they can still be names.

## Functions

```
func average(a: float, b: float): float
  var s = a + b            // a local variable
  return s / 2.0
end

func report(level: int)    // no result
  if level > 900 then
    alarm = true
  end
end
```

- Functions go after the declarations, before `init`/`loop`. Parameters and
  the result have a type; `func f(x: int)` without `: type` returns nothing.
- `var` inside a function makes a local variable. It starts afresh at every
  call (`var n : int` is 0 each time); keep a value from call to call in a
  global. A `timer` inside a function is local too, but keeps running
  between calls like any timer. Locals and parameters may reuse a global
  name; inside the function the local one is meant.
- Two functions that never run at the same time (neither calls the other,
  directly or through others) share the memory of their parameters and
  locals, so many small functions cost little RAM.
- Functions read and write global variables and IO.
- An `inout` parameter changes the caller's variable: `func warm(inout z:
  Zone, d: float)` gets a copy of the argument and, when it returns, copies
  its final value back. The argument must be a variable, an element or a
  field (`warm(zones[i], 0.5)`) of exactly the parameter's type, and not an
  input or constant. Indexes in it are worked out once, before the call.
- A function may call any other function, but not itself, directly or
  through others: recursion is an error, so every scan is sure to finish.
  Calls may nest 8 deep.
- A function with a result that can reach its `end` without `return` gets
  a warning, and then returns 0.
- Functions the program doesn't call are checked but not put on the device.

## Operators, lowest to highest precedence

| Operators | Types |
|---|---|
| `or` | bool |
| `and` | bool |
| `not` | bool |
| `==  !=  <  <=  >  >=` | numbers (`==`/`!=` also bool); no chaining |
| `\|  ^` | integers, bitwise |
| `&` | integers, bitwise |
| `<<  >>` | integers |
| `+  -` | numbers |
| `*  /  %` | numbers (integer division truncates toward zero) |
| unary `-  ~` | numbers / integers |

Both sides of a binary operator have the same type, after the automatic
conversions above. `and`/`or` always evaluate both sides. Stateful
functions like `rise()` therefore update their state every cycle, whatever
the other side is.

## Built-in functions

| Function | Result |
|---|---|
| `rise(x)` | `true` for one cycle when bool `x` goes false → true |
| `fall(x)` | `true` for one cycle when `x` goes true → false |
| `ton(t, in, time)` | On-delay: true once `in` has been true for `time` ms |
| `tof(t, in, time)` | Off-delay: true while `in` is true and for `time` ms after it goes false |
| `blink(t, time)` | Square wave: true for `time`, false for `time`, … (starts true) |
| `elapsed(t)` | Elapsed ms of timer `t` |
| `min(a, b)`, `max(a, b)`, `abs(x)`, `clamp(x, lo, hi)` | any number type |
| `map(x, in_lo, in_hi, out_lo, out_hi)` | rescale an `int` linearly, e.g. `map(pot, 0, 1000, 0, 255)` |
| `mapf(x, in_lo, in_hi, out_lo, out_hi)` | the same for `float` |
| `pwm_freq(out, hz)` | set the frequency of a `pwm` output (0 = the board's default) |

Math library, for `float` and `double` (the result has the argument's type):

| Function | Result |
|---|---|
| `sqrt(x)`, `pow(x, y)`, `exp(x)`, `ln(x)`, `log10(x)` | roots, powers, logarithms |
| `sin(x)`, `cos(x)`, `tan(x)` | trigonometry, `x` in radians |
| `asin(x)`, `acos(x)`, `atan(x)`, `atan2(y, x)` | inverse trigonometry, in radians |
| `floor(x)`, `ceil(x)`, `trunc(x)` | round down, up, toward zero |
| `round(x)` | round to nearest, halves away from zero (`round(-2.5)` is −3.0) |

`sqrt`, `floor`, `ceil`, `trunc` and `round` give exactly the same result on
every device and in the simulator. The others come from the device's C
library and may differ from the simulator in the last digit.

Each `rise`/`fall` call keeps its own hidden state, which it updates only
when the call is evaluated. Calls inside an `if` body or an `elsif`
condition are skipped on some cycles, and can then fire late. Evaluate them
(and timers) at the top of `loop` and store the result in a variable. A timer should be used by
only one call: the compiler warns if two calls share one. Timers advance by
the real time measured between cycles, so they stay accurate if a cycle runs
late. A timer's elapsed time stops at its preset, so any preset up to
2147483647 ms works without overflowing; a preset of 0 or less is reached at
once.

## HVAC library

Functions for air handlers, chiller and boiler plants and other building
services. They are written in TinyScan and compiled into a program only when
it uses them, so they run on any 1.1 firmware with `float` and the math
library. Times are `int` milliseconds, like timers (`30s`, `5m`); temperatures
are in °C unless the function says otherwise.

**Control blocks** remember things between scans. Like `rise`/`fall`, each
call in the program has its own memory, so two `pid(…)` calls are two
controllers. Call a block on every scan (at the top level of `loop`, not
inside an `if`, and not in a `for` loop or a `func` called from several
places: the compiler warns), and use its enable or limits to turn it off.
Their timing uses the real time between scans; a block stands still in a
scan that doesn't call it. A block's input that is NaN (a failed sensor)
doesn't spoil its memory: it holds its output (`pid` gives its integral
part) until the input is a number again.

| Block | Result |
|---|---|
| `pid(en, sp, pv, kp, ti, td, lo, hi)` | PID controller, a `float` from `lo` to `hi`. `kp > 0` raises the output while `pv` is below `sp` (heating), `kp < 0` while it is above (cooling). `ti` integral time, `td` derivative time, in ms (0 = none). It starts from 0, or the nearer of `lo`/`hi`; integral anti-windup. `en = false` gives `lo` and starts it afresh. |
| `hyst(x, on, off)` | Switch with a dead band. `on > off` (cooling): true from `x >= on` until `x <= off`. `on < off` (heating): true from `x <= on` until `x >= off`. |
| `ramp(x, step, time)` | Follows `x`, changing by at most `step` per `time` ms: `ramp(sp, 1.0, 1m)` moves a setpoint 1 °C a minute. |
| `lag(x, tau)` | First-order filter with time constant `tau` ms, for a noisy sensor. |
| `minrun(req, min_on, min_off)` | Follows `req`, but stays on at least `min_on` and off at least `min_off` ms: anti-short-cycle for compressors and chillers. The off time also counts from the first scan, so after power-up a start waits `min_off`. |
| `stage(demand, n, up, down, delay)` | Sequencer: how many of `n` stages run (`int`, 0 … n). One more after `demand > up` for `delay` ms, one fewer after `demand < down` for `delay`. `n = 0` stops all at once. For chillers, boilers, compressors, cooling tower fans. |
| `trim_respond(en, requests, sp0, spmin, spmax, trim, respond, maxresp, ignore, period)` | ASHRAE Guideline 36 trim & respond setpoint reset. Every `period` ms: with `requests <= ignore` it adds `trim`, otherwise `(requests - ignore) * respond`, at most `maxresp`; kept within `spmin` … `spmax`. `sp0` while `en` is false. For duct static pressure, supply air or chilled water temperature. |
| `econ(toa, tra, limit, band)` | Economizer enable: true while outdoor air is below both the return air and the high limit; on again `band` below the lower of them. Takes temperatures (differential dry bulb with a high limit) or enthalpies. |

**Signal generators and random numbers** are blocks too: each call has its
own memory and its own timing, so call them every scan like the others.
They need no `timer`.

| Block | Result |
|---|---|
| `pulse(en, on, off)` | Multivibrator: `true` for `on` ms, `false` for `off` ms, and so on, starting `true` in the scan `en` goes true; `false` while `en` is false. Unlike `blink`, on and off times may differ, and there is no extra scan of delay at each edge. |
| `saw(period, lo, hi)` | Sawtooth, a `float`: rises from `lo` to `hi` over `period` ms, then drops back to `lo`. |
| `triangle(period, lo, hi)` | Triangle: from `lo` to `hi` in half the period, and back. |
| `sinewave(period, lo, hi)` | Sine wave between `lo` and `hi`, starting at `lo`. |
| `random(lo, hi)` | A pseudo-random `int` from `lo` to `hi`, both included; a new one at every call. |
| `randomf(lo, hi)` | A pseudo-random `float` from `lo` up to, but not including, `hi`. |

The waves start at `lo` on the first scan and use the real time between
scans, so `saw(1m, 0.0, 100.0)` gives a 0–100 % test signal once a minute
whatever the cycle time. A `period` of 0 or less gives `lo`. Each `random`
or `randomf` call has its own sequence (two dice really are two dice); the
sequences are the same after every reset, which makes simulations repeatable.
They are for test signals, jitter and games, not for security.

**Functions** keep no memory and may be called anywhere. They all take and
give `float`s unless shown.

*Psychrometrics*, from ASHRAE Handbook Fundamentals (2017, chapter 1):
Hyland-Wexler saturation pressure, over ice below 0.01 °C, at standard
sea-level pressure. They agree with PsychroLib, the reference implementation
of those formulas, within 0.002 °C and 0.002 g/kg. Each has an I-P twin ending in `_ip`:

| SI: °C, Pa, g/kg, kJ/kg, m³/kg | I-P: °F, psi, grains/lb, Btu/lb, ft³/lb | Result |
|---|---|---|
| `psat(t)` | `psat_ip(t)` | Saturation vapour pressure at `t` |
| `dewpoint(t, rh)` | `dewpoint_ip(t, rh)` | Dew point from dry bulb `t` and relative humidity `rh` (%); frost point below freezing |
| `wetbulb(t, rh)` | `wetbulb_ip(t, rh)` | Wet-bulb temperature |
| `humratio(t, rh)` | `humratio_ip(t, rh)` | Humidity ratio (moisture content) |
| `enthalpy(t, rh)` | `enthalpy_ip(t, rh)` | Enthalpy per mass of dry air (0 °C, or 0 °F, dry air = 0) |
| `specvol(t, rh)` | `specvol_ip(t, rh)` | Specific volume per mass of dry air |
| `rh_dp(t, dp)` | `rh_dp_ip(t, dp)` | Relative humidity (%) from dry bulb and dew point |
| `rh_wb(t, wb)` | `rh_wb_ip(t, wb)` | Relative humidity (%) from dry bulb and wet bulb |
| `rh_w(t, w)` | `rh_w_ip(t, w)` | Relative humidity (%) from dry bulb and humidity ratio |

`rh` is limited to 0 … 100 %. For a humidity ratio or enthalpy from a dew
point, give the dew point as `t` with `rh = 100`. `dewpoint` and `wetbulb`
search for their answer (24 halvings) and take up to about 5,000 and 8,000
instructions: a millisecond or two on most boards. Call them once a scan and
keep the result.

*Air side and plant:*

| Function | Result |
|---|---|
| `reset_sched(x, x1, x2, y1, y2)` | Reset schedule: `y1` when `x <= x1`, `y2` when `x >= x2`, a straight line between. Supply air, chilled water or hot water reset from outdoor air; any units. |
| `oa_fraction(tma, tra, toa)` | Outdoor air fraction 0 … 1 from mixed, return and outdoor air temperatures (°C or °F); −1 when outdoor and return air differ by less than 0.5 degree (it can't be measured then). |
| `seq_on(unit, count, lead, n)` | `bool`, lead/lag: is `unit` (0 … n−1) one of the `count` units that run, counting from unit `lead`? Change `lead` to rotate duty. |
| `chw_kw(flow, t_ret, t_sup)` | Water-side load in kW from flow (L/s) and return and supply temperatures (°C). |
| `chw_tons(flow, t_ret, t_sup)` | The same in tons of refrigeration, from gpm and °F (gpm × ΔT / 24). |
| `air_kw(flow, t_in, t_out)` | Sensible air-side load in kW from air flow (L/s) and entering and leaving temperatures (°C). |
| `air_btuh(flow, t_in, t_out)` | The same in Btu/h, from cfm and °F (1.08 × cfm × ΔT). |

*Unit conversion*, each in both directions (`a_to_b` and `b_to_a`):

| Quantity | Functions |
|---|---|
| Temperature | `c_to_f`, `f_to_c`, `c_to_k`, `k_to_c` |
| Temperature difference | `dc_to_df`, `df_to_dc` (× 1.8, no offset) |
| Pressure | `pa_to_inwc`, `inwc_to_pa` (duct static, inches of water); `kpa_to_psi`, `psi_to_kpa`; `bar_to_psi`, `psi_to_bar`; `kpa_to_ftwc`, `ftwc_to_kpa` (pump head, feet of water); `kpa_to_inhg`, `inhg_to_kpa` (barometric) |
| Air flow | `lps_to_cfm`, `cfm_to_lps`, `m3h_to_cfm`, `cfm_to_m3h` |
| Water flow | `lps_to_gpm`, `gpm_to_lps`, `m3h_to_gpm`, `gpm_to_m3h` (US gallons) |
| Air velocity | `ms_to_fpm`, `fpm_to_ms` |
| Power | `kw_to_tons`, `tons_to_kw` (refrigeration); `kw_to_btuh`, `btuh_to_kw`; `kw_to_hp`, `hp_to_kw` |
| Energy | `kwh_to_kbtu`, `kbtu_to_kwh` |
| Psychrometric | `gkg_to_grlb`, `grlb_to_gkg` (humidity ratio); `kjkg_to_btulb`, `btulb_to_kjkg` (enthalpy, with the 0 °C / 0 °F bases); `m3kg_to_ft3lb`, `ft3lb_to_m3kg` |

```
input  satRaw : int @ AI0                 // supply air, tenths of a degree
input  oatRaw : int @ AI1                 // outdoor air
output valve  : int @ AO0                 // cooling valve 0..1000
var    sat, sp : float
loop
  sat = lag(float(satRaw) / 10.0, 5s)
  sp = reset_sched(float(oatRaw) / 10.0, 10.0, 25.0, 18.0, 13.0)
  valve = int(pid(true, sp, sat, -8.0, 2m, 0, 0.0, 100.0) * 10.0)
end
```

The examples `ahu` (an air handler: fan with static pressure reset,
heating, economizer and cooling in sequence, freeze protection) and `chiller`
(three chillers staged on load, weekly lead/lag rotation, anti-short-cycle,
chilled water reset, low-flow cut-out) use most of them.

A program's own `func` with one of these names replaces the library's, and a
variable may have such a name, so programs written before the library still
compile. All calls of a block share its code, and all blocks one clock, so
the first call of a block costs 5 to 20 variable slots and 120 to 320
bytes, and each further call only its memory: 1 to 3 slots (4 to 12 bytes
of RAM; `pid` 3) and a few bytes of code. The `ahu` and `chiller` examples
need about 60 slots and 1.1 to 1.3 KB: fine on the ESP32 and STM32/GD32
boards, still too much for an Arduino Uno.

## What the device must support

Arrays (with an index that isn't a constant), `for` loops and retained
variables need TinyScan 1.1 firmware; programs without them also run on 1.0
firmware. 64-bit integers, `float`, `double` and the math library can each be left
out of a firmware build to save flash (see [PORTING.md](PORTING.md)). The
compiler records what a program uses; a device without it refuses the
program ("the program needs a feature this firmware was built without"), and the
IDE says so before uploading. The firmware in this repository supports
everything, except `double` on AVR boards (Arduino Uno).

## Errors and warnings

The compiler stops at the first error and points at its line and column.
Warnings cover variables that are never read, outputs that are never
assigned, unused or shared timers, constant expressions that overflow,
conditions that are always true or always false, `for` loops that never run,
and edge detectors or timers inside a `for` loop.

To keep the compiler (and the IDE, which compiles as you type) safe from
pathological sources, brackets, unary operators and `if` blocks may nest at
most 100 deep, and one expression may chain at most 1000 binary operators.
Split longer expressions with a variable. The compiler also refuses a
program whose worst-case scan would run more than 1,000,000 instructions.
