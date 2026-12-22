// HVAC library: air side, chiller plant and general control blocks.
//
// All of it is TinyScan source, compiled into a program only when it is used,
// so it needs no firmware support beyond float, the math library and (for the
// blocks) arrays.
//
// Blocks (BLOCKS) keep state from scan to scan, separately for every call in
// the program, like rise() and fall(). Each block is one function, shared by
// all its calls; the compiler numbers the calls and passes the number as the
// hidden first argument k, which picks the call's state from arrays of N
// elements. In the templates '_S_' is the function, '_S_x' a state array,
// '_N_' the number of calls and '_DT_' the time since the last scan in ms,
// from one clock (CLOCK) the compiler calls at the start of init and loop.
// No program can write those names: they become 'pid', 'pid#x', a number and
// '#dt'.
//
// A block holds its state when an input is NaN (a failed sensor) rather than
// keep NaN for ever. Times are int milliseconds, like timers (write 30s, 5m).

// ms since the last scan (0 in init and on the first scan; at most 1e9 so
// the blocks' counters can't overflow). The timer restarts every 11 days.
export const CLOCK = `
var _C_last : int
var _DT_ : int
timer _C_t
func _C_()
  if not ton(_C_t, _C_last < 1000000000, 2000000000) then
    _DT_ = clamp(elapsed(_C_t) - _C_last, 0, 1000000000)
  end
  _C_last = elapsed(_C_t)
end`;

