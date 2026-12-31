// The IDE's AI assistant: talks to Claude (Anthropic), Gemini (Google),
// ChatGPT (OpenAI), DeepSeek or OpenRouter straight from the browser with the person's own API key,
// and lets the model call the TinyScan tools (aitools.js) in a loop.
//
//   const chat = new Chat(provider)                 one conversation
//   await chat.send({ key, model, text, tools, system, onEvent, onWait, signal, fetch })
//
// onEvent({ type: 'text', text }) | ({ type: 'tool', name, args, result, error })
// onWait({ step }): a request to the model starts (step 1, then one more after
// each round of tool calls), for a "waiting" display; it ends at the next event
// The conversation is kept in the provider's own message format, so a chat
// stays with one provider; switching provider starts a new one.
//
// Providers retire models often. The defaults below are only a start: when a
// model is refused, the panel picks another (modelRefused, pickModel).

export const PROVIDERS = {
  anthropic: {
    label: 'Claude (Anthropic)',
    model: 'claude-sonnet-5-5',
    keyHint: 'sk-ant-…',
    keyUrl: 'console.anthropic.com → API keys',
  },
  gemini: {
    label: 'Gemini (Google)',
    model: 'gemini-3.5-flash-lite',
    keyHint: 'AIza…',
    keyUrl: 'aistudio.google.com → Get API key',
  },
  openai: {
    label: 'ChatGPT (OpenAI)',
    model: 'gpt-5',
    keyHint: 'sk-…',
    keyUrl: 'platform.openai.com → API keys',
  },
  deepseek: {
    label: 'DeepSeek',
    model: 'deepseek-flash',
    keyHint: 'sk-…',
    keyUrl: 'platform.deepseek.com → API keys',
  },
  openrouter: {
    label: 'OpenRouter',
    model: 'deepseek/deepseek-v4.1-flash',
    keyHint: 'sk-or-…',
    keyUrl: 'openrouter.ai → Keys',
  },
};
// The only hosts the IDE talks to (also in its Content-Security-Policy).
export const API_HOSTS = ['https://api.anthropic.com', 'https://generativelanguage.googleapis.com', 'https://api.openai.com', 'https://api.deepseek.com', 'https://openrouter.ai'];

const MAX_ROUNDS = 16;  // model turns per message (each may call tools)
const MAX_TOKENS = 8192;

// A busy or overloaded provider (429, 500, 502, 503, 504) is asked again
// after a pause: 2 s, then 6 s.
export const RETRY_MS = [2000, 6000];
// One request may take this long (an overloaded model can hold it open).
export const LIMITS = { requestMs: 120000 };
const BUSY = new Set([429, 500, 502, 503, 504]);
const pause = (ms, signal) => new Promise((res, rej) => {
  if (signal?.aborted) return rej(signal.reason);
  const id = setTimeout(res, ms);
  signal?.addEventListener('abort', () => { clearTimeout(id); rej(signal.reason); }, { once: true });
});
async function post(f, url, headers, body, signal, onRetry) {
  for (let i = 0; ; i++) {
    signal?.throwIfAborted();
    const ac = new AbortController();
    const stop = () => ac.abort(signal.reason);
    signal?.addEventListener('abort', stop, { once: true });
    let late = false;
    const timer = setTimeout(() => { late = true; ac.abort(); }, LIMITS.requestMs);
    let r;
    try {
      r = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ac.signal });
      if (!BUSY.has(r.status) || i >= RETRY_MS.length) return await answer(r);
    } catch (e) {
      if (late) {
        const t = new Error(`no answer in ${LIMITS.requestMs / 1000} s`);
        t.status = 504;
        throw t;
      }
      throw e;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
    onRetry?.(r.status, RETRY_MS[i]);
    await pause(RETRY_MS[i], signal);
  }
}
async function answer(r) {
  let j = null;
  try { j = await r.json(); } catch { /* not JSON */ }
  if (!r.ok) {
    const m = j?.error?.message ?? j?.error?.status ?? j?.message ?? r.statusText;
    const e = new Error(`${r.status}${m ? ': ' + m : ''}`);
    e.status = r.status;
    throw e;
  }
  if (!j) throw new Error('the reply was not JSON');
  return j;
}

