// The IDE's AI assistant: talks to Claude (Anthropic), Gemini (Google),
// ChatGPT (OpenAI) or DeepSeek straight from the browser, or to OpenCode Zen
// through the IDE's local server (tools/serve.mjs), which OpenCode needs with the person's own API key,
// and lets the model call the TinyScan tools (aitools.js) in a loop.
//
//   const chat = new Chat(provider)                 one conversation
//   await chat.send({ key, model, text, tools, system, onEvent, signal, fetch })
//
// onEvent({ type: 'text', text }) | ({ type: 'tool', name, args, result, error })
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
  opencode: {
    label: 'OpenCode Zen (local server)',
    model: 'deepseek-v4.1-flash',
    keyHint: 'oc_sk_… or sk-…',
    keyUrl: 'opencode.ai → Zen → API keys',
  },
};
// OpenCode's API answers servers but not web pages (no CORS), so the IDE
// sends OpenCode requests to its own server, tools/serve.mjs, which passes
// them on to opencode.ai. The path after this is the path on opencode.ai.
export const RELAY = '/relay/opencode';
const RELAY_HEADER = { 'x-tinyscan-relay': '1' };
// The only hosts the IDE talks to (also in its Content-Security-Policy).
export const API_HOSTS = ['https://api.anthropic.com', 'https://generativelanguage.googleapis.com', 'https://api.openai.com', 'https://api.deepseek.com'];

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
      if (!BUSY.has(r.status) || i >= RETRY_MS.length || await quotaGone(r)) return await answer(r);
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
// a 429 that waiting a few seconds will not cure: a used-up allowance
// (OpenCode's free models, a spent quota) is reported at once
async function quotaGone(r) {
  if (r.status !== 429 || typeof r.clone !== 'function') return false;
  try { return /FreeUsageLimit|usage limit reached|insufficient_quota|exceeded your current quota/i.test(await r.clone().text()); } catch { return false; }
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
  if (provider === 'opencode') return [...(await openCodeModels(key, f)).keys()];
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
    opencode: [/^deepseek-v[\d.]+-flash$/, /^claude-sonnet-[\d-]+$/, /^gemini-[\d.]+-flash$/, /^glm-/, /./],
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

function chatCompletions(url, { maxTokens = 0, reasoning = false, headers = {} } = {}) {
  return {
    async turn({ f, key, model, system, tools, msgs, signal, onRetry, maxTokens: mt }) {
      const limit = mt || maxTokens;
      const j = await post(f, url, { authorization: `Bearer ${key}`, ...headers }, {
        model, messages: [{ role: 'system', content: system }, ...msgs],
        tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })),
        ...(limit ? { max_tokens: limit } : {}),
      }, signal, onRetry);
      const ch = j.choices?.[0];
      const m = ch?.message ?? { role: 'assistant', content: '' };
      const think = reasoning && m.tool_calls?.length && typeof m.reasoning_content === 'string' ? { reasoning_content: m.reasoning_content } : {};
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
      if (reasoning) for (const m of msgs) delete m.reasoning_content;
      msgs.push({ role: 'user', content: text });
    },
    results(msgs, calls, outs) {
      calls.forEach((c, i) => msgs.push({ role: 'tool', tool_call_id: c.id, content: outs[i].text }));
    },
  };
}

// Anthropic's Messages API (Claude; also Qwen through OpenCode)
function messagesApi(url, headers) {
  return {
    async turn({ f, key, model, system, tools, msgs, signal, onRetry, maxTokens }) {
      const j = await post(f, url, headers(key), {
        model, max_tokens: maxTokens || MAX_TOKENS, system, messages: msgs,
        tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })),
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
  };
}

