// The AI tab: provider, model, key, and the conversation (ai.js), with the
// TinyScan tools (aitools.js) plus reading and writing the editor.
//
// Keys are sent only to the chosen provider. They stay in memory unless the
// person ticks "remember" (then localStorage, per provider).

import { Chat, PROVIDERS, listModels, modelRefused, pickModel, addHistory } from './ai.js';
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
  // an earlier message being edited: { bubble, mark }
  let editing = null;
  const editBar = $('#aiEditing'), histSel = $('#aiHistory');
  // prompts sent before, newest last (kept in this browser)
  let history = [];
  try { history = JSON.parse(get('history') ?? '[]').filter((x) => typeof x === 'string' && x.length <= 8000).slice(-50); } catch { /* bad entry */ }
  let histPos = history.length, draft = '';

  prov.innerHTML = '';
  for (const [id, p] of Object.entries(PROVIDERS)) {
    const o = document.createElement('option');
    o.value = id;
    o.textContent = p.label;
    prov.appendChild(o);
  }
  prov.value = PROVIDERS[get('provider')] ? get('provider') : 'anthropic';

  // the listed models, in a real drop-down: a <datalist> shows only the
  // names that match what the box already holds, so just the current one
  const pick = $('#aiModels');
  function syncPick() {
    if (pick.hidden) return;
    const v = model.value.trim();
    pick.value = [...pick.options].some((o) => o.value === v) ? v : '';
  }
  function setModel(v) {
    model.value = v;
    set(`model.${prov.value}`, v || null);
    syncPick();
  }
  pick.onchange = () => { if (pick.value) setModel(pick.value); };

  function showProvider() {
    const p = prov.value;
    model.value = get(`model.${p}`) || PROVIDERS[p].model;
    keys[p] ??= get(`key.${p}`) ?? '';
    key.value = keys[p];
    key.placeholder = `API key (${PROVIDERS[p].keyHint})`;
    remember.checked = get(`key.${p}`) !== null;
    pick.innerHTML = '';
    pick.hidden = true;
    newChat();
  }
  function newChat() {
    busy?.abort();
    stopEditing();
    chat = new Chat(prov.value);
    log.textContent = '';
    const h = document.createElement('div');
    h.className = 'hint';
    h.textContent = `Ask ${PROVIDERS[prov.value].label.split(' ')[0]} to write or change your program. It can read and change the editor (Undo takes a change back), read the language reference and the examples, compile, and simulate with inputs you describe. It can't upload to a board.\n\n` +
      `It uses your own API key (get one at ${PROVIDERS[prov.value].keyUrl}). The key and your program go only to ${PROVIDERS[prov.value].label}, and its use is billed to your account.`;
    log.appendChild(h);
  }

  prov.onchange = () => { set('provider', prov.value); showProvider(); };
  model.onchange = () => setModel(model.value.trim());
  key.oninput = () => {
    keys[prov.value] = key.value.trim();
    if (remember.checked) set(`key.${prov.value}`, keys[prov.value]);
  };
  remember.onchange = () => set(`key.${prov.value}`, remember.checked ? keys[prov.value] ?? '' : null);
  $('#aiNew').onclick = newChat;
  $('#aiListModels').onclick = async () => {
    try {
      const list = await listModels(prov.value, keys[prov.value]);
      pick.innerHTML = '';
      const head = document.createElement('option');
      head.value = '';
      head.textContent = `${list.length} models…`;
      head.disabled = true;
      pick.appendChild(head);
      for (const m of list) { const o = document.createElement('option'); o.value = m; o.textContent = m; pick.appendChild(o); }
      pick.hidden = list.length === 0;
      syncPick();
      note(list.length ? `${list.length} models your key can use for coding, in the list next to the model box. Pick one there, or type any name in the box.` : 'Your key can use no coding models of this provider.');
    } catch (e) { add('m err', `Could not list the models: ${why(e)}`); }
  };

  const scroll = () => { log.scrollTop = log.scrollHeight; };

  // "Waiting for … 12 s": shows the page is not frozen while a model works
  const statusBox = $('#aiStatus'), statusText = $('#aiStatusText');
  const waiting = { timer: 0, start: 0, since: 0, step: 0, what: '' };
  const secs = (t) => { const s = Math.floor((Date.now() - t) / 1000); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`; };
  function showWait() {
    if (!waiting.timer) return;
    const total = waiting.step > 1 ? ` · ${secs(waiting.start)} in all` : '';
    const slow = Date.now() - waiting.since > 45000 ? ' · thinking models can take a few minutes; Stop ends it' : '';
    statusText.textContent = `${waiting.what}${waiting.step > 1 ? ` (step ${waiting.step})` : ''}… ${secs(waiting.since)}${total}${slow}`;
  }
  function wait(what, step) {
    const now = Date.now();
    if (!waiting.timer) { waiting.start = now; waiting.timer = setInterval(showWait, 1000); }
    Object.assign(waiting, { what, step, since: now });
    statusBox.hidden = false;
    showWait();
  }
  function stopWait() {
    clearInterval(waiting.timer);
    waiting.timer = 0;
    statusBox.hidden = true;
  }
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

  // --- reusing prompts: history, Edit and Resend ---------------------------
  function showHistory() {
    histSel.length = 1;
    for (const h of [...history].reverse()) {
      const o = document.createElement('option');
      o.value = h;
      const one = h.replace(/\s+/g, ' ');
      o.textContent = one.length > 70 ? one.slice(0, 70) + '…' : one;
      o.title = h;
      histSel.appendChild(o);
    }
    histSel.disabled = !history.length;
  }
  function putInBox(s) {
    text.value = s;
    text.focus();
    text.setSelectionRange(s.length, s.length);
  }
  histSel.onchange = () => {
    if (histSel.value) putInBox(histSel.value);
    histSel.value = '';
    histPos = history.length;
  };
  // ↑ on the first line and ↓ on the last line step through the history
  function recall(e) {
    const v = text.value, a = text.selectionStart;
    if (a !== text.selectionEnd || !history.length) return false;
    if (e.key === 'ArrowUp') {
      if (v.lastIndexOf('\n', a - 1) !== -1 || histPos === 0) return false;
      if (histPos === history.length) draft = v;
      histPos--;
    } else {
      if (v.indexOf('\n', a) !== -1 || histPos >= history.length) return false;
      histPos++;
    }
    putInBox(histPos === history.length ? draft : history[histPos]);
    return true;
  }

  function stopEditing() {
    editing?.bubble.classList.remove('editing');
    editing = null;
    editBar.hidden = true;
  }
  $('#aiCancelEdit').onclick = () => { stopEditing(); text.value = ''; text.focus(); };
  function edit(bubble, mark, q) {
    if (busy) return;
    stopEditing();
    editing = { bubble, mark };
    bubble.classList.add('editing');
    editBar.hidden = false;
    putInBox(q);
  }
  // forget a sent message and everything after it, in the chat and on screen
  function rewind(bubble, mark) {
    chat.rewind(Math.min(mark, chat.msgs.length));
    while (bubble.nextSibling) bubble.nextSibling.remove();
    bubble.remove();
  }
  function addUser(q, mark) {
    const d = add('m user', q);
    const acts = document.createElement('div');
    acts.className = 'acts';
    const b1 = document.createElement('button'), b2 = document.createElement('button');
    b1.textContent = 'Edit';
    b1.title = 'Change this message and send it again: the conversation goes back to this point';
    b1.onclick = () => edit(d, mark, q);
    b2.textContent = 'Resend';
    b2.title = 'Send this message again: the conversation goes back to this point (changes to the editor stay: Undo takes them back)';
    b2.onclick = () => { if (!busy) go(q, { bubble: d, mark }); };
    acts.append(b1, b2);
    d.appendChild(acts);
    return d;
  }

  async function go(again, from) {
    if (busy) { busy.abort(); return; }
    const q = (again ?? text.value).trim();
    if (!q) return;
    if (!keys[prov.value]) { add('m err', `Enter your ${PROVIDERS[prov.value].label} API key first.`); key.focus(); return; }
    log.querySelector('.hint')?.remove();
    from ??= editing;
    if (from) rewind(from.bubble, from.mark);
    if (again === undefined) text.value = '';
    stopEditing();
    history = addHistory(history, q);
    set('history', JSON.stringify(history));
    histPos = history.length;
    draft = '';
    showHistory();
    const bubble = addUser(q, chat.msgs.length);
    busy = new AbortController();
    send.textContent = 'Stop';
    const system = `${INSTRUCTIONS}\n\nThe person is using the TinyScan IDE; the selected board is "${ctx.board().name}". When they speak of "my program" or "this", read it with read_editor. To change their program, call write_editor with the whole new program (they can undo it), after it compiles. The editor holds the person's program, not your drafts: try programs, test snippets and probes with compile and simulate (they take the source), and call write_editor only with the finished program, normally once per answer and as your last step. write_editor compiles it and returns the result, so it needs no compile after it. Once the program is in the editor, don't repeat it in your reply: say in a few sentences what it does and which slots it uses. Show code in \`\`\`tinyscan blocks.`;
    const onEvent = (ev) => {
      if (ev.type === 'text') addBot(ev.text); else if (ev.type === 'tool') addTool(ev); else note(ev.text);
      if (ev.type === 'tool') wait(`Running ${ev.name}, then back to the AI`, waiting.step);
    };
    const who = () => `Waiting for ${PROVIDERS[prov.value].label} · ${model.value.trim()}`;
    const onWait = ({ step }) => wait(who(), step);
    wait(who(), 1);
    const tried = [];
    try {
      // a refused model (retired, or not for this key): change to another one and ask again
      for (;;) {
        try {
          await chat.send({ key: keys[prov.value], model: model.value.trim(), text: q, tools, system, signal: busy.signal, onEvent, onWait });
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
          setModel(next);
        }
      }
    } catch (e) {
      // the message was not kept: mark it, and put it back in the box to send again
      bubble.classList.add('failed');
      bubble.title = 'Not sent: Resend, or change it in the box below';
      add('m err', why(e));
      if (!text.value.trim()) putInBox(q);
    } finally {
      stopWait();
      busy = null;
      send.textContent = 'Send';
    }
  }
  send.onclick = () => go();
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); go(); }
    else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing && recall(e)) e.preventDefault();
    else if (e.key === 'Escape' && editing) { e.preventDefault(); stopEditing(); text.value = ''; }
  });
  text.addEventListener('input', () => { histPos = history.length; });

  showHistory();
  showProvider();
}
