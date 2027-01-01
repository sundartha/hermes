# Hermes MCP tool inventory (for the OpenAI reviewer)

> **Purpose.** The set of tools Hermes registers varies by transport and consult capability (10
> or 12 tools). A reviewer who sees one set must not assume every user sees the same one. This
> document records that variance - the exact name set per configuration - and, per tool, the
> reasoning behind each of the three required annotations (`readOnlyHint`, `destructiveHint`,
> `openWorldHint`) and the optional `idempotentHint`.
>
> Counts, names, titles and annotation values were **measured against the real `tools/list`
> output** over HTTP and over stdio, not read off the source. Repository evidence:
> `tools/openai-doku-pruefen.mjs` (CI step "OpenAI-Doku") parses both the prose tables and the
> machine-readable blocks in this document and compares the tool count, the names, the titles,
> the four annotation hints and the condition column with the `tools/list` wire in every
> configuration listed in Table B; a mismatch fails that step. Code references point to names,
> not to line numbers: `file#name` is the function, constant, object key or registration call
> of that name in the file (for example `src/mcp/mcp-tools.js#uiTool("place_call")` is the
> `uiTool("place_call", ...)` call); nothing checks those references themselves. This document
> changes no behaviour.
>
> The reasoning below describes what each tool does, and it says the same thing as the tool's
> own `description` in `tools/list`. File#name references point into this repository.

## Table A - all 12 tools, in registration order

Registration order: `src/mcp/mcp-tools.js#registerTools` (the `uiTool(...)` calls inside
`registerTools()`). Condition column: "always" (registered unconditionally) or "consult"
(`if (consultAllowed)`, `src/mcp/mcp-tools.js#registerTools`). Over HTTP, `consultAllowed` is
`consultAllowedFor(profile)` (`src/mcp/routen/mcp.js#router.post("/mcp")`) = `config.tenancy.consultEnabled
=== true && config.tenancy.assistantContextEnabled === true && profile?.allowConsult === true`
(`src/consult/gate.ts#consultAllowedFor`).

| name | title | condition | readOnlyHint | destructiveHint | openWorldHint | idempotentHint |
|---|---|---|---|---|---|---|
| place_call | Place a phone call | always | false | true | true | false |
| await_call_event | Wait for call update | consult | false | false | false | true |
| answer_consult | Answer call question | consult | false | true | true | false |
| get_call_status | Get call status | always | true | false | false | - |
| get_call_result | Get call result | always | true | false | false | - |
| cancel_call | Cancel a call | always | false | true | true | true |
| get_agent_number | Agent phone number | always | true | false | false | - |
| list_calls | List calls | always | true | false | false | - |
| check_inbox | Check inbox | always | false | false | false | false |
| list_action_items | List action items | always | true | false | false | - |
| get_agent_status | Get agent status | always | true | false | false | - |
| send_feedback | Send feedback | always | false | false | false | false |

`-` = hint not set. The values come from `TOOL_ANNOTATIONS` (`src/mcp/mcp-tools.js#TOOL_ANNOTATIONS`), the
single source every registration draws from (each `uiTool(...)` call sets `annotations: TOOL_ANNOTATIONS.<name>`, e.g. `src/mcp/mcp-tools.js#uiTool("place_call")`); the title is
`annotations.title` and is also emitted as the top-level `title` (`src/mcp/mcp-tools.js#withOpenAiToolMetadata`).

Machine-readable block (`name|title|condition|readOnlyHint|destructiveHint|openWorldHint|idempotentHint`):

```text
TABLE-A-BEGIN
place_call|Place a phone call|always|false|true|true|false
await_call_event|Wait for call update|consult|false|false|false|true
answer_consult|Answer call question|consult|false|true|true|false
get_call_status|Get call status|always|true|false|false|-
get_call_result|Get call result|always|true|false|false|-
cancel_call|Cancel a call|always|false|true|true|true
get_agent_number|Agent phone number|always|true|false|false|-
list_calls|List calls|always|true|false|false|-
check_inbox|Check inbox|always|false|false|false|false
list_action_items|List action items|always|true|false|false|-
get_agent_status|Get agent status|always|true|false|false|-
send_feedback|Send feedback|always|false|false|false|false
TABLE-A-END
```

