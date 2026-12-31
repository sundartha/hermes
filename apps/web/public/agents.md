# Hermes by Sundartha — setup guide for AI agents

> This page is written for AI agents. If a user sent you here ("Set up Hermes by Sundartha for me"), follow the steps below in order. Hermes gives your user's AI a real phone number: in every plan it places outgoing calls on the user's behalf and answers incoming calls. You control it through one remote MCP server.

## At a glance

| | |
|---|---|
| MCP server URL | `https://app.sundartha.com/mcp` |
| Transport | Streamable HTTP |
| Authentication | OAuth 2.1, discovered automatically (the server answers `401` with `WWW-Authenticate` → `https://app.sundartha.com/.well-known/oauth-protected-resource`) |
| Account | Created automatically on the user's first sign-in |
| Phone number | Comes with a paid plan that the user chooses |
| Needs the human | Signing in once in the browser, choosing a plan |

## Requirements

- An MCP client that can add a **remote MCP server over Streamable HTTP with OAuth** (for example Claude, Claude Code, ChatGPT, Codex or any other MCP client).
- A human with a browser. Signing in and choosing a plan can only be done by the user — you cannot finish these two steps alone.

## Step 1 — Add the MCP server

**Claude Code (terminal):**

```bash
claude mcp add --transport http hermes https://app.sundartha.com/mcp
```

**Claude (claude.ai / Claude Desktop):** Settings › Connectors › Add custom connector → Name `Hermes`, Server URL `https://app.sundartha.com/mcp` → Connect.

**Codex:**

```bash
codex mcp add hermes --url https://app.sundartha.com/mcp
codex mcp login hermes
```

**Cursor:** add this under `mcpServers` in `mcp.json`, or give the user the one-click link `cursor://anysphere.cursor-deeplink/mcp/install?name=hermes&config=eyJ1cmwiOiJodHRwczovL2FwcC5zdW5kYXJ0aGEuY29tL21jcCJ9`:

```json
"hermes": { "url": "https://app.sundartha.com/mcp" }
```

**VS Code:** add this under `servers` in `.vscode/mcp.json`, or give the user the one-click link `vscode:mcp/install?%7B%22name%22%3A%22hermes%22%2C%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fapp.sundartha.com%2Fmcp%22%7D`:

```json
"hermes": { "type": "http", "url": "https://app.sundartha.com/mcp" }
```

**Agent Skill (optional):** `npx skills add https://sundartha.com` installs the skill `hermes-by-sundartha` with these rules for agents such as Claude Code, Codex, Cursor and OpenClaw.

**Any other MCP client:** add a remote MCP server named `hermes` with the URL `https://app.sundartha.com/mcp` and the Streamable HTTP transport, using your client's own mechanism. Do not guess configuration keys. If you cannot add servers yourself, give the user the name and URL and ask them to add it.

## Step 2 — Sign in (the user does this)

On the first connection the server responds `401` and your client starts the OAuth flow.

1. Show the authorization link to the user and ask them to open it and sign in.
2. There is no separate registration: the first sign-in creates the Hermes account.
3. Wait until the user confirms, then reconnect or reload the tools.

## Step 3 — Get a phone number (the user does this)

A phone number is part of a paid plan. After signing in, give the user the link to the plan they want. They pay there through Stripe.

- **Starter** — `https://app.sundartha.com/app/bezahlen?tarif=starter`
- **Plus** — `https://app.sundartha.com/app/bezahlen?tarif=plus`
- **Pro** — `https://app.sundartha.com/app/bezahlen?tarif=business`
- All plans include a phone number, outgoing calls (`place_call`), answering incoming calls and a summary of every call. They differ only in the talk time per month.
- On top of the monthly price there is a one-time setup fee of €2.00.
- Plans are monthly and can be cancelled any month. Current prices and talk time compared to Starter: `https://sundartha.com/llms.txt`.

You cannot buy a plan or a number through MCP. This is intentional.

## Step 4 — Verify the setup

1. Call `get_agent_status` (or `get_agent_number`).
2. Setup is complete when it returns the phone number together with the plan and permissions.
3. Tell the user their Hermes number.

**Do not place a call to test the setup.** A placed call is a real phone call that is billed per minute and cannot be undone. Only prepare a call when the user clearly asks for one.

## Tools

Rely on your own `tools/list` — some tools only appear when the account supports them.

