# Writing TinyScan with AI

An AI model can write and fix TinyScan programs for you. Most models have
never seen TinyScan, so TinyScan gives them tools: the language reference,
the examples, the board profiles, and the compiler and simulator to check
their own code before they show it to you.

There are two ways to use them:

- **In the IDE**: the **✦ AI** tab talks to Claude, Gemini, ChatGPT,
  DeepSeek or OpenRouter with your own API key, and can read and change the
  program in the editor.
- **In your AI app**: the TinyScan **MCP server** adds the same tools to
  Claude Code, Claude Desktop, Gemini CLI, ChatGPT or any other app that
  supports the Model Context Protocol.

Either way, the model can't reach a board. You upload, after you have
looked at the program and tried it in the simulator.

## The tools

| Tool | What it does |
|---|---|
| `get_language_reference` | The [language reference](LANGUAGE.md): its core (everything but the detailed function reference, about half the size), or with `topic` one section in full (`pid`, `Timers`, `Structs`, `Psychrometrics` …, or `all`). |
| `list_examples`, `get_example` | The example programs that come with the IDE. |
| `list_boards` | Each board profile's IO slots, one line per board, and the current board's pins and named slots (`LED`, `BOOT` …); with `board`, another board's (or `all`). |
| `compile` | Compile a program for a board: errors and warnings with line and column, or its size, RAM and variables. |
| `simulate` | Run a program for up to 20 000 cycles with inputs set at chosen cycles, and report how the variables change. |
| `disassemble` | The bytecode, with source line numbers. |
| `read_editor`, `write_editor` | IDE only: read the program in the editor, or replace it (Undo takes it back). |

A simulation runs on simulated time, so `simulate` with 6000 cycles of
100 ms shows ten minutes of the program in a moment.

Every request to a model sends the whole conversation again, so a long
tool result is paid for at every later step. The tools keep results short
(the core reference, one board in full), the model is asked to check and
test in one `simulate` call and to use few steps, and its reply doesn't
repeat a program it has put in the editor. Requests to Claude, directly or
through OpenRouter, mark the repeated part for Anthropic's prompt cache,
which bills it at about a tenth; OpenAI, DeepSeek and Gemini cache by
themselves. For a typical air-handler request this halved the tokens sent
(about 330,000 to 150,000 with DeepSeek) and cut Claude Haiku's cost by
two thirds.

## In the IDE: the ✦ AI tab

1. Open the **✦ AI** tab at the bottom (drag the bar above the tabs up for
   more room).
2. Choose **Claude (Anthropic)**, **Gemini (Google)**, **ChatGPT
   (OpenAI)**, **DeepSeek** or **OpenRouter**.
3. Paste an API key for that provider. Get one at console.anthropic.com,
   aistudio.google.com, platform.openai.com, platform.deepseek.com or
   openrouter.ai (Keys). An API key is separate from a
   chat subscription, and what you use is billed to that account.
4. Check the model name. Press **↻** to list the models your key can use
   for coding: a drop-down appears next to the model box; pick one there,
   or type any model name in the box. The list leaves out models that can't
   do the IDE's work: speech, image and embedding models, models with no
   tool calling in the API the IDE uses (such as `chatgpt-*`, OpenAI's
   `-pro`, `-codex` and `-deep-research` models), and old ones (Gemini
   before 2.5, GPT-3.5 and GPT-4, Claude 3). Providers retire models often: if the
   one in the box is refused, the IDE switches to the model the error
   names, or else to a current one your key can use, says so, and asks
   again. It keeps that model for next time. When a model is busy (Google
   answers *high demand* at times), the IDE asks again after 2 and 6
   seconds, and gives up on a request after 2 minutes; then send again
   later or pick another model.

   DeepSeek has two models, both of which can do the IDE's work:
   `deepseek-flash` (the default: quick and cheap) and `deepseek-v4-pro`
   (slower, better at hard bugs). Both think before they answer. The older
   names `deepseek-chat` and `deepseek-reasoner` still work and run
   `deepseek-flash`. DeepSeek's API is
   prepaid: with no balance on the account, every request is refused with
   *402 Insufficient Balance*; top up at platform.deepseek.com.

   OpenRouter is a gateway: one key reaches models from many companies
   (Claude, Gemini, GPT, DeepSeek, Qwen, GLM, Kimi and others), paid from
   the credits on your OpenRouter account, all in the same format. **↻**
   lists those that can do the IDE's work: about 300 that call tools and
   answer in text (not image, audio or video models, and not the
   `:batch` copies, which answer only later). Names include the company:
   `anthropic/claude-haiku-5.5`, `google/gemini-3.5-flash`. The default
   is `deepseek/deepseek-v4.1-flash`, quick and cheap. Models ending in
   `:free` cost nothing but have low daily limits. *402* means the account
   needs credits (openrouter.ai → Credits).
5. Ask, for example: *"Make the LED blink twice as fast while the button is
   held"*, *"Why does my timer never fire?"* or *"Write a program for a
   pump that runs for 5 minutes every hour on an ESP32-S3"*. Press Enter to
   send.