export const BLOCKS = {
  pid: {
    doc: 'pid(en, sp, pv, kp, ti, td, lo, hi): PID controller output lo..hi; kp > 0 raises the output when pv is below sp (heating), kp < 0 when above (cooling); ti, td in ms (0 = off); starts from 0 (or the nearer limit); en false gives lo and resets it',
    src: `
var _S_i : float[_N_]
var _S_pv : float[_N_]
var _S_on : bool[_N_]
func _S_(k: int, en: bool, sp: float, pv: float, kp: float, ti: int, td: int, lo: float, hi: float): float
  if not en then
    _S_on[k] = false
    return lo
  end
  var err = sp - pv
  if not _S_on[k] or _S_i[k] != _S_i[k] then
    _S_on[k] = true
    _S_i[k] = clamp(0.0, lo, hi)
    _S_pv[k] = pv
  end
  if err != err then
    return clamp(_S_i[k], lo, hi)
  end
  if ti > 0 then
    var i = clamp(_S_i[k] + kp * err * float(_DT_) / float(ti), lo, hi)
    if i == i then
      _S_i[k] = i
    end
  end
  var d = 0.0
  if td > 0 and _DT_ > 0 and _S_pv[k] == _S_pv[k] then
    d = -kp * float(td) * (pv - _S_pv[k]) / float(_DT_)
  end
  _S_pv[k] = pv
  return clamp(kp * err + _S_i[k] + d, lo, hi)
end`,
  },
  hyst: {
    doc: 'hyst(x, on, off): switch with a dead band: true from x >= on until x <= off (on > off, e.g. cooling), or from x <= on until x >= off (on < off, e.g. heating)',
    src: `
var _S_q : bool[_N_]
func _S_(k: int, x: float, on: float, off: float): bool
  var q = _S_q[k]
  if on >= off then
    if x >= on then
      q = true
    elsif x <= off then
      q = false
    end
  elsif x <= on then
    q = true
  elsif x >= off then
    q = false
  end
  _S_q[k] = q
  return q
end`,
  },
  ramp: {
    doc: 'ramp(x, step, time): follows x, changing by at most step per time (ms), e.g. ramp(sp, 1.0, 1m) for 1 degree a minute',
    src: `
var _S_y : float[_N_]
var _S_on : bool[_N_]
func _S_(k: int, x: float, step: float, time: int): float
  if x != x then
    return _S_y[k]
  end
  if not _S_on[k] or time <= 0 then
    _S_on[k] = true
    _S_y[k] = x
    return x
  end
  var m = abs(step) * float(_DT_) / float(time)
  var y = clamp(x, _S_y[k] - m, _S_y[k] + m)
  if y == y then
    _S_y[k] = y
  end
  return _S_y[k]
end`,
  },
  lag: {
    doc: 'lag(x, tau): first-order filter of x with time constant tau (ms), to smooth a noisy sensor',
    src: `
var _S_y : float[_N_]
var _S_on : bool[_N_]
func _S_(k: int, x: float, tau: int): float
  if x != x then
    return _S_y[k]
  end
  if not _S_on[k] or tau <= 0 then
    _S_on[k] = true
    _S_y[k] = x
    return x
  end
  _S_y[k] = _S_y[k] + (x - _S_y[k]) * float(_DT_) / (float(tau) + float(_DT_))
  return _S_y[k]
end`,
  },
  minrun: {
    doc: 'minrun(req, min_on, min_off): follows req, but once on stays on for min_on and once off stays off for min_off (ms); anti-short-cycle for compressors and chillers (also min_off after power-up)',
    src: `
var _S_q : bool[_N_]
var _S_t : int[_N_]
func _S_(k: int, req: bool, min_on: int, min_off: int): bool
  var t = _S_t[k]
  if t < 1000000000 then
    t = t + _DT_
  end
  var q = _S_q[k]
  if q then
    if not req and t >= min_on then
      q = false
      t = 0
    end
  elsif req and t >= min_off then
    q = true
    t = 0
  end
  _S_q[k] = q
  _S_t[k] = t
  return q
end`,
  },
  stage: {
    doc: 'stage(demand, n, up, down, delay): how many of n stages run (0..n): one more after demand > up for delay (ms), one fewer after demand < down for delay; n = 0 stops all',
    src: `
var _S_n : int[_N_]
var _S_up : int[_N_]
var _S_dn : int[_N_]
func _S_(k: int, demand: float, n: int, up: float, down: float, delay: int): int
  var c = min(_S_n[k], max(n, 0))
  var tu = _S_up[k]
  var td = _S_dn[k]
  if demand > up and c < n then
    td = 0
    if tu < 1000000000 then
      tu = tu + _DT_
    end
    if tu >= delay then
      c = c + 1
      tu = 0
    end
  elsif demand < down and c > 0 then
    tu = 0
    if td < 1000000000 then
      td = td + _DT_
    end
    if td >= delay then
      c = c - 1
      td = 0
    end
  else
    tu = 0
    td = 0
  end
  _S_n[k] = c
  _S_up[k] = tu
  _S_dn[k] = td
  return c
end`,
  },
  trim_respond: {
    doc: 'trim_respond(en, requests, sp0, spmin, spmax, trim, respond, maxresp, ignore, period): ASHRAE Guideline 36 trim and respond setpoint reset; every period (ms) adds trim, or (requests - ignore) * respond up to maxresp; sp0 while en is false',
    src: `
var _S_sp : float[_N_]
var _S_on : bool[_N_]
var _S_t : int[_N_]
func _S_(k: int, en: bool, requests: int, sp0: float, spmin: float, spmax: float, trim: float, respond: float, maxresp: float, ignore: int, period: int): float
  if not en then
    _S_on[k] = false
    return sp0
  end
  if not _S_on[k] then
    _S_on[k] = true
    _S_sp[k] = sp0
    _S_t[k] = 0
  end
  var t = _S_t[k]
  if t < 1000000000 then
    t = t + _DT_
  end
  if t >= period then
    t = 0
    var ch = trim
    if requests > ignore then
      ch = float(requests - ignore) * respond
      if abs(ch) > abs(maxresp) then
        ch = maxresp
      end
    end
    var sp = clamp(_S_sp[k] + ch, min(spmin, spmax), max(spmin, spmax))
    if sp == sp then
      _S_sp[k] = sp
    end
  end
  _S_t[k] = t
  return _S_sp[k]
end`,
  },
  econ: {
    doc: 'econ(toa, tra, limit, band): economizer enable: true while outdoor air is below return air and below the high limit; back on band below them (dry bulb, or enthalpy values)',
    src: `
var _S_q : bool[_N_]
func _S_(k: int, toa: float, tra: float, limit: float, band: float): bool
  var hi = min(tra, limit)
  var q = _S_q[k]
  if q then
    if toa > hi then
      q = false
    end
  elsif toa < hi - abs(band) then
    q = true
  end
  _S_q[k] = q
  return q
end`,
  },

  pulse: {
    group: 'gen',
    doc: 'pulse(en, on, off): multivibrator: true for on ms, false for off ms, again …, from the scan en goes true; false while en is false',
    src: `
var _S_t : int[_N_]
var _S_on : bool[_N_]
func _S_(k: int, en: bool, on: int, off: int): bool
  if not en then
    _S_on[k] = false
    return false
  end
  var a = clamp(on, 0, 1000000000)
  var t = 0
  if _S_on[k] then
    t = (_S_t[k] + _DT_) % max(a + clamp(off, 0, 1000000000), 1)
  end
  _S_on[k] = true
  _S_t[k] = t
  return t < a
end`,
  },
  saw: {
    group: 'gen',
    doc: 'saw(period, lo, hi): sawtooth wave: rises from lo to hi over period ms, then drops back to lo',
    src: `
var _S_t : int[_N_]
var _S_on : bool[_N_]
func _S_(k: int, period: int, lo: float, hi: float): float
  var t = 0
  if _S_on[k] then
    t = (_S_t[k] + _DT_) % max(period, 1)
  end
  _S_on[k] = true
  _S_t[k] = t
  return lo + (hi - lo) * float(t) / float(max(period, 1))
end`,
  },
  triangle: {
    group: 'gen',
    doc: 'triangle(period, lo, hi): triangle wave: lo to hi in half the period (ms), and back to lo',
    src: `
var _S_t : int[_N_]
var _S_on : bool[_N_]
func _S_(k: int, period: int, lo: float, hi: float): float
  var t = 0
  if _S_on[k] then
    t = (_S_t[k] + _DT_) % max(period, 1)
  end
  _S_on[k] = true
  _S_t[k] = t
  return lo + (hi - lo) * (1.0 - abs(1.0 - 2.0 * float(t) / float(max(period, 1))))
end`,
  },
  sinewave: {
    group: 'gen',
    doc: 'sinewave(period, lo, hi): sine wave between lo and hi with period ms, starting at lo',
    src: `
var _S_t : int[_N_]
var _S_on : bool[_N_]
func _S_(k: int, period: int, lo: float, hi: float): float
  var t = 0
  if _S_on[k] then
    t = (_S_t[k] + _DT_) % max(period, 1)
  end
  _S_on[k] = true
  _S_t[k] = t
  return lo + (hi - lo) * (0.5 - 0.5 * cos(2.0 * PI * float(t) / float(max(period, 1))))
end`,
  },
  random: {
    group: 'gen',
    doc: 'random(lo, hi): a pseudo-random int from lo to hi (both included), a new one at every call; each call has its own sequence, the same after every reset',
    src: `
var _S_s : uint[_N_]
var _S_n : uint
func _S_(k: int, lo: int, hi: int): int
  var s = _S_s[k]
  if s == uint(0) then
    _S_n = _S_n + uint(1)
    s = uint(2463534242) + _S_n * uint(2654435769)
  end
  s = s ^ (s << 13)
  s = s ^ (s >> 17)
  s = s ^ (s << 5)
  _S_s[k] = s
  if hi <= lo then
    return lo
  end
  var n = uint(hi - lo) + uint(1)
  if n == uint(0) then
    return int(s)
  end
  return lo + int(s % n)
end`,
  },
  randomf: {
    group: 'gen',
    doc: 'randomf(lo, hi): a pseudo-random float from lo up to (not including) hi, a new one at every call; each call has its own sequence',
    src: `
var _S_s : uint[_N_]
var _S_n : uint
func _S_(k: int, lo: float, hi: float): float
  var s = _S_s[k]
  if s == uint(0) then
    _S_n = _S_n + uint(1)
    s = uint(1234567891) + _S_n * uint(2654435769)
  end
  s = s ^ (s << 13)
  s = s ^ (s >> 17)
  s = s ^ (s << 5)
  _S_s[k] = s
  return lo + (hi - lo) * float(s >> 8) / 16777216.0
end`,
  },
};