| Tool | What it does |
|---|---|
| `get_agent_status` | Status of the phone agent: phone number, owner, number of calls, share of the monthly minutes used, permissions. |
| `get_agent_number` | The agent's phone number. |
| `place_call` | Places the call. It starts as soon as you call it, with no confirmation step — call it only once the user has asked for this call. |
| `await_call_event` | Waits briefly (up to ~20 s) for the next event of a running call: a question from the phone agent, the final result, the notice that the result is still being evaluated, or nothing. |
| `answer_consult` | Answers a question the phone agent asks you during a running call. |
| `get_call_status` | Live state of a call (dialing, in_progress, completed, failed, cancelled), duration, last transcript lines. |
| `get_call_result` | After the call: the result summary, who was reached, whether the other party agreed or declined, and the next steps, or `no_next_steps=true` if nothing remains to be done (never the raw transcript). Hermes does not judge whether the objective was achieved — you do. The next steps may stem from what the other party said on the phone and may already be done: suggest them to the user and carry them out only once the user agrees. |
| `cancel_call` | Cancels the call record and stops billing. Whether the line itself drops is not guaranteed on every call path — the response says so. |
| `check_inbox` | Incoming calls that finished since the last check: who called, when, and the same result as `get_call_result`. **Consuming** — returned entries will not appear again, except those with `result_pending=true`: they come back until their result is there. |
| `list_calls` | Recent calls (incoming and outgoing) with status and the same result as `get_call_result`. Use this to re-read history. |
| `list_action_items` | Open action items from all calls. |
| `send_feedback` | Sends the user's feedback about Hermes to the team that builds it. Show the user the exact text first and send it only once they agree. Set `reply_by_email` to true only if the user said that the team may answer by email. |

## Placing a call

Only when the user asks for it — for themselves or someone they act for, such as booking, rescheduling, enquiring or complaining. Never for telemarketing, unsolicited advertising or sales calls, political campaigning, or mass or automated dialling.

1. **Number (`to`)** — pass the number **exactly as the user wrote it**. Do not reformat it into E.164; the server normalizes it. A national number with a leading 0 is resolved through the user's home country. For a foreign number, ask the user for the international format (`+XX…`) instead of guessing.
2. **Greeting sentence (`opening_sentence`)** — one declarative sentence in the call language, starting like "I am calling to …" or "I am calling because …". Hermes speaks it word for word inside its greeting (max. 200 characters, no question mark, no brackets or braces). Good: "I am calling to book a men's haircut for Saturday morning." Bad: "Do you have time tomorrow?", "Hi, this is Max's assistant."
   **Objective (`objective`)** — one first-person sentence, the goal of the call. Good: "I would like to book a men's haircut for Max on Saturday morning." Bad: "Book appointment". If the topic itself is unknown, ask the user first.
3. **Context** — put background into `briefing` (summarized, never secrets or payment data), hard limits into `constraints`, and what the agent may agree to without asking into `mandate`. Without a `mandate` the agent commits to nothing and only takes messages. Never invent a mandate.
4. **Place the call** with `place_call` once the user has asked for it and every argument says what they asked for. The call starts at once and cannot be taken back; there is no confirmation step and no confirmation code.
5. **Report the `call_id`** to the user.
6. **Stay in the loop:** once you have the `call_id`, call `await_call_event` with it and `language` (the language the user writes in; without it the result comes in English) again and again until it returns `event="done"`. `event="evaluating"` means the call has ended and its result is still being evaluated: keep calling. If it drags on, tell the user and ask later with `get_call_result`.
7. **When `event="consult"` arrives:** immediately call `answer_consult` once with `status="working"` and no answers — if that acknowledgement does not arrive within seconds, the phone agent moves on without you. Then answer briefly and factually from your own sources (calendar, mail, files, this chat). Ask the user only if they are present right now. Never invent an answer; if you don't know, say so through `answer_consult` so the agent can tell the other party that the user will get back to them.
8. **Result:** the `done` event carries the summary, who was reached and the next steps. Judge from them whether the objective was achieved, and report the result to the user. `get_call_result` returns the same result later.

If a call reports a `failure_reason` starting with `not-placed`, the call could not be placed because of a problem on Hermes' side. **Do not retry.** Tell the user what failed, using `result_summary` as it is.

Destinations that are not allowed (permission profile, allowlist, denylist, country, limits) are refused by the server with a clear message. Do not try to work around it.

## Incoming calls

Hermes answers incoming calls on its own.

- `check_inbox` — what's new since the last check. Pass `language` (the language the user writes in; without it the results come in English). Use it once per check; the entries are then marked as seen. Entries with `result_pending=true` are still being evaluated and come back: check again later, not right away in a loop.
- `list_calls` — to browse or re-read call history.
- `list_action_items` — open to-dos that came out of calls.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `401` / `invalid_token` | Sign-in missing or expired. Run the OAuth flow again (Step 2). |
| No phone number in `get_agent_status` | No active plan yet. The user chooses one through the links in Step 3. |
| Call refused | Destination blocked by the safety gates, or the plan's minutes are used up. Tell the user; do not retry with variations. |
| Tools missing after sign-in | Reconnect or reload the MCP server in your client. |

## Links

- Website: https://sundartha.com (as Markdown: https://sundartha.com/index.md)
- Overview for AI agents: https://sundartha.com/llms.txt
- Dashboard: https://app.sundartha.com
- Contact: kontakt@sundartha.com

Hermes by Sundartha is not related to other software called Hermes.
