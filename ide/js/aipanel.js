// The AI tab: provider, model, key, and the conversation (ai.js), with the
// TinyScan tools (aitools.js) plus reading and writing the editor.
//
// Keys are sent only to the chosen provider. They stay in memory unless the
// person ticks "remember" (then localStorage, per provider).

import { Chat, PROVIDERS, listModels, modelRefused, pickModel } from './ai.js';
import { makeTools, INSTRUCTIONS } from './aitools.js';

const K = (s) => `tinyscan.ai.${s}`;
const get = (k) => { try { return localStorage.getItem(K(k)); } catch { return null; } };
const set = (k, v) => { try { if (v === null) localStorage.removeItem(K(k)); else localStorage.setItem(K(k), v); } catch { /* storage off */ } };

// ctx: { getSource(), setSource(text), board(), examples(), example(name) }
export function initAI(ctx) {
  const $ = (s) => document.querySelector(s);
  const prov = $('#aiProvider'), model = $('#aiModel'), key = $('#aiKey'), remember = $('#aiRemember');
  const log = $('#aiLog'), text = $('#aiText'), send = $('#aiSend');
  const keys = {}; // provider -> key, this page only
  const tools = makeTools({
    examples: ctx.examples, example: ctx.example, board: ctx.board,
    editor: { get: ctx.getSource, set: ctx.setSource },
  });
  let chat = null, busy = null;

  prov.innerHTML = '';
  for (const [id, p] of Object.entries(PROVIDERS)) {
    const o = document.createElement('option');
    o.value = id;
    o.textContent = p.label;
    prov.appendChild(o);
  }
  prov.value = PROVIDERS[get('provider')] ? get('provider') : 'anthropic';

  function showProvider() {
    const p = prov.value;
    model.value = get(`model.${p}`) || PROVIDERS[p].model;
    keys[p] ??= get(`key.${p}`) ?? '';
    key.value = keys[p];
    key.placeholder = `API key (${PROVIDERS[p].keyHint})`;
    remember.checked = get(`key.${p}`) !== null;
    $('#aiModels').innerHTML = '';
    newChat();
  }
  function newChat() {
    busy?.abort();
    chat = new Chat(prov.value);
    log.textContent = '';
    const h = document.createElement('div');
    h.className = 'hint';
    h.textContent = `Ask ${PROVIDERS[prov.value].label.split(' ')[0]} to write or change your program. It can read and change the editor (Undo takes a change back), read the language reference and the examples, compile, and simulate with inputs you describe. It can't upload to a board.\n\n` +
      `It uses your own API key (get one at ${PROVIDERS[prov.value].keyUrl}). The key and your program go only to ${PROVIDERS[prov.value].label}, and its use is billed to your account.`;
    log.appendChild(h);
  }

  prov.onchange = () => { set('provider', prov.value); showProvider(); };
  model.onchange = () => set(`model.${prov.value}`, model.value.trim() || null);
  key.oninput = () => {
    keys[prov.value] = key.value.trim();
    if (remember.checked) set(`key.${prov.value}`, keys[prov.value]);
  };
  remember.onchange = () => set(`key.${prov.value}`, remember.checked ? keys[prov.value] ?? '' : null);
  $('#aiNew').onclick = newChat;
  $('#aiListModels').onclick = async () => {
    try {
      const list = await listModels(prov.value, keys[prov.value]);
      const dl = $('#aiModels');
      dl.innerHTML = '';
      for (const m of list) { const o = document.createElement('option'); o.value = m; dl.appendChild(o); }
      note(`${list.length} models: ${list.slice(0, 12).join(', ')}${list.length > 12 ? ', …' : ''}. Pick one in the model box.`);
    } catch (e) { add('m err', `Could not list the models: ${why(e)}`); }
  };

  const scroll = () => { log.scrollTop = log.scrollHeight; };
  function add(cls, s) {
    const d = document.createElement('div');
    d.className = cls;
    d.textContent = s;
    log.appendChild(d);
    scroll();
    return d;
  }
  const note = (s) => add('m note', s);
  const why = (e) => (e.name === 'AbortError' ? 'stopped'
    : e instanceof TypeError ? `could not reach ${PROVIDERS[prov.value].label} (no network, or the browser blocked the request)`
    : e.status === 429 ? `${e.message}\nYour key's limit is used up for now: wait a while, or choose another model.`
    : e.status >= 500 ? `${e.message}\nThe provider is busy: send again later, or choose another model (↻ lists them).`
    : e.message);

  // the model's text: plain text, with ``` code blocks shown as code
  function addBot(s) {
    const d = document.createElement('div');
    d.className = 'm bot';
    const re = /```([\w-]*)[^\n]*\n([\s\S]*?)(?:```|$)/g;
    let last = 0, m;
    while ((m = re.exec(s))) {
      if (m.index > last) d.appendChild(document.createTextNode(s.slice(last, m.index).replace(/\n+$/, '\n')));
      const pre = document.createElement('pre');
      pre.textContent = m[2].replace(/\n$/, '');
      d.appendChild(pre);
      if (/^(tinyscan|tsn|)$/i.test(m[1]) && /\bloop\b/.test(m[2])) {
        const bar = document.createElement('div');
        bar.className = 'code-bar';
        const b = document.createElement('button');
        b.textContent = 'Put in editor';
        b.title = 'Replace the editor\'s program with this code (Undo takes it back)';
        b.onclick = () => { ctx.setSource(pre.textContent + '\n'); b.textContent = 'Done ✓'; };
        bar.appendChild(b);
        d.appendChild(bar);
      }
      last = re.lastIndex;
    }
    if (last < s.length) d.appendChild(document.createTextNode(s.slice(last)));
    log.appendChild(d);
    scroll();
  }

  function addTool(ev) {
    const args = Object.entries(ev.args ?? {}).filter(([k]) => k !== 'source').map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ');
    const first = ev.result.split('\n')[0];
    const d = add(`tool${ev.error ? ' err' : ''}`, `⚙ ${ev.name}(${args}) → ${first.length > 120 ? first.slice(0, 120) + '…' : first}`);
    d.title = 'Click to show the whole result';
    let open = false;
    d.onclick = () => { open = !open; d.textContent = open ? `⚙ ${ev.name}(${args})\n${ev.result}` : `⚙ ${ev.name}(${args}) → ${first}`; };
  }

  async function go() {
    if (busy) { busy.abort(); return; }
    const q = text.value.trim();
    if (!q) return;
    if (!keys[prov.value]) { add('m err', `Enter your ${PROVIDERS[prov.value].label} API key first.`); key.focus(); return; }
    log.querySelector('.hint')?.remove();
    add('m user', q);
    text.value = '';
    busy = new AbortController();
    send.textContent = 'Stop';
    const system = `${INSTRUCTIONS}\n\nThe person is using the TinyScan IDE; the selected board is "${ctx.board().name}". When they speak of "my program" or "this", read it with read_editor. To change their program, call write_editor with the whole new program (they can undo it), after it compiles. Show code in \`\`\`tinyscan blocks.`;
    const onEvent = (ev) => { if (ev.type === 'text') addBot(ev.text); else if (ev.type === 'tool') addTool(ev); else note(ev.text); };
    const tried = [];
    try {
      // a refused model (retired, or not for this key): change to another one and ask again
      for (;;) {
        try {
          await chat.send({ key: keys[prov.value], model: model.value.trim(), text: q, tools, system, signal: busy.signal, onEvent });
          break;
        } catch (e) {
          const refused = modelRefused(e);
          if (!refused || tried.length >= 3) throw e;
          tried.push(model.value.trim());
          let next = refused.suggested && !tried.includes(refused.suggested) ? refused.suggested : null;
          if (!next) {
            const list = await listModels(prov.value, keys[prov.value]).catch(() => []);
            next = pickModel(prov.value, list, tried);
          }
          if (!next) throw e;
          note(`The model ${tried.at(-1)} was refused (${e.message.slice(0, 160)}). Trying ${next} instead; it is kept for next time.`);
          model.value = next;
          set(`model.${prov.value}`, next);
        }
      }
    } catch (e) {
      add('m err', why(e));
    } finally {
      busy = null;
      send.textContent = 'Send';
    }
  }
  send.onclick = go;
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); go(); }
  });

  showProvider();
}