// Functions, by group. Psychrometrics follow ASHRAE Handbook Fundamentals
// (2017, chapter 1): Hyland-Wexler saturation pressure (over ice below the
// triple point), at standard sea-level pressure. Each has an I-P twin ending
// in _ip: degrees F, psi, grains/lb, Btu/lb, ft3/lb.
const PSY = {
  psat: ['psat(t): saturation vapour pressure (Pa) at t (C)', 'psat_ip(t): saturation vapour pressure (psi) at t (F)'],
  dewpoint: ['dewpoint(t, rh): dew point (C) from dry bulb t (C) and relative humidity rh (%)', 'dewpoint_ip(t, rh): dew point (F) from t (F) and rh (%)'],
  wetbulb: ['wetbulb(t, rh): wet-bulb temperature (C) from t (C) and rh (%)', 'wetbulb_ip(t, rh): wet-bulb temperature (F) from t (F) and rh (%)'],
  humratio: ['humratio(t, rh): humidity ratio (g water / kg dry air) from t (C) and rh (%)', 'humratio_ip(t, rh): humidity ratio (grains / lb dry air) from t (F) and rh (%)'],
  enthalpy: ['enthalpy(t, rh): enthalpy (kJ / kg dry air) from t (C) and rh (%)', 'enthalpy_ip(t, rh): enthalpy (Btu / lb dry air) from t (F) and rh (%)'],
  specvol: ['specvol(t, rh): specific volume (m3 / kg dry air) from t (C) and rh (%)', 'specvol_ip(t, rh): specific volume (ft3 / lb dry air) from t (F) and rh (%)'],
  rh_dp: ['rh_dp(t, dp): relative humidity (%) from t and dew point dp (C)', 'rh_dp_ip(t, dp): relative humidity (%) from t and dew point dp (F)'],
  rh_wb: ['rh_wb(t, wb): relative humidity (%) from t and wet bulb wb (C)', 'rh_wb_ip(t, wb): relative humidity (%) from t and wet bulb wb (F)'],
  rh_w: ['rh_w(t, w): relative humidity (%) from t (C) and humidity ratio w (g/kg)', 'rh_w_ip(t, w): relative humidity (%) from t (F) and humidity ratio w (grains/lb)'],
};

