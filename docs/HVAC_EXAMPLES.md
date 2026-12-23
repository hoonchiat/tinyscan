# HVAC examples: user guide

For TinyScan 1.3.0-dev.

This guide explains the four HVAC examples that come with the IDE:

| Example | Equipment | File |
|---|---|---|
| **ahu_opt** | Multiple-zone VAV air handling unit | [ide/examples/ahu_opt.tsn](../ide/examples/ahu_opt.tsn) |
| **rtu** | Packaged rooftop unit: two-speed fan, 2 DX compressors, 2 gas heat stages | [ide/examples/rtu.tsn](../ide/examples/rtu.tsn) |
| **fcu** | Fan coil unit: 4-pipe or 2-pipe, 3-speed or EC fan | [ide/examples/fcu.tsn](../ide/examples/fcu.tsn) |
| **chiller2** | Two-chiller water-cooled plant with cooling tower | [ide/examples/chiller2.tsn](../ide/examples/chiller2.tsn) |

For each one it gives how it works, its sequence of operation (SOO), its
inputs and outputs with units and scaling, how it is tested, and how to
adapt it to a real site. Section 10 lists the standards and guidelines
the sequences follow, and what they do *not* cover. Section 11 shows how
to build the hardware on an ESP32-C6, ESP32-S3, Raspberry Pi Pico or
Pico 2, with schematics and a bill of materials for each example.

