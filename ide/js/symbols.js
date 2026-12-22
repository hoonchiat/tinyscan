// A compiled variable as rows of single values, for the watch list, the
// hover and the AI tools: an array gives one row per element (t[0], t[1] …),
// a struct one per field (z.sp, zones[2].hist[0] …). Each row is the
// symbol with the name, type, slot and cells of that one value.

const WIDE = new Set(['int64', 'uint64', 'double']);
const cellsOf = (type, layout) => (layout ? layout.cells : WIDE.has(type) ? 2 : 1);

// how many single values a variable holds
export function leafCount(s) {
  const count = (layout, arr) => (arr ?? 1) * (layout ? layout.fields.reduce((n, f) => n + count(f.struct, f.arr), 0) : 1);
  return count(s.struct, s.arr);
}

// the first `max` single values of a variable, as rows
export function leafRows(s, max = 64) {
  if (!s.arr && !s.struct) return [s];
  const out = [];
  const walk = (name, slot, type, layout, arr) => {
    if (out.length >= max) return;
    if (arr) {
      const w = cellsOf(type, layout);
      for (let i = 0; i < arr && out.length < max; i++) walk(`${name}[${i}]`, slot + i * w, type, layout, undefined);
    } else if (layout) {
      for (const f of layout.fields) walk(`${name}.${f.name}`, slot + f.off, f.type, f.struct, f.arr);
    } else {
      out.push({ ...s, name, type, slot, cells: cellsOf(type), arr: undefined, struct: undefined, of: s });
    }
  };
  walk(s.name, s.slot, s.type, s.struct, s.arr);
  return out;
}