const PLANT = {
  reset_sched: 'reset_sched(x, x1, x2, y1, y2): reset schedule: y1 when x <= x1, y2 when x >= x2, a straight line between (supply air, chilled water, hot water reset); any units',
  oa_fraction: 'oa_fraction(tma, tra, toa): outdoor air fraction 0..1 from mixed, return and outdoor air temperatures (C or F); -1 when outdoor and return differ by under 0.5 degree',
  seq_on: 'seq_on(unit, count, lead, n): lead/lag: is unit (0..n-1) one of the count units running, counting from the lead unit',
  chw_kw: 'chw_kw(flow, t_ret, t_sup): water-side load in kW from flow (L/s) and return, supply temperatures (C)',
  chw_tons: 'chw_tons(flow, t_ret, t_sup): water-side load in tons of refrigeration from flow (gpm) and return, supply temperatures (F)',
  air_kw: 'air_kw(flow, t_in, t_out): sensible air-side load in kW from flow (L/s) and entering, leaving air temperatures (C)',
  air_btuh: 'air_btuh(flow, t_in, t_out): sensible air-side load in Btu/h from flow (cfm) and entering, leaving air temperatures (F)',
};

// unit conversions: name -> [doc, factor or source expression of x]
const CONV = {
  c_to_f: ['degrees C to F', 'x * 1.8 + 32.0'], f_to_c: ['degrees F to C', '(x - 32.0) / 1.8'],
  c_to_k: ['degrees C to kelvin', 'x + 273.15'], k_to_c: ['kelvin to degrees C', 'x - 273.15'],
  dc_to_df: ['a temperature difference in C to F (x 1.8)', 'x * 1.8'], df_to_dc: ['a temperature difference in F to C', 'x / 1.8'],
  pa_to_inwc: ['Pa to inches of water column (duct static)', 'x / 249.0889'], inwc_to_pa: ['inches of water to Pa', 'x * 249.0889'],
  kpa_to_psi: ['kPa to psi', 'x / 6.894757'], psi_to_kpa: ['psi to kPa', 'x * 6.894757'],
  bar_to_psi: ['bar to psi', 'x * 14.50377'], psi_to_bar: ['psi to bar', 'x / 14.50377'],
  kpa_to_ftwc: ['kPa to feet of water (pump head)', 'x / 2.989067'], ftwc_to_kpa: ['feet of water to kPa', 'x * 2.989067'],
  kpa_to_inhg: ['kPa to inches of mercury (barometric)', 'x / 3.386389'], inhg_to_kpa: ['inches of mercury to kPa', 'x * 3.386389'],
  lps_to_cfm: ['air flow L/s to cfm', 'x * 2.118880'], cfm_to_lps: ['air flow cfm to L/s', 'x / 2.118880'],
  m3h_to_cfm: ['air flow m3/h to cfm', 'x / 1.699011'], cfm_to_m3h: ['air flow cfm to m3/h', 'x * 1.699011'],
  lps_to_gpm: ['water flow L/s to US gpm', 'x * 15.85032'], gpm_to_lps: ['water flow US gpm to L/s', 'x / 15.85032'],
  m3h_to_gpm: ['water flow m3/h to US gpm', 'x * 4.402868'], gpm_to_m3h: ['water flow US gpm to m3/h', 'x / 4.402868'],
  ms_to_fpm: ['air velocity m/s to ft/min', 'x * 196.8504'], fpm_to_ms: ['air velocity ft/min to m/s', 'x / 196.8504'],
  kw_to_tons: ['kW to tons of refrigeration', 'x / 3.516853'], tons_to_kw: ['tons of refrigeration to kW', 'x * 3.516853'],
  kw_to_btuh: ['kW to Btu/h', 'x * 3412.142'], btuh_to_kw: ['Btu/h to kW', 'x / 3412.142'],
  kw_to_hp: ['kW to horsepower', 'x / 0.7456999'], hp_to_kw: ['horsepower to kW', 'x * 0.7456999'],
  kwh_to_kbtu: ['energy kWh to kBtu', 'x * 3.412142'], kbtu_to_kwh: ['energy kBtu to kWh', 'x / 3.412142'],
  gkg_to_grlb: ['humidity ratio g/kg to grains/lb', 'x * 7.0'], grlb_to_gkg: ['humidity ratio grains/lb to g/kg', 'x / 7.0'],
  kjkg_to_btulb: ['psychrometric enthalpy kJ/kg (0 C base) to Btu/lb (0 F base)', '(x + 17.884) / 2.326'], btulb_to_kjkg: ['psychrometric enthalpy Btu/lb to kJ/kg', 'x * 2.326 - 17.884'],
  m3kg_to_ft3lb: ['specific volume m3/kg to ft3/lb', 'x * 16.01846'], ft3lb_to_m3kg: ['specific volume ft3/lb to m3/kg', 'x / 16.01846'],
};

