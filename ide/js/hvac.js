// HVAC library: air side, chiller plant and general control blocks.
//
// All of it is TinyScan source, compiled into a program only when it is used,
// so it needs no firmware support beyond float and the math library.
//
// Blocks (BLOCKS) keep state from scan to scan. Every call of a block in the
// program gets its own copy of the block, like rise() and fall(): in the
// templates, names starting with _S_ are renamed per call site ('_S_' is the
// function, '_S_x' its state variable x). The others (FUNCS) are plain
// functions.
//
// Times are int milliseconds, like timers (write 30s, 5m). Temperatures are in
// degrees C unless a function says otherwise; any unit works for the blocks.

// time since the last call, in ms, from a timer of the block's own
// (lost: the first call, and two scans every 11 days when the timer restarts)
const DT = `
  var dt = 0
  if not ton(_S_t, _S_last < 1000000000, 2000000000) then
    dt = max(elapsed(_S_t) - _S_last, 0)
  end
  _S_last = elapsed(_S_t)`;
const CLOCK = `
var _S_last : int
timer _S_t`;

export const BLOCKS = {
  pid: {
    doc: 'pid(en, sp, pv, kp, ti, td, lo, hi): PID controller output lo..hi; kp > 0 raises the output when pv is below sp (heating), kp < 0 when above (cooling); ti, td in ms (0 = off); starts from 0 (or the nearer limit); en false gives lo and resets it',
    src: `${CLOCK}
var _S_i : float
var _S_pv : float
var _S_on : bool
func _S_(en: bool, sp: float, pv: float, kp: float, ti: int, td: int, lo: float, hi: float): float
${DT}
  if not en then
    _S_on = false
    return lo
  end
  if not _S_on then
    _S_on = true
    _S_i = clamp(0.0, lo, hi)
    _S_pv = pv
  end
  var err = sp - pv
  if ti > 0 then
    _S_i = clamp(_S_i + kp * err * float(dt) / float(ti), lo, hi)
  end
  var d = 0.0
  if td > 0 and dt > 0 then
    d = -kp * float(td) * (pv - _S_pv) / float(dt)
  end
  _S_pv = pv
  return clamp(kp * err + _S_i + d, lo, hi)
end`,
  },
  hyst: {
    doc: 'hyst(x, on, off): switch with a dead band: true from x >= on until x <= off (on > off, e.g. cooling), or from x <= on until x >= off (on < off, e.g. heating)',
    src: `
var _S_q : bool
func _S_(x: float, on: float, off: float): bool
  if on >= off then
    if x >= on then
      _S_q = true
    elsif x <= off then
      _S_q = false
    end
  elsif x <= on then
    _S_q = true
  elsif x >= off then
    _S_q = false
  end
  return _S_q
end`,
  },
  ramp: {
    doc: 'ramp(x, step, time): follows x, changing by at most step per time (ms), e.g. ramp(sp, 1.0, 1m) for 1 degree a minute',
    src: `${CLOCK}
var _S_y : float
var _S_on : bool
func _S_(x: float, step: float, time: int): float
${DT}
  if not _S_on or time <= 0 then
    _S_on = true
    _S_y = x
    return x
  end
  var m = abs(step) * float(dt) / float(time)
  _S_y = clamp(x, _S_y - m, _S_y + m)
  return _S_y
end`,
  },
  lag: {
    doc: 'lag(x, tau): first-order filter of x with time constant tau (ms), to smooth a noisy sensor',
    src: `${CLOCK}
var _S_y : float
var _S_on : bool
func _S_(x: float, tau: int): float
${DT}
  if not _S_on or tau <= 0 then
    _S_on = true
    _S_y = x
    return x
  end
  _S_y = _S_y + (x - _S_y) * float(dt) / float(tau + dt)
  return _S_y
end`,
  },
  minrun: {
    doc: 'minrun(req, min_on, min_off): follows req, but once on stays on for min_on and once off stays off for min_off (ms); anti-short-cycle for compressors and chillers (also min_off after power-up)',
    src: `${CLOCK}
var _S_q : bool
var _S_in : int
func _S_(req: bool, min_on: int, min_off: int): bool
${DT}
  if _S_in < 1000000000 then
    _S_in = _S_in + dt
  end
  if _S_q then
    if not req and _S_in >= min_on then
      _S_q = false
      _S_in = 0
    end
  elsif req and _S_in >= min_off then
    _S_q = true
    _S_in = 0
  end
  return _S_q
end`,
  },
  stage: {
    doc: 'stage(demand, n, up, down, delay): how many of n stages run (0..n): one more after demand > up for delay (ms), one fewer after demand < down for delay; n = 0 stops all',
    src: `${CLOCK}
var _S_n : int
var _S_up : int
var _S_dn : int
func _S_(demand: float, n: int, up: float, down: float, delay: int): int
${DT}
  if _S_n > n then
    _S_n = max(n, 0)
  end
  if demand > up and _S_n < n then
    _S_dn = 0
    if _S_up < 1000000000 then
      _S_up = _S_up + dt
    end
    if _S_up >= delay then
      _S_n = _S_n + 1
      _S_up = 0
    end
  elsif demand < down and _S_n > 0 then
    _S_up = 0
    if _S_dn < 1000000000 then
      _S_dn = _S_dn + dt
    end
    if _S_dn >= delay then
      _S_n = _S_n - 1
      _S_dn = 0
    end
  else
    _S_up = 0
    _S_dn = 0
  end
  return _S_n
end`,
  },
  trim_respond: {
    doc: 'trim_respond(en, requests, sp0, spmin, spmax, trim, respond, maxresp, ignore, period): ASHRAE Guideline 36 trim and respond setpoint reset; every period (ms) adds trim, or (requests - ignore) * respond up to maxresp; sp0 while en is false',
    src: `${CLOCK}
var _S_sp : float
var _S_on : bool
var _S_in : int
func _S_(en: bool, requests: int, sp0: float, spmin: float, spmax: float, trim: float, respond: float, maxresp: float, ignore: int, period: int): float
${DT}
  if not en then
    _S_on = false
    return sp0
  end
  if not _S_on then
    _S_on = true
    _S_sp = sp0
    _S_in = 0
  end
  if _S_in < 1000000000 then
    _S_in = _S_in + dt
  end
  if _S_in >= period then
    _S_in = 0
    var ch = trim
    if requests > ignore then
      ch = float(requests - ignore) * respond
      if abs(ch) > abs(maxresp) then
        ch = maxresp
      end
    end
    _S_sp = clamp(_S_sp + ch, min(spmin, spmax), max(spmin, spmax))
  end
  return _S_sp
end`,
  },
  econ: {
    doc: 'econ(toa, tra, limit, band): economizer enable: true while outdoor air is below return air and below the high limit; back on band below them (dry bulb, or enthalpy values)',
    src: `
var _S_q : bool
func _S_(toa: float, tra: float, limit: float, band: float): bool
  var hi = min(tra, limit)
  if _S_q then
    if toa > hi then
      _S_q = false
    end
  elsif toa < hi - abs(band) then
    _S_q = true
  end
  return _S_q
end`,
  },
};

