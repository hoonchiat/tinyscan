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
adapt it to a real site. The last sections list the standards and
guidelines the sequences follow, and what they do *not* cover.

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
and 4 analog outputs (AO0–AO3). Each fits every board except the Arduino
Uno, which has a 384-byte program limit:

| Example | Program | Variables | Stack | Scan |
|---|---|---|---|---|
| ahu_opt | 2.2 KB | 129 | 11 | 200 ms |
| rtu | 2.6 KB | 152 | 9 | 500 ms |
| fcu | 1.8 KB | 99 | 10 | 500 ms |
| chiller2 | 2.5 KB | 133 | 10 | 500 ms |

Boards with fewer inputs or outputs: see [Smaller boards](#smaller-boards).

### Analog inputs: 4–20 mA with wire-break detection

An analog input reads 0…1000 over its full range. The programs expect
**4–20 mA transmitters**: choose the burden resistor so that 20 mA gives
the input's full scale (165 Ω for a 3.3 V input, 250 Ω for 5 V, 500 Ω for
10 V). Then:

| Signal | Count | Means |
|---|---|---|
| 20 mA | 1000 | top of the range (`…_HI`) |
| 4 mA | 200 (`RAW_ZERO`) | bottom of the range (`…_LO`) |
| below 3.6 mA | below 180 (`RAW_FAULT`) | **failed**: wire break, dead transmitter (NAMUR NE 43) |

The engineering value is

```
value = LO + (HI − LO) × (count − RAW_ZERO) / (1000 − RAW_ZERO)
```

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
  (below 1.8 V = failed). Use a 0–10 V input.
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
[WIRING.md](WIRING.md).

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