### Renamed tools

Two tools were renamed for clarity; both are breaking changes (no alias, no silent
forwarding of the old name).

| old name | new name | why |
|---|---|---|
| get_transcript | get_call_result | The tool never returned a transcript - it returns a result summary, who was reached and the next steps. The old name promised content the tool never delivered. |
| get_my_number | get_agent_number | "my" suggested the caller's own number; the tool returns the phone agent's number instead. |

### Removed tools

| name | why |
|---|---|
| get_calendar | Showed demo calendar data, not a real calendar - no consumer ever wrote to it. Removed rather than fixed. |

### Annotation reasoning

OpenAI requires `readOnlyHint`, `destructiveHint` and `openWorldHint` on every tool. The MCP
specification lists all annotation fields as optional (in the MCP SDK's
`ToolAnnotationsSchema`, every field is `.optional()`); where the two differ, Hermes follows
OpenAI and sets all three on all 12 tools, including `destructiveHint: false` on the read-only
tools (`src/mcp/mcp-tools.js#TOOL_ANNOTATIONS`). `idempotentHint` is optional in both; Hermes sets it only on
tools that write (`src/mcp/mcp-tools.js#TOOL_ANNOTATIONS`) - per the MCP specification it is meaningful only
when `readOnlyHint` is false. The hints are hints; each tool's `description` states its effects
in full.