// Google's generateContent (Gemini)
function generateContent(urlOf, headers) {
  return {
    async turn({ f, key, model, system, tools, msgs, signal, onRetry }) {
      if (!/^[\w.-]+$/.test(model)) throw new Error('bad model name');
      const j = await post(f, urlOf(model), headers(key), {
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
  };
}

const ADAPTERS = {
  anthropic: messagesApi('https://api.anthropic.com/v1/messages', anthropicHeaders),

  openai: chatCompletions('https://api.openai.com/v1/chat/completions'),

  // DeepSeek's API is OpenAI's Chat Completions. Its models think first and
  // return reasoning_content: while one is calling tools to answer a
  // message, that is sent back with its turns; once the message is answered
  // it is dropped, as DeepSeek's API asks. The thinking counts towards
  // max_tokens, hence the larger limit.
  deepseek: chatCompletions('https://api.deepseek.com/chat/completions', { maxTokens: 4 * MAX_TOKENS, reasoning: true }),

  gemini: generateContent((model) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, (key) => ({ 'x-goog-api-key': key })),

};

// ------------------------------------------------------------------ OpenCode Zen
// One key reaches many models, each in its own API format; the model list
// says which (api, recommended_api) and where (base_url, on opencode.ai).
// The IDE speaks three of them. OpenAI's Responses format (GPT, Grok on
// OpenCode) is not one: those models are left out of the list.
export const OPENCODE_FORMATS = ['chat-completions', 'messages', 'generate-content'];
const ocLists = new Map(); // key -> Promise<Map(model -> { format, path, maxOut })>
async function openCodeModels(key, f, fresh = false) {
  if (!fresh && ocLists.has(key)) return ocLists.get(key);
  const p = (async () => {
    let r;
    try {
      r = await f(`${RELAY}/zen/v1/models`, { headers: { authorization: `Bearer ${key}`, ...RELAY_HEADER } });
    } catch (e) { throw noRelay(e); }
    if (r.status === 404 || r.status === 405 || !/json/.test(r.headers?.get?.('content-type') ?? 'application/json')) throw noRelay();
    const j = await answer(r);
    const out = new Map();
    for (const m of j.data ?? []) {
      if (m.type && m.type !== 'chat') continue;
      if (m.capabilities?.tools?.supported === false) continue;
      const fmt = [m.recommended_api, ...OPENCODE_FORMATS].find((x) => OPENCODE_FORMATS.includes(x) && m.api?.[x]);
      if (!fmt) continue;
      let base;
      try { base = new URL(m.api[fmt].base_url); } catch { continue; }
      if (base.origin !== 'https://opencode.ai') continue;
      out.set(m.id, { format: fmt, path: base.pathname.replace(/\/$/, ''), maxOut: Math.min(m.limit?.output || MAX_TOKENS, 4 * MAX_TOKENS) });
    }
    return out;
  })();
  ocLists.set(key, p);
  p.catch(() => ocLists.delete(key));
  return p;
}
function noRelay(e) {
  const x = new Error('OpenCode works only when the IDE is opened from its local server: run node tools/serve.mjs and open http://localhost:8080/ (OpenCode does not accept requests from web pages, so the server passes them on)');
  if (e) x.cause = e;
  return x;
}
const ocAdapters = new Map();
function openCodeAdapter(format, path) {
  const k = `${format} ${path}`;
  if (!ocAdapters.has(k)) {
    const base = RELAY + path;
    ocAdapters.set(k, {
      'chat-completions': () => chatCompletions(`${base}/chat/completions`, { reasoning: true, headers: RELAY_HEADER }),
      messages: () => messagesApi(`${base}/messages`, (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01', ...RELAY_HEADER })),
      'generate-content': () => generateContent((model) => `${base}/models/${model}:generateContent`, (key) => ({ 'x-goog-api-key': key, ...RELAY_HEADER })),
    }[format]());
  }
  return ocAdapters.get(k);
}
// the model's format and adapter; a model OpenCode does not list is refused
// like a retired one, so the panel picks another
async function openCodeRoute(key, model, f) {
  let meta = (await openCodeModels(key, f)).get(model);
  if (!meta) meta = (await openCodeModels(key, f, true)).get(model);
  if (!meta) {
    const e = new Error(`404: model ${model} is not available on OpenCode Zen for this IDE (not listed, or only in OpenAI's Responses format)`);
    e.status = 404;
    throw e;
  }
  return { ...meta, adapter: openCodeAdapter(meta.format, meta.path) };
}

export class Chat {
  constructor(provider) {
    if (!ADAPTERS[provider] && provider !== 'opencode') throw new Error(`unknown provider ${provider}`);
    this.provider = provider;
    this.msgs = [];
  }

  async send({ key, model, text, tools, system, onEvent = () => {}, signal, fetch: f = fetch }) {
    if (!key) throw new Error('enter an API key first');
    if (!model) throw new Error('choose a model first');
    let a = ADAPTERS[this.provider], maxTokens = 0;
    if (this.provider === 'opencode') {
      const r = await openCodeRoute(key, model, f);
      // a conversation is kept in one API format: another format starts anew
      if (this.format && this.format !== r.format && this.msgs.length) {
        this.msgs.length = 0;
        onEvent({ type: 'note', text: `(${model} uses another API format: this is a new conversation)` });
      }
      this.format = r.format;
      a = r.adapter;
      maxTokens = r.maxOut;
    }
    const mark = this.msgs.length;
    a.user(this.msgs, text);
    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const onRetry = (status, ms) => onEvent({ type: 'note', text: `(${status === 429 ? 'too many requests' : 'the provider is busy'} (${status}): trying again in ${ms / 1000} s)` });
        const r = await a.turn({ f, key, model, system, tools: tools.list, msgs: this.msgs, signal, onRetry, maxTokens });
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
