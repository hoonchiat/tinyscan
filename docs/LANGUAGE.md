# TinyScan language reference

For TinyScan 1.3.0-dev. The [user guide](USER_GUIDE.md) teaches the same step by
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
changed and then stayed the same for a few seconds, at most once a minute
on the ESP32, ESP8266 and Pico and once every 5 minutes on the STM32/GD32 and
Uno (values that never settle: every 4 of those; a port can change this),
and also when the program is stopped, reset or replaced. A power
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

Each function, the math library and every library block below is described
in detail, with an example program, in the [Function reference](#function-reference).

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
chilled water reset, low-flow cut-out) use most of them. Four more show
optimised sequences: `ahu_opt`, `rtu`, `fcu` and `chiller2` (see the
[user guide](USER_GUIDE.md#optimised-examples-ahu-rooftop-unit-fan-coil-two-chiller-plant)).

A program's own `func` with one of these names replaces the library's, and a
variable may have such a name, so programs written before the library still
compile. All calls of a block share its code, and all blocks one clock, so
the first call of a block costs 5 to 20 variable slots and 120 to 320
bytes, and each further call only its memory: 1 to 3 slots (4 to 12 bytes
of RAM; `pid` 3) and a few bytes of code. The `ahu` and `chiller` examples
need about 60 slots and 1.1 to 1.3 KB: fine on the ESP32 and STM32/GD32
boards, still too much for an Arduino Uno.

## Function reference

Every function and block, with what it does in detail and a short program
that uses it. Each program is complete: paste it into the IDE and run it in
the simulator. The tables above are the quick overview.

Results quoted as "scan by scan" come from the simulator with the program's
`cycle` time; on a device they are the same within the timing of its scans.

### Edges: `rise`, `fall`

`rise(x)` is `true` in the one scan where the `bool` `x` is true and was
false in the scan before; `fall(x)` in the scan where it is false and was
true. Each call remembers the `x` it saw last time. At start-up that is
`false`, so `rise(x)` fires in the first scan if `x` is already true, and
`fall(x)` never fires in the first scan.

With `x` false, false, true, true, false, false on six scans, `rise(x)`
gives false, false, **true**, false, false, false and `fall(x)` false,
false, false, false, **true**, false.

The argument may be any `bool` expression: `rise(level > 80)` fires once
when the level climbs past 80. The result has to be used (`if rise(b)` or
`x = rise(b)`); a call on its own line is an error.

```tinyscan
program edges
cycle 20ms
input  btn   : bool @ DI0
output lamp  : bool @ DO0
var    count = 0
loop
  if rise(btn) then           // one press, one toggle, however long it is held
    lamp = not lamp
    count = count + 1
  end
end
```

### Timers: `ton`, `tof`, `blink`, `elapsed`

A timer is declared with `timer name` and holds the milliseconds since it
was last restarted. The functions that use it restart it themselves.
`elapsed` stops at the preset (it never wraps), and timers count the real
time between scans, not the number of scans.

**`ton(t, in, time)`** is the on-delay: `false` while `in` is false (the
timer is held at 0), and `true` once `in` has stayed true for `time` ms.
With a 100 ms cycle, `ton(t, x, 300ms)` and `x` true from the second scan
on: false, false, false, false, **true**, true, … and false again in the
first scan `x` is false. A `time` of 0 or less is true as soon as `in` is.

**`tof(t, in, time)`** is the off-delay: `true` while `in` is true and for
`time` ms after it goes false. With a 100 ms cycle and `x` true for scans 2
and 3 only: false, **true, true, true, true, true**, false.

**`blink(t, time)`** is a square wave: `true` for `time`, `false` for
`time`, and so on, starting `true`. With `blink(t, 300ms)` at 100 ms per
scan: T T T F F F T T T F. It changes state only at a scan, so its period is
a whole number of scans; for a short, uneven or exact wave use `pulse`.
`blink(t, 0)` stays false.

**`elapsed(t)`** is the timer's current value in ms, an `int`. For a `ton`
it counts from 0 when `in` goes true and stops at `time`; for a `tof` it
counts after `in` goes false. Use it to show progress or for several
thresholds from one timer.

One timer belongs to one call: two calls on the same timer restart each
other (the compiler warns). Call timers on every scan, at the top level of
`loop` (see the note at the end of this section).

```tinyscan
program timers
cycle 50ms
input  start  : bool @ DI0
input  run_fb : bool @ DI1            // motor running feedback
output motor  : bool @ DO0
output fault  : bool @ DO1
output led    : bool @ DO2
timer  tStart, tStop, tFail, tLed
var    starting : bool
var    pct = 0
loop
  starting = ton(tStart, start, 2s)    // start must be held for 2 s
  motor = tof(tStop, starting, 10s)    // runs on 10 s after it is let go
  fault = ton(tFail, motor and not run_fb, 5s)   // no feedback in 5 s
  pct = elapsed(tStart) * 100 / 2000   // 0..100 % while the button is held
  led = fault and blink(tLed, 250ms)
end
```

### Numbers: `min`, `max`, `abs`, `clamp`

They work on every number type. When the arguments' types differ, the
result has the wider type, as with `+`: `min(2, 2.5)` is the `float` 2.0.
With only constants they are worked out by the compiler.

- **`min(a, b)`** and **`max(a, b)`**: the smaller and the larger.
  `min(3, -7)` is −7.
- **`abs(x)`**: the absolute value. For `int`, `abs(-2147483648)` stays
  −2147483648: it has no positive `int`.
- **`clamp(x, lo, hi)`**: `x` limited to `lo` … `hi`, the same as
  `min(max(x, lo), hi)`. `clamp(25.0, 0.0, 20.0)` is 20.0. If `lo > hi` the
  result is `hi`.

```tinyscan
program numbers
cycle 100ms
input  a : int @ AI0
input  b : int @ AI1
output o : int @ AO0
var    diff, peak = 0
loop
  diff = abs(a - b)
  peak = max(peak, a)
  o = clamp(2 * a - 500, 0, 1000)
end
```

### Scaling: `map`, `mapf`

**`map(x, in_lo, in_hi, out_lo, out_hi)`** rescales an `int` along the
straight line through (`in_lo`, `out_lo`) and (`in_hi`, `out_hi`). It
works it out as `out_lo + (x - in_lo) * (out_hi - out_lo) / (in_hi - in_lo)`
in `int`, so:

- the result is rounded toward zero: `map(500, 0, 1000, 0, 255)` is 127;
- it is not limited: `map(1500, 0, 1000, 0, 255)` is 382, so wrap it in
  `clamp` when `x` may leave its range;
- the ranges may run backwards: `map(250, 0, 1000, 255, 0)` is 192;
- `in_lo == in_hi` gives `out_lo`;
- `(x - in_lo) * (out_hi - out_lo)` must fit in an `int` (about ±2.1
  billion). For larger values use `mapf`, or `int64`.

**`mapf(x, in_lo, in_hi, out_lo, out_hi)`** is the same for `float`s, with
no rounding: a 4–20 mA sensor read as 0–10 V gives
`mapf(2.5, 0.0, 10.0, 4.0, 20.0)` = 8.0 mA.

```tinyscan
program scaling
cycle 100ms
input  raw  : int @ AI0              // 0..1000 from a 0..10 V sensor
output fan  : int @ AO0
var    temp : float
var    pct = 0
loop
  temp = mapf(float(raw), 0.0, 1000.0, -20.0, 80.0)   // -20..80 °C
  pct  = map(raw, 200, 800, 0, 100)                   // 0 % at 2 V, 100 % at 8 V
  fan  = clamp(map(raw, 200, 800, 300, 1000), 300, 1000)
end
```

### PWM frequency: `pwm_freq`

**`pwm_freq(out, hz)`** sets the frequency of a `pwm` output in Hz; the
duty is the output's value, 0 … 1000. It is a statement, with no result,
and works only on an output declared `: pwm @ PWMn`. `hz = 0` gives the
board's default (1 kHz). The device changes its timer only when the
frequency changes, so calling it on every scan is fine. The frequencies a
board can reach, and how finely, depend on its timers: see
[IO_MAP.md](IO_MAP.md).

A hobby servo wants 50 Hz and a pulse of 1 to 2 ms, which is a duty of 50
to 100 (5 to 10 % of the 20 ms period):

```tinyscan
program servo
cycle 20ms
input  knob  : int @ AI0
output servo : pwm @ PWM0
init
  pwm_freq(servo, 50)
end
loop
  servo = map(knob, 0, 1000, 50, 100)   // 1 ms .. 2 ms: 0 .. 180 degrees
end
```

### Math library

For `float` and `double`; the result has the argument's type (an `int`
argument is an error: write `sqrt(float(n))`). Angles are in radians
(degrees × 0.0174533).

| Call | Result | Edge cases |
|---|---|---|
| `sqrt(2.0)` | 1.4142135 | `sqrt` of a negative number is NaN |
| `pow(2.0, 10.0)` | 1024.0 | |
| `exp(1.0)` | 2.7182817 | |
| `ln(10.0)` | 2.3025851 | `ln(0.0)` is −inf; of a negative number, NaN |
| `log10(1000.0)` | 3.0 | as `ln` |
| `sin(x)`, `cos(x)`, `tan(x)` | | `x` in radians |
| `asin(1.0)`, `acos(0.0)` | 1.5707964 (π/2) | outside −1 … 1, NaN |
| `atan(1.0)` | 0.7853982 (π/4) | |
| `atan2(1.0, -1.0)` | 2.3561945 (3π/4) | angle of the point (x, y): note `y` comes first; −π … π |
| `floor(-2.2)`, `ceil(-2.2)` | −3.0, −2.0 | |
| `trunc(-2.7)` | −2.0 | toward zero, like `int(x)` but stays a float |
| `round(2.5)`, `round(-2.5)` | 3.0, −3.0 | halves away from zero |

A NaN (not a number) result spreads through every calculation that uses
it, and every comparison with it is false; test for it with `x != x`.
`int(x)` of a NaN is 0. The rounding functions give a whole-number
`float`; `int(round(x))` gives the nearest `int`.

```tinyscan
program trig
cycle 100ms
input  xr : int @ AI0
input  yr : int @ AI1
output o  : int @ AO0
var    x, y, angle, dist : float
loop
  x = float(xr - 500)
  y = float(yr - 500)
  dist  = sqrt(x * x + y * y)
  angle = atan2(y, x) * 57.29578          // degrees, -180 .. 180
  o = int(round(clamp(dist, 0.0, 1000.0)))
end
```

### Note on calling edges, timers and blocks

`rise`, `fall`, the timers and the library's control blocks and generators
keep memory between scans, and update it only when the call runs. A call
inside an `if` that is skipped in some scans misses the changes made in
those scans and can fire late; a call in a `for` loop or in a `func` called
from several places shares one memory between them. So call them once per
scan, at the top level of `loop`, store the result, and use the variable
where you need it. The compiler warns about calls it can see are in the
wrong place.

### Control blocks

#### `pid(en, sp, pv, kp, ti, td, lo, hi)`

A PID controller giving a `float` from `lo` to `hi`. `sp` is the setpoint,
`pv` the measured value, `kp` the gain (output units per unit of error),
`ti` the integral time and `td` the derivative time, both in ms; 0 turns
that part off. The sign of `kp` sets the direction: `kp > 0` raises the
output while `pv` is below `sp` (heating), `kp < 0` while it is above
(cooling).

- With `kp = 10`, `ti = 0` and the error `sp - pv` = 2, the output is 20.
- With `ti = 10s` and a 1 s cycle it then rises by `kp × error × 1 s / ti`
  = 2 per second: 20, 22, 24, 26 … until the error goes or the output
  reaches `hi`. The integral stops at the limits (anti-windup), so the
  output leaves a limit as soon as the error changes sign.
- The derivative acts on `pv`, not on the error, so a setpoint change gives
  no kick.
- `en = false` gives `lo` and clears the integral; enabled again, it starts
  afresh. A NaN `pv` or `sp` (a failed sensor) holds the integral part.

```tinyscan
program pidloop
cycle 500ms
input  tRaw  : int @ AI0          // 0..1000 = 0..50 °C
input  on    : bool @ DI0
output valve : int @ AO0          // chilled water valve 0..1000
var    temp, cmd : float
loop
  temp = lag(float(tRaw) / 20.0, 5s)
  cmd = pid(on, 24.0, temp, -15.0, 3m, 0, 0.0, 100.0)   // cooling: kp < 0
  valve = int(cmd * 10.0)
end
```

#### `hyst(x, on, off)`

A switch with a dead band. When `on > off` (cooling, high alarm) it turns on
at `x >= on` and off at `x <= off`; between them it keeps its state. When
`on < off` (heating, low alarm) it turns on at `x <= on` and off at
`x >= off`. It starts off.

With `hyst(x, 26.0, 24.0)` and `x` = 25, 26, 25, 24.5, 24, 25, 26: false,
**true, true, true**, false, false, **true**.

```tinyscan
program thermostat
cycle 1s
input  tRaw : int @ AI0           // tenths of a degree
output heat : bool @ DO0
output fan  : bool @ DO1
var    t : float
loop
  t = float(tRaw) / 10.0
  heat = hyst(t, 20.0, 21.0)      // on at 20.0, off at 21.0
  fan  = hyst(t, 26.0, 25.0)      // on at 26.0, off at 25.0
end
```

#### `ramp(x, step, time)`

Follows `x`, but changes by at most `step` every `time` ms, in both
directions: a rate limiter. It starts at the first `x` it sees. With
`ramp(x, 1.0, 1s)`, a 500 ms cycle and `x` jumping from 20 to 24: 20.0,
20.5, 21.0, 21.5, … 24.0 four seconds later. Use it for soft starts and
setpoint changes.

```tinyscan
program softstart
cycle 100ms
input  run   : bool @ DI0
output speed : int @ AO0          // drive speed 0..1000
var    target : float
loop
  target = 0.0
  if run then
    target = 1000.0
  end
  speed = int(ramp(target, 100.0, 1s))   // 0 to full in 10 s, and back
end
```

#### `lag(x, tau)`

A first-order low-pass filter with a time constant of `tau` ms: after a
jump, the output covers 63 % of it in `tau`, 95 % in 3 × `tau`. It starts
at the first `x`. With `tau = 1s`, a 100 ms cycle and a jump from 0 to 10:
0.91, 1.74, 2.49, … about 6.1 after one second (the 63 % is reached a little
later because the filter steps once a scan). Use it on noisy sensors; it also
delays the signal, so keep `tau` well below the time the process itself
takes to respond.

```tinyscan
program smooth
cycle 100ms
input  pRaw : int @ AI0
output p    : int @ AO0
loop
  p = int(lag(float(pRaw), 2s))
end
```

#### `minrun(req, min_on, min_off)`

Follows the request `req`, but once on stays on for at least `min_on` ms,
and once off stays off for at least `min_off` ms. A request shorter than
that is stretched, or waits. The off time also counts from start-up, so
after a power cut a compressor waits `min_off` before it starts. Use it to
stop short-cycling.

With a 100 ms cycle, `minrun(x, 300ms, 400ms)` and `x` on from the start:
the output comes on in the fifth scan (after 400 ms off); if `x` goes off
again sooner than 300 ms after that, the output stays on for the 300 ms.

```tinyscan
program compressor
cycle 1s
input  tRaw : int @ AI0
output comp : bool @ DO0
var    call : bool
loop
  call = hyst(float(tRaw) / 10.0, 7.0, 5.0)
  comp = minrun(call, 3m, 5m)     // 3 min on, 5 min off at least
end
```

#### `stage(demand, n, up, down, delay)`

A sequencer: the number of stages to run, an `int` from 0 to `n`. One more
stage after `demand > up` for `delay` ms, one fewer after `demand < down`
for `delay`; each step restarts the delay. Between `down` and `up` it
holds. If `n` drops below the count, the count drops with it; `n = 0` stops
all at once.

With `stage(d, 3, 80.0, 30.0, 300ms)` at 100 ms per scan and `d` = 90 for
nine scans, then 20: 0, 0, 0, 1, 1, 1, 2, 2, 2, 3, then 2, 1, 0 at
300 ms steps. Combine with `seq_on` to choose which units those are.

```tinyscan
program boilers
cycle 1s
input  tRaw : int @ AI0           // flow temperature, tenths
input  on   : bool @ DI0
output b0   : bool @ DO0
output b1   : bool @ DO1
output b2   : bool @ DO2
var    n = 0
var    demand : float
loop
  demand = pid(on, 70.0, float(tRaw) / 10.0, 5.0, 2m, 0, 0.0, 100.0)
  n = stage(demand, 3, 90.0, 20.0, 5m)
  b0 = seq_on(0, n, 0, 3)         // boiler 0 leads
  b1 = seq_on(1, n, 0, 3)
  b2 = seq_on(2, n, 0, 3)
end
```

#### `trim_respond(en, requests, sp0, spmin, spmax, trim, respond, maxresp, ignore, period)`

ASHRAE Guideline 36 trim & respond setpoint reset. Every `period` ms it
looks at `requests`, the number of zones asking for more (more pressure,
colder air, …):

- `requests <= ignore`: it adds `trim`, a small step toward the economical
  end (negative to lower the setpoint);
- otherwise it adds `(requests - ignore) × respond`, at most `maxresp`, in
  the other direction;
- the setpoint stays within `spmin` … `spmax`;
- while `en` is false it is `sp0`, and it starts from `sp0` when enabled.

With `sp0 = 500`, `trim = -10`, `respond = 15`, `maxresp = 40`,
`ignore = 2` and a 1 s period: 500, 490, 480, … while no zone asks; with 5
requests, +40 (the 45 is limited to 40) each second.

```tinyscan
program static
cycle 1s
input  fanOn : bool @ DI0
input  z1    : bool @ DI1        // zone 1's damper is over 95 % open
input  z2    : bool @ DI2
input  z3    : bool @ DI3
output sp    : int @ AO0         // duct static setpoint, Pa
var    req = 0
loop
  req = 0
  if z1 then
    req = req + 1
  end
  if z2 then
    req = req + 1
  end
  if z3 then
    req = req + 1
  end
  sp = int(trim_respond(fanOn, req, 250.0, 100.0, 500.0, -10.0, 15.0, 40.0, 1, 2m))
end
```

#### `econ(toa, tra, limit, band)`

Economizer enable for "free cooling" with outdoor air. It turns on when
`toa` is more than `band` below the lower of `tra` (the return air) and
`limit` (the high limit), and off when `toa` rises above that lower value.
It starts off. Give it temperatures (differential dry bulb with a high
limit), or enthalpies from `enthalpy()` for an enthalpy economizer.

With `econ(toa, 24.0, 21.0, 1.0)`: on when `toa` < 20.0, off when
`toa` > 21.0.

```tinyscan
program economizer
cycle 1s
input  oaRaw : int @ AI0
input  raRaw : int @ AI1
output oaDmp : int @ AO0
var    useOa : bool
loop
  useOa = econ(float(oaRaw) / 10.0, float(raRaw) / 10.0, 21.0, 1.0)
  oaDmp = 200                     // minimum outdoor air
  if useOa then
    oaDmp = 1000
  end
end
```

### Signal generators and random numbers

They keep their own clock, so they need no `timer`, and each call has its
own. Call them every scan.

#### `pulse(en, on, off)`

`true` for `on` ms, `false` for `off` ms, and so on, starting `true` in the
scan `en` goes true; `false` while `en` is false. With
`pulse(true, 200ms, 500ms)` at 100 ms per scan: T T F F F F F T T F.

```tinyscan
program beacon
cycle 50ms
input  alarm : bool @ DI0
output horn  : bool @ DO0
output strobe : bool @ DO1
loop
  horn   = pulse(alarm, 1s, 2s)
  strobe = pulse(alarm, 100ms, 900ms)
end
```

#### `saw(period, lo, hi)`, `triangle(period, lo, hi)`, `sinewave(period, lo, hi)`

Test waves, each a `float` from `lo` to `hi` with a period of `period` ms.
All three start at `lo`. Over one 1 s period at 100 ms per scan, with
`lo = 0.0`, `hi = 100.0`:

| Scan | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `saw` | 0 | 10 | 20 | 30 | 40 | 50 | 60 | 70 | 80 | 90 | 0 |
| `triangle` | 0 | 20 | 40 | 60 | 80 | 100 | 80 | 60 | 40 | 20 | 0 |
| `sinewave` | 0 | 9.5 | 34.5 | 65.5 | 90.5 | 100 | 90.5 | 65.5 | 34.5 | 9.5 | 0 |

A `period` of 0 or less gives `lo`. Use them to exercise a control loop or a
display without the real plant.

```tinyscan
program testwave
cycle 100ms
output a : int @ AO0
output b : int @ AO1
var    simTemp : float
loop
  a = int(saw(10s, 0.0, 1000.0))                 // 0..100 % every 10 s
  simTemp = sinewave(1m, 18.0, 26.0)             // a fake room temperature
  b = int(simTemp * 10.0)
end
```

#### `random(lo, hi)`, `randomf(lo, hi)`

`random(lo, hi)` is a pseudo-random `int` from `lo` to `hi`, both
included; `randomf(lo, hi)` a `float` from `lo` up to, but not including,
`hi`. Each call gives a new number. Each call in the program has its own
sequence, and the sequences restart the same after every reset, so a
simulation can be repeated exactly. They are not for security.

```tinyscan
program dice
cycle 50ms
input  roll : bool @ DI0
output six  : bool @ DO0
output show : int @ AO0
var    die = 1
var    r = 1
var    level : float
loop
  r = random(1, 6)                 // drawn every scan: the press's timing makes it fair
  if rise(roll) then
    die = r
  end
  six = die == 6
  level = float(die) * 150.0 + randomf(-5.0, 5.0)   // a little noise
  show = int(level)
end
```

### Psychrometrics

All take `float`s, at standard sea-level pressure (101.325 kPa). SI
functions use °C, %RH, Pa, g/kg, kJ/kg and m³/kg; each has an `_ip` twin
in °F, psi, grains/lb, Btu/lb and ft³/lb. Some values (most at 24 °C and
50 %RH, or 75 °F and 50 %RH in I-P):

| Function | Example | Result |
|---|---|---|
| `psat(t)` | `psat(20.0)` | 2338.8 Pa |
| `psat_ip(t)` | `psat_ip(68.0)` | 0.3392 psi |
| `dewpoint(t, rh)` | `dewpoint(24.0, 50.0)` | 12.95 °C |
| `dewpoint_ip(t, rh)` | `dewpoint_ip(75.0, 50.0)` | 55.12 °F |
| `wetbulb(t, rh)` | `wetbulb(30.0, 40.0)` | 20.06 °C |
| `humratio(t, rh)` | `humratio(24.0, 50.0)` | 9.30 g/kg |
| `enthalpy(t, rh)` | `enthalpy(24.0, 50.0)` | 47.81 kJ/kg |
| `enthalpy_ip(t, rh)` | `enthalpy_ip(75.0, 50.0)` | 28.11 Btu/lb |
| `specvol(t, rh)` | `specvol(24.0, 50.0)` | 0.8544 m³/kg |
| `rh_dp(t, dp)` | `rh_dp(24.0, 12.9)` | 49.8 % |
| `rh_wb(t, wb)` | `rh_wb(30.0, 20.4)` | 41.7 % |
| `rh_w(t, w)` | `rh_w(24.0, 9.3)` | 50.0 % |

The other `_ip` twins (`wetbulb_ip`, `humratio_ip`, `specvol_ip`,
`rh_dp_ip`, `rh_wb_ip`, `rh_w_ip`) work the same in I-P units. Notes:

- `rh` is limited to 0 … 100 %; `rh_dp`, `rh_wb` and `rh_w` give 0 … 100 %.
- For the humidity ratio or enthalpy at a dew point, pass the dew point as
  `t` with `rh = 100`: `humratio(12.0, 100.0)` = 8.73 g/kg.
- `dewpoint` and `wetbulb` search for their answer and cost a millisecond
  or two on a small board: call each once a scan and keep the result.
- Below 0.01 °C the saturation pressure is over ice, so `dewpoint` gives
  the frost point.

```tinyscan
program psychro
cycle 1s
input  tRaw  : int @ AI0          // tenths of °C
input  rhRaw : int @ AI1          // tenths of %RH
output dryer : bool @ DO0
var    t, rh, dp, h : float
loop
  t  = float(tRaw) / 10.0
  rh = float(rhRaw) / 10.0
  dp = dewpoint(t, rh)
  h  = enthalpy(t, rh)
  dryer = hyst(dp, 15.0, 13.0)    // dehumidify when the dew point is high
end
```

### Air side and plant

| Function | What it gives | Example |
|---|---|---|
| `reset_sched(x, x1, x2, y1, y2)` | `y1` when `x <= x1`, `y2` when `x >= x2`, a straight line between (any units; `x1 < x2`) | `reset_sched(17.5, 10.0, 25.0, 18.0, 13.0)` = 15.5 |
| `oa_fraction(tma, tra, toa)` | outdoor air fraction 0 … 1 = (tra − tma) / (tra − toa), from mixed, return and outdoor air; −1 when `toa` and `tra` are within 0.5 degree | `oa_fraction(18.0, 24.0, 12.0)` = 0.5 |
| `seq_on(unit, count, lead, n)` | `bool`: with `n` units numbered 0 … n−1, is `unit` one of the `count` that run, counting on from `lead` and wrapping round | `seq_on(0, 2, 2, 3)` = true (units 2 and 0 run) |
| `chw_kw(flow, t_ret, t_sup)` | water-side load, kW = L/s × 4.18 × ΔT | `chw_kw(20.0, 12.0, 7.0)` = 418.0 |
| `chw_tons(flow, t_ret, t_sup)` | the same in tons, from gpm and °F: gpm × ΔT / 24 | `chw_tons(400.0, 54.0, 44.0)` = 166.7 |
| `air_kw(flow, t_in, t_out)` | sensible air-side load, kW, from L/s and °C | `air_kw(2000.0, 24.0, 13.0)` = 26.56 |
| `air_btuh(flow, t_in, t_out)` | the same in Btu/h: 1.08 × cfm × ΔT | `air_btuh(4000.0, 75.0, 55.0)` = 86400 |

The loads use `t_ret - t_sup` (or `t_in - t_out`), so they are positive
for cooling and negative for heating.

```tinyscan
program plant
cycle 1s
input  flowRaw : int @ AI0        // 0..1000 = 0..50 L/s
input  retRaw  : int @ AI1        // tenths of °C
input  supRaw  : int @ AI2
input  oatRaw  : int @ AI3
output swSp    : int @ AO0        // supply water setpoint, tenths
output pump1   : bool @ DO0
output pump2   : bool @ DO1
var    kw, oat : float
var    duty = 0
loop
  kw  = chw_kw(float(flowRaw) / 20.0, float(retRaw) / 10.0, float(supRaw) / 10.0)
  oat = float(oatRaw) / 10.0
  swSp = int(reset_sched(oat, 15.0, 30.0, 10.0, 6.0) * 10.0)
  duty = 1
  if kw > 300.0 then
    duty = 2
  end
  pump1 = seq_on(0, duty, 0, 2)
  pump2 = seq_on(1, duty, 0, 2)
end
```

### Unit conversion

Each is `float` in, `float` out, and comes in both directions (`a_to_b`
and `b_to_a`). One value of each, the other direction being its inverse:

| Function | Example | Result |
|---|---|---|
| `c_to_f`, `f_to_c` | `c_to_f(21.0)` | 69.8 °F |
| `c_to_k`, `k_to_c` | `c_to_k(25.0)` | 298.15 K |
| `dc_to_df`, `df_to_dc` | `dc_to_df(5.0)` | 9.0: a temperature *difference*, no 32° offset |
| `pa_to_inwc`, `inwc_to_pa` | `pa_to_inwc(250.0)` | 1.004 in. w.c. (duct static) |
| `kpa_to_psi`, `psi_to_kpa` | `kpa_to_psi(100.0)` | 14.50 psi |
| `bar_to_psi`, `psi_to_bar` | `bar_to_psi(1.0)` | 14.50 psi |
| `kpa_to_ftwc`, `ftwc_to_kpa` | `kpa_to_ftwc(150.0)` | 50.18 ft (pump head) |
| `kpa_to_inhg`, `inhg_to_kpa` | `kpa_to_inhg(101.325)` | 29.92 in. Hg (barometric) |
| `lps_to_cfm`, `cfm_to_lps` | `lps_to_cfm(1000.0)` | 2118.9 cfm |
| `m3h_to_cfm`, `cfm_to_m3h` | `m3h_to_cfm(1000.0)` | 588.6 cfm |
| `lps_to_gpm`, `gpm_to_lps` | `lps_to_gpm(10.0)` | 158.5 US gpm |
| `m3h_to_gpm`, `gpm_to_m3h` | `m3h_to_gpm(10.0)` | 44.03 US gpm |
| `ms_to_fpm`, `fpm_to_ms` | `ms_to_fpm(2.5)` | 492.1 ft/min |
| `kw_to_tons`, `tons_to_kw` | `kw_to_tons(350.0)` | 99.52 tons of refrigeration |
| `kw_to_btuh`, `btuh_to_kw` | `kw_to_btuh(1.0)` | 3412.1 Btu/h |
| `kw_to_hp`, `hp_to_kw` | `kw_to_hp(7.5)` | 10.06 hp |
| `kwh_to_kbtu`, `kbtu_to_kwh` | `kwh_to_kbtu(100.0)` | 341.2 kBtu |
| `gkg_to_grlb`, `grlb_to_gkg` | `gkg_to_grlb(10.0)` | 70.0 grains/lb |
| `kjkg_to_btulb`, `btulb_to_kjkg` | `kjkg_to_btulb(50.0)` | 29.18 Btu/lb: includes the shift from the 0 °C to the 0 °F base |
| `m3kg_to_ft3lb`, `ft3lb_to_m3kg` | `m3kg_to_ft3lb(0.85)` | 13.62 ft³/lb |

```tinyscan
program units
cycle 1s
input  tRaw  : int @ AI0          // tenths of °F from the sensor
input  dpRaw : int @ AI1          // duct static, 0..1000 = 0..2 in. w.c.
output dsp   : int @ AO0          // display in °C, tenths
var    tC, pa : float
loop
  tC = f_to_c(float(tRaw) / 10.0)
  pa = inwc_to_pa(float(dpRaw) / 500.0)
  dsp = int(round(tC * 10.0))
end
```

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