const anthropicHeaders = (key) => ({
  'x-api-key': key,
  'anthropic-version': '2023-06-01',
  'anthropic-dangerous-direct-browser-access': 'true', // a page with the person's own key
});

// The models a key can use that can do the IDE's work: write code and call
// its tools (as this file calls each API), newest names first where the API
// says. Left out: speech, image, embedding and other special models, models
// with no tool calling, and old ones too weak to write programs.
export const CODING_MODEL = {
  // Claude 3 and older
  anthropic: (id) => /^claude-/.test(id) && !/^claude-(instant|[12]\b|[12]\.|3-(opus|sonnet|haiku))/.test(id),
  // 2.5 and newer (and the -latest names): the older ones are retired or
  // write poor code; not speech, image, music, embedding or Q&A models
  gemini: (id) => /^gemini-/.test(id) && !/^gemini-(1\.|2\.0|exp)/.test(id)
    && !/(tts|audio|dialog|image|banana|transcribe|embedding|omni|robotics|computer-use|customtools|live|aqa)/.test(id),
  // tool calling in Chat Completions: not chatgpt-* or *-chat-latest (no
  // tools), o1-mini/o1-preview, Responses-only models (-pro, -codex,
  // -deep-research), GPT-3.5 or GPT-4 (only 4o, 4.1 and newer)
  openai: (id) => /^(gpt-|o\d)/.test(id)
    && !/(audio|realtime|transcribe|tts|image|search|embedding|instruct|chat-latest|codex|deep-research|-pro\b|-pro-)/.test(id)
    && !/^(gpt-3|gpt-4(-|$)|o1-(mini|preview))/.test(id),
  // DeepSeek V4 (deepseek-flash, deepseek-v4-pro; the older names
  // deepseek-chat and deepseek-reasoner now run deepseek-flash): all call tools
  deepseek: (id) => /^deepseek-/.test(id) && !/(coder|ocr|vl\b|embedding)/.test(id),
  // OpenRouter's list says what each model takes: tools, text in and text
  // only out (not image, audio or video makers). ':batch' models answer
  // only later, through the batch API; ':tee' are the same models again.
  openrouter: (m) => (m.supported_parameters ?? []).includes('tools')
    && (m.architecture?.input_modalities ?? ['text']).includes('text')
    && (m.architecture?.output_modalities ?? ['text']).join() === 'text'
    && !/:(batch|tee|online)$/.test(m.id),
};

export async function listModels(provider, key, f = fetch) {
  if (provider === 'anthropic') {
    const j = await answer(await f('https://api.anthropic.com/v1/models?limit=100', { headers: anthropicHeaders(key) }));
    return (j.data ?? []).map((m) => m.id).filter(CODING_MODEL.anthropic);
  }
  if (provider === 'gemini') {
    const j = await answer(await f('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': key } }));
    // the API marks thinking models; one marked as not thinking is left out
    return (j.models ?? []).filter((m) => m.supportedGenerationMethods?.includes('generateContent') && m.thinking !== false)
      .map((m) => m.name.replace(/^models\//, '')).filter(CODING_MODEL.gemini);
  }
  if (provider === 'openai') {
    const j = await answer(await f('https://api.openai.com/v1/models', { headers: { authorization: `Bearer ${key}` } }));
    return (j.data ?? []).map((m) => m.id).filter(CODING_MODEL.openai).sort().reverse();
  }
  if (provider === 'openrouter') {
    const j = await answer(await f('https://openrouter.ai/api/v1/models', { headers: { authorization: `Bearer ${key}` } }));
    return (j.data ?? []).filter(CODING_MODEL.openrouter).map((m) => m.id);
  }
  if (provider === 'deepseek') {
    const j = await answer(await f('https://api.deepseek.com/models', { headers: { authorization: `Bearer ${key}` } }));
    return (j.data ?? []).map((m) => m.id).filter(CODING_MODEL.deepseek);
  }
  throw new Error(`unknown provider ${provider}`);
}