**Which board runs which example:** see the [board matrix](#board-matrix).
In short, the Pico and Pico 2 run all four (chiller2 reduced), the
ESP32-C6 and ESP32-S3 run ahu_opt and fcu, and neither ESP32 board has
enough channels for rtu or chiller2.

Contents:

1. [Before you use them](#1-before-you-use-them)
2. [Conventions shared by all four](#2-conventions-shared-by-all-four)
3. [Metric or imperial units](#3-metric-or-imperial-units)
4. [ahu_opt: VAV air handling unit](#4-ahu_opt-vav-air-handling-unit)
5. [rtu: packaged rooftop unit](#5-rtu-packaged-rooftop-unit)
6. [fcu: fan coil unit](#6-fcu-fan-coil-unit)
7. [chiller2: two-chiller plant](#7-chiller2-two-chiller-plant)
8. [How the examples are tested](#8-how-the-examples-are-tested)
9. [Customizing for a site](#9-customizing-for-a-site)
10. [Standards and guidelines checklist](#10-standards-and-guidelines-checklist)
11. [Wiring on ESP32-C6, ESP32-S3, Pico and Pico 2](#11-wiring-on-esp32-c6-esp32-s3-pico-and-pico-2)

## 1. Before you use them

These programs are **starting points** for a site's own control sequence.
They are written to follow the published sequences and limits listed in
[section 10](#10-standards-and-guidelines-checklist), and they are tested in
the simulator (both TinyScan VMs) against scenarios. They have **not** been
run on real equipment.

- **No certification.** Following a standard's sequence is not the same as
  being certified to it. The designer of record decides which standards
  apply, at which edition, and checks the settings against them. The
  values in the programs are the commonly published defaults; where this
  guide says *verify*, check the current edition.
- **Life safety is hard-wired.** Fire shutdown, freeze-stats, high-pressure
  cut-outs and flame safeguards must work without this controller, as the
  codes require. The programs watch those devices, react and alarm; they
  are not the protection.
- **Manufacturer's limits win.** Minimum run and off times, minimum fan
  speeds, minimum condenser water temperature and similar values must come
  from the equipment's documentation.
- **GMP.** A microcontroller running TinyScan has no audit trail, user
  accounts, electronic signatures or validated data storage. It is not a
  GMP-validated system (EU GMP Annex 11, 21 CFR Part 11, GAMP 5). Use these
  sequences in GMP areas only as part of a validated system, or for
  non-GMP-critical spaces; see [section 10](#10-standards-and-guidelines-checklist).

## 2. Conventions shared by all four

### Board and size

Each example uses the standard slots of the **Generic** board: 8 digital
inputs (DI0–DI7), 8 digital outputs (DO0–DO7), 4 analog inputs (AI0–AI3)
and 4 analog outputs (AO0–AO3). In size, each fits every board except
the Arduino Uno, which has a 384-byte program limit. The ESP32 and Pico
boards have fewer channels: section 11 gives a version of each example
for each of them.

| Example | Program | Variables | Stack | Scan |
|---|---|---|---|---|
| ahu_opt | 2.2 KB | 129 | 11 | 200 ms |
| rtu | 2.6 KB | 152 | 9 | 500 ms |
| fcu | 1.8 KB | 99 | 10 | 500 ms |
| chiller2 | 2.5 KB | 133 | 10 | 500 ms |

Boards with fewer inputs or outputs: see [Smaller boards](#smaller-boards)
and [section 11](#11-wiring-on-esp32-c6-esp32-s3-pico-and-pico-2).

### Analog inputs: 4–20 mA with wire-break detection

An analog input reads 0…1000 over its full range. The programs expect
**4–20 mA transmitters**. As written, they assume a burden resistor that
makes 20 mA the input's full scale (165 Ω for a 3.3 V input, 250 Ω for
5 V, 500 Ω for 10 V). Then:

| Signal | Count | Means |
|---|---|---|
| 20 mA | 1000 (`RAW_FULL`) | top of the range (`…_HI`) |
| 4 mA | 200 (`RAW_ZERO`) | bottom of the range (`…_LO`) |
| below 3.6 mA | below 180 (`RAW_FAULT`) | **failed**: wire break, dead transmitter (NAMUR NE 43) |

The engineering value is

```
value = LO + (HI − LO) × (count − RAW_ZERO) / (RAW_FULL − RAW_ZERO)
```

The interface board in section 11 uses a 100 Ω shunt instead (0.4–2.0 V,
inside the ADC's accurate range), so its counts are lower: set the three
constants from its [field channels table](#field-channels-per-board), then
calibrate them on site (see [Calibrating the analog
inputs](#calibrating-the-analog-inputs)).

Each `…Raw` input's comment names its range constants, for example
`SAT_LO..SAT_HI (°C, or °F)`. A failed input reads as NaN (not a number):
the filters and PID blocks hold their last good value, a `…Bad` flag turns
on, the sequence uses the fallback written in its SOO, and the maintenance
alarm comes on.

To count a value for the simulator: `count = 200 + 800 × (value − LO) / (HI − LO)`.
For example, 14 °C on a 0–50 °C sensor is 200 + 800 × 14 / 50 = 424.

### Safety inputs are normally closed

A safety contact (fire relay, freeze-stat, compressor chain, condensate
float, chiller healthy) is wired **normally closed**: closed = healthy. The
input is named `…Ok` and is true when healthy. A broken wire opens the
circuit and the unit stops safely. In the simulator, **switch these inputs
on first** or nothing will run.

### Analog outputs

0…100 % is written as `AO_ZERO`…1000: `AO_ZERO = 0` for 0–10 V actuators,
200 for 2–10 V actuators.

### Two alarm levels

Every example has a **critical** alarm output (equipment stopped or unsafe:
fire, freeze, fan failure, trips, no flow) and a **maintenance** alarm
(the unit runs, but needs attention: dirty filter, failed sensor, CO2 or
humidity too high for too long). chiller2 has a single common alarm.

### Settings and working variables

The `const` block at the top of each program, **Site settings**, holds
everything a site changes. `init` converts the settings once into SI
working variables (`satMin`, `occH`…), and the control in `loop` runs in SI
units. Gains (`…_KP`) act on SI values: % per K, % per Pa.

## 3. Metric or imperial units

Every setting with a unit carries both values:

```tinyscan
const  SAT_MIN    = 12.8         // °C   [IP: 55.0 °F]    coldest supply air (dehumidification)
```

`IMPERIAL = false` reads the settings and sensor ranges in SI units (°C, K,
Pa, L/s, kW). `IMPERIAL = true` reads them in I-P units (°F, °F difference,
inWC, gpm, tons). The I-P values are the round numbers designers use (55 °F
rather than 55.04 °F), as in ASHRAE Guideline 36.

To switch a program to I-P units, either:

- **With the tool** (Node.js): it sets `IMPERIAL = true` and puts every
  `[IP: …]` value in place, keeping the SI value in the comment:

  ```bash
  node tools/hvac-units.mjs ide/examples/rtu.tsn --ip > rtu_ip.tsn
  ```

  `--si` converts back, and `--check` lists each pair and whether the two
  values agree:

  ```bash
  node tools/hvac-units.mjs rtu_ip.tsn --check
  ```

- **By hand**: set `IMPERIAL = true`, then copy each `[IP: …]` value over the
  value in front of it. Both values must change together: with
  `IMPERIAL = true` a value of 12.8 would be read as 12.8 °F.

Settings marked `%`, `ppm`, times (`5m`) and counts are the same in both.
The sensor ranges are settings too: in I-P a 0–50 °C transmitter is set as
32–122 °F. Temperature *differences* (K) convert by 1.8 only: 2.8 K = 5 °F.

Inside, everything stays SI. Watch values in the IDE (`sat`, `spH`…) are in
°C, K and Pa whichever units the settings use.

## 4. ahu_opt: VAV air handling unit

### What it controls

A multiple-zone VAV air handling unit: supply fan with VFD, chilled water
cooling coil, optional hot water heating coil, an outdoor air damper with a
linked return damper (economizer). The VAV boxes are controlled by their
own controllers; they report **requests** to the AHU (a box damper over 95 %
open is a pressure request; a zone too warm at full cooling air flow is a
cooling request), and the AHU resets its setpoints from them (ASHRAE
Guideline 36 trim & respond).

### Inputs and outputs

| Point | Name | Type / signal | Range, units, meaning |
|---|---|---|---|
| DI0 | `occupied` | dry contact | closed = occupied (time switch or BMS) |
| DI1 | `fanProof` | dry contact | closed = air flow proven (fan dP switch or VFD run relay) |
| DI2 | `freezeOk` | NC contact | freeze-stat (about 3 °C / 38 °F); open = trip or broken wire |
| DI3 | `fireOk` | NC contact | fire alarm panel relay; open = alarm or broken wire |
| DI4 | `filterDP` | dry contact | filter dP switch; closed = dirty (set at the filter's final pressure drop) |
| DI5 | `pressReq` | dry contact | closed = at least one VAV box asks for more pressure |
| DI6 | `coolReq` | dry contact | closed = at least one zone asks for colder air |
| DI7 | `hiRH` | dry contact | return air humidistat; closed = humidity above its setting (65 % RH) |
| AI0 | `satRaw` | 4–20 mA | supply air temperature after the fan, `SAT_LO..SAT_HI` = 0–50 °C [32–122 °F] |
| AI1 | `oatRaw` | 4–20 mA | outdoor air temperature, shaded, `OAT_LO..OAT_HI` = −40–60 °C [−40–140 °F] |
| AI2 | `dspRaw` | 4–20 mA | duct static pressure, 2/3 down the main duct, `DSP_LO..DSP_HI` = 0–500 Pa [0–2.0 inWC] |
| AI3 | `co2Raw` | 4–20 mA | return air CO2, `CO2_LO..CO2_HI` = 0–2000 ppm |
| DO0 | `fanCmd` | relay | supply fan start (VFD run) |
| DO1 | `alarm` | relay | critical alarm |
| DO2 | `maint` | relay | maintenance alarm |
| AO0 | `heatV` | 0(2)–10 V | heating valve 0–100 % |
| AO1 | `coolV` | 0(2)–10 V | chilled water valve 0–100 % |
| AO2 | `oaDamper` | 0(2)–10 V | outdoor air damper 0–100 % |
| AO3 | `fanSpeed` | 0(2)–10 V | VFD speed reference 0–100 % |
| network | `netPressReq`, `netCoolReq` | variables | request counts written by a BMS gateway (optional) |

### Sequence of operation

1. **Unit mode.** The unit runs while the schedule (DI0) says occupied, the
   fire relay (DI3) is healthy and the freeze-stat (DI2) has not tripped.
   Otherwise the fan is off, the outdoor damper and the cooling valve are
   closed, and the heating valve is closed (fully open after a freeze trip).
2. **Supply fan.** Starts with the unit. Air flow must be proven (DI1) within
   `FAN_PROOF` (30 s), or a critical *fan failure* alarm, and the loops stay
   off. Proof while the fan is commanded off for 30 s is a *fan in hand*
   alarm. Speed changes at most `FAN_RAMP` (5 %/s): soft start.
3. **Duct static pressure setpoint: trim & respond.** Starts at `DSP_0`
   (120 Pa / 0.5 inWC). `T_DELAY` (10 min) after the fan proves, every
   `T_TR` (2 min): with no more than `REQ_IGNORE` requests it trims
   `DSP_TRIM` (−12 Pa / −0.05 inWC); otherwise it responds `DSP_RES`
   (+15 Pa / +0.06 inWC) per request, at most `DSP_RESMAX` (+32 Pa /
   +0.13 inWC), always within `DSP_MIN`…`DSP_MAX` (25–375 Pa / 0.1–1.5 inWC).
   Requests = `netPressReq` + 1 if DI5 is closed.
4. **Fan speed.** PI loop on duct static pressure, `FAN_MIN` (30 %)…100 %.
5. **Supply air temperature setpoint.** Trim & respond between `SAT_MIN`
   and `SAT_MAX` (12.8–18 °C / 55–65 °F) from cooling requests: starts at
   `SAT_MAX`, trims +0.1 K (+0.2 °F), responds −0.2 K (−0.3 °F) per
   request, at most −0.6 K (−1 °F). Outdoor air reset caps it: at
   `OAT_RST_LO` (16 °C / 60 °F) or colder outside the trim & respond value
   applies; at `OAT_RST_HI` (21 °C / 70 °F) or warmer, `SAT_MIN`; in between,
   linear. `SAT_MIN` also applies when the return air is too humid (DI7) or
   the outdoor sensor has failed, so the coil keeps dehumidifying. In a hot,
   humid climate such as Singapore the unit sits at `SAT_MIN` all year.
6. **Supply air control: one loop, split in sequence.** One PI loop gives
   −100…+100 %: −100…0 = heating valve 100…0 %; 0…+50 = economizer damper
   from the minimum to 100 %; +50…+100 = cooling valve 0…100 %. Heating,
   free cooling and mechanical cooling never fight. Without the economizer,
   0…+100 is the cooling valve.
7. **Minimum outdoor air with demand-controlled ventilation** (ASHRAE 62.1):
   `OA_AREA` (15 %) at `CO2_LOW` (600 ppm) or less, `OA_DESIGN` (40 %) at
   `CO2_HIGH` (1000 ppm) or more, linear between. Failed CO2 sensor:
   `OA_DESIGN`.
8. **Economizer.** Allowed while `ECON_ENABLE` and the outdoor air is below
   the fixed dry-bulb high limit `ECON_HI` (24 °C / 75 °F), back on
   `ECON_BAND` below it. Not during freeze stage 1 or with a failed outdoor
   sensor.
9. **Freeze protection.** Stage 1: supply air below `FRZ_SAT` (4.4 °C /
   40 °F) for 5 min: economizer off, maintenance alarm, until 2.8 K (5 °F)
   warmer. Stage 2: the freeze-stat opens: fan off, damper closed, heating
   valve 100 %, critical alarm, latched until the schedule switches the
   unit off.
10. **Fire.** DI3 opens: fan off, damper and valves closed, critical alarm.
11. **Sensor failure.** Supply air or duct pressure: that loop holds its last
    output. Outdoor air: economizer off, supply air at `SAT_MIN`. CO2:
    `OA_DESIGN`. Each raises the maintenance alarm.
12. **Alarms.** Critical (DO1): fire, freeze-stat, fan failure, fan in hand.
    Maintenance (DO2): dirty filter (60 s), failed sensor, CO2 above
    `CO2_ALARM` (1100 ppm) for 10 min, high return humidity for 30 min,
    freeze stage 1.

### Simulator walk-through

Load **ahu_opt**, press **Run**, set the speed to ×100 and watch `dspSp`,
`satTr`, `satSp`, `oaMin`, `y`, `econOk`. Counts are for the default ranges.

| Step | Set | Expect |
|---|---|---|
| 1 | DI2, DI3 on (healthy); AI0 = 456 (16 °C), AI1 = 600 (10 °C), AI2 = 360 (100 Pa), AI3 = 360 (400 ppm) | nothing runs: unoccupied |
| 2 | DI0 on | DO0 on; AO3 ramps from 30 %; without DI1, DO1 (fan failure) after 30 s |
| 3 | DI1 on, then wait 10 min | `dspSp` stays 120 Pa, then trims 12 Pa every 2 min |
| 4 | DI5 on for a few minutes | `dspSp` rises 15 Pa every 2 min |
| 5 | DI6 on | `satTr` falls 0.2 K every 2 min from 18 °C |
| 6 | AI1 = 760 (30 °C) | `satSp` = 12.8 °C, `econOk` false |
| 7 | AI3 = 600 (1000 ppm), AI0 = 520 (20 °C) | AO2 → 40 %, AO1 opens |
| 8 | AI1 = 616 (12 °C), AI0 = 504 (19 °C) | `econOk` true; AO2 opens past 40 % before AO1 |
| 9 | AI3 = 0 | DO2 on (failed sensor); AO2 at least 40 % |
| 10 | DI4 on | DO2 after 60 s |
| 11 | AI0 = 248 (3 °C) for 5 min | `frz1` true, economizer off, DO2 |
| 12 | DI2 off | DO0 off, AO0 100 %, DO1; stays off when DI2 returns, until DI0 cycles |
| 13 | DI3 off | DO0 off, AO2 0, DO1 |

### Site customization

- **Cooling only:** `HEATING = false`. **No economizer** (hot, humid
  climates, ASHRAE 90.1 climate zones 0A/1A, Singapore): `ECON_ENABLE = false`.
- **Request counts from a BMS:** have the gateway write `netPressReq` and
  `netCoolReq` (the TinyScan link's SETVAR) every scan or on change, and set
  `REQ_IGNORE = 2` as Guideline 36 does. With only the two summary contacts,
  leave `REQ_IGNORE = 0`.
- **`DSP_MAX`, `OA_AREA`, `OA_DESIGN`:** from the air balancer (TAB): the
  pressure at design air flow, and the damper positions for the area
  component (Ra × Az) and design occupancy (Rp × Pz + Ra × Az) of the
  ventilation rate procedure.
- **`ECON_HI`:** the fixed dry-bulb high limit for the climate zone, from
  ASHRAE 90.1 (*verify* the table in your edition).
- **`CO2_HIGH`, `CO2_ALARM`:** set from the local guideline (NEA: 1000 ppm;
  SS 554: 700 ppm above outdoor).

## 5. rtu: packaged rooftop unit

### What it controls

A constant-volume packaged unit serving one zone: two-speed supply fan, two
DX compressors, two-stage gas furnace, integrated economizer.

### Inputs and outputs

| Point | Name | Type / signal | Range, units, meaning |
|---|---|---|---|
| DI0 | `occupied` | dry contact | closed = occupied |
| DI1 | `preOcc` | dry contact | optimum start window: closed from `OPT_WINDOW` (120 min) before occupancy |
| DI2 | `fanProof` | dry contact | closed = air flow |
| DI3 | `fireOk` | NC contact | fire alarm / duct smoke detector; open = alarm |
| DI4 | `c1Ok` | NC contact | compressor 1 safety chain (HP, LP, motor protector); open = tripped |
| DI5 | `c2Ok` | NC contact | compressor 2 safety chain |
| DI6 | `heatOk` | NC contact | furnace controller; open = flame failure or high-limit lockout |
| DI7 | `filterDP` | dry contact | closed = dirty filter |
| AI0 | `ztRaw` | 4–20 mA | zone (or return air) temperature, 0–50 °C [32–122 °F] |
| AI1 | `satRaw` | 4–20 mA | supply air temperature, 0–80 °C [32–176 °F] (furnace discharge) |
| AI2 | `oatRaw` | 4–20 mA | outdoor air temperature, −40–60 °C [−40–140 °F] |
| AI3 | `rhRaw` | 4–20 mA | zone relative humidity, 0–100 % |
| DO0 | `fanLo` | relay | fan low speed |
| DO1 | `fanHi` | relay | fan high speed (never with low) |
| DO2 | `comp1` | relay | compressor 1 |
| DO3 | `comp2` | relay | compressor 2 |
| DO4 | `heat1` | relay | gas heat low fire |
| DO5 | `heat2` | relay | gas heat high fire |
| DO6 | `alarm` | relay | critical alarm |
| DO7 | `maint` | relay | maintenance alarm |
| AO0 | `oaDamper` | 0(2)–10 V | outdoor air damper 0–100 % |

### Sequence of operation

1. **Modes and setpoints.** Occupied: heat below `OCC_HEAT` (21.1 °C /
   70 °F), cool above `OCC_COOL` (24.4 °C / 76 °F). Unoccupied: setback
   `UNOCC_HEAT` / `UNOCC_COOL` (15.6 / 32.2 °C, 60 / 90 °F). The cooling
   setpoint is kept at least `DB_MIN` (2.8 K / 5 °F) above heating: the
   ASHRAE 90.1 dead band, whatever the settings say.
2. **Optimum start.** DI1 closes `OPT_WINDOW` before occupancy. The unit
   estimates the recovery time as `RECOVERY` (15 min/K / 8.3 min/°F) × the
   distance from the occupied setpoints, and starts recovery (occupied
   setpoints, outdoor air closed) when the time left in the window is no
   more than that. Tune `RECOVERY` from the trend of a few mornings.
3. **Zone loops.** Two PI loops give cooling and heating demand, 0–100 %.
4. **Supply fan.** Occupied: runs continuously at low speed (ventilation).
   Otherwise only for a demand above 10 %, plus `FAN_TAIL` (90 s) after the
   last stage. High speed only with a second cooling or heating stage. Proof
   within 30 s, or a critical alarm.
5. **Integrated economizer.** Allowed while `ECON_ENABLE`, outdoor air below
   the zone and below `ECON_HI` (21.1 °C / 70 °F), sensors good. With
   cooling demand the damper modulates to supply `SAT_ECON` (12.8 °C /
   55 °F). Compressors may help only once the damper has been fully open
   for 5 min, and the damper then stays fully open while they run.
6. **Cooling stages.** One more stage after `STG_DELAY` (5 min) above
   `STG_UP` (70 %), one fewer after 5 min below `STG_DOWN` (20 %). Not at or
   below `COMP_LOCK` (10 °C / 50 °F) outside, not with supply air below
   `SAT_LOW` (7.2 °C / 45 °F: coil icing), never with heat. The compressor
   with fewer run hours leads (hours kept through power cuts); a tripped
   compressor hands over its stage. Minimum run 3 min, minimum off 5 min
   (also after a power cut).
7. **Heating stages.** Low fire, then high fire, never with cooling, not at
   or above `HEAT_LOCK` (18.3 °C / 65 °F) outside, not with a furnace lockout.
   Minimum on and off 2 min.
8. **Dehumidification.** Occupied, zone humidity above `RH_HIGH` (65 %), no
   heating, and the zone at least `DEHUM_MIN` (1 K / 1.8 °F) above the
   heating setpoint: compressor 1 runs at low fan speed until 60 %.
9. **Outdoor air damper.** Occupied: at least `OA_MIN` (20 %, set by TAB).
   Closed when unoccupied, during recovery and in fire mode, except for
   unoccupied free cooling.
10. **Safeties.** Fire, fan not proven, a compressor trip or a furnace
    lockout stop the stages concerned at once, even inside their minimum
    run times.
11. **Sensor failure.** Zone: all stages off. Supply air: economizer off, at
    most one compressor. Outdoor: economizer off, no lockouts. Humidity: no
    dehumidification. Each raises the maintenance alarm.
12. **Alarms.** Critical (DO6): fire, fan failure, compressor trip, furnace
    lockout. Maintenance (DO7): dirty filter, failed sensor, humidity above
    65 % for 60 min, occupied zone more than `FAR_BAND` (2 K / 3.6 °F)
    outside its band for 60 min.

### Simulator walk-through

Watch `spH`, `spC`, `cDem`, `hDem`, `econOk`, `cMax`, `recov`, `dehum`, `hours`.

| Step | Set | Expect |
|---|---|---|
| 1 | DI2–DI6 on; AI0 = 632 (27 °C), AI1 = 340 (14 °C), AI2 = 776 (32 °C), AI3 = 600 (50 %) | off (unoccupied, 27 °C is below 32.2 °C) |
| 2 | DI0 on | DO0 on; AO0 20 %; DO2 after about 9 min, DO3 and DO1 (high speed) about 5 min later |
| 3 | DI4 off | DO2 off at once, DO6 on |
| 4 | DI4 on; AI0 = 600 (25 °C), AI2 = 640 (15 °C), AI1 = 325 (12.5 °C) | economizer: AO0 modulates, `cMax` = 0 |
| 5 | AI1 = 380 (18 °C) | AO0 100 % for 5 min, then a compressor; AO0 stays 100 % |
| 6 | AI2 = 560 (5 °C), AI1 = 340 | compressors locked out |
| 7 | AI0 = 472 (17 °C) | DO4, then DO5 and DO1 |
| 8 | DI6 off | DO4, DO5 off at once, DO6 |
| 9 | DI6 on; AI0 = 568 (23 °C), AI2 = 680 (20 °C), AI3 = 760 (70 %) | `dehum`: one compressor, low speed |
| 10 | DI0 off, DI1 on, AI0 = 488 (18 °C), AI2 = 560 | `recov` turns on about 46 min before the window ends; heat with AO0 at 0 |

### Site customization

- **Setpoints:** Guideline 36 defaults. Singapore public-sector buildings
  cool at 25 °C (77 °F): set `OCC_COOL = 25.0` [77.0 °F].
- **`ECON_HI`:** by ASHRAE 90.1 climate zone (*verify*). **No economizer:**
  `ECON_ENABLE = false` (the damper then holds `OA_MIN` when occupied).
- **`COMP_LOCK`, `C_MINON`, `C_MINOFF`, `SAT_LOW`:** from the unit's manual.
- **No gas heat** (heat pump or electric): change the heating stage outputs
  and the `heatOk` input to match, or leave DI6 bridged.
- **No optimum start contact:** leave DI1 open; recovery then starts at
  occupancy.

## 6. fcu: fan coil unit

### What it controls

A room fan coil: chilled water valve, hot water valve (4-pipe; leave it out
for 2-pipe cooling only), three-speed fan on relays *or* an EC fan on
0–10 V, occupancy sensor, window contact, condensate float switch, and a
setpoint knob.

### Inputs and outputs

| Point | Name | Type / signal | Range, units, meaning |
|---|---|---|---|
| DI0 | `sched` | dry contact | closed = occupied hours |
| DI1 | `present` | dry contact | occupancy sensor; closed = someone present |
| DI2 | `winShut` | NC contact | window contact; closed = shut; open = open or broken wire |
| DI3 | `drainOk` | NC contact | condensate float; open = pan full or broken wire |
| AI0 | `rtRaw` | 4–20 mA | room temperature, 0–50 °C [32–122 °F] |
| AI1 | `adjRaw` | potentiometer | setpoint knob, 0…1000 = −`ADJ`…+`ADJ` (500 = no change), no fault detection |
| AI2 | `datRaw` | 4–20 mA | discharge air temperature, 0–50 °C [32–122 °F] |
| AI3 | `rhRaw` | 4–20 mA | room relative humidity, 0–100 % |
| DO0–DO2 | `fan1`–`fan3` | relays | fan speeds 1–3, one at a time |
| DO3 | `alarm` | relay | critical alarm (condensate) |
| DO4 | `maint` | relay | maintenance alarm |
| AO0 | `heatV` | 0(2)–10 V | hot water valve 0–100 % |
| AO1 | `coolV` | 0(2)–10 V | chilled water valve 0–100 % |
| AO2 | `ecFan` | 0(2)–10 V | EC fan speed 0–100 % (`EC_SPEED1/2/3`) |

### Sequence of operation

1. **Zone modes**, by priority:
   - window open: frost protection only (heat below `FROST`, 7.2 °C / 45 °F);
   - unoccupied (DI0 off): setback 15.6 / 32.2 °C (60 / 90 °F);
   - occupied-standby (nobody seen for `OCC_DELAY`, 15 min): the occupied
     setpoints moved out by `STBY_OFFSET` (1.1 K / 2 °F) each side;
   - occupied: 21.1 / 24.4 °C (70 / 76 °F), both moved by the knob within
     ±`ADJ` (1.7 K / 3 °F).

   The cooling setpoint stays at least `DB_MIN` (2.8 K / 5 °F) above heating.
2. **Zone loops.** Heating and cooling PI loops, 0–100 %. The heating valve
   only with `HEATING`. Never both.
3. **Discharge air low limit.** The cooling valve is limited to keep the
   discharge air above `DAT_MIN` (11.1 °C / 52 °F): no cold draughts, no
   condensation on grilles.
4. **Dehumidification.** Occupied or standby, humidity above `RH_HIGH`
   (65 %), no heating, room at least `DEHUM_MIN` (0.5 K / 0.9 °F) above the
   heating setpoint: cooling valve at least `DEHUM_VALVE` (40 %) at speed 1,
   until 60 %.
5. **Fan.** Speed 1 above 5 % demand, 2 above 40 %, 3 above 75 % (10 %
   hysteresis). Occupied with `FAN_CONT`: speed 1 all the time (ventilation
   air). Standby and unoccupied: off with no demand, after `FAN_TAIL`
   (2 min). One relay at a time; the EC output gives the same speeds.
   Valves open only with the fan running.
6. **Condensate.** Float switch open: cooling valve closed, critical alarm.
7. **Sensor failure.** Room: valves closed. Discharge: no low limit, cooling
   valve at most 70 %. Humidity: no dehumidification. Each raises the
   maintenance alarm.
8. **Alarms.** Critical (DO3): condensate. Maintenance (DO4): failed sensor,
   humidity above 65 % for 60 min, occupied room more than 2 K (3.6 °F)
   outside its band for 60 min.

### Simulator walk-through

Watch `mode` (0 window open, 1 unoccupied, 2 standby, 3 occupied), `spH`,
`spC`, `h`, `c`, `speed`, `dehum`.

| Step | Set | Expect |
|---|---|---|
| 1 | DI0–DI3 on; AI1 = 500; AI0 = 560 (22.5 °C), AI2 = 520 (20 °C), AI3 = 600 (50 %) | speed 1, valves closed |
| 2 | AI0 = 616 (26 °C) | AO1 opens, speed rises to 3 |
| 3 | AI2 = 368 (10.5 °C) | AO1 throttles back |
| 4 | DI3 off | AO1 0, DO3 |
| 5 | DI3 on; AI1 = 1000 | `spC` = 26.1 °C |
| 6 | AI1 = 500; AI0 = 568 (23 °C), AI3 = 776 (72 %) | `dehum`: AO1 ≥ 40 % at speed 1 |
| 7 | DI1 off for 15 min | `mode` = 2; the fan stops when there is no load |
| 8 | DI2 off; AI0 = 296 (6 °C) | frost protection: AO0 opens, fan runs |
| 9 | AI0 = 0 | valves closed, DO4 |

### Site customization

- **2-pipe cooling only** (typical in Singapore): `HEATING = false`; leave
  AO0 unwired.
- **EC fan:** wire AO2 and leave DO0–DO2 unused; set `EC_SPEED1/2/3` for
  the unit's air flows. **3-speed fan:** wire DO0–DO2, leave AO2.
- **Ventilation from a separate system** (fresh air via a primary air unit):
  `FAN_CONT = false`, so the fan can stop in the dead band.
- **No occupancy sensor:** bridge DI1 (always present). **No window
  contact:** bridge DI2. Never bridge DI3: fit the float switch.
- **Knob range:** `ADJ`; for no knob, wire nothing and the input reads 0, so
  change `adjRaw` to `var adjRaw : int = 500`.

## 7. chiller2: two-chiller plant

### What it controls

Two water-cooled chillers, each with its own chilled water pump and
condenser water pump (constant primary flow, headered), one cooling tower
with a VFD fan, and a tower bypass valve. The chillers keep their own
leaving water control; the plant sends them the setpoint.

### Inputs and outputs

| Point | Name | Type / signal | Range, units, meaning |
|---|---|---|---|
| DI0 | `enable` | dry contact | closed = plant enabled (schedule, BMS or demand) |
| DI1 | `ch1Ok` | NC contact | chiller 1 healthy (its alarm relay); open = fault |
| DI2 | `ch2Ok` | NC contact | chiller 2 healthy |
| DI3 | `chwFlow` | dry contact | chilled water flow switch; closed = flow |
| DI4 | `cwFlow` | dry contact | condenser water flow switch; closed = flow |
| DI5 | `chwReq` | dry contact | closed = an AHU chilled water valve is over 95 % open |
| AI0 | `supRaw` | 4–20 mA | chilled water supply (common), 0–30 °C [32–86 °F] |
| AI1 | `retRaw` | 4–20 mA | chilled water return (common), 0–30 °C [32–86 °F] |
| AI2 | `cwsRaw` | 4–20 mA | condenser water leaving the tower, 0–50 °C [32–122 °F] |
| AI3 | `wbRaw` | 4–20 mA | outdoor wet bulb, −10–50 °C [14–122 °F] |
| DO0, DO1 | `ch1`, `ch2` | relays | chiller enables |
| DO2, DO3 | `chwp1`, `chwp2` | relays | chilled water pumps |
| DO4, DO5 | `cwp1`, `cwp2` | relays | condenser water pumps |
| DO6 | `towerFan` | relay | tower fan enable |
| DO7 | `alarm` | relay | common alarm |
| AO0 | `spOut` | 0(2)–10 V | chilled water setpoint to the chillers, 0–100 % = `SPO_LO..SPO_HI` = 0–20 °C [32–68 °F] |
| AO1 | `towerV` | 0(2)–10 V | tower fan speed 0–100 % |
| AO2 | `bypassV` | 0(2)–10 V | tower bypass valve 0–100 % (open = water skips the tower) |
| AO3 | `loadOut` | 0(2)–10 V | plant load, 0–100 % = 0–`LOAD_HI` (4000 kW / 1137 tons) |

### Sequence of operation

1. **Plant enable.** Runs while DI0 is closed and at least one chiller is
   healthy. The lead chiller runs whenever the plant is enabled.
2. **Chilled water setpoint: trim & respond.** Starts at `CHW_MIN`
   (6.7 °C / 44 °F). Every 5 min it trims `CHW_TRIM` (+0.1 K / +0.2 °F)
   with no request, or responds `CHW_RES` (−0.2 K / −0.4 °F) with one,
   within `CHW_MIN`…`CHW_MAX` (6.7–10 °C / 44–50 °F). In humid climates keep
   `CHW_MAX` low enough for the coils to dehumidify.
3. **Load.** Flow × 4.19 × (return − supply), with `FLOW` (75 L/s /
   1189 gpm) per running chiller. Part-load ratio = load / capacity of the
   running chillers (`CAP` each: 1758 kW / 500 tons). Supply more than
   `WARM_DEV` (1.1 K / 2 °F) above setpoint for 10 min counts as 100 %. AO3
   reports the load to the BMS.
4. **Staging.** The second chiller starts after 10 min above 90 % and stops
   after 10 min below 40 % (of two: 80 % of one). Check the chillers'
   part-load curves.
5. **Lead/lag.** The healthy chiller with fewer run hours leads (kept
   through power cuts). The lead is chosen while the plant is off, or when
   it has run `ROTATE_H` (168 h) more than the other. A faulted chiller
   hands over at once.
6. **Start and stop.** Pumps first; the chiller `PUMP_LEAD` (30 s) later,
   once both flow switches prove flow. The pumps follow the chiller and run
   on `PUMP_LAG` (3 min) after it stops, even if the chiller is held on by
   its minimum run. Minimum on 15 min, off 10 min (also after a power cut).
   A chiller fault or lost flow stops it at once.
7. **Condenser water.** Setpoint = wet bulb + `APPROACH` (3.9 K / 7 °F),
   within `CW_MIN`…`CW_MAX` (18.3–29.4 °C / 65–85 °F). Tower fan: PI loop,
   on above 10 % demand, at least `TOWER_MIN` (20 %). Bypass: opens to keep
   the condenser water above `CW_MIN`.
8. **Idle tower circulation.** With no condenser pump running for
   `STAG_IDLE` (24 h), the lead's condenser pump runs for `STAG_RUN`
   (10 min), fan off, so water does not stagnate (NEA Legionella Code of
   Practice: good practice; water treatment is separate).
9. **Sensor failure.** Supply or return: staging held, load output 0.
   Condenser: tower fan 100 % while the pumps run, bypass closed. Wet bulb:
   setpoint `CW_MAX`. Each raises the alarm.
10. **Alarm** (DO7): chiller fault, no flow 20 s after a pump start, supply
    too warm with every available chiller running, failed sensor.

### Simulator walk-through

Watch `sp`, `load`, `plr`, `k`, `lead`, `running`, `cwSp`, `hours`.

| Step | Set | Expect |
|---|---|---|
| 1 | DI1–DI4 on; AI0 = 379 (6.7 °C), AI1 = 533 (12.5 °C), AI2 = 680 (30 °C), AI3 = 653 (24 °C) | off |
| 2 | DI0 on | DO2, DO4 at once; DO0 after 10 min (power-up off time) |
| 3 | wait | `plr` about 100 %; DO1 (with DO3, DO5) 10 min later |
| 4 | AI1 = 413 (8 °C) | after 10 min below 40 %, one chiller stops; its pumps 3 min later |
| 5 | DI5 on | `sp` falls 0.2 K every 5 min |
| 6 | AI2 = 440 (15 °C), AI3 = 360 (2 °C) | bypass opens, tower fan stops |
| 7 | AI3 = 0 | `cwSp` = 29.4 °C, DO7 |
| 8 | the lead's `…Ok` off | it stops at once; the other starts after its off time |
| 9 | DI4 off | chillers off at once; DO7 after 20 s |

### Site customization

- **`CAP`, `FLOW`, `LOAD_HI`:** from the chiller schedule. Put real
  per-chiller flow; with variable primary flow, a flow meter in place of
  `FLOW` is better (needs a spare analog input).
- **Setpoint output:** set `SPO_LO`, `SPO_HI` to the chillers' setpoint
  input range. Chillers on a network: send `sp` over the gateway instead.
- **Efficiency (kW/RT):** BCA Green Mark and SS 591 need chiller, pump and
  tower power metering and a heat balance; this program supplies the load
  (AO3), the BMS supplies the power.
- **`CW_MIN`, `TOWER_MIN`, `CH_MINON`, `CH_MINOFF`:** from the chiller and
  tower manuals.
- **Three or more chillers:** `seq_on` and `stage` take any count; extend
  the arrays and outputs (a larger board).

## 8. How the examples are tested

### Automated tests

```bash
node tests/run.mjs
```

The file [tests/hvac_examples_tests.mjs](../tests/hvac_examples_tests.mjs)
runs each example through scenarios in the JS VM, **in SI units and again
as its I-P version** made by `tools/hvac-units.mjs`. Inputs are given as
engineering values and turned into 4–20 mA counts from the range named in
each input's comment, so the scaling is tested as well.

On every scan of every scenario it checks safety rules:

| Example | Never |
|---|---|
| ahu_opt | heating and cooling together; damper, cooling or fan speed with the fan off |
| rtu | both fan speeds; compressor and heat together; a stage without the fan; high fire without low fire |
| fcu | two speed relays; heating and cooling together; a valve open or EC speed with the fan off |
| chiller2 | a chiller without its chilled water and condenser water pumps; the tower fan without a condenser pump |

The scenarios follow each SOO, item by item, including:

- **ahu_opt:** trim & respond timing and steps (static pressure and supply
  air), outdoor air reset, humidity override, DCV positions, economizer
  enable and high limit, dirty filter delay, failed CO2 and outdoor
  sensors, freeze stage 1, the latched freeze-stat, fire, fan failure, fan
  in hand.
- **rtu:** dead band, staging, two-speed fan, compressor trip handover, run
  hours, economizer first and integrated, compressor lockout, two heat
  stages, furnace lockout, dehumidification, failed zone sensor, fire,
  optimum start timing (recovery starts when time left ≤ time needed, with
  outdoor air closed). Separately, each safety (fan proof, fire, trip) must
  stop a compressor that has *just* started.
- **fcu:** all four modes, dead band, knob, fan speeds and EC speeds,
  discharge air low limit, condensate, dehumidification at speed 1, standby
  fan stop, window and frost protection, failed room sensor, and a
  cooling-only build that never heats.
- **chiller2:** pumps before chillers, the power-up off time, staging up and
  down with the 10 min delays, pump run-on, the load output, setpoint
  trim & respond, wet bulb + approach, tower fan and bypass, failed wet bulb
  and condenser sensors, fault handover, lost condenser flow, run hours and
  lead choice, switch-off inside the minimum run (pumps stay with the
  chiller), idle tower circulation.

A further test checks every `[IP: …]` value against its SI value
(temperatures within 1 °F, differences within 0.15 °F, others within a few
percent), that SI → I-P → SI gives back the same file, that each program has
its SOO, and that every input and output has a comment. A cross-check runs
all four on the C VM and the JS VM with power cuts, and requires identical
outputs.

The tests were checked by putting known bugs back (pumps not following
their chiller, safeties inside the minimum run timer, a narrow dead band)
and confirming that a test fails for each.

### Bench test with the simulator

The walk-through tables in sections 4–7 are a bench test: load the example
in the IDE, run it at ×20 or ×100, set the inputs and confirm each expected
result. Do it again after changing settings for a site.

### Commissioning on site

1. **Point to point:** each input from the device to the IO panel (closed
   contact = on; a temperature at a known value reads right in the watch);
   each output to the device (relay, actuator stroke at 0, 50, 100 %).
2. **Signal faults:** disconnect each transmitter: its `…Bad` flag and the
   maintenance alarm come on, and the fallback of the SOO applies.
3. **Safeties:** open each NC safety input at the device (fire relay,
   freeze-stat, compressor chain, float switch, chiller alarm, flow switch)
   and confirm the reaction and alarm. Test the hard-wired protection
   separately.
4. **Functional tests:** go through the SOO items one by one with the
   equipment running (force sensor values in the IDE watch where needed),
   and record the results.
5. **Tuning:** see [Loop tuning](#loop-tuning).
6. **Trend:** log the main values (setpoints, demands, stages, alarms) for
   one to two weeks of normal operation and review them: short cycling,
   hunting loops, setpoints pinned at a limit, alarms.

## 9. Customizing for a site

### Units

Pick the unit system first ([section 3](#3-metric-or-imperial-units)), then
change settings in that system.

### Sensor ranges

Set each `…_LO` / `…_HI` pair to the transmitter's range at 4 mA and 20 mA,
in the program's units. A 0–100 °F (−17.8–37.8 °C) outdoor transmitter in an
SI program: `OAT_LO = -17.8`, `OAT_HI = 37.8`.

### 0–10 V or 2–10 V sensors

- **2–10 V:** the same as 4–20 mA: `RAW_ZERO = 200`, `RAW_FAULT = 180`
  (below 1.8 V = failed), `RAW_FULL = 1000`. Use a 0–10 V input.
- **0–10 V:** `RAW_ZERO = 0`, `RAW_FAULT = -1`. There is no wire-break
  detection: a broken wire reads as the bottom of the range. Prefer 2–10 V
  or 4–20 mA for anything that matters.
- **Mixed:** the programs use one `RAW_ZERO` for all inputs. For a mix,
  copy `ai` into a second helper with its own zero, and use it for those
  inputs.

### Actuator outputs

`AO_ZERO = 200` for 2–10 V actuators. For a reverse-acting actuator, write
`ao(100.0 - x)` for that output.

### Setpoints and timers

All in the **Site settings** block, each with its unit and reason. Keep:

- the dead band (`DB_MIN`) at least 2.8 K / 5 °F where ASHRAE 90.1 applies;
- the minimum run and off times of compressors and chillers at least the
  manufacturer's values;
- `OA_MIN` / `OA_AREA` / `OA_DESIGN` from the air balancer.

### Loop tuning

The PI gains are in SI (% per K or % per Pa) whatever the unit system.
Signs: a negative gain acts when the measurement rises above the setpoint
(cooling). To tune on site:

1. Set the integral time (`…_TI`) long (10× the default) and raise the gain
   (`…_KP`) until the loop oscillates slowly after a setpoint step; use
   half that gain.
2. Shorten `…_TI` until a setpoint step settles in two or three swings
   without overshooting much.
3. Check at low and high load; a loop that hunts at low load needs a lower
   gain.

| Loop | Setting | Starting point |
|---|---|---|
| ahu_opt fan speed | `FAN_KP`, `FAN_TI` | 0.1 %/Pa, 30 s |
| ahu_opt supply air | `SAT_KP`, `SAT_TI` | −8 %/K, 2 min |
| rtu zone | `ZONE_KP`, `ZONE_TI` | 20 %/K, 10 min |
| fcu zone | `ZONE_KP`, `ZONE_TI` | 30 %/K, 8 min |
| chiller2 tower | in the code, `pid(… -10.0, 3m …)` | −10 %/K, 3 min |

### Smaller boards

On a board with fewer channels, move inputs and outputs to the channels it
has (change the `@ DI…`, `@ AI…`), and drop what it can't host:

- **A sensor you leave out:** change its `input` line to a variable with a
  "failed" value, for example `var co2Raw : int = 0`. The program then uses
  that sensor's fallback. Remove its `…Bad` flag from the `maint` line so
  the maintenance alarm isn't on all the time.
- **A safety input you leave out:** replace the `input` with
  `var fireOk : bool = true` only if the protection is hard-wired
  elsewhere.
- **An output you leave out:** change `output` to `var`.

The I/O map of each board is in [IO_MAP.md](IO_MAP.md), and the wiring in
[WIRING.md](WIRING.md). For the ESP32-C6, ESP32-S3, Pico and Pico 2 this is
done for you: see [section 11](#11-wiring-on-esp32-c6-esp32-s3-pico-and-pico-2).

### Network points

Any `var` can be read and written over the TinyScan link (the IDE's watch
list, or a BMS gateway using SETVAR). ahu_opt declares `netPressReq` and
`netCoolReq` for request counts. In the same way you can add, for example,
`var bmsOccupied : bool` and use `occupied or bmsOccupied`.

## 10. Standards and guidelines checklist

What each example does about each standard. "Verify" means the value is the
commonly published default: check it against the edition that applies to
your project. This is a design aid, not a compliance certificate.

### ASHRAE

| Standard | Requirement | Where |
|---|---|---|
| Guideline 36 (high-performance sequences) | Duct static pressure trim & respond (SP0 0.5 inWC, min 0.1, trim −0.05, respond +0.06, max +0.13, Td 10 min, T 2 min, ignore 2) | ahu_opt SOO 3 |
| | Supply air trim & respond 55–65 °F with outdoor air reset 60–70 °F | ahu_opt SOO 5 |
| | Single loop with heating, economizer, cooling in sequence | ahu_opt SOO 6 |
| | Zone modes occupied / occupied-standby / unoccupied; default setpoints 70/76 °F, 60/90 °F | fcu SOO 1, rtu SOO 1 |
| | Chilled water reset by trim & respond from valve requests | chiller2 SOO 2 |
| | Staging on part-load ratio, lead/lag, fault handover | chiller2 SOO 4–5 |
| | Sensor failure handling, alarms with delays | all |
| 90.1 (energy) | Dead band at least 5 °F (2.8 K) between heating and cooling | rtu, fcu (enforced in code) |
| | Setback and automatic shutdown; optimum start (on larger systems, *verify* the threshold) | rtu SOO 1–2, fcu, ahu_opt schedule |
| | Outdoor air dampers closed when unoccupied and during warm-up/recovery | rtu SOO 9, ahu_opt SOO 1 |
| | Air-side economizer, integrated, high limit by climate zone (*verify* the table) | ahu_opt SOO 8, rtu SOO 5 |
| | Two-speed or variable fan for DX units (*verify* the size threshold) | rtu SOO 4 |
| | Supply air temperature reset; VAV static pressure reset from zone requests | ahu_opt SOO 3, 5 |
| | Chilled water temperature reset | chiller2 SOO 2 |
| | No simultaneous heating and cooling | all (tested every scan) |
| 62.1 (ventilation) | Minimum outdoor air during occupancy (ventilation rate procedure, set by TAB) | ahu_opt SOO 7, rtu SOO 9, fcu `FAN_CONT` |
| | Demand-controlled ventilation from CO2 | ahu_opt SOO 7 |
| 55 (thermal comfort) | Setpoints within the comfort zone; humidity limit | default setpoints; dehumidification in rtu, fcu, ahu_opt |
| 188 / Guideline 12 (Legionella) | Water management: avoid stagnation | chiller2 SOO 8 (part only) |

### ISO

| Standard | Requirement | Where |
|---|---|---|
| ISO 52120-1 (building automation, energy) | Class A functions: demand-based setpoint reset, interlock between heating and cooling, DCV, variable speed fan control by demand, chiller sequencing by load, optimum start/stop | all four (a BMS adds monitoring and reporting) |
| ISO 7730 (comfort) | PMV within ±0.5 (category B) at typical clothing and activity | default setpoints; check with the site's conditions |
| ISO 16890 (filters) | Replace at the final pressure drop | ahu_opt and rtu filter alarm (set the dP switch) |
| ISO 14644 (cleanrooms) | Classification, air changes, pressure cascade | **not covered** (see GMP) |

### GMP (pharmaceutical, medical devices, food)

| Reference | Requirement | Status |
|---|---|---|
| EU GMP Annex 1 | Pressure cascade (10–15 Pa between grades), particle and microbial limits, alarms with delays | **not covered**: no room pressure control in these examples |
| EU GMP Annex 11, 21 CFR Part 11, GAMP 5 | Validated computerised system: audit trail, access control, electronic records and signatures, change control | **not met by this controller**: use a validated BMS/EMS; TinyScan can be a field controller under it only within a validation plan |
| EU GMP Annex 15, WHO TRS 1019 Annex 8 (HVAC) | Qualification (DQ, IQ, OQ, PQ) | the walk-throughs and commissioning steps in this guide can feed OQ test scripts |

### Singapore

| Code or guideline | Requirement | Where |
|---|---|---|
| SS 553 (air-conditioning and mechanical ventilation) | Indoor design conditions; ventilation rates; controls (*verify* the current edition) | setpoints and ventilation settings |
| SS 554 (indoor air quality) | CO2 at most 700 ppm above outdoor; relative humidity at most 65 %; temperature range (*verify*) | ahu_opt CO2 alarm 1100 ppm; RH_HIGH 65 % in rtu, fcu; ahu_opt humidistat |
| NEA guidelines for good indoor air quality in office premises | CO2 1000 ppm; temperature and humidity ranges (*verify*) | ahu_opt CO2_HIGH 1000 ppm |
| NEA Code of Practice for the control of Legionella bacteria in cooling towers | Water treatment, bleed-off, cleaning, testing; avoid stagnant water | chiller2 idle circulation (the rest is outside the controller) |
| BCA Green Mark; SS 591 (chiller plant measurement) | Chiller plant efficiency (kW/RT), permanent measurement, heat balance | chiller2 load output; needs power meters and a BMS |
| BCA energy codes for existing buildings | Chiller plant system efficiency, energy audits | as above |
| Public-sector guidance | Air-conditioning set at 25 °C | set `OCC_COOL = 25.0` |
| SCDF Fire Code | Air-handling systems shut down on fire alarm (hard-wired; *verify* the scope) | ahu_opt SOO 10, rtu fire input (in addition to the hard wiring) |

In Singapore's climate (hot and humid all year), set `ECON_ENABLE = false`
and `HEATING = false`, keep `SAT_MIN` and `CHW_MAX` low enough to
dehumidify, and keep the humidity alarms.

## 11. Wiring on ESP32-C6, ESP32-S3, Pico and Pico 2

This section shows how to connect the examples to real equipment with one
of four low-cost boards:

- **ESP32-C6-DevKitC-1** and **ESP32-S3-DevKitC-1** (TinyScan IDF port)
- **Raspberry Pi Pico** (RP2040) and **Pico 2** (RP2350): the same pinout
  and the same wiring

A bare MCU board cannot meet HVAC field wiring directly: its pins are
3.3 V, not protected, and cannot switch a contactor or read a 4–20 mA
loop. So the design is an **I/O interface board**. The MCU board plugs
into female headers on it, and it provides the field terminals, the
protection and the signal conditioning. It has five circuits, each drawn
on its own schematic sheet and repeated once per channel, and an optional
[I/O expander](#the-io-expander) for the applications that need more
channels than a board has:

| Sheet | Circuit | Schematic |
|---|---|---|
| 1 | 24 V DC input, protection, 5 V supply for the MCU board | [hvac-power.svg](wiring/hvac-power.svg) |
| 2 | Contact input (DI), optocoupler | [hvac-di.svg](wiring/hvac-di.svg) |
| 3 | Relay output (DO), 8-channel driver | [hvac-do.svg](wiring/hvac-do.svg) |
| 4 | 4–20 mA input (AI) with a current-limited loop supply; potentiometer input | [hvac-ai.svg](wiring/hvac-ai.svg) |
| 5 | 0–10 V output (AO, or a PWM slot used as AO) | [hvac-ao.svg](wiring/hvac-ao.svg) |
| 6 | ESP32-C6-DevKitC-1 connections | [hvac-board-esp32c6.svg](wiring/hvac-board-esp32c6.svg) |
| 7 | ESP32-S3-DevKitC-1 connections | [hvac-board-esp32s3.svg](wiring/hvac-board-esp32s3.svg) |
| 8 | Pico / Pico 2 connections | [hvac-board-pico.svg](wiring/hvac-board-pico.svg) |
| 9–12 | Field wiring of ahu_opt, rtu, fcu, chiller2 | [ahu_opt](wiring/hvac-field-ahu_opt.svg), [rtu](wiring/hvac-field-rtu.svg), [fcu](wiring/hvac-field-fcu.svg), [chiller2](wiring/hvac-field-chiller2.svg) |
| 13 | I/O expander: MCP23017 (8 DI, 8 DO) and ADS1115 (4 AI) on I2C | [hvac-expander.svg](wiring/hvac-expander.svg) |

The sheets give every part's reference, value and pin numbers. They are a
**reference design**: build and test a prototype, and have the product
assessed, before you use it in a building (see
[CE, FCC and UL](#ce-fcc-and-ul-design-considerations)).

### What the boards can run

The examples were written for the Generic board (8 contacts, 8 relays,
4 analog inputs, 4 analog outputs). These boards have fewer channels, so
each example has a **board variant**: the same program with its points
moved to the board's slots. Where a board runs out, points become
**network points** (`var`s that a BMS gateway reads or writes over the
TinyScan link), and on the Pico the chiller plant drives each chiller's
two pumps from one 2-pole relay. The [board matrix](#board-matrix) below
says which variants exist and what each one loses.

With the **[I/O expander](#the-io-expander)** (two chips on the board's
I2C pins) every board has 8 contacts, 8 relays and 4 analog inputs, and
every application runs **in full** on every board: no BMS points, no
shared relays. The matrix lists these as the **+ expander** columns.

Two things to watch in variants that use a BMS:

- **Without a BMS, network inputs stay at their fallback.** In ahu_opt on
  the ESP32 boards the pressure and cooling requests come from the BMS:
  with no BMS, trim and respond gets no requests and trims to its minimum.
  If there is no BMS, set `DSP_TRIM = 0.0` and a fixed `DSP_0` (duct
  static pressure) that satisfies the worst zone.
- **The maintenance alarm without a relay** (fcu on the ESP32 boards) is
  only seen by the BMS. The compiler warns "'maint' is never read": that
  is expected.

### Getting the program for your board

Generate the variant with the board tool, then open it in the IDE and
choose the board:

```bash
node tools/hvac-boards.mjs fcu pico > fcu_pico.tsn
```

The first argument is the example (`ahu_opt`, `rtu`, `fcu`, `chiller2`),
the second the board (`esp32c6`, `esp32s3`, `pico`; use `pico` for the
Pico 2 too; add `x` for the board with the I/O expander: `esp32c6x`,
`esp32s3x`, `picox`). The output starts with a comment that lists every change it
made. It sets `RAW_ZERO`, `RAW_FULL` and `RAW_FAULT` for the interface
board's 100 Ω shunt. Every variant is compiled and run in the automated
tests (section 8), on its board's profile.

In the IDE, choose the board profile: **ESP32-C6 (IDF port)**, **ESP32-S3
(IDF port)**, **RP2040 Pico** or **RP2350 Pico 2**, or the same name with
**+ I/O expander** for an `x` variant. On Connect, the IDE picks the profile
from the channels the board reports, so a board with the expander gets the
expander profile. The generic example
does not compile for these boards as it is, because it uses slots they do
not have.

### Power (sheet 1)

![Power supply schematic](wiring/hvac-power.svg)

- **24 V DC from a Class 2 / LPS supply** (PS1). The whole board is SELV:
  no mains voltage reaches it. The relay contacts switch the 24 V AC
  control circuits inside the equipment.
- **Input protection at J1:** F1 (1 A time-lag fuse), D1 (reverse polarity),
  L1 (common-mode choke) and D2 (33 V TVS) with C1 handle the burst and
  surge tests (IEC 61000-4-4 and -4-5) and keep conducted noise in.
- **U1** (switching regulator module, pin-compatible with a 7805) makes
  5 V for the MCU board: the ESP32 boards' **5V** pin, or the Pico's
  **VSYS** through D3. D3 lets the Pico's USB be plugged in while 24 V is
  on. On the ESP32 DevKits, do not connect USB and +5 V at the same time
  unless your board revision has a diode on its 5 V input.
- **FE** (functional earth) to the panel's earth bar through R2 and C5:
  drains RF and ESD. It is not a protective earth.

Budget: relays about 30 mA each (8 at most), each 4–20 mA loop 20 mA
(about 30 mA on a short), 0–10 V outputs 10 mA each, contact wetting 5 mA
each, the MCU board 100–250 mA at 5 V (ESP32 with Wi-Fi on: up to
500 mA peaks). A 1.5 A supply covers every variant.

### Contact inputs (sheet 2)

![Contact input schematic](wiring/hvac-di.svg)

Each contact is wetted from 24 V through the shared PTC F2 and drives an
optocoupler through R10 (about 5 mA). Closed contact: the GPIO is pulled
low and the firmware reads **true**. This is the TinyScan convention
(active low, internal pull-up), so the programs need no change.

- **Normally closed safety inputs** (fire, freeze, high pressure, chiller
  alarms) use the same channel: a broken wire opens the circuit and trips,
  which is the safe direction.
- R11 keeps leakage from long cables and solid-state outputs off the
  optocoupler LED; D10 clamps surges and ESD.
- **ESP32 boards:** DI4 is the **BOOT** pin (GPIO9 on the C6, GPIO0 on the
  S3). A contact that is closed at power-up starts the bootloader, so the
  variants never use it, and you should not wire anything to it.

### Relay outputs (sheet 3)

![Relay output schematic](wiring/hvac-do.svg)

The TBD62083A driver switches 24 V relay coils; its inputs have
pull-downs, so every relay is **off** while the MCU starts. The relays
(Omron G2RL) have reinforced insulation between coil and contact, and each
contact has its own C and NO terminals with a varistor across it.

- Use the contacts for **24 V AC control circuits** (a contactor coil, a
  VFD run input, a chiller's remote start). Mains loads need a separate,
  listed contactor in the equipment or panel.
- Put an RC snubber (or the maker's suppressor module) across each
  contactor coil.
- On the Pico, chiller2 uses **2-pole relays** (G2RL-2) for DO2 and DO3:
  one pole starts the chilled water pump, the other the condenser water
  pump of the same chiller.
- The Pico's DO7 is the on-board LED (GP25), not a header pin: the rtu
  variant uses it as the maintenance lamp, which the BMS also reads.

### 4–20 mA inputs (sheet 4)

![4–20 mA input schematic](wiring/hvac-ai.svg)

Each 2-wire transmitter is powered from 24 V through its own current
limiter (Q30, Q31, R31: about 30 mA), so a shorted cable cannot overheat
the shunt or affect the other loops. The loop current returns through
**R32, a 100 Ω 0.1 % shunt**: 4 mA gives 0.40 V and 20 mA gives 2.00 V,
inside the ADC's accurate range on both ESP32 and RP2040. R33 and C30
filter (time constant 1 ms); D32 clamps the ADC pin to its supply rails;
D30 and D31 take surges on the field terminals.

- Use shielded twisted pair, the shield to FE at the controller end only.
- **3-wire and 4-wire transmitters** (humidity, CO2): power from the
  +24V terminal, signal to AIn, 0 V to J1-2.
- **The fcu knob** (sheet 4, bottom; the ESP32-C6 and the expander
  variants have one) is a 10 kΩ potentiometer between REF (3.3 V through
  R34) and 0 V; its wiper is read through R35 and C31. It reads from 0 to
  about 1000, so its middle position is close to 500 (no change). Set the
  range each way with `ADJ`. On the expander, R34 is **6.2 kΩ**, so the
  top of the knob (about 2.04 V) stays in the ADS1115's 2.048 V range.
- The Pico has only **three** analog inputs (GP26–GP28), and the ESP32-S3
  firmware maps two. That is why some sensors move to the BMS, unless you
  add the I/O expander.

### 0–10 V outputs (sheet 5)

![0–10 V output schematic](wiring/hvac-ao.svg)

The AO and PWM slots give a 1 kHz PWM signal (the IDF port's AO slots use
the LEDC peripheral; the Pico's use its PWM slices). U40 (Schmitt buffer)
drives a 2-pole RC filter, and U41 amplifies 0…3.3 V to 0…10 V from the
24 V rail. R44 and D40 protect the output.

- A PWM slot used as an output (ESP32: `PWM0`, `PWM1`) takes a duty of
  0…1000, the same as an AO: the variants declare it as
  `output x : pwm @ PWM0`.
- On the ESP32-C6, the PWM pins (GPIO4, GPIO5) are strapping pins: U40's
  high-impedance input keeps them free at reset.
- The output follows the 3.3 V rail (about ±2 %). For damper and valve
  positions this is enough; for a chiller setpoint, check the value at the
  chiller and trim `SP` or the chiller's own scaling.

### Board connections (sheets 6–8)

![ESP32-C6 connections](wiring/hvac-board-esp32c6.svg)

![ESP32-S3 connections](wiring/hvac-board-esp32s3.svg)

![Pico and Pico 2 connections](wiring/hvac-board-pico.svg)

The slot-to-pin maps are the firmware's (see [IO_MAP.md](IO_MAP.md) and
[WIRING.md](WIRING.md)); the interface board just brings each used slot to
its channel circuit. Slots that are not used stay unconnected.

### Field wiring (sheets 9–12)

![ahu_opt field wiring](wiring/hvac-field-ahu_opt.svg)

![rtu field wiring](wiring/hvac-field-rtu.svg)

![fcu field wiring](wiring/hvac-field-fcu.svg)

![chiller2 field wiring](wiring/hvac-field-chiller2.svg)

Each terminal is named after the program point. Which slot it is on
depends on the board: see the allocation tables below.

### The I/O expander

![I/O expander schematic](wiring/hvac-expander.svg)

The rtu and chiller2 need 8 contacts and 8 relays; ahu_opt and chiller2
need 4 analog inputs. The ESP32 boards have 4 field contacts, 4 relays and
2–4 analog inputs, the Pico 3 analog inputs. The **I/O expander** adds two
chips on the board's I2C bus:

| Chip | Gives | Names in a program | Slots |
|---|---|---|---|
| U50 MCP23017, address 0x20 | port A: 8 contact inputs; port B: 8 relay outputs | `XI0`…`XI7`, `XO0`…`XO7` | after the board's own DI and DO |
| U51 ADS1115, address 0x48 | 4 analog inputs, 16 bits, ±2.048 V | `XA0`…`XA3` | after the board's own AI |

**Why I2C chips and not a multiplexer.** An analog multiplexer (CD4051 and
the like) only shares one ADC pin among inputs: it needs three more
select pins, gives no outputs and no contacts, and its switch resistance
and charge injection add errors to a 4–20 mA reading. The two I2C chips
use two pins for everything, they latch their outputs (a relay stays on
between scans), and the ADS1115 has its own reference: its 2.048 V range
is the same on every board, so the counts no longer vary from chip to
chip as an ESP32's ADC does.

Pins (the I2C pins are free on each board, except on the C6):

| Board | SDA | SCL | Notes |
|---|---|---|---|
| ESP32-C6-DevKitC-1 | GPIO15 | GPIO9 | GPIO9 is the BOOT button (DI4): never wired to the field, so the bus can share it; with the expander, DI4 reads false |
| ESP32-S3-DevKitC-1 | GPIO8 | GPIO9 | |
| Pico, Pico 2 | GP0 (pin 1) | GP1 (pin 2) | I2C0 |
| YD-RP2040 | GP0 | GP1 | I2C0 |

How it works:

- **The channel circuits stay the same.** Each contact input's GPIO end
  (sheet 2, after R13) goes to a port A pin instead of the MCU; port B
  drives the relay driver U20 (sheet 3); each 4–20 mA channel's filtered
  signal (sheet 4, after R33/C30 and the D32 clamp) goes to an ADS1115
  input. The 0–10 V outputs stay on the board's own AO and PWM pins
  (sheet 5).
- **The firmware finds it at start-up.** The ESP32-C6, ESP32-S3, Pico,
  Pico 2 and YD-RP2040 firmware look for both chips when they start. Only
  if **both** answer does the board report the extra channels; otherwise
  it gives the I2C pins back and works as before. Install the current
  firmware (**Flash…** in the IDE) to get this.
- **Timing.** Contacts are read every 5 ms; outputs are written as soon
  as the program changes them. The ADS1115 converts one input per 5 ms at
  860 samples per second, so each analog input is new every 20 ms: far
  faster than any HVAC loop needs.
- **Scaling.** 0..1000 = 0..2.048 V, so with the 100 Ω shunt 4 mA = 195,
  20 mA = 977 and 3.6 mA (NAMUR fault) = 176, on every board. The `x`
  variants set `RAW_ZERO`, `RAW_FULL` and `RAW_FAULT` to these. Calibrate
  them as below if you need better than about 0.5 %.

**Faults.** If a chip stops answering (a broken bus, a chip reset), its
inputs read as **failed**: every contact open, every analog input 0,
which the examples treat as a failed sensor or an open safety contact.
The firmware keeps trying, sets the chip up again when it answers, and
rewrites the outputs. When the MCP23017 loses power or resets, its pins
float and U20's input pull-downs turn every relay **off**. One case the
firmware cannot cover: if the bus fails while the MCP23017 stays powered,
its outputs **keep their last state**. So, as with any controller, keep
the safeties (fire, freeze, high pressure, flow) hard-wired in the
equipment, and use the `alarm` output to tell the BMS.

Layout: keep U50 and U51 within about 10 cm of the MCU board's header
(R53 and R54, 33 Ω, slow the edges and take ESD); 4.7 kΩ pull-ups (R50,
R51) give 400 kHz with up to about 100 pF on the bus. The A0–A2 and ADDR
pins are tied to GND for the addresses above. Tie unused ADS1115 inputs to
AGND through 10 kΩ.

The expander parts are in each application's
[bill of materials](#board-tables-and-bills-of-materials) under the
**+ expander** columns (U50, U51, R50–R54, C50–C53).

### Calibrating the analog inputs

The counts in the [field channels table](#field-channels-per-board) are
nominal (the ESP32 ADC's gain varies from chip to chip by several percent;
the ADS1115 on the I/O expander is within about 0.2 %).
On site, for each board:

1. Connect a loop calibrator in place of a transmitter.
2. Source 4.00 mA and read the input's raw count in the IDE's watch list:
   that is `RAW_ZERO`.
3. Source 20.00 mA and read it again: that is `RAW_FULL`.
4. Set `RAW_FAULT` to `RAW_ZERO − (RAW_FULL − RAW_ZERO) × 0.025`: 3.6 mA,
   the NAMUR NE 43 failure limit.
5. Check 12 mA reads mid-range, and that disconnecting the loop sets the
   `…Bad` flag.

The programs use one set of constants for all inputs. If one input is off
by more than the accuracy you need, use its own constants in its `ai()`
call.

### Board tables and bills of materials

The tables below are generated from [tools/hvac-boards.mjs](../tools/hvac-boards.mjs),
which also makes the variants, so the allocation, the programs and the
BOMs always agree. Part numbers are examples; equivalent parts with the
same ratings and approvals can be used. *Verify* stock and approvals
before ordering.

<!-- boards:begin -->
<!-- Generated by tools/hvac-boards.mjs. Do not edit by hand. -->

#### Board matrix

| Application | ESP32-C6 | ESP32-S3 | Pico / Pico 2 | ESP32-C6 + expander | ESP32-S3 + expander | Pico / Pico 2 + expander |
|---|---|---|---|---|---|---|
| **ahu_opt** | **Yes, with a BMS**: Requests, filter and humidity contacts through a BMS | **Reduced**: No outdoor or CO2 sensor: no economizer, supply air at SAT_MIN, design outdoor air (suits hot, humid climates) | **Yes, with a BMS**: CO2 through a BMS (or design outdoor air) | **Full**: Every point on its own channel (contacts, relays and analog inputs on the expander) | **Full**: Every point on its own channel (contacts, relays and analog inputs on the expander) | **Full**: Every point on its own channel (contacts, relays and analog inputs on the expander) |
| **rtu** | **No**: Needs 8 contacts and 8 relays; the board has 4 and 4 | **No**: Needs 8 contacts, 8 relays and 4 analog inputs; the board has 4, 4 and 2 | **Yes, with a BMS**: Humidity through a BMS; maintenance alarm on the on-board LED and the BMS | **Full**: Every point on its own channel (contacts, relays and analog inputs on the expander) | **Full**: Every point on its own channel (contacts, relays and analog inputs on the expander) | **Full**: Every point on its own channel (contacts, relays and analog inputs on the expander) |
| **fcu** | **Yes, with a BMS**: Maintenance alarm through the BMS (no relay) | **Reduced**: No discharge air sensor (no low limit, cooling valve at most 70 %) and no knob (setpoint offset from a BMS) | **Yes, with a BMS**: No local knob: the setpoint offset comes from a BMS | **Full**: Every point on its own channel (contacts, relays and analog inputs on the expander) | **Full**: Every point on its own channel (contacts, relays and analog inputs on the expander) | **Full**: Every point on its own channel (contacts, relays and analog inputs on the expander) |
| **chiller2** | **No**: Needs 6 contacts and 8 relays; the board has 4 and 4 | **No**: Needs 6 contacts, 8 relays and 4 analog inputs; the board has 4, 4 and 2 | **Reduced**: Each chiller's two pumps on one 2-pole relay (no idle tower circulation); wet bulb through a BMS (else condenser water at CW_MAX) | **Full**: Every point on its own channel (contacts, relays and analog inputs on the expander) | **Full**: Every point on its own channel (contacts, relays and analog inputs on the expander) | **Full**: Every point on its own channel (contacts, relays and analog inputs on the expander) |

**Full**: every point on the board. The **+ expander** columns are the same boards with the [I/O expander](#the-io-expander). **Yes, with a BMS**: every function works when a BMS (a gateway on the TinyScan link) writes or reads the points marked BMS; without one, those points use the sequence's fallback. **Reduced**: some functions are lost and their fallbacks apply. **No**: not enough channels.

#### Field channels per board

| Board | Contacts (DI) | Relays (DO) | 4–20 mA (AI) | 0–10 V (AO, PWM) | ADC full scale | `RAW_ZERO` / `RAW_FULL` / `RAW_FAULT` |
|---|---:|---:|---:|---:|---|---|
| ESP32-C6-DevKitC-1 | 4 | 4 | 4 | 4 (2 AO + 2 PWM) | 3.1 V | 129 / 645 / 116 |
| ESP32-S3-DevKitC-1 | 4 | 4 | 2 | 4 (2 AO + 2 PWM) | 3.1 V | 129 / 645 / 116 |
| Raspberry Pi Pico or Pico 2 | 8 | 7 (+ the on-board LED) | 3 | 4 | 3.3 V | 121 / 606 / 109 |
| ESP32-C6-DevKitC-1 with the I/O expander | 8 | 8 | 4 | 4 (2 AO + 2 PWM) | 2.048 V | 195 / 977 / 176 |
| ESP32-S3-DevKitC-1 with the I/O expander | 8 | 8 | 4 | 4 (2 AO + 2 PWM) | 2.048 V | 195 / 977 / 176 |
| Raspberry Pi Pico or Pico 2 with the I/O expander | 8 | 8 | 4 | 4 | 2.048 V | 195 / 977 / 176 |

#### I/O allocation: ahu_opt

| Point | Kind | Field device | ESP32-C6 | ESP32-S3 | Pico / Pico 2 | ESP32-C6 + expander | ESP32-S3 + expander | Pico / Pico 2 + expander |
|---|---|---|---|---|---|---|---|---|
| `occupied` | DI | Time switch or BMS relay contact | DI0 · GPIO18 | DI0 · GPIO4 | DI0 · GP2 (4) | XI0 · GPA0 (21) | XI0 · GPA0 (21) | XI0 · GPA0 (21) |
| `fanProof` | DI | Fan dP switch 20–300 Pa (or the VFD run relay) | DI1 · GPIO19 | DI1 · GPIO5 | DI1 · GP3 (5) | XI1 · GPA1 (22) | XI1 · GPA1 (22) | XI1 · GPA1 (22) |
| `freezeOk` | DI | Freeze-stat, capillary, manual reset, NC | DI2 · GPIO20 | DI2 · GPIO6 | DI2 · GP4 (6) | XI2 · GPA2 (23) | XI2 · GPA2 (23) | XI2 · GPA2 (23) |
| `fireOk` | DI | Fire alarm panel relay, NC (by the fire contractor) | DI3 · GPIO21 | DI3 · GPIO7 | DI3 · GP5 (7) | XI3 · GPA3 (24) | XI3 · GPA3 (24) | XI3 · GPA3 (24) |
| `filterDP` | DI | Filter dP switch 50–500 Pa | BMS | BMS | DI4 · GP6 (9) | XI4 · GPA4 (25) | XI4 · GPA4 (25) | XI4 · GPA4 (25) |
| `pressReq` | DI | Pressure request contact from the VAV system | BMS | BMS | DI5 · GP7 (10) | XI5 · GPA5 (26) | XI5 · GPA5 (26) | XI5 · GPA5 (26) |
| `coolReq` | DI | Cooling request contact from the VAV system | BMS | BMS | DI6 · GP8 (11) | XI6 · GPA6 (27) | XI6 · GPA6 (27) | XI6 · GPA6 (27) |
| `hiRH` | DI | Return air humidistat, 30–90 % RH | BMS | BMS | DI7 · GP9 (12) | XI7 · GPA7 (28) | XI7 · GPA7 (28) | XI7 · GPA7 (28) |
| `satRaw` | AI | Duct temperature transmitter, Pt1000, 4–20 mA, 0–50 °C | AI0 · GPIO0 | AI0 · GPIO1 | AI0 · GP26 (31) | XA0 · AIN0 (4) | XA0 · AIN0 (4) | XA0 · AIN0 (4) |
| `oatRaw` | AI | Outdoor temperature transmitter, 4–20 mA, −40–60 °C, sun shield | AI1 · GPIO1 | BMS | AI1 · GP27 (32) | XA1 · AIN1 (5) | XA1 · AIN1 (5) | XA1 · AIN1 (5) |
| `dspRaw` | AI | Duct static pressure transmitter, 4–20 mA, 0–500 Pa | AI2 · GPIO2 | AI1 · GPIO2 | AI2 · GP28 (34) | XA2 · AIN2 (6) | XA2 · AIN2 (6) | XA2 · AIN2 (6) |
| `co2Raw` | AI | CO2 transmitter, NDIR, 4–20 mA, 0–2000 ppm | AI3 · GPIO3 | BMS | BMS | XA3 · AIN3 (7) | XA3 · AIN3 (7) | XA3 · AIN3 (7) |
| `fanCmd` | DO | VFD run input | DO0 · GPIO22 | DO0 · GPIO15 | DO0 · GP10 (14) | XO0 · GPB0 (1) | XO0 · GPB0 (1) | XO0 · GPB0 (1) |
| `alarm` | DO | Critical alarm to the BMS or a lamp | DO1 · GPIO23 | DO1 · GPIO16 | DO1 · GP11 (15) | XO1 · GPB1 (2) | XO1 · GPB1 (2) | XO1 · GPB1 (2) |
| `maint` | DO | Maintenance alarm to the BMS or a lamp | DO2 · GPIO10 | DO2 · GPIO17 | DO2 · GP12 (16) | XO2 · GPB2 (3) | XO2 · GPB2 (3) | XO2 · GPB2 (3) |
| `heatV` | AO | Heating valve actuator, 0–10 V | AO0 · GPIO6 | AO0 · GPIO39 | AO0 · GP18 (24) | AO0 · GPIO6 | AO0 · GPIO39 | AO0 · GP18 (24) |
| `coolV` | AO | Chilled water valve actuator, 0–10 V | AO1 · GPIO7 | AO1 · GPIO40 | AO1 · GP19 (25) | AO1 · GPIO7 | AO1 · GPIO40 | AO1 · GP19 (25) |
| `oaDamper` | AO | Outdoor air damper actuator, 0–10 V, spring return | PWM0 · GPIO4 (as AO) | PWM0 · GPIO10 (as AO) | AO2 · GP20 (26) | PWM0 · GPIO4 (as AO) | PWM0 · GPIO10 (as AO) | AO2 · GP20 (26) |
| `fanSpeed` | AO | VFD speed reference input, 0–10 V | PWM1 · GPIO5 (as AO) | PWM1 · GPIO11 (as AO) | AO3 · GP21 (27) | PWM1 · GPIO5 (as AO) | PWM1 · GPIO11 (as AO) | AO3 · GP21 (27) |

#### I/O allocation: rtu

| Point | Kind | Field device | ESP32-C6 | ESP32-S3 | Pico / Pico 2 | ESP32-C6 + expander | ESP32-S3 + expander | Pico / Pico 2 + expander |
|---|---|---|---|---|---|---|---|---|
| `occupied` | DI | Time switch or BMS relay contact | — | — | DI0 · GP2 (4) | XI0 · GPA0 (21) | XI0 · GPA0 (21) | XI0 · GPA0 (21) |
| `preOcc` | DI | Optimum start window contact (time switch) | — | — | DI1 · GP3 (5) | XI1 · GPA1 (22) | XI1 · GPA1 (22) | XI1 · GPA1 (22) |
| `fanProof` | DI | Fan dP switch or current switch | — | — | DI2 · GP4 (6) | XI2 · GPA2 (23) | XI2 · GPA2 (23) | XI2 · GPA2 (23) |
| `fireOk` | DI | Duct smoke detector / fire panel relay, NC | — | — | DI3 · GP5 (7) | XI3 · GPA3 (24) | XI3 · GPA3 (24) | XI3 · GPA3 (24) |
| `c1Ok` | DI | Compressor 1 safety chain auxiliary contact, NC | — | — | DI4 · GP6 (9) | XI4 · GPA4 (25) | XI4 · GPA4 (25) | XI4 · GPA4 (25) |
| `c2Ok` | DI | Compressor 2 safety chain auxiliary contact, NC | — | — | DI5 · GP7 (10) | XI5 · GPA5 (26) | XI5 · GPA5 (26) | XI5 · GPA5 (26) |
| `heatOk` | DI | Furnace controller lockout contact, NC | — | — | DI6 · GP8 (11) | XI6 · GPA6 (27) | XI6 · GPA6 (27) | XI6 · GPA6 (27) |
| `filterDP` | DI | Filter dP switch 50–500 Pa | — | — | DI7 · GP9 (12) | XI7 · GPA7 (28) | XI7 · GPA7 (28) | XI7 · GPA7 (28) |
| `ztRaw` | AI | Room temperature transmitter, 4–20 mA, 0–50 °C | — | — | AI0 · GP26 (31) | XA0 · AIN0 (4) | XA0 · AIN0 (4) | XA0 · AIN0 (4) |
| `satRaw` | AI | Duct temperature transmitter, 4–20 mA, 0–80 °C | — | — | AI1 · GP27 (32) | XA1 · AIN1 (5) | XA1 · AIN1 (5) | XA1 · AIN1 (5) |
| `oatRaw` | AI | Outdoor temperature transmitter, 4–20 mA, −40–60 °C | — | — | AI2 · GP28 (34) | XA2 · AIN2 (6) | XA2 · AIN2 (6) | XA2 · AIN2 (6) |
| `rhRaw` | AI | Room humidity transmitter, 4–20 mA, 0–100 % RH | — | — | BMS | XA3 · AIN3 (7) | XA3 · AIN3 (7) | XA3 · AIN3 (7) |
| `fanLo` | DO | Fan low-speed contactor coil, 24 V AC | — | — | DO0 · GP10 (14) | XO0 · GPB0 (1) | XO0 · GPB0 (1) | XO0 · GPB0 (1) |
| `fanHi` | DO | Fan high-speed contactor coil, 24 V AC | — | — | DO1 · GP11 (15) | XO1 · GPB1 (2) | XO1 · GPB1 (2) | XO1 · GPB1 (2) |
| `comp1` | DO | Compressor 1 contactor coil, 24 V AC | — | — | DO2 · GP12 (16) | XO2 · GPB2 (3) | XO2 · GPB2 (3) | XO2 · GPB2 (3) |
| `comp2` | DO | Compressor 2 contactor coil, 24 V AC | — | — | DO3 · GP13 (17) | XO3 · GPB3 (4) | XO3 · GPB3 (4) | XO3 · GPB3 (4) |
| `heat1` | DO | Furnace W1 (low fire) input | — | — | DO4 · GP14 (19) | XO4 · GPB4 (5) | XO4 · GPB4 (5) | XO4 · GPB4 (5) |
| `heat2` | DO | Furnace W2 (high fire) input | — | — | DO5 · GP15 (20) | XO5 · GPB5 (6) | XO5 · GPB5 (6) | XO5 · GPB5 (6) |
| `alarm` | DO | Critical alarm to the BMS or a lamp | — | — | DO6 · GP16 (21) | XO6 · GPB6 (7) | XO6 · GPB6 (7) | XO6 · GPB6 (7) |
| `maint` | DO | Maintenance alarm to the BMS or a lamp | — | — | DO7 · GP25 (on-board LED) | XO7 · GPB7 (8) | XO7 · GPB7 (8) | XO7 · GPB7 (8) |
| `oaDamper` | AO | Economizer damper actuator, 0–10 V, spring return | — | — | AO0 · GP18 (24) | AO0 · GPIO6 | AO0 · GPIO39 | AO0 · GP18 (24) |

#### I/O allocation: fcu

| Point | Kind | Field device | ESP32-C6 | ESP32-S3 | Pico / Pico 2 | ESP32-C6 + expander | ESP32-S3 + expander | Pico / Pico 2 + expander |
|---|---|---|---|---|---|---|---|---|
| `sched` | DI | Time switch or BMS relay contact | DI0 · GPIO18 | DI0 · GPIO4 | DI0 · GP2 (4) | XI0 · GPA0 (21) | XI0 · GPA0 (21) | XI0 · GPA0 (21) |
| `present` | DI | Occupancy sensor (PIR), relay output | DI1 · GPIO19 | DI1 · GPIO5 | DI1 · GP3 (5) | XI1 · GPA1 (22) | XI1 · GPA1 (22) | XI1 · GPA1 (22) |
| `winShut` | DI | Window contact (reed), NC | DI2 · GPIO20 | DI2 · GPIO6 | DI2 · GP4 (6) | XI2 · GPA2 (23) | XI2 · GPA2 (23) | XI2 · GPA2 (23) |
| `drainOk` | DI | Condensate float switch, NC | DI3 · GPIO21 | DI3 · GPIO7 | DI3 · GP5 (7) | XI3 · GPA3 (24) | XI3 · GPA3 (24) | XI3 · GPA3 (24) |
| `rtRaw` | AI | Room temperature transmitter, 4–20 mA, 0–50 °C | AI0 · GPIO0 | AI0 · GPIO1 | AI0 · GP26 (31) | XA0 · AIN0 (4) | XA0 · AIN0 (4) | XA0 · AIN0 (4) |
| `adjRaw` | AI (pot) | Setpoint knob, 10 kΩ linear potentiometer | AI1 · GPIO1 | BMS | BMS | XA1 · AIN1 (5) | XA1 · AIN1 (5) | XA1 · AIN1 (5) |
| `datRaw` | AI | Discharge air temperature transmitter, 4–20 mA, 0–50 °C | AI2 · GPIO2 | BMS | AI1 · GP27 (32) | XA2 · AIN2 (6) | XA2 · AIN2 (6) | XA2 · AIN2 (6) |
| `rhRaw` | AI | Room humidity transmitter, 4–20 mA, 0–100 % RH | AI3 · GPIO3 | AI1 · GPIO2 | AI2 · GP28 (34) | XA3 · AIN3 (7) | XA3 · AIN3 (7) | XA3 · AIN3 (7) |
| `fan1` | DO | Fan speed 1 (motor tap, via the unit's relay) | DO0 · GPIO22 | DO0 · GPIO15 | DO0 · GP10 (14) | XO0 · GPB0 (1) | XO0 · GPB0 (1) | XO0 · GPB0 (1) |
| `fan2` | DO | Fan speed 2 | DO1 · GPIO23 | DO1 · GPIO16 | DO1 · GP11 (15) | XO1 · GPB1 (2) | XO1 · GPB1 (2) | XO1 · GPB1 (2) |
| `fan3` | DO | Fan speed 3 | DO2 · GPIO10 | DO2 · GPIO17 | DO2 · GP12 (16) | XO2 · GPB2 (3) | XO2 · GPB2 (3) | XO2 · GPB2 (3) |
| `alarm` | DO | Critical alarm to the BMS or a lamp | DO3 · GPIO11 | DO3 · GPIO18 | DO3 · GP13 (17) | XO3 · GPB3 (4) | XO3 · GPB3 (4) | XO3 · GPB3 (4) |
| `maint` | DO | Maintenance alarm to the BMS or a lamp | BMS | BMS | DO4 · GP14 (19) | XO4 · GPB4 (5) | XO4 · GPB4 (5) | XO4 · GPB4 (5) |
| `heatV` | AO | Hot water valve actuator, 0–10 V (4-pipe only) | AO0 · GPIO6 | AO0 · GPIO39 | AO0 · GP18 (24) | AO0 · GPIO6 | AO0 · GPIO39 | AO0 · GP18 (24) |
| `coolV` | AO | Chilled water valve actuator, 0–10 V | AO1 · GPIO7 | AO1 · GPIO40 | AO1 · GP19 (25) | AO1 · GPIO7 | AO1 · GPIO40 | AO1 · GP19 (25) |
| `ecFan` | AO | EC fan speed input, 0–10 V (EC units only) | PWM0 · GPIO4 (as AO) | PWM0 · GPIO10 (as AO) | AO2 · GP20 (26) | PWM0 · GPIO4 (as AO) | PWM0 · GPIO10 (as AO) | AO2 · GP20 (26) |

#### I/O allocation: chiller2

| Point | Kind | Field device | ESP32-C6 | ESP32-S3 | Pico / Pico 2 | ESP32-C6 + expander | ESP32-S3 + expander | Pico / Pico 2 + expander |
|---|---|---|---|---|---|---|---|---|
| `enable` | DI | Plant enable: time switch or BMS relay contact | — | — | DI0 · GP2 (4) | XI0 · GPA0 (21) | XI0 · GPA0 (21) | XI0 · GPA0 (21) |
| `ch1Ok` | DI | Chiller 1 common alarm relay, NC | — | — | DI1 · GP3 (5) | XI1 · GPA1 (22) | XI1 · GPA1 (22) | XI1 · GPA1 (22) |
| `ch2Ok` | DI | Chiller 2 common alarm relay, NC | — | — | DI2 · GP4 (6) | XI2 · GPA2 (23) | XI2 · GPA2 (23) | XI2 · GPA2 (23) |
| `chwFlow` | DI | Chilled water paddle flow switch | — | — | DI3 · GP5 (7) | XI3 · GPA3 (24) | XI3 · GPA3 (24) | XI3 · GPA3 (24) |
| `cwFlow` | DI | Condenser water paddle flow switch | — | — | DI4 · GP6 (9) | XI4 · GPA4 (25) | XI4 · GPA4 (25) | XI4 · GPA4 (25) |
| `chwReq` | DI | Chilled water request contact from the BMS | — | — | DI5 · GP7 (10) | XI5 · GPA5 (26) | XI5 · GPA5 (26) | XI5 · GPA5 (26) |
| `supRaw` | AI | Immersion temperature transmitter, 4–20 mA, 0–30 °C, thermowell | — | — | AI0 · GP26 (31) | XA0 · AIN0 (4) | XA0 · AIN0 (4) | XA0 · AIN0 (4) |
| `retRaw` | AI | Immersion temperature transmitter, 4–20 mA, 0–30 °C, thermowell | — | — | AI1 · GP27 (32) | XA1 · AIN1 (5) | XA1 · AIN1 (5) | XA1 · AIN1 (5) |
| `cwsRaw` | AI | Immersion temperature transmitter, 4–20 mA, 0–50 °C, thermowell | — | — | AI2 · GP28 (34) | XA2 · AIN2 (6) | XA2 · AIN2 (6) | XA2 · AIN2 (6) |
| `wbRaw` | AI | Outdoor temperature and humidity transmitter with wet bulb output, 4–20 mA | — | — | BMS | XA3 · AIN3 (7) | XA3 · AIN3 (7) | XA3 · AIN3 (7) |
| `ch1` | DO | Chiller 1 remote start/stop input | — | — | DO0 · GP10 (14) | XO0 · GPB0 (1) | XO0 · GPB0 (1) | XO0 · GPB0 (1) |
| `ch2` | DO | Chiller 2 remote start/stop input | — | — | DO1 · GP11 (15) | XO1 · GPB1 (2) | XO1 · GPB1 (2) | XO1 · GPB1 (2) |
| `chwp1` | DO | Chilled water pump 1 starter coil | — | — | DO2 · GP12 (16) | XO2 · GPB2 (3) | XO2 · GPB2 (3) | XO2 · GPB2 (3) |
| `chwp2` | DO | Chilled water pump 2 starter coil | — | — | DO3 · GP13 (17) | XO3 · GPB3 (4) | XO3 · GPB3 (4) | XO3 · GPB3 (4) |
| `cwp1` | DO | Condenser water pump 1 starter coil | — | — | with chwp1 | XO4 · GPB4 (5) | XO4 · GPB4 (5) | XO4 · GPB4 (5) |
| `cwp2` | DO | Condenser water pump 2 starter coil | — | — | with chwp2 | XO5 · GPB5 (6) | XO5 · GPB5 (6) | XO5 · GPB5 (6) |
| `towerFan` | DO | Cooling tower VFD run input | — | — | DO4 · GP14 (19) | XO6 · GPB6 (7) | XO6 · GPB6 (7) | XO6 · GPB6 (7) |
| `alarm` | DO | Common alarm to the BMS or a lamp | — | — | DO5 · GP15 (20) | XO7 · GPB7 (8) | XO7 · GPB7 (8) | XO7 · GPB7 (8) |
| `spOut` | AO | Chiller setpoint input, 0–10 V (both chillers in parallel) | — | — | AO0 · GP18 (24) | AO0 · GPIO6 | AO0 · GPIO39 | AO0 · GP18 (24) |
| `towerV` | AO | Cooling tower VFD speed reference, 0–10 V | — | — | AO1 · GP19 (25) | AO1 · GPIO7 | AO1 · GPIO40 | AO1 · GP19 (25) |
| `bypassV` | AO | Tower bypass valve actuator, 0–10 V | — | — | AO2 · GP20 (26) | PWM0 · GPIO4 (as AO) | PWM0 · GPIO10 (as AO) | AO2 · GP20 (26) |
| `loadOut` | AO | Plant load to the BMS, 0–10 V | — | — | AO3 · GP21 (27) | PWM1 · GPIO5 (as AO) | PWM1 · GPIO11 (as AO) | AO3 · GP21 (27) |

#### Bill of materials: ahu_opt

Quantities per board. Refs are those on the schematic sheets; a channel circuit is drawn once, so number each further channel's parts in a series of its own (DI1: U11, R14…).

| Ref | Description | Example part | ESP32-C6 | ESP32-S3 | Pico / Pico 2 | ESP32-C6 + expander | ESP32-S3 + expander | Pico / Pico 2 + expander |
|---|---|---|---:|---:|---:|---:|---:|---:|
| A1 | MCU board | Espressif ESP32-C6-DevKitC-1-N8; Espressif ESP32-S3-DevKitC-1-N8R8; Raspberry Pi Pico (RP2040) or Pico 2 (RP2350), no W; Espressif ESP32-C6-DevKitC-1-N8; Espressif ESP32-S3-DevKitC-1-N8R8; Raspberry Pi Pico (RP2040) or Pico 2 (RP2350), no W | 1 | 1 | 1 | 1 | 1 | 1 |
| PS1 | 24 V DC power supply, DIN rail, NEC Class 2 / LPS, UL 62368-1 or UL 61010-1, CE | Mean Well HDR-30-24 (24 V 1.5 A) or equal | 1 | 1 | 1 | 1 | 1 | 1 |
| F1 | Fuse 1 A time-lag, UL 248-14 | Littelfuse 0452001.MRL (NANO² 452) | 1 | 1 | 1 | 1 | 1 | 1 |
| D1 | Reverse polarity diode, Schottky 40 V 3 A | SS34 (SMC) | 1 | 1 | 1 | 1 | 1 | 1 |
| L1 | Common-mode choke, ≥ 1 A, ≥ 1 mH | Würth WE-CMB series or equal | 1 | 1 | 1 | 1 | 1 | 1 |
| D2 | TVS 33 V, 600 W, unidirectional | Littelfuse SMBJ33A | 1 | 1 | 1 | 1 | 1 | 1 |
| C1 | Electrolytic 100 µF 50 V, 105 °C | Panasonic EEU-FR1H101 | 1 | 1 | 1 | 1 | 1 | 1 |
| C2, C4 | Ceramic 1 µF 50 V X7R 1206 |  | 2 | 2 | 2 | 2 | 2 | 2 |
| U1 | DC/DC converter 24 V → 5 V 1 A, UL 62368-1 | RECOM R-78E5.0-1.0 | 1 | 1 | 1 | 1 | 1 | 1 |
| C3 | Ceramic 10 µF 25 V X5R 1206 |  | 1 | 1 | 1 | 1 | 1 | 1 |
| D3 | Schottky 40 V 1 A (Pico VSYS OR-ing) | SS14 (SMA) | 0 | 0 | 1 | 0 | 0 | 1 |
| LED1, R1 | Power LED green + 10 kΩ |  | 1 | 1 | 1 | 1 | 1 | 1 |
| R2, C5 | Functional earth: 1 MΩ 0.25 W + 4.7 nF 1 kV |  | 1 | 1 | 1 | 1 | 1 | 1 |
| F2 | PTC 0.2 A 60 V, contact wetting supply | Bourns MF-R020 | 1 | 1 | 1 | 1 | 1 | 1 |
| J | Plug-in terminal blocks 5.08 mm, UL 1059 (300 V, 10 A), per position | Phoenix Contact MSTB 2,5/..-ST-5,08 + MSTBA 2,5/..-G-5,08 | 33 | 29 | 39 | 41 | 41 | 41 |
| PCB | FR-4, UL 94 V-0, UL 796 recognized, 4 layers (solid ground plane) |  | 1 | 1 | 1 | 1 | 1 | 1 |
| ENC | DIN-rail enclosure, UL 94 V-0, IP20 inside a panel | Phoenix Contact ME-MAX or BC series, or equal | 1 | 1 | 1 | 1 | 1 | 1 |
| U10 | Optocoupler, 5 kV, UL 1577 / VDE | Lite-On LTV-817 | 4 | 4 | 8 | 8 | 8 | 8 |
| R10 | 4.7 kΩ 0.25 W 1206 (LED current, about 5 mA at 24 V) |  | 4 | 4 | 8 | 8 | 8 | 8 |
| R11 | 22 kΩ 0.125 W (across the LED: ignores leakage) |  | 4 | 4 | 8 | 8 | 8 | 8 |
| D11 | 1N4148W (reverse protection of the LED) |  | 4 | 4 | 8 | 8 | 8 | 8 |
| D10 | TVS 33 V 400 W | Littelfuse SMAJ33A | 4 | 4 | 8 | 8 | 8 | 8 |
| R12, R13 | 10 kΩ pull-up to 3V3 + 1 kΩ series to the GPIO |  | 8 | 8 | 16 | 16 | 16 | 16 |
| C10 | 100 nF 50 V X7R (debounce, ESD) |  | 4 | 4 | 8 | 8 | 8 | 8 |
| U20 | Relay driver, 8 channels, 3.3 V inputs, built-in clamp diodes and input pull-downs | Toshiba TBD62083APG (DIP-18) or TBD62083AFWG | 1 | 1 | 1 | 1 | 1 | 1 |
| K20… | Relay 1 NO 12 A 250 V AC, 24 V DC coil, reinforced insulation, UL 508 / ENEC | Omron G2RL-1A DC24 | 3 | 3 | 3 | 3 | 3 | 3 |
| RV20… | Varistor across the contact (24 V AC loads; S07K275 for 230 V AC) | TDK S07K30 | 3 | 3 | 3 | 3 | 3 | 3 |
| LD20…, R20… | Relay LED + 4.7 kΩ across the coil |  | 3 | 3 | 3 | 3 | 3 | 3 |
| Q30 | NPN 80 V 1 A, SOT-223 (loop supply limiter, pass) | Nexperia BCP56 | 4 | 2 | 3 | 4 | 4 | 4 |
| Q31 | NPN 65 V (loop supply limiter, sense) | Nexperia BC846B | 4 | 2 | 3 | 4 | 4 | 4 |
| R31, R30 | 22 Ω (limit about 30 mA) + 4.7 kΩ (bias) |  | 8 | 4 | 6 | 8 | 8 | 8 |
| R32 | Shunt 100 Ω 0.1 % 25 ppm/K 0.25 W | Vishay TNPW1206 series | 4 | 2 | 3 | 4 | 4 | 4 |
| R33, C30 (R35, C31) | 10 kΩ + 100 nF C0G/X7R (ADC filter, 1 ms) |  | 8 | 4 | 6 | 8 | 8 | 8 |
| D32 (D34) | Dual Schottky clamp to 3V3 and GND | Nexperia BAT54S | 4 | 2 | 3 | 4 | 4 | 4 |
| D30, D31 | TVS 30 V 400 W (signal and loop terminals) | Littelfuse SMAJ30A | 8 | 4 | 6 | 8 | 8 | 8 |
| U40 | Dual Schmitt buffer, 3.3 V (isolates the PWM pin: no load on strapping pins) | TI SN74LVC2G17DBVR | 2 | 2 | 2 | 2 | 2 | 2 |
| U41 | Dual op-amp, 3–30 V, −40…125 °C | TI LM2904BIDR | 2 | 2 | 2 | 2 | 2 | 2 |
| R40, R41, C40, C41 | 2-pole filter: 2 × 10 kΩ + 2 × 1 µF X7R |  | 16 | 16 | 16 | 16 | 16 | 16 |
| R42, R43 | Gain: 20.0 kΩ + 9.76 kΩ 0.1 % (gain 3.05: 3.3 V → 10 V) |  | 8 | 8 | 8 | 8 | 8 | 8 |
| R44 | 100 Ω output resistor |  | 4 | 4 | 4 | 4 | 4 | 4 |
| D40 | TVS 15 V 400 W (output terminal) | Littelfuse SMAJ15A | 4 | 4 | 4 | 4 | 4 | 4 |
| C20, C42… | 100 nF decoupling per IC |  | 5 | 5 | 5 | 5 | 5 | 5 |
| U50 | I/O expander, 16 bits, I2C, 3.3 V (address 0x20) | Microchip MCP23017-E/SO | 0 | 0 | 0 | 1 | 1 | 1 |
| U51 | ADC 16 bits, 4 inputs, I2C, internal reference (address 0x48) | TI ADS1115IDGSR | 0 | 0 | 0 | 1 | 1 | 1 |
| R50, R51 | 4.7 kΩ I2C pull-ups (SDA, SCL) |  | 0 | 0 | 0 | 2 | 2 | 2 |
| R52, C52 | MCP23017 RESET: 10 kΩ pull-up + 100 nF (power-on reset) |  | 0 | 0 | 0 | 2 | 2 | 2 |
| R53, R54 | 33 Ω in SDA and SCL at the MCU (edge rate, ESD) |  | 0 | 0 | 0 | 2 | 2 | 2 |
| C50, C51, C53 | 100 nF decoupling + 1 µF bulk at U50/U51 |  | 0 | 0 | 0 | 3 | 3 | 3 |

Field devices (quantity per board; a point through the BMS needs no device on this controller):

| Point | Device | ESP32-C6 | ESP32-S3 | Pico / Pico 2 | ESP32-C6 + expander | ESP32-S3 + expander | Pico / Pico 2 + expander |
|---|---|---:|---:|---:|---:|---:|---:|
| `occupied` | Time switch or BMS relay contact | 1 | 1 | 1 | 1 | 1 | 1 |
| `fanProof` | Fan dP switch 20–300 Pa (or the VFD run relay) | 1 | 1 | 1 | 1 | 1 | 1 |
| `freezeOk` | Freeze-stat, capillary, manual reset, NC | 1 | 1 | 1 | 1 | 1 | 1 |
| `fireOk` | Fire alarm panel relay, NC (by the fire contractor) | 1 | 1 | 1 | 1 | 1 | 1 |
| `filterDP` | Filter dP switch 50–500 Pa | 0 | 0 | 1 | 1 | 1 | 1 |
| `pressReq` | Pressure request contact from the VAV system | 0 | 0 | 1 | 1 | 1 | 1 |
| `coolReq` | Cooling request contact from the VAV system | 0 | 0 | 1 | 1 | 1 | 1 |
| `hiRH` | Return air humidistat, 30–90 % RH | 0 | 0 | 1 | 1 | 1 | 1 |
| `satRaw` | Duct temperature transmitter, Pt1000, 4–20 mA, 0–50 °C | 1 | 1 | 1 | 1 | 1 | 1 |
| `oatRaw` | Outdoor temperature transmitter, 4–20 mA, −40–60 °C, sun shield | 1 | 0 | 1 | 1 | 1 | 1 |
| `dspRaw` | Duct static pressure transmitter, 4–20 mA, 0–500 Pa | 1 | 1 | 1 | 1 | 1 | 1 |
| `co2Raw` | CO2 transmitter, NDIR, 4–20 mA, 0–2000 ppm | 1 | 0 | 0 | 1 | 1 | 1 |
| `fanCmd` | VFD run input | 1 | 1 | 1 | 1 | 1 | 1 |
| `alarm` | Critical alarm to the BMS or a lamp | 1 | 1 | 1 | 1 | 1 | 1 |
| `maint` | Maintenance alarm to the BMS or a lamp | 1 | 1 | 1 | 1 | 1 | 1 |
| `heatV` | Heating valve actuator, 0–10 V | 1 | 1 | 1 | 1 | 1 | 1 |
| `coolV` | Chilled water valve actuator, 0–10 V | 1 | 1 | 1 | 1 | 1 | 1 |
| `oaDamper` | Outdoor air damper actuator, 0–10 V, spring return | 1 | 1 | 1 | 1 | 1 | 1 |
| `fanSpeed` | VFD speed reference input, 0–10 V | 1 | 1 | 1 | 1 | 1 | 1 |

#### Bill of materials: rtu

Quantities per board. Refs are those on the schematic sheets; a channel circuit is drawn once, so number each further channel's parts in a series of its own (DI1: U11, R14…).

| Ref | Description | Example part | Pico / Pico 2 | ESP32-C6 + expander | ESP32-S3 + expander | Pico / Pico 2 + expander |
|---|---|---|---:|---:|---:|---:|
| A1 | MCU board | Raspberry Pi Pico (RP2040) or Pico 2 (RP2350), no W; Espressif ESP32-C6-DevKitC-1-N8; Espressif ESP32-S3-DevKitC-1-N8R8; Raspberry Pi Pico (RP2040) or Pico 2 (RP2350), no W | 1 | 1 | 1 | 1 |
| PS1 | 24 V DC power supply, DIN rail, NEC Class 2 / LPS, UL 62368-1 or UL 61010-1, CE | Mean Well HDR-30-24 (24 V 1.5 A) or equal | 1 | 1 | 1 | 1 |
| F1 | Fuse 1 A time-lag, UL 248-14 | Littelfuse 0452001.MRL (NANO² 452) | 1 | 1 | 1 | 1 |
| D1 | Reverse polarity diode, Schottky 40 V 3 A | SS34 (SMC) | 1 | 1 | 1 | 1 |
| L1 | Common-mode choke, ≥ 1 A, ≥ 1 mH | Würth WE-CMB series or equal | 1 | 1 | 1 | 1 |
| D2 | TVS 33 V, 600 W, unidirectional | Littelfuse SMBJ33A | 1 | 1 | 1 | 1 |
| C1 | Electrolytic 100 µF 50 V, 105 °C | Panasonic EEU-FR1H101 | 1 | 1 | 1 | 1 |
| C2, C4 | Ceramic 1 µF 50 V X7R 1206 |  | 2 | 2 | 2 | 2 |
| U1 | DC/DC converter 24 V → 5 V 1 A, UL 62368-1 | RECOM R-78E5.0-1.0 | 1 | 1 | 1 | 1 |
| C3 | Ceramic 10 µF 25 V X5R 1206 |  | 1 | 1 | 1 | 1 |
| D3 | Schottky 40 V 1 A (Pico VSYS OR-ing) | SS14 (SMA) | 1 | 0 | 0 | 1 |
| LED1, R1 | Power LED green + 10 kΩ |  | 1 | 1 | 1 | 1 |
| R2, C5 | Functional earth: 1 MΩ 0.25 W + 4.7 nF 1 kV |  | 1 | 1 | 1 | 1 |
| F2 | PTC 0.2 A 60 V, contact wetting supply | Bourns MF-R020 | 1 | 1 | 1 | 1 |
| J | Plug-in terminal blocks 5.08 mm, UL 1059 (300 V, 10 A), per position | Phoenix Contact MSTB 2,5/..-ST-5,08 + MSTBA 2,5/..-G-5,08 | 41 | 45 | 45 | 45 |
| PCB | FR-4, UL 94 V-0, UL 796 recognized, 4 layers (solid ground plane) |  | 1 | 1 | 1 | 1 |
| ENC | DIN-rail enclosure, UL 94 V-0, IP20 inside a panel | Phoenix Contact ME-MAX or BC series, or equal | 1 | 1 | 1 | 1 |
| U10 | Optocoupler, 5 kV, UL 1577 / VDE | Lite-On LTV-817 | 8 | 8 | 8 | 8 |
| R10 | 4.7 kΩ 0.25 W 1206 (LED current, about 5 mA at 24 V) |  | 8 | 8 | 8 | 8 |
| R11 | 22 kΩ 0.125 W (across the LED: ignores leakage) |  | 8 | 8 | 8 | 8 |
| D11 | 1N4148W (reverse protection of the LED) |  | 8 | 8 | 8 | 8 |
| D10 | TVS 33 V 400 W | Littelfuse SMAJ33A | 8 | 8 | 8 | 8 |
| R12, R13 | 10 kΩ pull-up to 3V3 + 1 kΩ series to the GPIO |  | 16 | 16 | 16 | 16 |
| C10 | 100 nF 50 V X7R (debounce, ESD) |  | 8 | 8 | 8 | 8 |
| U20 | Relay driver, 8 channels, 3.3 V inputs, built-in clamp diodes and input pull-downs | Toshiba TBD62083APG (DIP-18) or TBD62083AFWG | 1 | 1 | 1 | 1 |
| K20… | Relay 1 NO 12 A 250 V AC, 24 V DC coil, reinforced insulation, UL 508 / ENEC | Omron G2RL-1A DC24 | 7 | 8 | 8 | 8 |
| RV20… | Varistor across the contact (24 V AC loads; S07K275 for 230 V AC) | TDK S07K30 | 7 | 8 | 8 | 8 |
| LD20…, R20… | Relay LED + 4.7 kΩ across the coil |  | 7 | 8 | 8 | 8 |
| Q30 | NPN 80 V 1 A, SOT-223 (loop supply limiter, pass) | Nexperia BCP56 | 3 | 4 | 4 | 4 |
| Q31 | NPN 65 V (loop supply limiter, sense) | Nexperia BC846B | 3 | 4 | 4 | 4 |
| R31, R30 | 22 Ω (limit about 30 mA) + 4.7 kΩ (bias) |  | 6 | 8 | 8 | 8 |
| R32 | Shunt 100 Ω 0.1 % 25 ppm/K 0.25 W | Vishay TNPW1206 series | 3 | 4 | 4 | 4 |
| R33, C30 (R35, C31) | 10 kΩ + 100 nF C0G/X7R (ADC filter, 1 ms) |  | 6 | 8 | 8 | 8 |
| D32 (D34) | Dual Schottky clamp to 3V3 and GND | Nexperia BAT54S | 3 | 4 | 4 | 4 |
| D30, D31 | TVS 30 V 400 W (signal and loop terminals) | Littelfuse SMAJ30A | 6 | 8 | 8 | 8 |
| U40 | Dual Schmitt buffer, 3.3 V (isolates the PWM pin: no load on strapping pins) | TI SN74LVC2G17DBVR | 1 | 1 | 1 | 1 |
| U41 | Dual op-amp, 3–30 V, −40…125 °C | TI LM2904BIDR | 1 | 1 | 1 | 1 |
| R40, R41, C40, C41 | 2-pole filter: 2 × 10 kΩ + 2 × 1 µF X7R |  | 4 | 4 | 4 | 4 |
| R42, R43 | Gain: 20.0 kΩ + 9.76 kΩ 0.1 % (gain 3.05: 3.3 V → 10 V) |  | 2 | 2 | 2 | 2 |
| R44 | 100 Ω output resistor |  | 1 | 1 | 1 | 1 |
| D40 | TVS 15 V 400 W (output terminal) | Littelfuse SMAJ15A | 1 | 1 | 1 | 1 |
| C20, C42… | 100 nF decoupling per IC |  | 3 | 3 | 3 | 3 |
| U50 | I/O expander, 16 bits, I2C, 3.3 V (address 0x20) | Microchip MCP23017-E/SO | 0 | 1 | 1 | 1 |
| U51 | ADC 16 bits, 4 inputs, I2C, internal reference (address 0x48) | TI ADS1115IDGSR | 0 | 1 | 1 | 1 |
| R50, R51 | 4.7 kΩ I2C pull-ups (SDA, SCL) |  | 0 | 2 | 2 | 2 |
| R52, C52 | MCP23017 RESET: 10 kΩ pull-up + 100 nF (power-on reset) |  | 0 | 2 | 2 | 2 |
| R53, R54 | 33 Ω in SDA and SCL at the MCU (edge rate, ESD) |  | 0 | 2 | 2 | 2 |
| C50, C51, C53 | 100 nF decoupling + 1 µF bulk at U50/U51 |  | 0 | 3 | 3 | 3 |

Field devices (quantity per board; a point through the BMS needs no device on this controller):

| Point | Device | Pico / Pico 2 | ESP32-C6 + expander | ESP32-S3 + expander | Pico / Pico 2 + expander |
|---|---|---:|---:|---:|---:|
| `occupied` | Time switch or BMS relay contact | 1 | 1 | 1 | 1 |
| `preOcc` | Optimum start window contact (time switch) | 1 | 1 | 1 | 1 |
| `fanProof` | Fan dP switch or current switch | 1 | 1 | 1 | 1 |
| `fireOk` | Duct smoke detector / fire panel relay, NC | 1 | 1 | 1 | 1 |
| `c1Ok` | Compressor 1 safety chain auxiliary contact, NC | 1 | 1 | 1 | 1 |
| `c2Ok` | Compressor 2 safety chain auxiliary contact, NC | 1 | 1 | 1 | 1 |
| `heatOk` | Furnace controller lockout contact, NC | 1 | 1 | 1 | 1 |
| `filterDP` | Filter dP switch 50–500 Pa | 1 | 1 | 1 | 1 |
| `ztRaw` | Room temperature transmitter, 4–20 mA, 0–50 °C | 1 | 1 | 1 | 1 |
| `satRaw` | Duct temperature transmitter, 4–20 mA, 0–80 °C | 1 | 1 | 1 | 1 |
| `oatRaw` | Outdoor temperature transmitter, 4–20 mA, −40–60 °C | 1 | 1 | 1 | 1 |
| `rhRaw` | Room humidity transmitter, 4–20 mA, 0–100 % RH | 0 | 1 | 1 | 1 |
| `fanLo` | Fan low-speed contactor coil, 24 V AC | 1 | 1 | 1 | 1 |
| `fanHi` | Fan high-speed contactor coil, 24 V AC | 1 | 1 | 1 | 1 |
| `comp1` | Compressor 1 contactor coil, 24 V AC | 1 | 1 | 1 | 1 |
| `comp2` | Compressor 2 contactor coil, 24 V AC | 1 | 1 | 1 | 1 |
| `heat1` | Furnace W1 (low fire) input | 1 | 1 | 1 | 1 |
| `heat2` | Furnace W2 (high fire) input | 1 | 1 | 1 | 1 |
| `alarm` | Critical alarm to the BMS or a lamp | 1 | 1 | 1 | 1 |
| `maint` | Maintenance alarm to the BMS or a lamp | 1 | 1 | 1 | 1 |
| `oaDamper` | Economizer damper actuator, 0–10 V, spring return | 1 | 1 | 1 | 1 |

#### Bill of materials: fcu

Quantities per board. Refs are those on the schematic sheets; a channel circuit is drawn once, so number each further channel's parts in a series of its own (DI1: U11, R14…).

| Ref | Description | Example part | ESP32-C6 | ESP32-S3 | Pico / Pico 2 | ESP32-C6 + expander | ESP32-S3 + expander | Pico / Pico 2 + expander |
|---|---|---|---:|---:|---:|---:|---:|---:|
| A1 | MCU board | Espressif ESP32-C6-DevKitC-1-N8; Espressif ESP32-S3-DevKitC-1-N8R8; Raspberry Pi Pico (RP2040) or Pico 2 (RP2350), no W; Espressif ESP32-C6-DevKitC-1-N8; Espressif ESP32-S3-DevKitC-1-N8R8; Raspberry Pi Pico (RP2040) or Pico 2 (RP2350), no W | 1 | 1 | 1 | 1 | 1 | 1 |
| PS1 | 24 V DC power supply, DIN rail, NEC Class 2 / LPS, UL 62368-1 or UL 61010-1, CE | Mean Well HDR-30-24 (24 V 1.5 A) or equal | 1 | 1 | 1 | 1 | 1 | 1 |
| F1 | Fuse 1 A time-lag, UL 248-14 | Littelfuse 0452001.MRL (NANO² 452) | 1 | 1 | 1 | 1 | 1 | 1 |
| D1 | Reverse polarity diode, Schottky 40 V 3 A | SS34 (SMC) | 1 | 1 | 1 | 1 | 1 | 1 |
| L1 | Common-mode choke, ≥ 1 A, ≥ 1 mH | Würth WE-CMB series or equal | 1 | 1 | 1 | 1 | 1 | 1 |
| D2 | TVS 33 V, 600 W, unidirectional | Littelfuse SMBJ33A | 1 | 1 | 1 | 1 | 1 | 1 |
| C1 | Electrolytic 100 µF 50 V, 105 °C | Panasonic EEU-FR1H101 | 1 | 1 | 1 | 1 | 1 | 1 |
| C2, C4 | Ceramic 1 µF 50 V X7R 1206 |  | 2 | 2 | 2 | 2 | 2 | 2 |
| U1 | DC/DC converter 24 V → 5 V 1 A, UL 62368-1 | RECOM R-78E5.0-1.0 | 1 | 1 | 1 | 1 | 1 | 1 |
| C3 | Ceramic 10 µF 25 V X5R 1206 |  | 1 | 1 | 1 | 1 | 1 | 1 |
| D3 | Schottky 40 V 1 A (Pico VSYS OR-ing) | SS14 (SMA) | 0 | 0 | 1 | 0 | 0 | 1 |
| LED1, R1 | Power LED green + 10 kΩ |  | 1 | 1 | 1 | 1 | 1 | 1 |
| R2, C5 | Functional earth: 1 MΩ 0.25 W + 4.7 nF 1 kV |  | 1 | 1 | 1 | 1 | 1 | 1 |
| F2 | PTC 0.2 A 60 V, contact wetting supply | Bourns MF-R020 | 1 | 1 | 1 | 1 | 1 | 1 |
| J | Plug-in terminal blocks 5.08 mm, UL 1059 (300 V, 10 A), per position | Phoenix Contact MSTB 2,5/..-ST-5,08 + MSTBA 2,5/..-G-5,08 | 34 | 29 | 33 | 36 | 36 | 36 |
| PCB | FR-4, UL 94 V-0, UL 796 recognized, 4 layers (solid ground plane) |  | 1 | 1 | 1 | 1 | 1 | 1 |
| ENC | DIN-rail enclosure, UL 94 V-0, IP20 inside a panel | Phoenix Contact ME-MAX or BC series, or equal | 1 | 1 | 1 | 1 | 1 | 1 |
| U10 | Optocoupler, 5 kV, UL 1577 / VDE | Lite-On LTV-817 | 4 | 4 | 4 | 4 | 4 | 4 |
| R10 | 4.7 kΩ 0.25 W 1206 (LED current, about 5 mA at 24 V) |  | 4 | 4 | 4 | 4 | 4 | 4 |
| R11 | 22 kΩ 0.125 W (across the LED: ignores leakage) |  | 4 | 4 | 4 | 4 | 4 | 4 |
| D11 | 1N4148W (reverse protection of the LED) |  | 4 | 4 | 4 | 4 | 4 | 4 |
| D10 | TVS 33 V 400 W | Littelfuse SMAJ33A | 4 | 4 | 4 | 4 | 4 | 4 |
| R12, R13 | 10 kΩ pull-up to 3V3 + 1 kΩ series to the GPIO |  | 8 | 8 | 8 | 8 | 8 | 8 |
| C10 | 100 nF 50 V X7R (debounce, ESD) |  | 4 | 4 | 4 | 4 | 4 | 4 |
| U20 | Relay driver, 8 channels, 3.3 V inputs, built-in clamp diodes and input pull-downs | Toshiba TBD62083APG (DIP-18) or TBD62083AFWG | 1 | 1 | 1 | 1 | 1 | 1 |
| K20… | Relay 1 NO 12 A 250 V AC, 24 V DC coil, reinforced insulation, UL 508 / ENEC | Omron G2RL-1A DC24 | 4 | 4 | 5 | 5 | 5 | 5 |
| RV20… | Varistor across the contact (24 V AC loads; S07K275 for 230 V AC) | TDK S07K30 | 4 | 4 | 5 | 5 | 5 | 5 |
| LD20…, R20… | Relay LED + 4.7 kΩ across the coil |  | 4 | 4 | 5 | 5 | 5 | 5 |
| Q30 | NPN 80 V 1 A, SOT-223 (loop supply limiter, pass) | Nexperia BCP56 | 3 | 2 | 3 | 3 | 3 | 3 |
| Q31 | NPN 65 V (loop supply limiter, sense) | Nexperia BC846B | 3 | 2 | 3 | 3 | 3 | 3 |
| R31, R30 | 22 Ω (limit about 30 mA) + 4.7 kΩ (bias) |  | 6 | 4 | 6 | 6 | 6 | 6 |
| R32 | Shunt 100 Ω 0.1 % 25 ppm/K 0.25 W | Vishay TNPW1206 series | 3 | 2 | 3 | 3 | 3 | 3 |
| R33, C30 (R35, C31) | 10 kΩ + 100 nF C0G/X7R (ADC filter, 1 ms) |  | 8 | 4 | 6 | 8 | 8 | 8 |
| D32 (D34) | Dual Schottky clamp to 3V3 and GND | Nexperia BAT54S | 4 | 2 | 3 | 4 | 4 | 4 |
| D30, D31 | TVS 30 V 400 W (signal and loop terminals) | Littelfuse SMAJ30A | 6 | 4 | 6 | 6 | 6 | 6 |
| R34 | 470 Ω (3V3 feed of the potentiometer, short-circuit limit) |  | 1 | 0 | 0 | 0 | 0 | 0 |
| R34 | 6.2 kΩ 1 % (3V3 feed of the potentiometer: top of the knob about 2.04 V, in the ADS1115's 2.048 V range) |  | 0 | 0 | 0 | 1 | 1 | 1 |
| D33 | TVS 5 V 400 W (potentiometer wiper terminal) | Littelfuse SMAJ5.0A | 1 | 0 | 0 | 1 | 1 | 1 |
| U40 | Dual Schmitt buffer, 3.3 V (isolates the PWM pin: no load on strapping pins) | TI SN74LVC2G17DBVR | 2 | 2 | 2 | 2 | 2 | 2 |
| U41 | Dual op-amp, 3–30 V, −40…125 °C | TI LM2904BIDR | 2 | 2 | 2 | 2 | 2 | 2 |
| R40, R41, C40, C41 | 2-pole filter: 2 × 10 kΩ + 2 × 1 µF X7R |  | 12 | 12 | 12 | 12 | 12 | 12 |
| R42, R43 | Gain: 20.0 kΩ + 9.76 kΩ 0.1 % (gain 3.05: 3.3 V → 10 V) |  | 6 | 6 | 6 | 6 | 6 | 6 |
| R44 | 100 Ω output resistor |  | 3 | 3 | 3 | 3 | 3 | 3 |
| D40 | TVS 15 V 400 W (output terminal) | Littelfuse SMAJ15A | 3 | 3 | 3 | 3 | 3 | 3 |
| C20, C42… | 100 nF decoupling per IC |  | 5 | 5 | 5 | 5 | 5 | 5 |
| U50 | I/O expander, 16 bits, I2C, 3.3 V (address 0x20) | Microchip MCP23017-E/SO | 0 | 0 | 0 | 1 | 1 | 1 |
| U51 | ADC 16 bits, 4 inputs, I2C, internal reference (address 0x48) | TI ADS1115IDGSR | 0 | 0 | 0 | 1 | 1 | 1 |
| R50, R51 | 4.7 kΩ I2C pull-ups (SDA, SCL) |  | 0 | 0 | 0 | 2 | 2 | 2 |
| R52, C52 | MCP23017 RESET: 10 kΩ pull-up + 100 nF (power-on reset) |  | 0 | 0 | 0 | 2 | 2 | 2 |
| R53, R54 | 33 Ω in SDA and SCL at the MCU (edge rate, ESD) |  | 0 | 0 | 0 | 2 | 2 | 2 |
| C50, C51, C53 | 100 nF decoupling + 1 µF bulk at U50/U51 |  | 0 | 0 | 0 | 3 | 3 | 3 |

Field devices (quantity per board; a point through the BMS needs no device on this controller):

| Point | Device | ESP32-C6 | ESP32-S3 | Pico / Pico 2 | ESP32-C6 + expander | ESP32-S3 + expander | Pico / Pico 2 + expander |
|---|---|---:|---:|---:|---:|---:|---:|
| `sched` | Time switch or BMS relay contact | 1 | 1 | 1 | 1 | 1 | 1 |
| `present` | Occupancy sensor (PIR), relay output | 1 | 1 | 1 | 1 | 1 | 1 |
| `winShut` | Window contact (reed), NC | 1 | 1 | 1 | 1 | 1 | 1 |
| `drainOk` | Condensate float switch, NC | 1 | 1 | 1 | 1 | 1 | 1 |
| `rtRaw` | Room temperature transmitter, 4–20 mA, 0–50 °C | 1 | 1 | 1 | 1 | 1 | 1 |
| `adjRaw` | Setpoint knob, 10 kΩ linear potentiometer | 1 | 0 | 0 | 1 | 1 | 1 |
| `datRaw` | Discharge air temperature transmitter, 4–20 mA, 0–50 °C | 1 | 0 | 1 | 1 | 1 | 1 |
| `rhRaw` | Room humidity transmitter, 4–20 mA, 0–100 % RH | 1 | 1 | 1 | 1 | 1 | 1 |
| `fan1` | Fan speed 1 (motor tap, via the unit's relay) | 1 | 1 | 1 | 1 | 1 | 1 |
| `fan2` | Fan speed 2 | 1 | 1 | 1 | 1 | 1 | 1 |
| `fan3` | Fan speed 3 | 1 | 1 | 1 | 1 | 1 | 1 |
| `alarm` | Critical alarm to the BMS or a lamp | 1 | 1 | 1 | 1 | 1 | 1 |
| `maint` | Maintenance alarm to the BMS or a lamp | 0 | 0 | 1 | 1 | 1 | 1 |
| `heatV` | Hot water valve actuator, 0–10 V (4-pipe only) | 1 | 1 | 1 | 1 | 1 | 1 |
| `coolV` | Chilled water valve actuator, 0–10 V | 1 | 1 | 1 | 1 | 1 | 1 |
| `ecFan` | EC fan speed input, 0–10 V (EC units only) | 1 | 1 | 1 | 1 | 1 | 1 |

#### Bill of materials: chiller2

Quantities per board. Refs are those on the schematic sheets; a channel circuit is drawn once, so number each further channel's parts in a series of its own (DI1: U11, R14…).

| Ref | Description | Example part | Pico / Pico 2 | ESP32-C6 + expander | ESP32-S3 + expander | Pico / Pico 2 + expander |
|---|---|---|---:|---:|---:|---:|
| A1 | MCU board | Raspberry Pi Pico (RP2040) or Pico 2 (RP2350), no W; Espressif ESP32-C6-DevKitC-1-N8; Espressif ESP32-S3-DevKitC-1-N8R8; Raspberry Pi Pico (RP2040) or Pico 2 (RP2350), no W | 1 | 1 | 1 | 1 |
| PS1 | 24 V DC power supply, DIN rail, NEC Class 2 / LPS, UL 62368-1 or UL 61010-1, CE | Mean Well HDR-30-24 (24 V 1.5 A) or equal | 1 | 1 | 1 | 1 |
| F1 | Fuse 1 A time-lag, UL 248-14 | Littelfuse 0452001.MRL (NANO² 452) | 1 | 1 | 1 | 1 |
| D1 | Reverse polarity diode, Schottky 40 V 3 A | SS34 (SMC) | 1 | 1 | 1 | 1 |
| L1 | Common-mode choke, ≥ 1 A, ≥ 1 mH | Würth WE-CMB series or equal | 1 | 1 | 1 | 1 |
| D2 | TVS 33 V, 600 W, unidirectional | Littelfuse SMBJ33A | 1 | 1 | 1 | 1 |
| C1 | Electrolytic 100 µF 50 V, 105 °C | Panasonic EEU-FR1H101 | 1 | 1 | 1 | 1 |
| C2, C4 | Ceramic 1 µF 50 V X7R 1206 |  | 2 | 2 | 2 | 2 |
| U1 | DC/DC converter 24 V → 5 V 1 A, UL 62368-1 | RECOM R-78E5.0-1.0 | 1 | 1 | 1 | 1 |
| C3 | Ceramic 10 µF 25 V X5R 1206 |  | 1 | 1 | 1 | 1 |
| D3 | Schottky 40 V 1 A (Pico VSYS OR-ing) | SS14 (SMA) | 1 | 0 | 0 | 1 |
| LED1, R1 | Power LED green + 10 kΩ |  | 1 | 1 | 1 | 1 |
| R2, C5 | Functional earth: 1 MΩ 0.25 W + 4.7 nF 1 kV |  | 1 | 1 | 1 | 1 |
| F2 | PTC 0.2 A 60 V, contact wetting supply | Bourns MF-R020 | 1 | 1 | 1 | 1 |
| J | Plug-in terminal blocks 5.08 mm, UL 1059 (300 V, 10 A), per position | Phoenix Contact MSTB 2,5/..-ST-5,08 + MSTBA 2,5/..-G-5,08 | 41 | 47 | 47 | 47 |
| PCB | FR-4, UL 94 V-0, UL 796 recognized, 4 layers (solid ground plane) |  | 1 | 1 | 1 | 1 |
| ENC | DIN-rail enclosure, UL 94 V-0, IP20 inside a panel | Phoenix Contact ME-MAX or BC series, or equal | 1 | 1 | 1 | 1 |
| U10 | Optocoupler, 5 kV, UL 1577 / VDE | Lite-On LTV-817 | 6 | 6 | 6 | 6 |
| R10 | 4.7 kΩ 0.25 W 1206 (LED current, about 5 mA at 24 V) |  | 6 | 6 | 6 | 6 |
| R11 | 22 kΩ 0.125 W (across the LED: ignores leakage) |  | 6 | 6 | 6 | 6 |
| D11 | 1N4148W (reverse protection of the LED) |  | 6 | 6 | 6 | 6 |
| D10 | TVS 33 V 400 W | Littelfuse SMAJ33A | 6 | 6 | 6 | 6 |
| R12, R13 | 10 kΩ pull-up to 3V3 + 1 kΩ series to the GPIO |  | 12 | 12 | 12 | 12 |
| C10 | 100 nF 50 V X7R (debounce, ESD) |  | 6 | 6 | 6 | 6 |
| U20 | Relay driver, 8 channels, 3.3 V inputs, built-in clamp diodes and input pull-downs | Toshiba TBD62083APG (DIP-18) or TBD62083AFWG | 1 | 1 | 1 | 1 |
| K20… | Relay 1 NO 12 A 250 V AC, 24 V DC coil, reinforced insulation, UL 508 / ENEC | Omron G2RL-1A DC24 | 4 | 8 | 8 | 8 |
| K22, K23 | Relay 2 NO/NC 8 A 250 V AC, 24 V DC coil (two pumps on one relay) | Omron G2RL-2 DC24 | 2 | 0 | 0 | 0 |
| RV20… | Varistor across the contact (24 V AC loads; S07K275 for 230 V AC) | TDK S07K30 | 6 | 8 | 8 | 8 |
| LD20…, R20… | Relay LED + 4.7 kΩ across the coil |  | 6 | 8 | 8 | 8 |
| Q30 | NPN 80 V 1 A, SOT-223 (loop supply limiter, pass) | Nexperia BCP56 | 3 | 4 | 4 | 4 |
| Q31 | NPN 65 V (loop supply limiter, sense) | Nexperia BC846B | 3 | 4 | 4 | 4 |
| R31, R30 | 22 Ω (limit about 30 mA) + 4.7 kΩ (bias) |  | 6 | 8 | 8 | 8 |
| R32 | Shunt 100 Ω 0.1 % 25 ppm/K 0.25 W | Vishay TNPW1206 series | 3 | 4 | 4 | 4 |
| R33, C30 (R35, C31) | 10 kΩ + 100 nF C0G/X7R (ADC filter, 1 ms) |  | 6 | 8 | 8 | 8 |
| D32 (D34) | Dual Schottky clamp to 3V3 and GND | Nexperia BAT54S | 3 | 4 | 4 | 4 |
| D30, D31 | TVS 30 V 400 W (signal and loop terminals) | Littelfuse SMAJ30A | 6 | 8 | 8 | 8 |
| U40 | Dual Schmitt buffer, 3.3 V (isolates the PWM pin: no load on strapping pins) | TI SN74LVC2G17DBVR | 2 | 2 | 2 | 2 |
| U41 | Dual op-amp, 3–30 V, −40…125 °C | TI LM2904BIDR | 2 | 2 | 2 | 2 |
| R40, R41, C40, C41 | 2-pole filter: 2 × 10 kΩ + 2 × 1 µF X7R |  | 16 | 16 | 16 | 16 |
| R42, R43 | Gain: 20.0 kΩ + 9.76 kΩ 0.1 % (gain 3.05: 3.3 V → 10 V) |  | 8 | 8 | 8 | 8 |
| R44 | 100 Ω output resistor |  | 4 | 4 | 4 | 4 |
| D40 | TVS 15 V 400 W (output terminal) | Littelfuse SMAJ15A | 4 | 4 | 4 | 4 |
| C20, C42… | 100 nF decoupling per IC |  | 5 | 5 | 5 | 5 |
| U50 | I/O expander, 16 bits, I2C, 3.3 V (address 0x20) | Microchip MCP23017-E/SO | 0 | 1 | 1 | 1 |
| U51 | ADC 16 bits, 4 inputs, I2C, internal reference (address 0x48) | TI ADS1115IDGSR | 0 | 1 | 1 | 1 |
| R50, R51 | 4.7 kΩ I2C pull-ups (SDA, SCL) |  | 0 | 2 | 2 | 2 |
| R52, C52 | MCP23017 RESET: 10 kΩ pull-up + 100 nF (power-on reset) |  | 0 | 2 | 2 | 2 |
| R53, R54 | 33 Ω in SDA and SCL at the MCU (edge rate, ESD) |  | 0 | 2 | 2 | 2 |
| C50, C51, C53 | 100 nF decoupling + 1 µF bulk at U50/U51 |  | 0 | 3 | 3 | 3 |

Field devices (quantity per board; a point through the BMS needs no device on this controller):

| Point | Device | Pico / Pico 2 | ESP32-C6 + expander | ESP32-S3 + expander | Pico / Pico 2 + expander |
|---|---|---:|---:|---:|---:|
| `enable` | Plant enable: time switch or BMS relay contact | 1 | 1 | 1 | 1 |
| `ch1Ok` | Chiller 1 common alarm relay, NC | 1 | 1 | 1 | 1 |
| `ch2Ok` | Chiller 2 common alarm relay, NC | 1 | 1 | 1 | 1 |
| `chwFlow` | Chilled water paddle flow switch | 1 | 1 | 1 | 1 |
| `cwFlow` | Condenser water paddle flow switch | 1 | 1 | 1 | 1 |
| `chwReq` | Chilled water request contact from the BMS | 1 | 1 | 1 | 1 |
| `supRaw` | Immersion temperature transmitter, 4–20 mA, 0–30 °C, thermowell | 1 | 1 | 1 | 1 |
| `retRaw` | Immersion temperature transmitter, 4–20 mA, 0–30 °C, thermowell | 1 | 1 | 1 | 1 |
| `cwsRaw` | Immersion temperature transmitter, 4–20 mA, 0–50 °C, thermowell | 1 | 1 | 1 | 1 |
| `wbRaw` | Outdoor temperature and humidity transmitter with wet bulb output, 4–20 mA | 0 | 1 | 1 | 1 |
| `ch1` | Chiller 1 remote start/stop input | 1 | 1 | 1 | 1 |
| `ch2` | Chiller 2 remote start/stop input | 1 | 1 | 1 | 1 |
| `chwp1` | Chilled water pump 1 starter coil | 1 | 1 | 1 | 1 |
| `chwp2` | Chilled water pump 2 starter coil | 1 | 1 | 1 | 1 |
| `cwp1` | Condenser water pump 1 starter coil | 0 | 1 | 1 | 1 |
| `cwp2` | Condenser water pump 2 starter coil | 0 | 1 | 1 | 1 |
| `towerFan` | Cooling tower VFD run input | 1 | 1 | 1 | 1 |
| `alarm` | Common alarm to the BMS or a lamp | 1 | 1 | 1 | 1 |
| `spOut` | Chiller setpoint input, 0–10 V (both chillers in parallel) | 1 | 1 | 1 | 1 |
| `towerV` | Cooling tower VFD speed reference, 0–10 V | 1 | 1 | 1 | 1 |
| `bypassV` | Tower bypass valve actuator, 0–10 V | 1 | 1 | 1 | 1 |
| `loadOut` | Plant load to the BMS, 0–10 V | 1 | 1 | 1 | 1 |
<!-- boards:end -->

### CE, FCC and UL design considerations

The design choices above are made with these requirements in mind. **They
do not make a product compliant.** Compliance is the responsibility of
whoever puts the product on the market, and needs testing at an
accredited laboratory. The development kits themselves are sold for
evaluation and are not certified end products. *Verify* every standard's
current edition.

**Common to all three**

| Topic | What the design does |
|---|---|
| Safety class | SELV / Class 2: 24 V DC from a Class 2 or LPS supply; no mains on the board |
| Insulation coil–contact | Relays with reinforced insulation (8 mm creepage, 5 kV); keep 8 mm on the PCB too if a contact will ever carry mains |
| Creepage and clearance | IEC 60664-1 for the rest: at least 0.5 mm functional, 5 mm across the optocouplers |
| Flammability | PCB UL 94 V-0 (UL 796 recognized); terminal blocks and enclosure UL 94 V-0 |
| Components | UL-recognized or certified fuse, PTC, relays, optocouplers, terminal blocks, power supply |
| Fail-safe | Relays off at power-up and on reset; NC safety inputs; 4–20 mA wire-break detection |
| ESD and surge | TVS on every field terminal; the filter and clamp at each ADC input |
| Layout | A solid ground plane (4-layer board); field terminals on one edge; the MCU and its antenna at the opposite edge |

**CE (European Union)**

- **EMC Directive 2014/30/EU.** For building controls, EN 60730-1 (with its
  EMC requirements) or EN 61326-1, or the generic EN 61000-6-1 / 6-3
  (residential, commercial) or 6-2 / 6-4 (industrial). Tests include ESD
  (±4 kV contact, ±8 kV air), burst, surge, conducted and radiated
  immunity and emissions. F1, D2, L1, the TVS diodes and the optocouplers
  are there for these.
- **Radio Equipment Directive 2014/53/EU** applies to the ESP32 boards (and
  the Pico W / Pico 2 W) because they contain a radio, even if it is not
  used. Use the module's existing RED test reports (EN 300 328, EN 301 489,
  EN 62368-1, EN 62311) and keep its antenna clearance as the module
  datasheet says.
- **Low Voltage Directive** does not apply to a 24 V SELV product; the
  power supply (PS1) carries its own CE marking.
- **RoHS 2011/65/EU** (all parts RoHS-compliant) and **WEEE**.
- Technical file, risk assessment and EU Declaration of Conformity.

**FCC (United States) and ISED (Canada)**

- **47 CFR Part 15 Subpart B**, unintentional radiators: Class A for
  commercial or industrial use, Class B if the controller may be used in
  homes. Verification or Supplier's Declaration of Conformity.
- **The ESP32 modules have a modular grant** (Part 15 Subpart C). Mark
  the product "Contains FCC ID: …" with the module's ID, and follow the
  grant's conditions (antenna, clearance, no changes to the RF part). The
  bare Pico and Pico 2 have no radio, so only Subpart B applies.
- Canada: ICES-003 for the host and the module's ISED certification number
  ("Contains IC: …").

**UL (United States and Canada)**

- **UL 916** (energy management equipment) or **UL 60730-1** (automatic
  electrical controls); UL 873 for temperature-indicating and regulating
  equipment if it acts as one.
- **Class 2 circuits (NEC Article 725):** the supply is Class 2 (PS1), the
  field wiring is Class 2, and it must stay separated from power and
  Class 1 wiring in the panel (barriers or separate ducts).
- In a control panel, the panel follows **UL 508A**; the controller is a
  listed or recognized component in it.
- UL-recognized components and materials as listed in the common table.

**Before you build one for a site**, also check: the enclosure's IP
rating for the plant room (IP20 inside a panel, at least IP54 outside it);
the operating temperature (the ESP32 and RP2040 modules are rated to 85 °C
or 105 °C, the electrolytic capacitors must be 105 °C types); and the
local electrical code for the panel wiring (in Singapore, SS 638 and the
Energy Market Authority's licensed electrical worker rules, *verify*).

### Regenerating the sheets and tables

```bash
node tools/gen-hvac-schematics.mjs
```

```bash
node tools/hvac-boards.mjs --doc
```

The first writes the 13 schematic sheets (`docs/wiring/hvac-*.svg`), the
second the tables between the markers above. The tests check that both
are up to date.