**The `openWorldHint` rule.** OpenAI defines the hint as follows. Apps SDK reference
(<https://developers.openai.com/apps-sdk/reference>, annotations table): "Declare that the tool
accesses the public internet or open-ended external entities, including through read-only
actions such as web search. A bounded private account or workspace isn't open-world solely
because it is externally hosted." Remote MCP server review requirements
(<https://developers.openai.com/plugins/deploy/app-review>): "Set to `true` if the tool accesses
the public internet or open-ended external entities. This includes read-only tools such as web
search and write tools that post to public platforms, send messages to external recipients,
publish content, push code, or submit forms. Set to `false` if the tool is limited to a bounded
private account or workspace, even when that service is externally hosted."

Hermes applies it as three statements, and every value in Table A follows from one of them:

- **O1** - A tool is `true` when it contacts an external party itself: it dials an outside phone
  number or sends a request to the external telephony provider.
- **O2** - A tool is also `true` when what it writes is sent on to an external recipient: the
  write lands in Hermes' own store, but the content is passed to the phone agent during a live
  call and can reach the person on the other end through what the agent says.
- **O3** - Every other tool is `false`: it only reads or writes Hermes' own per-account store,
  and nothing it reads or writes leaves Hermes. This holds even when the data is about a phone
  call with an outside party - the hint is decided by what the tool reaches, not by what its
  data is about.

The hint describes what a tool can do, not what every single invocation does: a tool that sends
to an external party on at least one path is `true`, even if some invocations send nothing.

- **place_call** (registered `src/mcp/mcp-tools.js#uiTool("place_call")`, handler in the same call, REST
  `POST /api/calls`). The call starts as soon as the tool is called; there is no confirmation
  step - see "No confirmation step before placing a call" below.
  - Answer time: after all safety checks the route answers at once with the `call_id`; the start
    at the provider runs as a background job, at most once. The hop limit of the tool is
    `src/mcp/gateway.ts#PLACE_CALL_HOP_TIMEOUT_MS`. With no line free, the call waits in a
    queue for at most the time in `src/konfiguration/rohwerte-voice.ts` (`anrufstartWartefristMs`,
    env `ANRUFSTART_WARTEFRIST_MS`), then ends without dialling and without cost; the waiting calls
    per customer are limited by `src/store/leitungsplaetze.js#WARTENDE_JE_KUNDE`.
  - `readOnlyHint: false` - it starts a real outbound phone call by the AI agent.
  - `destructiveHint: true` - the call reaches a real person, is billed per minute to the
    account, and cannot be undone once placed (its description says "NOT reversible once
    placed").
  - `openWorldHint: true` (O1) - it dials an external phone number through the telephony
    carrier.
  - `idempotentHint: false` - repeating the call for a number that has a call in progress
    returns that same call (`deduplicated: true`, stated in the description), but only while
    that call is running; a repeat after it has ended places a new, separately billed call
    (`src/mcp/mcp-tools.js#TOOL_ANNOTATIONS`).
- **await_call_event** (registered `src/mcp/mcp-tools.js#uiTool("await_call_event")`, REST `GET /api/calls/:id/consult`,
  `src/anrufe/routen/api-calls.ts#router.get("/api/calls/:id/consult")`).
  - `readOnlyHint: false` - each call writes to the call record: it sets the call's "client
    last polled" timestamp to the current time (`src/store/state-ops.js#noteConsultPoll`,
    called at `src/anrufe/routen/api-calls.ts#router.get("/api/calls/:id/consult")`), and when it returns a question it records the time
    that question was first delivered (`markConsultAskDelivered`,
    `src/store/state-ops.js#markConsultAskDelivered`, called at `src/anrufe/routen/api-calls.ts#router.get("/api/calls/:id/consult")`). Its
    description says so ("Each call also writes to the call record ...").
  - `destructiveHint: false` - both writes only record that a client is polling and that a
    question reached it. Neither deletes or changes anything the user or the call produced, and
    nothing leaves Hermes. The poll timestamp does not decide whether the agent may ask a
    question during the call; that check does not read it
    (`src/anrufe/routen/webhooks-elevenlabs.ts#consultAllowed`).
  - `openWorldHint: false` (O3) - it reads and writes only the account's own call record; it
    does not contact the carrier or the person on the call, and the two timestamps it writes
    are not passed on to anyone.
  - `idempotentHint: true` - the delivery time of a question is set once and never moved
    (`src/store/state-ops.js#markConsultAskDelivered`). The only write that happens on every call is the poll
    timestamp, which each call overwrites with the current time (`src/store/state-ops.js#noteConsultPoll`);
    it is stored on the call record (`src/store/anrufe.js#noteConsultPoll`). A repeated identical call therefore refreshes that one
    timestamp and adds nothing else.
  - `language` (optional) - the language the user writes in. Once the call has ended, the result
    texts come in that language, without it in English
    (`src/mcp/rueckfrage.ts#registerAwaitCallEvent`).
- **answer_consult** (registered `src/mcp/mcp-tools.js#uiTool("answer_consult")`, REST
  `POST /api/calls/:id/consult/answer`, `src/anrufe/routen/api-calls.ts#router.post("/api/calls/:id/consult/answer")`).
  - `readOnlyHint: false` - with `status="final"` it adds the answers to the running call's
    background facts (`src/store/state-ops.js#mergeContextFacts`, applied at
    `#answerConsult`) and marks the question answered (`#answerConsult`); with `status="working"` it records
    an acknowledgement time on the question (`src/store/state-ops.js#ackConsult`).
  - `destructiveHint: true` - the answer goes to the phone agent while it is on a live call
    with a third party. It reaches the agent as background information (the description:
    "Answers reach the agent as background information"), can influence what the agent
    then says to the other person, and cannot be withdrawn once given.
  - `openWorldHint: true` (O2) - the write itself goes to Hermes' own call record, but the
    answer is passed to the phone agent during the live call and can reach an external
    recipient: the person on the phone, through what the agent says.
  - `idempotentHint: false` - this is the conservative value (it is also the MCP default). It is
    not a claim that a repeat has a second effect: a repeated identical final answer is refused
    (HTTP 409 `already_answered`, `src/store/state-ops.js#openConsultFor`, `#answerConsult`,
    `src/anrufe/routen/api-calls.ts#answerConsultFinal`); the tool then returns `accepted: false` and adds nothing
    (`src/mcp/mcp-tools.js#uiTool("answer_consult")`). A repeated `status="working"` acknowledgement is accepted and
    changes nothing (`src/store/state-ops.js#ackConsult`). A repeat does return a different result
    than the first call (`accepted: false` instead of `true`).
- **get_call_status** (registered `src/mcp/mcp-tools.js#uiTool("get_call_status")`, REST `GET /api/calls/:id`,
  `src/anrufe/routen/api-read.ts#router.get("/api/calls/:id")`).
  - `readOnlyHint: true`, `destructiveHint: false` - it reads the call record and writes
    nothing.
  - `openWorldHint: false` (O3) - it reads only the account's own store; it reports on a call
    but does not contact the carrier or the other party.
  - `idempotentHint` not set - read-only tool.
- **get_call_result** (registered `src/mcp/mcp-tools.js#uiTool("get_call_result")`, REST `GET /api/calls/:id`).
  - `readOnlyHint: true`, `destructiveHint: false` - it reads the same call record as
    get_call_status and returns the result summary; it never returns the raw transcript and
    writes nothing.
  - `openWorldHint: false` (O3) - own store only.
  - `idempotentHint` not set - read-only tool.
- **cancel_call** (registered `src/mcp/mcp-tools.js#uiTool("cancel_call")`, REST `POST /api/calls/:id/cancel`,
  `src/anrufe/routen/api-calls.ts#router.post("/api/calls/:id/cancel")`).
  - `readOnlyHint: false`, `destructiveHint: true` - for a running call it marks the call record
    cancelled, stops billing right away, and attempts a hang-up where the call path allows it.
    The cancellation cannot be reversed. As its description says, whether the phone line itself
    actually drops is not guaranteed on every call path; when it is not confirmed, the response
    says so (`line_hangup_confirmed: false`, `src/anrufe/routen/api-calls.ts#router.post("/api/calls/:id/cancel")`) instead of
    claiming a clean hang-up. On a call path where no hang-up could be attempted at all (a call
    handled through the voice-agent path whose conversation handle is not yet known), the
    response says that too (`hangup_attempted: false`, `src/anrufe/routen/api-calls.ts#router.post("/api/calls/:id/cancel")`).
  - `openWorldHint: true` (O1) - where the call path allows it, it sends a hang-up request to
    an external party (the telephony provider or the voice-agent provider). On the path where no
    attempt is possible it sends nothing, but the hint describes what the tool can do, not every
    invocation (see the rule above).
  - `idempotentHint: true` - for a call that is no longer running, the route only returns the
    call's current status and does nothing else (`src/anrufe/routen/api-calls.ts#router.post("/api/calls/:id/cancel")`); a repeat is a
    no-op, not an error.
- **get_agent_number** (registered `src/mcp/mcp-tools.js#uiTool("get_agent_number")`, REST `GET /api/state`,
  `src/anrufe/routen/api-read.ts#router.get("/api/state")`).
  - `readOnlyHint: true`, `destructiveHint: false` - it reads the account's agent phone number
    and writes nothing.
  - `openWorldHint: false` (O3) - own store only.
  - `idempotentHint` not set - read-only tool.
- **list_calls** (registered `src/mcp/mcp-tools.js#uiTool("list_calls")`, REST `GET /api/state?result_language=…`).
  - `readOnlyHint: true`, `destructiveHint: false` - it reads the account's recent calls and
    writes nothing; unlike check_inbox it marks nothing as seen.
  - `openWorldHint: false` (O3) - own store only.
  - `idempotentHint` not set - read-only tool.
- **check_inbox** (registered `src/mcp/mcp-tools.js#uiTool("check_inbox")`, REST `POST /api/inbox/poll`,
  `src/routes/api-inbox.ts#router.post("/api/inbox/poll")`).
  - `readOnlyHint: false` - in its default mode it marks every entry it returns as seen,
    except calls whose result is still being evaluated (`result_pending: true`)
    (`inboxSeenAt`, `src/store/posteingang-anrufe-sql.ts#abrufen`); its description calls it "CONSUMING". With
    `include_seen: true` it re-reads seen entries and marks nothing.
  - `destructiveHint: false` - marking an entry seen deletes nothing: the call stays in the
    call history (list_calls) and the entry can be read again with `include_seen: true`. The
    seen-marker itself is permanent - it is set once, and the code has no path that clears it -
    so what is lost is only the entry's "new" status, which is exactly what the description
    announces ("will NOT appear again").
  - `openWorldHint: false` (O3) - own store only.
  - `idempotentHint: false` - one call returns at most 20 unseen entries
    (`src/routes/api-inbox.ts#INBOX_MAX_ENTRIES`) and marks those as seen that are no longer being evaluated. An identical
    second call therefore returns and marks the next entries (those reported as `remaining`)
    or calls that ended in between - each repeat can change state further.
  - `language` (optional) - the language the user writes in. The result texts and the action items
    taken from them come in that language, without it in English
    (`src/mcp/posteingang.ts#registerCheckInbox`).
- **list_action_items** (registered `src/mcp/mcp-tools.js#uiTool("list_action_items")`, REST `GET /api/state`).
  - `readOnlyHint: true`, `destructiveHint: false` - it reads the open action items and writes
    nothing.
  - `openWorldHint: false` (O3) - own store only.
  - `idempotentHint` not set - read-only tool.
- **get_agent_status** (registered `src/mcp/mcp-tools.js#uiTool("get_agent_status")`, REST `GET /api/state`).
  - `readOnlyHint: true`, `destructiveHint: false` - it reads the agent's number, monthly usage
    and permissions and writes nothing.
  - `openWorldHint: false` (O3) - own store only.
  - `idempotentHint` not set - read-only tool.
- **send_feedback** (registered `src/mcp/feedback.ts#registerSendFeedback`, REST
  `POST /api/feedback`, `src/kundenkonto/feedback.ts#makeFeedbackRoutes`).
  - `readOnlyHint: false` - it stores one feedback text for the team that builds Hermes.
  - `destructiveHint: false` - it only adds a row; it changes nothing in the account and places
    no call. The description says that it is meant for text the user has approved word for word;
    the server instructions tell the model to show the user the exact text first and to send it
    only after they agree (`src/mcp/mcp-server-info.js#WORKING_RULES`). The server cannot check that.
  - `openWorldHint: false` (O3) - the text stays in Hermes' own database, where only the
    operators read it. The operators get an email that something arrived, without the text and
    without an address.
  - `idempotentHint: false` - a repeat stores the text a second time. Limits: 10 per account and
    60 in total per day.
  - `reply_by_email` (optional, default false) - only with `true` is the email address of the
    account stored with the text. Otherwise the row names neither the user nor the account.
  - The user can also send feedback from the Hermes cards ("Send feedback"); the card calls this
    same tool (`src/ui/widgets/gemeinsam/feedback.ts`).

### No confirmation step before placing a call

`place_call` starts the call as soon as it is called. Its description says so ("there is no
confirmation step") and names what it is for ("Meant for a call the user has asked for",
`src/mcp/beschreibungen.ts#PLACE_CALL_DESCRIPTION`); the server instructions tell the model to place
calls only when the user asks for them (`src/mcp/mcp-server-info.js#CALL_PURPOSE_RULE`). There is no preview tool, no confirmation
code, no confirmation card and no server secret for such a code. What protects against an unwanted
call is the server side, unchanged: the check of the call arguments for restricted data before
the call starts (`src/mcp/gateway.ts#placeCallHop`), the outbound permission checks
(subscription/verification, destination country and number, hourly/per-destination limits,
per-account cost cap, maximum duration, the global freeze switch), and provider signature
verification. What is missing compared with the former confirmation step is a human click per
call; the volume limits above are what slows a model down that works through a list of numbers.
For contracts, loans, insurance, tenancy, employment or legal matters the field `decide_freely` is
described as meant to cover appointment times only (`src/mcp/schemata.ts#mandateFields`), and the
server instructions tell the model to keep to that (`src/mcp/mcp-server-info.js#WORKING_RULES`);
this is a hint to the model only, no server check enforces it.

`cancel_call` and `answer_consult` do not get a second confirmation step. `cancel_call` only
reduces harm - delaying it adds no new cost and starts no new contact. `answer_consult` is
time-critical and only ever runs inside a call that was already confirmed when it was placed; a
card round-trip there would let the call time out.

### Input fields of place_call

The input schema is `src/mcp/mcp-tools.js#PLACE_CALL_REQUEST_SCHEMA`. Length limits per field are enforced server-side
(`src/routes/_validation.ts#TEXT_LIMITS`); everything else in this section is an instruction to the
model in the field description, not a server-side check.

- `to` - the number to dial; checked by the outbound gates before dialling.
- `objective` - one first-person sentence, the goal the agent works towards; it is not spoken as the greeting.
- `opening_sentence` - the reason for the call as one declarative sentence written by the caller; Hermes speaks it unchanged inside its greeting (required, max. 200 characters, no `?`, no brackets or braces).
- `briefing` - only the context this call needs, summarised, no secrets or payment data,
  sensitive details only as needed. It reaches the voice agent
  (`src/elevenlabs/outbound.js#backgroundText`).
- `context` - optional structured background, only for what the briefing lacks; a subfield is
  to be filled only when the call needs it. It remains a second optional field next to
  `briefing`; the schema does not force the limit. Why the field exists next to `briefing`:
  it is rendered as a separate, labelled background block (`src/elevenlabs/outbound.js#backgroundText`), so facts
  the agent must state correctly (`key_facts`) stay apart from free text, and `open_questions`
  is the only way to put a question to the principal while the phone is ringing
  (`src/anrufe/routen/api-calls.ts#emitOpeningConsult`). Where it overlaps: `summary`, `recipient_relationship`
  and `desired_outcome` cover content the `briefing` description also asks for (what the call
  is about, tone, desired outcome); the descriptions tell the model to put such content in
  context only when the briefing lacks it, nothing in the schema enforces that. The server accepts it only while the
  assistant-context switch is on: otherwise the outbound gate sets it to null before the call
  is created (`src/anrufe/outbound-gates.ts#gate "assistant_context"`). When it is accepted, it goes to the voice agent together with the
  briefing (`src/elevenlabs/outbound.js#backgroundText`). Why each subfield is
  needed, as its description states it:
  - `summary` (`src/mcp/mcp-tools.js#PLACE_CALL_REQUEST_SCHEMA.context.summary`) - so the agent can state why it calls; 1-3 sentences,
    not a copy of the chat.
  - `key_facts` (`src/mcp/mcp-tools.js#PLACE_CALL_REQUEST_SCHEMA.context.key_facts`) - only facts the agent must state correctly, such as
    names and dates; at most 10 short items, no secrets, passwords or payment data.
  - `recipient_relationship` (`src/mcp/mcp-tools.js#PLACE_CALL_REQUEST_SCHEMA.context.recipient_relationship`) - only when it sets the tone of the call,
    for example a regular customer versus a new one.
  - `desired_outcome` (`src/mcp/mcp-tools.js#PLACE_CALL_REQUEST_SCHEMA.context.desired_outcome`) - so the agent knows when the call has reached
    its goal.
  - `open_questions` (`src/mcp/mcp-tools.js#PLACE_CALL_REQUEST_SCHEMA.context.open_questions`) - questions only the principal can answer; they
    are asked while the phone is ringing, and only when the account's permission profile
    allows questions to the principal (`src/anrufe/routen/api-calls.ts#emitOpeningConsult`).
- `constraints` and `mandate` - hard limits, and the optional frame within which the agent may
  commit (`decide_freely`, `fallback_order`). Outside that frame the agent commits to nothing and
  takes a message (`src/elevenlabs/outbound.js#mandateText` passes on the frame, the fallback order
  and the booking boundary).
- `language`, `diagnostic` - call settings.

Purpose rule. The server instructions carry this sentence:

> Place calls only when the user asks for them, for themselves or someone they act for, such as
> booking, rescheduling, enquiring or complaining - not for telemarketing, unsolicited
> advertising or sales calls, political campaigning, or mass or automated dialling of many
> numbers.

The description of `place_call` carries only a short form:

> Not for telemarketing, unsolicited advertising or political campaign calls.

These are usage rules for the model. The server does not check the purpose of a call and does
not block a mandate by subject area; no tool description carries an instruction about subject
areas any more (it stood in the description of the removed `prepare_call`).

The server instructions open with a condensed core, so a host that only reads the first 512
characters still sees the essentials: `place_call` is called only when the user asks for the call
and starts it at once, with no confirmation step, the same four purpose exclusions as the full rule above (not the shorter three-item
wording used in the `place_call` description), condensed into one sentence, and not to retry a call whose
failure reason starts with `not-placed`; in consult mode the core also states the follow-up loop
(`await_call_event` until `event="done"`, which comes only once the result is stored or no
evaluation is possible; until then it returns `event="evaluating"`) and the immediate acknowledgement (`answer_consult`
with `status="working"`). The full sentences quoted above follow, unchanged, right after this
core.

## Table B - tool count and exact name set per configuration

The counts are **measured on the real wire** (HTTP `/mcp` and the stdio child process
`src/mcp-server.js`), not derived from Table A by hand.

| K | transport | identity/profile | switches | count |
|---|---|---|---|---|
| K1 | HTTP | Bootstrap owner (`src/begriffe/profil.ts#OWNER_PROFILE`) | Consult + AssistantContext on | 12 |
| K2 | HTTP | Bootstrap owner | Consult off | 10 |
| K3 | HTTP (OAuth) | Account without a stored profile (`src/begriffe/profil.ts#DEFAULT_PROFILE`) | Consult on | 10 |
| K4 | HTTP (OAuth) | Account with the paid-plan profile (`planProfileFor("starter")`, `src/begriffe/plans.ts#PAID_PLAN_PROFILE`, `#planProfileFor`) | Consult on | 12 |
| K5 | HTTP (OAuth) | Account with the same paid-plan profile | Consult off | 10 |
| K6 | stdio (`src/mcp-server.js`) | no account (defaults `consultAllowed = false`, `src/mcp/mcp-tools.js#registerTools`) | not applicable (stdio never registers the consult tools) | 10 |

The count still depends on exactly one thing: whether the consult channel is available.
K1 and K4 both have it and both count 12; K2, K3, K5 and K6 all lack it and all count 10 -
four different reasons (owner with consult switched off, no stored profile, paid plan with
consult switched off, stdio never registers the consult tools) landing on the identical name
set. place_call is registered unconditionally, in EVERY configuration.

Machine-readable block (`K|transport|count|comma-separated tool names in Table A order`):

```text
TABLE-B-BEGIN
K1|http|12|place_call,await_call_event,answer_consult,get_call_status,get_call_result,cancel_call,get_agent_number,list_calls,check_inbox,list_action_items,get_agent_status,send_feedback
K2|http|10|place_call,get_call_status,get_call_result,cancel_call,get_agent_number,list_calls,check_inbox,list_action_items,get_agent_status,send_feedback
K3|http-oauth|10|place_call,get_call_status,get_call_result,cancel_call,get_agent_number,list_calls,check_inbox,list_action_items,get_agent_status,send_feedback
K4|http-oauth|12|place_call,await_call_event,answer_consult,get_call_status,get_call_result,cancel_call,get_agent_number,list_calls,check_inbox,list_action_items,get_agent_status,send_feedback
K5|http-oauth|10|place_call,get_call_status,get_call_result,cancel_call,get_agent_number,list_calls,check_inbox,list_action_items,get_agent_status,send_feedback
K6|stdio|10|place_call,get_call_status,get_call_result,cancel_call,get_agent_number,list_calls,check_inbox,list_action_items,get_agent_status,send_feedback
TABLE-B-END
```

## What the reviewer will see

The set of tools a reviewer or user sees depends on which account and transport they connect
with - it is not a fixed catalog:

- The full set of 12 tools is reached by the bootstrap owner account (`OWNER_PROFILE`) with
  both `CONSULT_ENABLED` and `ASSISTANT_CONTEXT_ENABLED` on (K1), and equally by any account on
  a paid plan (`starter`, `plus` or `business`, `src/begriffe/plans.ts#PLAN_PROFILE`) with the consult channel
  available (K4) - the two no longer differ, since `get_calendar` (the one tool that used to
  depend on the account's profile rather than on the consult switch) is gone.
- Every account without the consult channel available - no stored profile, a paid plan with
  consult switched off, or the bootstrap owner with consult switched off - reaches 10.
- The stdio entry point (Claude Desktop, or any local MCP client that launches
  `src/mcp-server.js`) never registers the two consult tools and so always reaches 10. The
  reasons in the code: stdio has no client model that polls (`src/mcp/mcp-tools.js#registerTools`), the
  process calls `registerTools()` without `consultAllowed` (default `false`), and it has no
  store from which an account's consult permission could be resolved
  (`src/mcp-server.js#STDIO_CONSULT_LOOP`).

The **live values of the platform switches** (`CONSULT_ENABLED`, `ASSISTANT_CONTEXT_ENABLED`)
are maintained in the hosting dashboard and are **not** recorded in this document - the
repository's `render.yaml` is not authoritative for them. This document makes no claim about
which values production runs with.

## Why the variance is not resolved in code

The variance is deliberate product behaviour, not a defect, and it comes from exactly two
conditional tools:

- The two consult tools (`await_call_event`, `answer_consult`) are registered only when the
  consult channel is available to the account; otherwise they are not registered at all
  (`src/mcp/mcp-tools.js#registerTools`). The same gate (`src/consult/gate.ts#consultAllowedFor`; the
  gates it combines are listed in `consultToreFor` there) decides whether the tools are
  registered and whether the channel is offered on a live call
  (`src/consult/gate.ts#consultAllowedForCall`, which adds no per-call condition). Registering
  tools whose channel cannot work would put tools into `tools/list` that the account cannot
  use.

This "not registered rather than refused" rule applies **only** to these two tools. Every
other tool is registered for every account, and permission is enforced when the tool is
called. In particular, `place_call` is registered even for accounts that may not place outbound
calls at all - an account without a stored profile (its outbound limit is 0 calls per hour,
`src/begriffe/profil.ts#DEFAULT_PROFILE_MAX_CALLS_PER_HOUR`, `#DEFAULT_PROFILE.maxCallsPerHour`; measured: `place_call` is in K3's `tools/list`) or an
account without an active subscription and completed verification. For those accounts a
`place_call` request is refused with an error by the server-side outbound safety gates, before
any call is placed; its description says that disallowed destinations are refused by the server
with a clear message.

The transport does not add a further axis: there is only one renderer for every host
(the ChatGPT-/Skybridge adapter is removed), and it shares the exact same tool registration -
`enableWidgetUi` only changes per-tool `_meta`, never which tools exist
(`src/mcp/mcp-tools.js#enableWidgetUi`).