// Was the request refused because of the model (retired, unknown, not for
// this key)? Returns { suggested } (a model the message names, or null),
// or null when the error is something else.
export function modelRefused(e) {
  const m = String(e?.message ?? '');
  const aboutModel = /\bmodel\b/i.test(m) && (e.status === 404 || /not (found|available|supported)|no longer|does not exist|deprecated|retired|do not have access/i.test(m));
  if (!aboutModel) return null;
  const s = /(?:use|try|switch to|migrate to)\s+(?:the\s+)?(?:model\s+)?[`'"]?(?:models\/)?([A-Za-z0-9][\w.-]*[A-Za-z0-9])/i.exec(m);
  return { suggested: s && /\d/.test(s[1]) ? s[1] : null };
}

// The model to fall back on, from the ones a key can use: the newest
// general model of the provider's middle tier, then any.
export function pickModel(provider, list, skip = []) {
  const ok = list.filter((m) => !skip.includes(m));
  const ver = (m) => (/(\d+(?:[.-]\d+)?)/.exec(m)?.[1] ?? '0').replace('-', '.');
  const newest = (xs) => xs.sort((a, b) => parseFloat(ver(b)) - parseFloat(ver(a)) || a.length - b.length)[0];
  const tiers = {
    gemini: [/^gemini-[\d.]+-flash$/, /^gemini-[\d.]+-flash-lite$/, /^gemini-[\d.]+-pro$/, /^gemini-/],
    anthropic: [/^claude-sonnet-[\d-]+$/, /^claude-sonnet/, /^claude-opus/, /^claude-/],
    openai: [/^gpt-[\d.]+$/, /^gpt-[\d.]+-mini$/, /^gpt-/, /^o\d/],
    openrouter: [/^deepseek\/deepseek-v[\d.]+-flash$/, /^google\/gemini-[\d.]+-flash$/, /^anthropic\/claude-sonnet-/, /^openai\/gpt-[\d.]+-mini$/, /^(deepseek|google|anthropic|openai|qwen|z-ai|moonshotai)\//, /./],
    deepseek: [/^deepseek-flash$/, /^deepseek-v[\d.]+-flash$/, /^deepseek-v[\d.]+-pro$/, /^deepseek-chat$/, /^deepseek-/],
  }[provider] ?? [/./];
  for (const re of tiers) {
    // skip previews and dated snapshots when a plain name exists
    const xs = ok.filter((m) => re.test(m));
    const plain = xs.filter((m) => !/(preview|exp|latest|\d{4}-?\d{2}-?\d{2}|\d{3,})$/.test(m));
    const pick = newest(plain.length ? plain : xs);
    if (pick) return pick;
  }
  return ok[0] ?? null;
}

// ------------------------------------------------------------------ one model turn per provider
// Each returns { texts: [string], calls: [{ id, name, args }], done }, and
// appends the model's reply to msgs. results(calls, outputs) appends the tool results.

// reasoning: the fields of a thinking model's reasoning that go back while it
// calls tools for one message (DeepSeek: reasoning_content; OpenRouter:
// reasoning and reasoning_details, which carry Gemini's thought signatures
// and Claude's signed thinking), dropped at the next message
// Prompt caching. Every request re-sends the conversation; providers can
// bill the part they have seen before at about a tenth. OpenAI, DeepSeek
// and Gemini do it by themselves; Claude only caches up to the blocks a
// request marks. The marks go on a copy: the tools and system prompt (the
// same in every request), and the newest message, so the next request finds
// everything before it in the cache.
const CACHE = { type: 'ephemeral' };
function cacheLast(m) {
  if (typeof m.content === 'string') return { ...m, content: [{ type: 'text', text: m.content, cache_control: CACHE }] };
  if (Array.isArray(m.content) && m.content.length) return { ...m, content: [...m.content.slice(0, -1), { ...m.content.at(-1), cache_control: CACHE }] };
  return m;
}
const cachedTail = (msgs) => msgs.length ? [...msgs.slice(0, -1), cacheLast(msgs.at(-1))] : msgs;

function chatCompletions(url, { maxTokens = 0, reasoning = [], cache = () => false } = {}) {
  return {
    async turn({ f, key, model, system, tools, msgs, signal, onRetry }) {
      const marks = cache(model);
      const j = await post(f, url, { authorization: `Bearer ${key}` }, {
        model, messages: marks ? [cacheLast({ role: 'system', content: system }), ...cachedTail(msgs)] : [{ role: 'system', content: system }, ...msgs],
        tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })),
        ...(maxTokens ? { max_tokens: maxTokens } : {}),
      }, signal, onRetry);
      const ch = j.choices?.[0];
      const m = ch?.message ?? { role: 'assistant', content: '' };
      const think = m.tool_calls?.length ? Object.fromEntries(reasoning.filter((k) => m[k] != null).map((k) => [k, m[k]])) : {};
      msgs.push({ role: 'assistant', content: m.content ?? null, ...think, ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}) });
      return {
        texts: m.content ? [m.content] : [],
        calls: (m.tool_calls ?? []).filter((c) => c.type === 'function').map((c) => {
          let args = {};
          try { args = JSON.parse(c.function.arguments || '{}'); } catch { args = { __bad: c.function.arguments }; }
          return { id: c.id, name: c.function.name, args };
        }),
        stop: ch?.finish_reason,
      };
    },
    user(msgs, text) {
      // a new message: the reasoning behind earlier answers is not sent again
      for (const m of msgs) for (const k of reasoning) delete m[k];
      msgs.push({ role: 'user', content: text });
    },
    results(msgs, calls, outs) {
      calls.forEach((c, i) => msgs.push({ role: 'tool', tool_call_id: c.id, content: outs[i].text }));
    },
  };
}

const ADAPTERS = {
  anthropic: {
    async turn({ f, key, model, system, tools, msgs, signal, onRetry }) {
      const j = await post(f, 'https://api.anthropic.com/v1/messages', anthropicHeaders(key), {
        model, max_tokens: MAX_TOKENS,
        system: [{ type: 'text', text: system, cache_control: CACHE }],
        messages: cachedTail(msgs),
        tools: tools.map((t, i) => ({ name: t.name, description: t.description, input_schema: t.schema, ...(i === tools.length - 1 ? { cache_control: CACHE } : {}) })),
      }, signal, onRetry);
      const content = j.content ?? [];
      msgs.push({ role: 'assistant', content });
      return {
        texts: content.filter((b) => b.type === 'text').map((b) => b.text),
        calls: content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: b.input ?? {} })),
        stop: j.stop_reason,
      };
    },
    user: (msgs, text) => msgs.push({ role: 'user', content: text }),
    results(msgs, calls, outs) {
      msgs.push({ role: 'user', content: calls.map((c, i) => ({ type: 'tool_result', tool_use_id: c.id, content: outs[i].text, ...(outs[i].error ? { is_error: true } : {}) })) });
    },
  },

  openai: chatCompletions('https://api.openai.com/v1/chat/completions'),

  // DeepSeek's API is OpenAI's Chat Completions. Its models think first and
  // return reasoning_content: while one is calling tools to answer a
  // message, that is sent back with its turns; once the message is answered
  // it is dropped, as DeepSeek's API asks. The thinking counts towards
  // max_tokens, hence the larger limit.
  deepseek: chatCompletions('https://api.deepseek.com/chat/completions', { maxTokens: 4 * MAX_TOKENS, reasoning: ['reasoning_content'] }),
  // OpenRouter: OpenAI's format for every model it serves
  openrouter: chatCompletions('https://openrouter.ai/api/v1/chat/completions', { maxTokens: 4 * MAX_TOKENS, reasoning: ['reasoning', 'reasoning_details'], cache: (model) => /^anthropic\//.test(model) }),

  gemini: {
    async turn({ f, key, model, system, tools, msgs, signal, onRetry }) {
      if (!/^[\w.-]+$/.test(model)) throw new Error('bad model name');
      const j = await post(f, `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { 'x-goog-api-key': key }, {
        systemInstruction: { parts: [{ text: system }] },
        contents: msgs,
        tools: [{
          functionDeclarations: tools.map((t) => ({
            name: t.name, description: t.description,
            // Gemini refuses an object schema without properties
            ...(Object.keys(t.schema.properties ?? {}).length ? { parameters: t.schema } : {}),
          })),
        }],
      }, signal, onRetry);
      const cand = j.candidates?.[0];
      if (!cand) throw new Error(`no answer${j.promptFeedback?.blockReason ? ' (blocked: ' + j.promptFeedback.blockReason + ')' : ''}`);
      const parts = cand.content?.parts ?? [];
      msgs.push({ role: 'model', parts }); // as sent: it may carry thought signatures
      return {
        texts: parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text),
        calls: parts.filter((p) => p.functionCall).map((p) => ({ id: p.functionCall.id, name: p.functionCall.name, args: p.functionCall.args ?? {} })),
        stop: cand.finishReason,
      };
    },
    user: (msgs, text) => msgs.push({ role: 'user', parts: [{ text }] }),
    results(msgs, calls, outs) {
      msgs.push({
        role: 'user',
        parts: calls.map((c, i) => ({ functionResponse: { ...(c.id ? { id: c.id } : {}), name: c.name, response: outs[i].error ? { error: outs[i].text } : { result: outs[i].text } } })),
      });
    },
  },
};

