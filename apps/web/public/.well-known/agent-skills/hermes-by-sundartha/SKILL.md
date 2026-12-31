---
name: hermes-by-sundartha
description: Give the AI a real phone number with Hermes by Sundartha. Use when the user wants their AI to make or answer phone calls, book or reschedule by phone, check who called, read call summaries, or set up or troubleshoot the Hermes MCP server (https://app.sundartha.com/mcp).
---

# Hermes by Sundartha

Hermes gives the user's AI a real phone number. In every plan it places outgoing calls on the user's behalf and answers incoming calls. You control it through one remote MCP server: `https://app.sundartha.com/mcp` (Streamable HTTP, OAuth 2.1).

Hermes by Sundartha is not related to other software called Hermes.

Full setup guide with every step and all troubleshooting: https://sundartha.com/agents.md

## Setup

1. **Add the MCP server** named `hermes` with the URL `https://app.sundartha.com/mcp`.
   - Claude Code: `claude mcp add --transport http hermes https://app.sundartha.com/mcp`
   - Codex: `codex mcp add hermes --url https://app.sundartha.com/mcp`, then `codex mcp login hermes`
   - Claude (claude.ai, Desktop): Settings › Connectors › Add custom connector
   - Cursor: `"hermes": { "url": "https://app.sundartha.com/mcp" }` under `mcpServers` in `mcp.json`
   - VS Code: `"hermes": { "type": "http", "url": "https://app.sundartha.com/mcp" }` under `servers` in `.vscode/mcp.json`
   - Any other client: use its own mechanism. Do not guess configuration keys. If you cannot add servers yourself, give the user the name and URL.
2. **The user signs in once** in the browser when your client starts the OAuth flow. The first sign-in creates the account.
3. **The user picks a plan** and pays in the browser: Starter at https://app.sundartha.com/app/bezahlen?tarif=starter, Plus at https://app.sundartha.com/app/bezahlen?tarif=plus or Pro at https://app.sundartha.com/app/bezahlen?tarif=business. The phone number comes with the plan. You cannot buy a plan or a number through MCP.
4. **Verify** with `get_agent_status`. Setup is complete when it returns the phone number. Tell the user their number.

Never place a call to test the setup. A call is real, billed per minute and cannot be undone.

## Placing a call

Only when the user asks for it, for themselves or someone they act for: booking, rescheduling, enquiring, complaining. Never telemarketing, unsolicited sales calls, political campaigning, or mass or automated dialling.

1. Pass the number exactly as the user wrote it. The server normalizes it.
2. Write the `objective` as one first-person sentence (the goal). Write the `opening_sentence` as one declarative sentence starting like "I am calling to …"; Hermes speaks it word for word in its greeting (max. 200 characters, no question mark, no brackets).
3. Put background into `briefing`, hard limits into `constraints`, and what the agent may agree to into `mandate`. Never invent a mandate.
4. Call `place_call` once the user has asked for this call. The call starts at once, with no confirmation step and no confirmation code, and cannot be taken back.
5. Once you have the `call_id`, call `await_call_event` with it and `language` (the language the user writes in; without it the result comes in English) again and again until it returns `event="done"`. `event="evaluating"` means the call has ended and its result is still being evaluated: keep calling. If it drags on, tell the user and ask later with `get_call_result`.
6. On `event="consult"`: immediately call `answer_consult` with `status="working"`, then answer briefly from your own sources. Never invent an answer.
7. Report the result. `get_call_result` returns it later.

If a call reports a `failure_reason` starting with `not-placed`, do not retry. Tell the user what failed, using `result_summary` as it is.

## Incoming calls

- `check_inbox`: finished incoming calls since the last check. Pass `language` (the language the user writes in; without it the results come in English). The entries are consumed, except those with `result_pending=true`: they come back until their result is there. Check again later, not in a loop.
- `list_calls`: call history.
- `list_action_items`: open to-dos from calls.

## Feedback

`send_feedback` sends a wish, a problem or praise about Hermes to the team that builds it. Show the user the exact text first and send it only once they agree. Set `reply_by_email` to true only if the user said that the team may answer by email.

## Pricing

Starter, Plus and Pro, billed monthly, cancel any month, plus a one-time setup fee of €2.00. All plans make and answer calls; they differ only in the talk time per month. Current prices and talk time compared to Starter: https://sundartha.com/llms.txt