export const FUNCS = {
  ...Object.fromEntries(Object.entries(PSY).flatMap(([k, [si, ip]]) => [[k, { doc: si, group: 'psy' }], [`${k}_ip`, { doc: ip, group: 'psy' }]])),
  ...Object.fromEntries(Object.entries(PLANT).map(([k, doc]) => [k, { doc, group: 'plant' }])),
  ...Object.fromEntries(Object.entries(CONV).map(([k, [doc]]) => [k, { doc: `${k}(x): ${doc}`, group: 'conv' }])),
};

// Helpers start with __ and end in the unit system (__pws_si, __pws_ip), so
// a program only gets the formulas of the units it uses; a program may use
// such a name for a variable.
const UNITS = {
  si: {
    patm: '101325.0', tp: '0.01', lo: '-100.0', hi: '200.0', k0: '273.15',
    water: '-5.8002206e3 / k + 1.3914993 - 4.8640239e-2 * k + 4.1764768e-5 * k * k - 1.4452093e-8 * k * k * k + 6.5459673 * ln(k)',
    ice: '-5.6745359e3 / k + 6.3925247 - 9.677843e-3 * k + 6.2215701e-7 * k * k + 2.0747825e-9 * k * k * k - 9.484024e-13 * k * k * k * k + 4.1635019 * ln(k)',
    wbWater: '((2501.0 - 2.326 * wb) * ws - 1.006 * (t - wb)) / (2501.0 + 1.86 * t - 4.186 * wb)',
    wbIce: '((2830.0 - 0.24 * wb) * ws - 1.006 * (t - wb)) / (2830.0 + 1.86 * t - 2.1 * wb)',
    h: '1.006 * t + w * (2501.0 + 1.86 * t)',
    v: '0.287042 * (t + 273.15) * (1.0 + 1.607858 * w) / 101.325',
    wunit: '1000.0',
  },
  ip: {
    patm: '14.696', tp: '32.018', lo: '-148.0', hi: '392.0', k0: '459.67',
    water: '-1.0440397e4 / k - 1.1294650e1 - 2.7022355e-2 * k + 1.2890360e-5 * k * k - 2.4780681e-9 * k * k * k + 6.5459673 * ln(k)',
    ice: '-1.0214165e4 / k - 4.8932428 - 5.3765794e-3 * k + 1.9202377e-7 * k * k + 3.5575832e-10 * k * k * k - 9.0344688e-14 * k * k * k * k + 4.1635019 * ln(k)',
    wbWater: '((1093.0 - 0.556 * wb) * ws - 0.24 * (t - wb)) / (1093.0 + 0.444 * t - wb)',
    wbIce: '((1220.0 - 0.04 * wb) * ws - 0.24 * (t - wb)) / (1220.0 + 0.444 * t - 0.48 * wb)',
    h: '0.24 * t + w * (1061.0 + 0.444 * t)',
    v: '0.370486 * (t + 459.67) * (1.0 + 1.607858 * w) / 14.696',
    wunit: '7000.0',
  },
};
const PSY_SRC = Object.entries(UNITS).map(([u, c]) => {
  const s = u === 'ip' ? '_ip' : '';
  return `
func __lnpws_${u}(t: float): float
  var k = t + ${c.k0}
  if t >= ${c.tp} then
    return ${c.water}
  end
  return ${c.ice}
end
func __pws_${u}(t: float): float
  return exp(__lnpws_${u}(t))
end
func __w_${u}(pw: float): float
  return 0.621945 * pw / (${c.patm} - pw)
end
func __pw_${u}(w: float): float
  return ${c.patm} * w / (0.621945 + w)
end
func __wrh_${u}(t: float, rh: float): float
  return __w_${u}(clamp(rh, 0.0, 100.0) / 100.0 * __pws_${u}(t))
end
func __rhw_${u}(t: float, w: float): float
  return clamp(100.0 * __pw_${u}(max(w, 0.0)) / __pws_${u}(t), 0.0, 100.0)
end
func __dew_${u}(pw: float): float
  var lo = ${c.lo}
  var hi = ${c.hi}
  if not (pw > 0.0) then
    return lo
  end
  var lp = ln(pw)
  var mid = 0.0
  for i = 1 to 24
    mid = (lo + hi) / 2.0
    if __lnpws_${u}(mid) < lp then
      lo = mid
    else
      hi = mid
    end
  end
  return (lo + hi) / 2.0
end
func __wwb_${u}(t: float, wb: float): float
  var ws = __w_${u}(__pws_${u}(wb))
  if wb >= ${c.tp} then
    return ${c.wbWater}
  end
  return ${c.wbIce}
end
func __wb_${u}(t: float, w: float): float
  var lo = ${c.lo}
  var hi = max(t, lo)
  var mid = 0.0
  for i = 1 to 24
    mid = (lo + hi) / 2.0
    if __wwb_${u}(t, mid) < w then
      lo = mid
    else
      hi = mid
    end
  end
  return (lo + hi) / 2.0
end
func psat${s}(t: float): float
  return __pws_${u}(t)
end
func dewpoint${s}(t: float, rh: float): float
  return __dew_${u}(clamp(rh, 0.0, 100.0) / 100.0 * __pws_${u}(t))
end
func wetbulb${s}(t: float, rh: float): float
  return __wb_${u}(t, __wrh_${u}(t, rh))
end
func humratio${s}(t: float, rh: float): float
  return ${c.wunit} * __wrh_${u}(t, rh)
end
func enthalpy${s}(t: float, rh: float): float
  var w = __wrh_${u}(t, rh)
  return ${c.h}
end
func specvol${s}(t: float, rh: float): float
  var w = __wrh_${u}(t, rh)
  return ${c.v}
end
func rh_dp${s}(t: float, dp: float): float
  return clamp(100.0 * __pws_${u}(dp) / __pws_${u}(t), 0.0, 100.0)
end
func rh_wb${s}(t: float, wb: float): float
  return __rhw_${u}(t, __wwb_${u}(t, wb))
end
func rh_w${s}(t: float, w: float): float
  return __rhw_${u}(t, w / ${c.wunit})
end`;
}).join('\n');

