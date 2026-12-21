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

// Helpers start with __: not listed, and a program may use such a name for a
// variable. 'ip' picks the unit system.
const PSY_SRC = `
func __lnpws(t: float, ip: bool): float
  var k = t + 273.15
  if ip then
    k = t + 459.67
    if t >= 32.018 then
      return -1.0440397e4 / k - 1.1294650e1 - 2.7022355e-2 * k + 1.2890360e-5 * k * k - 2.4780681e-9 * k * k * k + 6.5459673 * ln(k)
    end
    return -1.0214165e4 / k - 4.8932428 - 5.3765794e-3 * k + 1.9202377e-7 * k * k + 3.5575832e-10 * k * k * k - 9.0344688e-14 * k * k * k * k + 4.1635019 * ln(k)
  end
  if t >= 0.01 then
    return -5.8002206e3 / k + 1.3914993 - 4.8640239e-2 * k + 4.1764768e-5 * k * k - 1.4452093e-8 * k * k * k + 6.5459673 * ln(k)
  end
  return -5.6745359e3 / k + 6.3925247 - 9.677843e-3 * k + 6.2215701e-7 * k * k + 2.0747825e-9 * k * k * k - 9.484024e-13 * k * k * k * k + 4.1635019 * ln(k)
end
func __pws(t: float, ip: bool): float
  return exp(__lnpws(t, ip))
end
func __patm(ip: bool): float
  if ip then
    return 14.696
  end
  return 101325.0
end
func __w(pw: float, ip: bool): float
  return 0.621945 * pw / (__patm(ip) - pw)
end
func __pw(w: float, ip: bool): float
  return __patm(ip) * w / (0.621945 + w)
end
func __wrh(t: float, rh: float, ip: bool): float
  return __w(clamp(rh, 0.0, 100.0) / 100.0 * __pws(t, ip), ip)
end
func __rhw(t: float, w: float, ip: bool): float
  return clamp(100.0 * __pw(max(w, 0.0), ip) / __pws(t, ip), 0.0, 100.0)
end
func __dew(pw: float, ip: bool): float
  var lo = -100.0
  var hi = 200.0
  if ip then
    lo = -148.0
    hi = 392.0
  end
  if pw <= 0.0 then
    return lo
  end
  var lp = ln(pw)
  var mid = 0.0
  for i = 1 to 24
    mid = (lo + hi) / 2.0
    if __lnpws(mid, ip) < lp then
      lo = mid
    else
      hi = mid
    end
  end
  return (lo + hi) / 2.0
end
func __wwb(t: float, wb: float, ip: bool): float
  var ws = __w(__pws(wb, ip), ip)
  if ip then
    if wb >= 32.018 then
      return ((1093.0 - 0.556 * wb) * ws - 0.24 * (t - wb)) / (1093.0 + 0.444 * t - wb)
    end
    return ((1220.0 - 0.04 * wb) * ws - 0.24 * (t - wb)) / (1220.0 + 0.444 * t - 0.48 * wb)
  end
  if wb >= 0.01 then
    return ((2501.0 - 2.326 * wb) * ws - 1.006 * (t - wb)) / (2501.0 + 1.86 * t - 4.186 * wb)
  end
  return ((2830.0 - 0.24 * wb) * ws - 1.006 * (t - wb)) / (2830.0 + 1.86 * t - 2.1 * wb)
end
func __wb(t: float, w: float, ip: bool): float
  var lo = -100.0
  if ip then
    lo = -148.0
  end
  var hi = max(t, lo)
  var mid = 0.0
  for i = 1 to 24
    mid = (lo + hi) / 2.0
    if __wwb(t, mid, ip) < w then
      lo = mid
    else
      hi = mid
    end
  end
  return (lo + hi) / 2.0
end
func __h(t: float, w: float, ip: bool): float
  if ip then
    return 0.24 * t + w * (1061.0 + 0.444 * t)
  end
  return 1.006 * t + w * (2501.0 + 1.86 * t)
end
func __v(t: float, w: float, ip: bool): float
  if ip then
    return 0.370486 * (t + 459.67) * (1.0 + 1.607858 * w) / 14.696
  end
  return 0.287042 * (t + 273.15) * (1.0 + 1.607858 * w) / 101.325
end
${['', '_ip'].map((s) => {
  const ip = s ? 'true' : 'false';
  return `
func psat${s}(t: float): float
  return __pws(t, ${ip})
end
func dewpoint${s}(t: float, rh: float): float
  return __dew(clamp(rh, 0.0, 100.0) / 100.0 * __pws(t, ${ip}), ${ip})
end
func wetbulb${s}(t: float, rh: float): float
  return __wb(t, __wrh(t, rh, ${ip}), ${ip})
end
func humratio${s}(t: float, rh: float): float
  return ${s ? '7000.0' : '1000.0'} * __wrh(t, rh, ${ip})
end
func enthalpy${s}(t: float, rh: float): float
  return __h(t, __wrh(t, rh, ${ip}), ${ip})
end
func specvol${s}(t: float, rh: float): float
  return __v(t, __wrh(t, rh, ${ip}), ${ip})
end
func rh_dp${s}(t: float, dp: float): float
  return clamp(100.0 * __pws(dp, ${ip}) / __pws(t, ${ip}), 0.0, 100.0)
end
func rh_wb${s}(t: float, wb: float): float
  return __rhw(t, __wwb(t, wb, ${ip}), ${ip})
end
func rh_w${s}(t: float, w: float): float
  return __rhw(t, w / ${s ? '7000.0' : '1000.0'}, ${ip})
end`;
}).join('')}
`;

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
  return ((unit - lead) % n + n) % n < count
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

export const GROUPS = { block: 'Control blocks', psy: 'Psychrometrics', plant: 'Air side and plant', conv: 'Unit conversion' };

// docs for the editor, help and autocomplete
export const LIBRARY = {
  ...Object.fromEntries(Object.entries(BLOCKS).map(([k, v]) => [k, { doc: v.doc, block: true, group: 'block' }])),
  ...FUNCS,
};