export const FUNCS = {
  reset_sched: 'reset_sched(x, x1, x2, y1, y2): reset schedule: y1 when x <= x1, y2 when x >= x2, a straight line between (supply air, chilled water, hot water reset)',
  dewpoint: 'dewpoint(t, rh): dew point (C) of air at t (C) and rh (%)',
  wetbulb: 'wetbulb(t, rh): wet-bulb temperature (C) of air at t (C) and rh (%), Stull formula, for 5..99 % and -20..50 C',
  humratio: 'humratio(t, rh): humidity ratio (g water per kg dry air) at t (C), rh (%), sea-level pressure',
  enthalpy: 'enthalpy(t, rh): enthalpy (kJ/kg dry air) at t (C), rh (%), sea-level pressure',
  oa_fraction: 'oa_fraction(tma, tra, toa): outdoor air fraction 0..1 from mixed, return and outdoor air temperatures; -1 when outdoor and return differ by under 0.5',
  seq_on: 'seq_on(unit, count, lead, n): lead/lag: is unit (0..n-1) one of the count units running, counting from the lead unit',
  chw_kw: 'chw_kw(flow, t_ret, t_sup): water-side load in kW from flow (L/s) and return, supply temperatures (C)',
  air_kw: 'air_kw(flow, t_in, t_out): sensible air-side load in kW from flow (L/s) and entering, leaving air temperatures (C)',
  ftoc: 'ftoc(f): degrees Fahrenheit to Celsius',
  ctof: 'ctof(c): degrees Celsius to Fahrenheit',
};

export const FUNCS_SRC = `
func reset_sched(x: float, x1: float, x2: float, y1: float, y2: float): float
  if x2 == x1 then
    return y1
  end
  return y1 + clamp((x - x1) / (x2 - x1), 0.0, 1.0) * (y2 - y1)
end
func dewpoint(t: float, rh: float): float
  var g = ln(clamp(rh, 0.1, 100.0) / 100.0) + 17.625 * t / (243.04 + t)
  return 243.04 * g / (17.625 - g)
end
func wetbulb(t: float, rh: float): float
  var r = clamp(rh, 0.0, 100.0)
  return t * atan(0.151977 * sqrt(r + 8.313659)) + atan(t + r) - atan(r - 1.676331) + 0.00391838 * pow(r, 1.5) * atan(0.023101 * r) - 4.686035
end
func humratio(t: float, rh: float): float
  var pw = clamp(rh, 0.0, 100.0) / 100.0 * 610.94 * exp(17.625 * t / (t + 243.04))
  return 621.98 * pw / (101325.0 - pw)
end
func enthalpy(t: float, rh: float): float
  return 1.006 * t + humratio(t, rh) / 1000.0 * (2501.0 + 1.86 * t)
end
func oa_fraction(tma: float, tra: float, toa: float): float
  if abs(tra - toa) < 0.5 then
    return -1.0
  end
  return clamp((tra - tma) / (tra - toa), 0.0, 1.0)
end
func seq_on(unit: int, count: int, lead: int, n: int): bool
  if n <= 0 or unit < 0 or unit >= n then
    return false
  end
  return ((unit - lead) % n + n) % n < count
end
func chw_kw(flow: float, t_ret: float, t_sup: float): float
  return flow * 4.18 * (t_ret - t_sup)
end
func air_kw(flow: float, t_in: float, t_out: float): float
  return flow * 0.0012072 * (t_in - t_out)
end
func ftoc(f: float): float
  return (f - 32.0) * 5.0 / 9.0
end
func ctof(c: float): float
  return c * 9.0 / 5.0 + 32.0
end
`;

// docs for the editor, help and autocomplete
export const LIBRARY = { ...Object.fromEntries(Object.entries(BLOCKS).map(([k, v]) => [k, { doc: v.doc, block: true }])), ...Object.fromEntries(Object.entries(FUNCS).map(([k, v]) => [k, { doc: v }])) };