export const FUNCS_SRC = `${PSY_SRC}
func reset_sched(x: float, x1: float, x2: float, y1: float, y2: float): float
  if x2 == x1 then
    return y1
  end
  return y1 + clamp((x - x1) / (x2 - x1), 0.0, 1.0) * (y2 - y1)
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
  return ((unit - lead % n) % n + n) % n < count
end
func chw_kw(flow: float, t_ret: float, t_sup: float): float
  return flow * 4.18 * (t_ret - t_sup)
end
func chw_tons(flow: float, t_ret: float, t_sup: float): float
  return flow * (t_ret - t_sup) / 24.0
end
func air_kw(flow: float, t_in: float, t_out: float): float
  return flow * 0.0012072 * (t_in - t_out)
end
func air_btuh(flow: float, t_in: float, t_out: float): float
  return 1.08 * flow * (t_in - t_out)
end
${Object.entries(CONV).map(([k, [, e]]) => `func ${k}(x: float): float\n  return ${e}\nend`).join('\n')}
`;

export const GROUPS = { block: 'Control blocks', gen: 'Signal generators and random numbers', psy: 'Psychrometrics', plant: 'Air side and plant', conv: 'Unit conversion' };

// docs for the editor, help and autocomplete
export const LIBRARY = {
  ...Object.fromEntries(Object.entries(BLOCKS).map(([k, v]) => [k, { doc: v.doc, block: true, group: v.group ?? 'block' }])),
  ...FUNCS,
};
