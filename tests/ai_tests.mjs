// Tests of the editor's autocomplete, the AI tools, the IDE's AI providers
// (against recorded API shapes, no network) and the MCP server.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { complete, expand, declared } from '../ide/js/complete.js';
import { makeTools, ToolError } from '../ide/js/aitools.js';
import { Chat, listModels, API_HOSTS, modelRefused, pickModel, RETRY_MS, LIMITS, addHistory } from '../ide/js/ai.js';
import { boardByName } from '../ide/js/boards.js';

export async function aiTests({ t, eq, ok, root }) {
  const exDir = join(root, 'ide', 'examples');
  const names = JSON.parse(readFileSync(join(exDir, 'index.json'), 'utf8')).map((e) => e.name ?? e);
  const ctx = { examples: async () => names, example: async (n) => readFileSync(join(exDir, `${n}.tsn`), 'utf8') };
  const PROG = 'program fast\ncycle 10ms\ninput btn : bool @ DI0\noutput led : bool @ DO0\ntimer t\nloop\n  led = btn and blink(t, 100ms)\nend\n';

  await t('autocomplete: names, slots, types, snippets, scope', () => {
    const src = 'program p\ncycle 10ms\ninput btn : bool @ DI0\noutput led : bool @ \nvar count = 0\nretain var hours : int64\nvar arr : float[4]\ntimer t1\nfunc half(x: float): float\n  var y = x / 2.0\n  return y\nend\nloop\n  co\n  led = bl\n  \nend\n';
    const at = (s) => src.indexOf(s) + s.length;
    const labels = (r) => r?.items.map((i) => i.label) ?? [];
    eq(labels(complete(src, at('led : bool @ '), boardByName('Arduino Uno'))).slice(0, 5), ['DI0', 'DI1', 'DI2', 'DI3', 'DO0']);
    ok(labels(complete(src, at('led : bool @ '), boardByName('Arduino Uno'))).includes('LED'), 'named slot');
    eq(labels(complete(src, at('\n  co'))).slice(0, 3), ['count', 'const', 'cos'], 'declared names first');
    eq(labels(complete(src, at('led = bl')))[0], 'blink');
    eq(labels(complete(src, at('btn :'))).slice(0, 2), ['bool', 'int'], 'types after :');
    eq(complete(src, at('var ')), null, 'no list for a new name');
    const top = labels(complete(src, at('led = bl\n  ')));
    ok(!top.includes('y') && !top.includes('x'), 'locals of half only inside half');
    ok(labels(complete(src, at('  var y = '))).includes('x'), 'parameter inside its func');
    eq(complete('// co', 5), null, 'not in a comment');
    eq(declared(src).get('hours').detail, 'retain var int64');
    eq(declared(src).get('arr').detail, 'var float[4]');
    eq(expand({ label: 'if', insert: 'if $0 then\n  \nend' }, '  '), { text: 'if  then\n    \n  end', cursor: 3 });
    eq(expand({ label: 'blink', insert: 'blink($0)' }, '', '('), { text: 'blink', cursor: 5 }, 'no second "("');
  });

  await t('AI tools: reference, examples, boards, compile, simulate, errors', async () => {
    const tools = makeTools(ctx);
    ok((await tools.call('get_language_reference')).startsWith('# '), 'reference');
    ok((await tools.call('list_examples')).includes('heater: Thermostat'), 'examples');
    ok((await tools.call('list_boards')).includes('Arduino Uno: 4 DI, 4 DO, 4 AI, 4 AO, 0 PWM'), 'boards');
    ok((await tools.call('compile', { source: PROG })).startsWith('Compiled OK on board Generic: '), 'compile');
    ok((await tools.call('compile', { source: PROG.replace('btn and', 'nope and') })).includes("line 7:9  'nope' is not declared"), 'error');
    const sim = await tools.call('simulate', { source: PROG, cycles: 30, inputs: [{ name: 'btn', value: 'true', cycle: 5 }] });
    ok(sim.includes('cycle 5 (t=50 ms): btn=true led=true'), sim);
    ok(sim.includes('cycle 11 (t=110 ms): led=false'), sim);
    const ev = await tools.call('simulate', { source: PROG, cycles: 20, every: 10, watch: ['led'] });
    eq(ev.split('\n').filter((l) => l.startsWith('cycle')), ['cycle 10 (t=100 ms): led=false', 'cycle 20 (t=200 ms): led=false']);
    ok((await tools.call('disassemble', { source: PROG })).startsWith('; cycle 10ms'), 'disassemble');
    for (const [name, args, msg] of [
      ['simulate', { source: PROG, inputs: [{ name: 'led', value: '1' }] }, "'led' is not an input"],
      ['simulate', { source: PROG, inputs: [{ name: 'btn', value: 'maybe' }] }, 'is bool'],
      ['simulate', { source: PROG, cycles: 20001 }, 'cycles must be'],
      ['simulate', { source: PROG, watch: ['zz'] }, "'zz' is not a variable"],
      ['compile', { source: PROG, board: 'nope' }, 'no board "nope"'],
      ['compile', {}, 'source'],
      ['get_example', { name: '../x' }, 'no example'],
      ['write_editor', { source: PROG }, 'unknown tool'], // no editor in this context
    ]) {
      let e = null;
      try { await tools.call(name, args); } catch (x) { e = x; }
      ok(e instanceof ToolError && e.message.includes(msg), `${name}: ${e?.message}`);
    }
    let text = '';
    const ed = makeTools({ ...ctx, editor: { get: () => text, set: (s) => { text = s; } }, board: () => boardByName('Arduino Uno') });
    ok((await ed.call('write_editor', { source: PROG })).includes('Compiled OK on board Arduino Uno'), 'write_editor compiles on the IDE board');
    eq(await ed.call('read_editor'), PROG);
    // names that exist on every object never reach a handler (CodeQL js/unvalidated-dynamic-method-call)
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      let e = null;
      try { await ed.call(name, {}); } catch (x) { e = x; }
      ok(e instanceof ToolError && e.message === `unknown tool ${name}`, `${name}: ${e?.message}`);
    }
  });

  await t('AI providers: Claude, Gemini and OpenAI requests and the tool loop (recorded API shapes)', async () => {
    const turns = {
      anthropic: [
        { content: [{ type: 'text', text: 'Checking.' }, { type: 'tool_use', id: 'a1', name: 'compile', input: { source: PROG } }, { type: 'tool_use', id: 'a2', name: 'nope', input: {} }], stop_reason: 'tool_use' },
        { content: [{ type: 'text', text: 'All good.' }], stop_reason: 'end_turn' },
      ],
      openai: [
        { choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'o1', type: 'function', function: { name: 'compile', arguments: JSON.stringify({ source: PROG }) } }, { id: 'o2', type: 'function', function: { name: 'compile', arguments: '{bad' } }] } }] },
        { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'All good.' } }] },
      ],
      gemini: [
        { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: 'Checking.' }, { functionCall: { name: 'compile', args: { source: PROG } }, thoughtSignature: 's' }, { functionCall: { name: 'list_boards', args: {} } }] } }] },
        { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: 'All good.' }] } }] },
      ],
    };
    for (const prov of ['anthropic', 'openai', 'gemini']) {
      const reqs = [];
      const f = async (url, init) => {
        reqs.push({ url, headers: init.headers, body: JSON.parse(init.body) });
        return new Response(JSON.stringify(turns[prov][reqs.length - 1]), { status: 200 });
      };
      const chat = new Chat(prov), events = [];
      await chat.send({ key: 'K', model: 'm-1', text: 'hello', tools: makeTools(ctx), system: 'SYS', fetch: f, onEvent: (e) => events.push(e) });
      eq(reqs.length, 2, prov);
      eq(events.map((e) => e.type + (e.error ? '!' : '')), prov === 'anthropic' ? ['text', 'tool', 'tool!', 'text'] : prov === 'openai' ? ['tool', 'tool!', 'text'] : ['text', 'tool', 'tool', 'text'], prov);
      const [r1, r2] = reqs;
      if (prov === 'anthropic') {
        eq(r1.url, 'https://api.anthropic.com/v1/messages');
        eq([r1.headers['x-api-key'], r1.headers['anthropic-version'], r1.headers['anthropic-dangerous-direct-browser-access']], ['K', '2023-06-01', 'true']);
        eq([r1.body.model, r1.body.system, r1.body.messages[0]], ['m-1', 'SYS', { role: 'user', content: 'hello' }]);
        ok(r1.body.tools.every((x) => x.input_schema.type === 'object'), 'tool schemas');
        const res = r2.body.messages.at(-1).content;
        eq(res.map((b) => [b.type, b.tool_use_id, !!b.is_error]), [['tool_result', 'a1', false], ['tool_result', 'a2', true]]);
      } else if (prov === 'openai') {
        eq([r1.url, r1.headers.authorization], ['https://api.openai.com/v1/chat/completions', 'Bearer K']);
        eq(r1.body.messages.slice(0, 2), [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'hello' }]);
        eq(r1.body.tools[0].type, 'function');
        eq(r2.body.messages.slice(-2).map((m) => [m.role, m.tool_call_id, m.content.slice(0, 13)]), [['tool', 'o1', 'Compiled OK o'], ['tool', 'o2', 'Error: the ar']]);
      } else {
        eq([r1.url, r1.headers['x-goog-api-key']], ['https://generativelanguage.googleapis.com/v1beta/models/m-1:generateContent', 'K']);
        eq(r1.body.systemInstruction, { parts: [{ text: 'SYS' }] });
        const decl = r1.body.tools[0].functionDeclarations;
        ok(!decl.find((d) => d.name === 'list_boards').parameters && decl.find((d) => d.name === 'compile').parameters, 'no empty object schemas');
        eq(r2.body.contents[1].parts[1].thoughtSignature, 's', 'model turn sent back as it came');
        eq(r2.body.contents[2].parts.map((p) => p.functionResponse.name), ['compile', 'list_boards']);
      }
      // the second message continues the same conversation
      eq(chat.msgs.length > 3, true);
    }
    // a failing request leaves the conversation as it was
    const chat = new Chat('anthropic');
    let err = null;
    await chat.send({ key: 'K', model: 'm', text: 'x', tools: makeTools(ctx), system: '', fetch: async () => new Response('{"error":{"message":"invalid x-api-key"}}', { status: 401 }) }).catch((e) => { err = e; });
    eq([err?.message, chat.msgs.length], ['401: invalid x-api-key', 0]);
    // model lists
    const lists = {
      anthropic: { data: [{ id: 'claude-a' }] },
      gemini: { models: [{ name: 'models/gemini-b', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }] },
      openai: { data: [{ id: 'gpt-c' }, { id: 'whisper-1' }, { id: 'gpt-4o-realtime' }] },
      // as the live API answers (December 2026), shortened
      deepseek: { object: 'list', data: [{ id: 'deepseek-flash', object: 'model', owned_by: 'deepseek', name: 'DeepSeek-V4.1-Flash' }, { id: 'deepseek-v4-pro', object: 'model', owned_by: 'deepseek' }] },
    };
    for (const [p, body] of Object.entries(lists)) {
      let url = '', auth = '';
      const got = await listModels(p, 'K', async (u, init) => { url = u; auth = init.headers.authorization; return new Response(JSON.stringify(body)); });
      eq(got, { anthropic: ['claude-a'], gemini: ['gemini-b'], openai: ['gpt-c'], deepseek: ['deepseek-flash', 'deepseek-v4-pro'] }[p]);
      if (p === 'deepseek') eq([url, auth], ['https://api.deepseek.com/models', 'Bearer K']);
    }
  });

  await t('AI providers: DeepSeek requests, the tool loop, and the thinking model\'s reasoning (recorded API shapes)', async () => {
    // V4 models think: reasoning_content goes back while one calls tools for
    // one message, and is dropped once a new message starts (live API, December 2026)
    const turns = [
      { choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: '', reasoning_content: 'I should compile it.', tool_calls: [{ id: 'call_0', type: 'function', function: { name: 'compile', arguments: JSON.stringify({ source: PROG }) } }] } }] },
      { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'It compiles.', reasoning_content: 'Done.' } }] },
      { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Hi again.', reasoning_content: 'Greeting.' } }] },
    ];
    const reqs = [];
    const f = async (url, init) => { reqs.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return new Response(JSON.stringify(turns[reqs.length - 1])); };
    const chat = new Chat('deepseek'), events = [];
    await chat.send({ key: 'K', model: 'deepseek-v4-pro', text: 'check it', tools: makeTools(ctx), system: 'SYS', fetch: f, onEvent: (e) => events.push(e) });
    eq(events.map((e) => e.type), ['tool', 'text']);
    const [r1, r2] = reqs;
    eq([r1.url, r1.headers.authorization, r1.body.model, r1.body.max_tokens], ['https://api.deepseek.com/chat/completions', 'Bearer K', 'deepseek-v4-pro', 32768]);
    eq(r1.body.messages, [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'check it' }]);
    eq(r1.body.tools.map((x) => x.type), r1.body.tools.map(() => 'function'));
    const back = r2.body.messages[2];
    eq([back.role, back.reasoning_content, back.tool_calls[0].id], ['assistant', 'I should compile it.', 'call_0']);
    eq([r2.body.messages[3].role, r2.body.messages[3].tool_call_id], ['tool', 'call_0']);
    await chat.send({ key: 'K', model: 'deepseek-v4-pro', text: 'hello', tools: makeTools(ctx), system: 'SYS', fetch: f });
    ok(reqs[2].body.messages.every((m) => !('reasoning_content' in m)), 'reasoning dropped for a new message');
    eq(reqs[2].body.messages.at(-1), { role: 'user', content: 'hello' });
    // OpenAI requests stay as they were: no max_tokens, no reasoning field
    const o = [];
    await new Chat('openai').send({ key: 'K', model: 'gpt-5', text: 'x', tools: makeTools(ctx), system: '', fetch: async (u, init) => { o.push(JSON.parse(init.body)); return new Response(JSON.stringify(turns[1])); } });
    ok(!('max_tokens' in o[0]), 'no max_tokens for OpenAI');
    eq(pickModel('deepseek', ['deepseek-v4-pro', 'deepseek-flash']), 'deepseek-flash');
    eq(pickModel('deepseek', ['deepseek-v4-pro']), 'deepseek-v4-pro');
    eq(pickModel('deepseek', ['deepseek-reasoner', 'deepseek-chat']), 'deepseek-chat');
  });

  await t('AI providers: only models that can write code and call tools are listed', async () => {
    const list = (p, body) => listModels(p, 'K', async () => new Response(JSON.stringify(body)));
    const g = (name, extra = {}) => ({ name: `models/${name}`, supportedGenerationMethods: ['generateContent'], ...extra });
    eq(await list('gemini', { models: [
      g('gemini-flash-latest'), g('gemini-pro-latest'), g('gemini-2.5-pro', { thinking: true }), g('gemini-2.5-flash-lite'),
      g('gemini-3.1-pro-preview'), g('gemini-3.5-flash'), g('gemini-3.5-flash-lite'),
      g('gemini-2.0-flash', { thinking: false }), g('gemini-2.0-flash-001'), g('gemini-1.5-pro'), g('gemini-exp-1206'),
      g('gemini-2.5-flash-native-audio-preview-09-2025'), g('gemini-2.5-flash-preview-tts'), g('gemini-3-pro-image-preview'),
      g('gemini-live-2.5-flash'), g('gemini-robotics-er-1.5-preview'), g('gemini-2.5-computer-use-preview-10-2025'),
      g('gemini-3.5-flash-x', { thinking: false }), g('gemma-3-27b-it'), g('aqa'),
      { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
    ] }), ['gemini-flash-latest', 'gemini-pro-latest', 'gemini-2.5-pro', 'gemini-2.5-flash-lite', 'gemini-3.1-pro-preview', 'gemini-3.5-flash', 'gemini-3.5-flash-lite']);
    eq(await list('openai', { data: [
      'gpt-5.2', 'gpt-5-mini', 'gpt-5-nano', 'gpt-4.1', 'gpt-4o', 'gpt-4o-mini', 'o3', 'o4-mini', 'o1',
      'gpt-5-pro', 'o3-pro', 'o1-pro-2025-03-19', 'gpt-5-codex', 'codex-mini-latest', 'o3-deep-research', 'gpt-5-chat-latest', 'chatgpt-4o-latest',
      'gpt-4', 'gpt-4-0613', 'gpt-4-turbo', 'gpt-3.5-turbo', 'o1-mini', 'o1-preview', 'gpt-4o-audio-preview', 'gpt-4o-search-preview',
      'gpt-image-1', 'dall-e-3', 'whisper-1', 'text-embedding-3-large', 'gpt-3.5-turbo-instruct', 'omni-moderation-latest',
    ].map((id) => ({ id })) }), ['o4-mini', 'o3', 'o1', 'gpt-5.2', 'gpt-5-nano', 'gpt-5-mini', 'gpt-4o-mini', 'gpt-4o', 'gpt-4.1']);
    eq(await list('anthropic', { data: ['claude-opus-5-5', 'claude-sonnet-4-5-20250929', 'claude-3-7-sonnet-20250219', 'claude-3-5-haiku-20241022',
      'claude-3-opus-20240229', 'claude-3-haiku-20240307', 'claude-3-sonnet-20240229', 'claude-2.1'].map((id) => ({ id })) }),
    ['claude-opus-5-5', 'claude-sonnet-4-5-20250929', 'claude-3-7-sonnet-20250219', 'claude-3-5-haiku-20241022']);
  });

  await t('AI providers: OpenCode Zen: model list, one adapter per API format, through the relay (recorded API shapes)', async () => {
    // shaped like opencode.ai/zen/v1/models, December 2026
    const m = (id, rec, apis, extra = {}) => ({ id, type: 'chat', capabilities: { tools: { supported: true } }, limit: { output: 32000 }, recommended_api: rec,
      api: Object.fromEntries(apis.map((a) => [a, { base_url: `https://opencode.ai/inference/${{ 'chat-completions': 'openai/v1', messages: 'anthropic/v1', 'generate-content': 'google/v1beta', interactions: 'google/v1beta', responses: 'openai/v1' }[a]}` }])), ...extra });
    const listing = { object: 'list', data: [
      m('deepseek-v4.1-flash', 'chat-completions', ['chat-completions'], { limit: { output: 393216 } }),
      m('claude-haiku-5-5', 'messages', ['messages']),
      m('gemini-3.5-flash-lite', 'interactions', ['generate-content', 'interactions']),
      m('gpt-6-luna', 'responses', ['responses']),
      m('text-embedding-3-small', 'embeddings', [], { type: 'embedding' }),
      m('jev-1.13', 'systemone', [], { type: 'decision', capabilities: { tools: { supported: false } } }),
      m('elsewhere', 'chat-completions', [], { api: { 'chat-completions': { base_url: 'https://evil.example/v1' } } }),
    ] };
    const answers = {
      'chat-completions': [
        { choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, reasoning_content: 'compile first', tool_calls: [{ id: 'c0', type: 'function', function: { name: 'compile', arguments: JSON.stringify({ source: PROG }) } }] } }] },
        { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }] }],
      messages: [{ content: [{ type: 'text', text: 'Hi from Claude' }], stop_reason: 'end_turn' }],
      'generate-content': [{ candidates: [{ content: { role: 'model', parts: [{ text: 'Hi from Gemini' }] }, finishReason: 'STOP' }] }],
    };
    const reqs = [];
    let n = { 'chat-completions': 0, messages: 0, 'generate-content': 0 };
    const f = async (url, init = {}) => {
      reqs.push({ url, headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/zen/v1/models')) return new Response(JSON.stringify(listing), { headers: { 'content-type': 'application/json' } });
      const fmt = url.endsWith('/chat/completions') ? 'chat-completions' : url.endsWith('/messages') ? 'messages' : 'generate-content';
      return new Response(JSON.stringify(answers[fmt][n[fmt]++]));
    };
    eq(await listModels('opencode', 'K', f), ['deepseek-v4.1-flash', 'claude-haiku-5-5', 'gemini-3.5-flash-lite']);
    eq([reqs[0].url, reqs[0].headers.authorization, reqs[0].headers['x-tinyscan-relay']], ['/relay/opencode/zen/v1/models', 'Bearer K', '1']);
    eq(pickModel('opencode', ['claude-haiku-5-5', 'gemini-3.5-flash-lite', 'deepseek-v4.1-flash']), 'deepseek-v4.1-flash');
    const chat = new Chat('opencode'), events = [];
    const send = (model, text) => chat.send({ key: 'K', model, text, tools: makeTools(ctx), system: 'SYS', fetch: f, onEvent: (e) => events.push(e) });
    reqs.length = 0;
    await send('deepseek-v4.1-flash', 'check it');
    eq(reqs.map((r) => r.url), ['/relay/opencode/inference/openai/v1/chat/completions', '/relay/opencode/inference/openai/v1/chat/completions'], 'list cached per key');
    eq([reqs[0].headers.authorization, reqs[0].headers['x-tinyscan-relay'], reqs[0].body.max_tokens], ['Bearer K', '1', 32768]);
    eq(reqs[1].body.messages[2].reasoning_content, 'compile first');
    // another format: a new conversation, in Anthropic's format, key in x-api-key
    reqs.length = 0;
    await send('claude-haiku-5-5', 'hello');
    eq([reqs[0].url, reqs[0].headers['x-api-key'], reqs[0].headers['anthropic-version'], reqs[0].body.max_tokens], ['/relay/opencode/inference/anthropic/v1/messages', 'K', '2023-06-01', 32000]);
    eq(reqs[0].body.messages, [{ role: 'user', content: 'hello' }]);
    ok(events.some((e) => e.type === 'note' && /new conversation/.test(e.text)), 'format change noted');
    reqs.length = 0;
    await send('gemini-3.5-flash-lite', 'hi');
    eq([reqs[0].url, reqs[0].headers['x-goog-api-key']], ['/relay/opencode/inference/google/v1beta/models/gemini-3.5-flash-lite:generateContent', 'K']);
    eq(events.filter((e) => e.type === 'text').map((e) => e.text), ['OK', 'Hi from Claude', 'Hi from Gemini']);
    // a Responses-only model is refused like a retired one, so the panel moves on
    let err = null;
    try { await send('gpt-6-luna', 'x'); } catch (e) { err = e; }
    ok(err && modelRefused(err), 'unlisted model refused');
    // the IDE not opened from tools/serve.mjs: the relay path is not there
    err = null;
    try { await listModels('opencode', 'K2', async () => new Response('<html>not found</html>', { status: 404, headers: { 'content-type': 'text/html' } })); } catch (e) { err = e; }
    ok(/tools\/serve\.mjs/.test(err?.message), 'explains the local server');
    // a used-up free allowance (429) is reported at once, not retried
    let calls = 0;
    const free = async (url) => {
      calls++;
      if (url.endsWith('/models')) return new Response(JSON.stringify(listing), { headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({ type: 'error', error: { type: 'FreeUsageLimitError', message: 'Free usage limit reached.' } }), { status: 429 });
    };
    err = null;
    try { await new Chat('opencode').send({ key: 'K3', model: 'deepseek-v4.1-flash', text: 'x', tools: makeTools(ctx), system: '', fetch: free }); } catch (e) { err = e; }
    eq([calls, /Free usage limit/.test(err?.message)], [2, true]);
  });

  await t('IDE server: the OpenCode relay passes on only the IDE\'s own API requests', async () => {
    const { createServer } = await import('node:http');
    const seen = [];
    const up = createServer((req, res) => {
      let b = '';
      req.on('data', (c) => { b += c; });
      req.on('end', () => { seen.push({ method: req.method, url: req.url, headers: req.headers, body: b }); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); });
    });
    await new Promise((r) => up.listen(0, '127.0.0.1', r));
    const port = 18000 + Math.floor(Math.random() * 2000);
    const p = spawn(process.execPath, [join(root, 'tools', 'serve.mjs'), String(port)], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, TINYSCAN_OPENCODE_URL: `http://127.0.0.1:${up.address().port}` } });
    try {
      await new Promise((r) => p.stdout.once('data', r));
      const base = `http://localhost:${port}`;
      const go = (path, { method = 'POST', headers = {}, body } = {}) => fetch(base + path, { method, headers: { 'x-tinyscan-relay': '1', ...headers }, body });
      let r = await go('/relay/opencode/inference/openai/v1/chat/completions', { headers: { authorization: 'Bearer K', 'content-type': 'application/json', cookie: 'secret=1', 'x-other': 'y', origin: base }, body: '{"model":"m"}' });
      eq([r.status, await r.text()], [200, '{"ok":true}']);
      const s = seen[0];
      eq([s.method, s.url, s.headers.authorization, s.body, s.headers.cookie, s.headers['x-other'], s.headers['x-tinyscan-relay']], ['POST', '/inference/openai/v1/chat/completions', 'Bearer K', '{"model":"m"}', undefined, undefined, undefined]);
      r = await go('/relay/opencode/zen/v1/models', { method: 'GET', headers: { authorization: 'Bearer K' } });
      eq([r.status, seen[1].url, seen[1].method], [200, '/zen/v1/models', 'GET']);
      eq((await go('/relay/opencode/inference/google/v1beta/models/gemini-3.5-flash:generateContent', { body: '{}' })).status, 200);
      // refused: no header, another site, a path outside the chat APIs, the wrong method, too big
      eq((await fetch(base + '/relay/opencode/zen/v1/models')).status, 403);
      eq((await go('/relay/opencode/zen/v1/models', { method: 'GET', headers: { origin: 'https://evil.example' } })).status, 403);
      eq((await go('/relay/opencode/zen/v1/models', { method: 'GET', headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
      eq((await fetch(base + '/relay/opencode/zen/v1/models', { method: 'OPTIONS' })).status, 403);
      for (const bad of ['/relay/opencode/zen/v1/../../console/billing', '/relay/opencode/zen/v1/%2e%2e/billing', '/relay/opencode/console/keys', '/relay/opencode/zen/v1/models/x', '/relay/opencode/inference/openai/v1/responses'])
        eq((await go(bad, { body: '{}' })).status, 404, bad);
      eq((await go('/relay/opencode/zen/v1/chat/completions', { method: 'GET' })).status, 405);
      eq((await go('/relay/opencode/zen/v1/chat/completions', { body: 'x'.repeat(4 * 1024 * 1024 + 1) })).status, 413);
      eq(seen.length, 3, 'nothing refused reached OpenCode');
      // fetch cannot set Host: a raw request, as a DNS-rebinding page would send
      const { request } = await import('node:http');
      const code = await new Promise((res, rej) => request({ host: '127.0.0.1', port, path: '/relay/opencode/zen/v1/models', headers: { host: 'evil.example', 'x-tinyscan-relay': '1' } }, (x) => { x.resume(); res(x.statusCode); }).on('error', rej).end());
      eq(code, 421);
      eq(seen.length, 3);
    } finally {
      p.kill();
      up.close();
    }
  });

  await t('AI providers: a refused model is recognised and replaced', () => {
    const e = (status, message) => Object.assign(new Error(`${status}: ${message}`), { status });
    // Gemini's own reply for a retired model, December 2026
    eq(modelRefused(e(404, 'This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite for the latest features and improvements. We recommend you to use the Interactions API (https://aistudio.google.com/docs/get-started).')), { suggested: 'gemini-3.5-flash-lite' });
    eq(modelRefused(e(404, 'model: claude-x')), { suggested: null });
    eq(modelRefused(e(400, 'The model `gpt-9` does not exist or you do not have access to it.')), { suggested: null });
    eq([modelRefused(e(401, 'invalid x-api-key')), modelRefused(e(429, 'Resource exhausted')), modelRefused(e(404, 'Not Found'))], [null, null, null]);
    eq(pickModel('gemini', ['gemini-2.0-flash', 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.5-pro', 'gemini-3.6-flash-preview-09-2026', 'gemini-embedding-001']), 'gemini-3.5-flash');
    eq(pickModel('gemini', ['gemini-3.5-flash-lite', 'gemini-3.5-flash'], ['gemini-3.5-flash']), 'gemini-3.5-flash-lite');
    eq(pickModel('anthropic', ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-sonnet-4-5-20250929']), 'claude-sonnet-5-5');
    eq(pickModel('openai', ['gpt-5.2', 'gpt-5', 'gpt-5-mini', 'gpt-4o-2024-05-13', 'o3']), 'gpt-5.2');
    eq(pickModel('openai', []), null);
  });

  await t('AI providers: a busy provider is asked again; a reply in parts is one message', async () => {
    const saved = [...RETRY_MS];
    RETRY_MS.splice(0, RETRY_MS.length, 1, 1);
    try {
      const ok200 = { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: 'Here ' }, { text: 'it is.' }] } }] };
      let n = 0;
      const events = [];
      await new Chat('gemini').send({ key: 'K', model: 'm', text: 'x', tools: makeTools(ctx), system: '', onEvent: (e) => events.push(e),
        fetch: async () => (++n < 3 ? new Response('{"error":{"message":"high demand"}}', { status: 503 }) : new Response(JSON.stringify(ok200))) });
      eq([n, events.map((e) => e.type), events.at(-1).text], [3, ['note', 'note', 'text'], 'Here it is.']);
      let err = null;
      await new Chat('openai').send({ key: 'K', model: 'm', text: 'x', tools: makeTools(ctx), system: '',
        fetch: async () => new Response('{"error":{"message":"slow down"}}', { status: 429 }) }).catch((e) => { err = e; });
      eq([err.status, err.message], [429, '429: slow down'], 'gives up after the retries');
      // a request that never answers ends after LIMITS.requestMs
      const was = LIMITS.requestMs;
      LIMITS.requestMs = 30;
      err = null;
      const chat = new Chat('anthropic');
      await chat.send({ key: 'K', model: 'm', text: 'x', tools: makeTools(ctx), system: '',
        fetch: (url, init) => new Promise((res, rej) => init.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))) })
        .catch((e) => { err = e; }).finally(() => { LIMITS.requestMs = was; });
      eq([err.status, err.message, chat.msgs.length], [504, 'no answer in 0.03 s', 0]);
      // Stop (the person's abort) is not a time-out
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 10);
      err = null;
      await new Chat('anthropic').send({ key: 'K', model: 'm', text: 'x', tools: makeTools(ctx), system: '', signal: ac.signal,
        fetch: (url, init) => new Promise((res, rej) => init.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))) })
        .catch((e) => { err = e; });
      eq(err.name, 'AbortError');
    } finally { RETRY_MS.splice(0, RETRY_MS.length, ...saved); }
  });

  await t('AI chat: an earlier message can be edited or sent again (rewind); prompt history', async () => {
    const replies = {
      anthropic: (n) => ({ content: [{ type: 'text', text: `reply ${n}` }], stop_reason: 'end_turn' }),
      openai: (n) => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: `reply ${n}` } }] }),
      gemini: (n) => ({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: `reply ${n}` }] } }] }),
      deepseek: (n) => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: `reply ${n}`, reasoning_content: 'r' } }] }),
    };
    for (const p of Object.keys(replies)) {
      let n = 0;
      const sent = [];
      const f = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify(replies[p](++n))); };
      const chat = new Chat(p);
      const say = (text) => chat.send({ key: 'K', model: 'm', text, tools: makeTools(ctx), system: 's', fetch: f });
      await say('one');
      const mark = chat.msgs.length;
      await say('two');
      const full = chat.msgs.length;
      chat.rewind(mark);
      eq(chat.msgs.length, mark, `${p}: back to before "two"`);
      await say('two, changed');
      eq(chat.msgs.length, full, `${p}: same shape again`);
      const body = JSON.stringify(sent.at(-1));
      ok(body.includes('two, changed') && body.includes('one') && body.includes('reply 1') && !body.includes('"two"') && !body.includes('reply 2'), `${p}: the edited message replaces the old one`);
      let err = null;
      try { chat.rewind(full + 1); } catch (e) { err = e; }
      ok(err, `${p}: no rewind past the end`);
    }
    let h = [];
    for (const x of ['a', ' b ', '', 'a', 'c']) h = addHistory(h, x);
    eq(h, ['b', 'a', 'c'], 'a repeat moves to the end; blank is not kept');
    eq(addHistory(['1', '2', '3'], '4', 3), ['2', '3', '4'], 'only the newest are kept');
    eq(addHistory(['1'], 'x'.repeat(8001)), ['1'], 'a huge prompt is not kept');
  });

  await t('the IDE may reach only the three AI APIs (CSP), in the folder and the single file', () => {
    const csp = /connect-src ([^;"]*)/.exec(readFileSync(join(root, 'ide', 'index.html'), 'utf8'))[1].split(/\s+/);
    eq(csp.filter((x) => x !== "'self'").sort(), [...API_HOSTS].sort());
    const single = readFileSync(join(root, 'tools', 'build-single.mjs'), 'utf8');
    eq(/"connect-src ([^"]*)"/.exec(single)[1].split(' ').sort(), [...API_HOSTS].sort());
  });

  await t('ide/js/langref.js is up to date (node tools/gen-langref.mjs)', async () => {
    const { langrefSource } = await import('../tools/gen-langref.mjs');
    eq(readFileSync(join(root, 'ide', 'js', 'langref.js'), 'utf8') === langrefSource(), true);
  });

  await t('MCP server over stdio: initialize, tools, errors', async () => {
    const p = spawn(process.execPath, [join(root, 'tools', 'mcp-server.mjs')], { stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '';
    const waiting = [];
    p.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); waiting.shift()?.(JSON.parse(line)); }
    });
    const rpc = (msg) => new Promise((res) => { waiting.push(res); p.stdin.write(JSON.stringify(msg) + '\n'); });
    try {
      const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
      eq([init.result.protocolVersion, init.result.serverInfo.name, !!init.result.capabilities.tools], ['2025-03-26', 'tinyscan', true]);
      p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'); // no reply
      const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      eq(list.result.tools.map((x) => x.name), ['get_language_reference', 'list_examples', 'get_example', 'list_boards', 'compile', 'simulate', 'disassemble']);
      ok(list.result.tools.every((x) => x.inputSchema.type === 'object'), 'schemas');
      const c = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'simulate', arguments: { source: PROG, cycles: 12 } } });
      ok(!c.result.isError && c.result.content[0].text.startsWith('Simulated on board Generic'), JSON.stringify(c));
      const bad = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'compile', arguments: { source: 5 } } });
      eq([bad.result.isError, bad.result.content[0].text.slice(0, 6)], [true, 'Error:']);
      eq((await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'rm_rf' } })).error.code, -32602);
      eq((await rpc({ jsonrpc: '2.0', id: 6, method: 'resources/list' })).error.code, -32601);
      eq((await rpc({ jsonrpc: '2.0', id: 7, method: 'ping' })).result, {});
      p.stdin.write('not json\n');
      eq(await new Promise((res) => waiting.push(res)), { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
    } finally { p.kill(); }
  });

  await t('MCP server over HTTP: token, origin check, notifications', async () => {
    const { httpServer } = await import('../tools/mcp-server.mjs');
    const srv = httpServer({ token: 'sekrit' });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${srv.address().port}/mcp`;
    const post = (body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer sekrit', ...headers }, body: JSON.stringify(body) });
    try {
      const r = await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'compile', arguments: { source: PROG } } });
      eq([r.status, (await r.json()).result.content[0].text.slice(0, 11)], [200, 'Compiled OK']);
      eq((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
      eq((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: 'Bearer wrong' })).status, 401);
      eq((await fetch(url + '?token=sekrit', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) })).status, 200, 'token in the URL');
      eq((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.example' })).status, 403);
      eq((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'http://localhost:3000' })).status, 200);
      eq((await fetch(url, { headers: { authorization: 'Bearer sekrit' } })).status, 405);
      const batch = await (await post([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/x' }])).json();
      eq(batch, [{ jsonrpc: '2.0', id: 1, result: {} }]);
    } finally { srv.close(); }
  });
}