While the model works, a line under the conversation shows a spinner and
how long it has been waiting, counting each second: *Waiting for DeepSeek ·
deepseek-flash… 12 s*. After the model calls tools it says which step it is
on and the time in all (*step 3… 4 s · 31 s in all*). Thinking models can
take a minute or more on a hard question; **Stop** ends the answer.

The tab shows each tool the model calls (click a line for the whole
result). When the model changes your program, the editor shows the new one
at once; **Undo** brings back what you had. A program in its answer has a
**Put in editor** button. **Stop** ends an answer; **New chat** forgets the
conversation.

To use a prompt again:

- **↑ / ↓** in the input box step through the prompts you sent before, as
  in a terminal (on a box of several lines, from its first or last line).
- **Recent** lists your last 50 prompts (not ones over 8000 characters, such as a pasted file); pick one to put it in the box.
  They are kept in this browser (`tinyscan.ai.history`), not sent anywhere
  until you send one.
- Each message you sent has **Edit** and **Resend**. **Edit** puts it in the
  box to change (Esc or **Cancel** stops editing); **Resend** sends it again
  as it is. Either way the conversation goes back to that point: the
  message and everything after it are dropped, and the model answers as if
  they never happened. Changes it made to your program stay in the editor:
  **Undo** takes them back.
- When a message fails (no network, a refused key, **Stop**), it is marked
  with a dashed line and put back in the box, ready to send again.

Your key is sent only to the provider you chose, straight from your
browser. It stays in memory until you close the page, unless you tick
**remember**: then it is kept in this browser's storage (anyone who can use
this browser profile can read it). The IDE sends the provider your
questions, your program and the tool results.

The IDE's security policy lets it reach only `api.anthropic.com`,
`generativelanguage.googleapis.com`, `api.openai.com`, `api.deepseek.com` and
`openrouter.ai`,
and only when you
send something. It works the same from `tinyscan-ide.html` opened from disk.

## In your AI app: the MCP server

The server is `tools/mcp-server.mjs` in this repository. It needs
[Node.js](https://nodejs.org) 18 or later and a copy of the repository
(`git clone https://github.com/hoonchiat/tinyscan.git`), and has no other
dependencies. Below, replace `/path/to/tinyscan` with where you put it.

### Claude Code

```bash
claude mcp add tinyscan -- node /path/to/tinyscan/tools/mcp-server.mjs
```

Then ask Claude Code to write a TinyScan program; it can save it as a
`.tsn` file for you to open in the IDE.

### Claude Desktop

In Claude Desktop, open **Settings → Developer → Edit Config** and add the
server to `claude_desktop_config.json`, then restart Claude Desktop:

```json
{
  "mcpServers": {
    "tinyscan": {
      "command": "node",
      "args": ["/path/to/tinyscan/tools/mcp-server.mjs"]
    }
  }
}
```

### Gemini CLI

Add the server to `~/.gemini/settings.json` (or `.gemini/settings.json` in
a project), then start `gemini` and check it with `/mcp`:

```json
{
  "mcpServers": {
    "tinyscan": {
      "command": "node",
      "args": ["/path/to/tinyscan/tools/mcp-server.mjs"]
    }
  }
}
```

### ChatGPT

ChatGPT connects to MCP servers over the internet, not on your computer,
so the server has to run in HTTP mode behind a public HTTPS address:

1. Start it with a token of your own:
   ```bash
   node tools/mcp-server.mjs --http 8765 --token CHOOSE-A-LONG-SECRET
   ```
2. Give it an HTTPS address with a tunnel, for example
   `cloudflared tunnel --url http://localhost:8765` or `ngrok http 8765`.
3. In ChatGPT, turn on developer mode and add a connector (the menu names
   change; OpenAI's help explains *developer mode* and *MCP connectors*).
   Use the URL `https://<your tunnel address>/mcp?token=CHOOSE-A-LONG-SECRET`
   with no authentication.

The server only compiles and simulates, so it gives nothing away, but use
a token anyway so that strangers can't use your computer's time. Stop the
tunnel when you are done.

### Other apps

Any MCP app that starts servers itself (VS Code, Cursor, Windsurf …) uses
the same command: `node /path/to/tinyscan/tools/mcp-server.mjs`, over
stdio. Apps that connect by URL use HTTP mode:
`node tools/mcp-server.mjs --http` serves `http://127.0.0.1:8765/mcp`.

### Server options

| Option | |
|---|---|
| *(none)* | stdio: the app starts the server and talks over its input and output. |
| `--http [port]` | Streamable HTTP at `http://127.0.0.1:port/mcp` (default port 8765). JSON replies, no sessions. |
| `--host ADDR` | Listen on another address (it warns if you do that without a token). |
| `--token SECRET` | Require `Authorization: Bearer SECRET` or `?token=SECRET`. Also read from `TINYSCAN_MCP_TOKEN`. |

In HTTP mode the server refuses requests from web pages other than
`localhost` ones, so a web site you visit can't use it.

## Tips

- Say which board you use; the model then uses its slots and named slots.
- Ask the model to *simulate* a behaviour ("show that the pump stops after
  5 minutes"): it then checks its timers on simulated time.
- Small models make more mistakes in a new language. The compile and
  simulate tools catch most of them, but read the program before you upload
  it to a machine.