export class Chat {
  constructor(provider) {
    if (!ADAPTERS[provider]) throw new Error(`unknown provider ${provider}`);
    this.provider = provider;
    this.msgs = [];
  }

  async send({ key, model, text, tools, system, onEvent = () => {}, onWait = () => {}, signal, fetch: f = fetch }) {
    if (!key) throw new Error('enter an API key first');
    if (!model) throw new Error('choose a model first');
    const a = ADAPTERS[this.provider];
    const mark = this.msgs.length;
    a.user(this.msgs, text);
    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const onRetry = (status, ms) => onEvent({ type: 'note', text: `(${status === 429 ? 'too many requests' : 'the provider is busy'} (${status}): trying again in ${ms / 1000} s)` });
        onWait({ step: round + 1 });
        const r = await a.turn({ f, key, model, system, tools: tools.list, msgs: this.msgs, signal, onRetry });
        // one message per model turn, even when the reply comes in several parts
        const said = r.texts.join('');
        if (said.trim()) onEvent({ type: 'text', text: said });
        if (!r.calls.length) {
          if (r.stop === 'max_tokens' || r.stop === 'length' || r.stop === 'MAX_TOKENS') onEvent({ type: 'note', text: '(the answer was cut off at the length limit)' });
          return;
        }
        const outs = [];
        for (const c of r.calls) {
          signal?.throwIfAborted?.();
          let out;
          try {
            if (c.args.__bad !== undefined) throw new Error('the arguments were not valid JSON');
            out = { text: await tools.call(c.name, c.args) };
          } catch (e) { out = { text: `Error: ${e.message}`, error: true }; }
          outs.push(out);
          onEvent({ type: 'tool', name: c.name, args: c.args, result: out.text, error: !!out.error });
        }
        a.results(this.msgs, r.calls, outs);
      }
      onEvent({ type: 'note', text: `(stopped after ${MAX_ROUNDS} rounds of tool calls)` });
    } catch (e) {
      // keep the conversation valid: drop what this message added
      this.msgs.length = mark;
      throw e;
    }
  }

  // Go back to an earlier point (a length of msgs recorded before a send):
  // that message and everything after it are forgotten.
  rewind(mark) {
    if (!(mark >= 0 && mark <= this.msgs.length)) throw new Error('no such point in the conversation');
    this.msgs.length = mark;
  }
}

// The prompts the person sent, newest last: a repeat moves to the end.
// A very long prompt (a pasted file) is not kept: 50 of them could fill the
// browser's storage, and a full storage also stops keys being remembered.
export const HISTORY_MAX = 50, HISTORY_TEXT_MAX = 8000;
export function addHistory(list, text, max = HISTORY_MAX) {
  const t = text.trim();
  if (!t || t.length > HISTORY_TEXT_MAX) return list;
  return [...list.filter((x) => x !== t), t].slice(-max);
}
