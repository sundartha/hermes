import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { registerTools, toolErrorText } from "../../src/mcp/mcp-tools.ts";
import { config } from "../../src/config.ts";
import { SUPPORTED_LANGUAGES } from "../../src/i18n/locales.ts";
import { MCP_TEXTS, MCP_ERROR_CODE } from "../../src/i18n/eingang.ts";
import { makeConfigOverrides, seedState, seedCall, mcpPost, toolCall, readToolResult } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { STATUSFELDER } from "../helpers/statusfelder.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const { withConfig } = makeConfigOverrides(config);

function captureTools(ctx) {
  const handlers = new Map();
  const fakeServer = {
    registerTool(name, _config, handler) {
      handlers.set(name, handler);
    },
    registerResource() {},
  };
  registerTools(fakeServer, mitTexterzeugung(ctx));
  return handlers;
}

const HTTP_OK = 200;

async function listen(server) {
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, close: () => new Promise((resolveClose) => server.close(resolveClose)) };
}

function sendJson(res, { body = null, status = HTTP_OK } = {}) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body == null ? "" : JSON.stringify(body));
}

async function startGatewayMock({ body = null, status = HTTP_OK } = {}) {
  const server = http.createServer((req, res) => sendJson(res, { body, status }));
  return listen(server);
}

async function withGateway(body, fn) {
  const mock = await startGatewayMock({ body });
  const prev = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = mock.url;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prev;
    await mock.close();
  }
}

function toolText(result) {
  return (result?.content || []).map((content) => content.text).join("\n");
}

const RICH_CALL = (lines) => ({
  status: "active",
  answeredAt: "2026-06-26T10:00:00.000Z",
  startedAt: "2026-06-26T09:59:50.000Z",
  transcript: lines,
});
const CALL_LINES_EN = [
  { role: "agent", text: "Hello, this is Hermes." },
  { role: "callee", text: "Hi, what is this about?" },
];

const AGENT_STATE_FIXTURE = {
  agent: { number: "+18643028341", owner: "Antonio", voiceEngine: "budget", model: "claude-haiku" },
  usage: { calls: 3, planUsagePercent: 40 },
  settings: { allowSummaries: true, allowPersonalData: false, allowBankData: false },
  ...STATUSFELDER,
};

test("requireFields-Fehler ist in jeder Tenant-Sprache englisch (ex MCP-04)", async () => {
  await withGateway({}, async () => {
    const handlersEn = captureTools({ identity: null, scopedTenant: "tenant-en-us", language: "en" });
    const resultEn = await handlersEn.get("list_calls")({ language: "en" });
    assert.ok(resultEn?.isError, "degradierte Antwort -> isError-Tool-Antwort");
    assert.equal(toolText(resultEn), MCP_TEXTS.en.errors[MCP_ERROR_CODE.UPSTREAM_INCOMPLETE]);

    const handlersDe = captureTools({ identity: null, scopedTenant: "tenant-de", language: "de" });
    const resultDe = await handlersDe.get("list_calls")({ language: "de" });
    assert.equal(
      toolText(resultDe),
      MCP_TEXTS.en.errors[MCP_ERROR_CODE.UPSTREAM_INCOMPLETE],
      "auch bei deutscher Sitzung kommt der englische Fehlertext",
    );
  });
});

test("Transkript-Rollen stehen in jeder Tenant-Sprache als Kennwort, ohne Praefix (ex MCP-06)", async () => {
  const erwartet = [
    { role: "agent", text: "Hello, this is Hermes." },
    { role: "counterparty", text: "Hi, what is this about?" },
  ];
  for (const language of ["en", "fr", "de"]) {
    await withGateway({ ...RICH_CALL(CALL_LINES_EN), language }, async () => {
      const handlers = captureTools({ identity: null, scopedTenant: `tenant-${language}`, language });
      const result = await handlers.get("get_call_status")({ call_id: "call_1", language });
      assert.deepEqual(result.structuredContent.last_transcript_lines, erwartet, `Sprache ${language}: Rolle als Kennwort, Text ohne Praefix`);
    });
  }
});

test("list_calls liefert startedAt als ISO-Zeit, unabhaengig von Anruf- und Sitzungssprache (ex FMT-03)", async () => {
  const calls = [
    { id: "c1", direction: "outbound", to: "+491511234", status: "completed", language: "de", startedAt: "2026-06-26T09:59:50.000Z" },
    { id: "c3", direction: "outbound", to: "+491511235", status: "completed", language: "en", startedAt: "2026-06-26T09:59:50.000Z" },
  ];
  await withGateway({ calls }, async () => {
    for (const sitzung of ["de", "en", "fr"]) {
      const handlers = captureTools({ identity: null, scopedTenant: `tenant-${sitzung}`, language: sitzung });
      const result = await handlers.get("list_calls")({ language: sitzung });
      const [startedAtDe, startedAtEn] = result.structuredContent.calls.map((eintrag) => eintrag.startedAt);
      assert.equal(startedAtDe, "2026-06-26T09:59:50.000Z", `Sitzung ${sitzung}: der de-Anruf liefert die ISO-Zeit`);
      assert.equal(startedAtEn, "2026-06-26T09:59:50.000Z", `Sitzung ${sitzung}: der en-Anruf liefert die ISO-Zeit`);
    }
  });
});

test("Die Textzeile von list_calls nennt den Beginn jedes Anrufs als ISO-Zeit", async () => {
  const calls = [
    { id: "c2", direction: "inbound", to: "+491517654", status: "missed", language: "de", startedAt: "2026-12-03T15:04:00.000Z" },
    { id: "c4", direction: "inbound", to: "+491517655", status: "missed", language: "en", startedAt: "2026-12-03T15:04:00.000Z" },
  ];
  await withGateway({ calls }, async () => {
    for (const sitzung of ["de", "en"]) {
      const handlers = captureTools({ identity: null, scopedTenant: `tenant-${sitzung}`, language: sitzung });
      const text = toolText(await handlers.get("list_calls")({ language: sitzung }));
      assert.match(text, /\[c2\][^\n]* \| 2026-12-03T15:04:00\.000Z/, `Sitzung ${sitzung}: die Zeile des de-Anrufs traegt die ISO-Zeit`);
      assert.match(text, /\[c4\][^\n]* \| 2026-12-03T15:04:00\.000Z/, `Sitzung ${sitzung}: die Zeile des en-Anrufs traegt die ISO-Zeit`);
      assert.doesNotMatch(text, /\d{2}\.\d{2}\.|\d{2}\/\d{2}/, `Sitzung ${sitzung}: in der Textzeile steht kein formatiertes Datum`);
    }
  });
});

const RUECKFALLTEXT = "The phone agent is currently unavailable. Please try again later.";

test("Zu jedem Fehler von Hermes liest der Assistent einen eigenen Satz, nie die rohe Kennung und nie den Satz fuer einen Ausfall", () => {
  const kennungen = Object.values(MCP_ERROR_CODE);
  const texte = new Map(kennungen.map((kennung) => [kennung, toolErrorText({ code: kennung, field: "opening_sentence" })]));

  assert.equal(texte.get(MCP_ERROR_CODE.UPSTREAM_UNREACHABLE), RUECKFALLTEXT);
  assert.deepEqual(kennungen.filter((kennung) => kennung !== MCP_ERROR_CODE.UPSTREAM_UNREACHABLE && texte.get(kennung) === RUECKFALLTEXT), [], "diese Fehler klingen wie ein Ausfall");
  assert.deepEqual(kennungen.filter((kennung) => texte.get(kennung).includes(kennung)), [], "diese Fehler zeigen ihre rohe Kennung");
  assert.equal(new Set(texte.values()).size, kennungen.length, "zwei Fehler haben denselben Satz");
});

for (const kennung of ["restricted_payment_card", "restricted_government_id", "restricted_credential"]) {
  test(`Lehnt Hermes eine Angabe als ${kennung} ab, nennt der Satz das Feld, aus dem sie heraus muss`, () => {
    assert.match(toolErrorText({ code: kennung, field: "opening_sentence" }), /\bopening_sentence\b/);
  });
}

test("/mcp get_call_status liefert die Rollen als Kennwort, auch bei Startsprache en (Wiring, Spawn)", async () => {
  const seed = seedState({
    calls: [seedCall({ language: "en", transcript: [{ role: "agent", text: "Hello" }, { role: "callee", text: "Hi" }] })],
  });
  const srv = await starteHermesAufTestdatenbank({ seed });
  try {
    const res = await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("get_call_status", { call_id: "call_test1", language: "en" }));
    assert.equal(res.status, HTTP_OK);
    const result = await readToolResult(res);
    assert.deepEqual(result.structuredContent.last_transcript_lines, [
      { role: "agent", text: "Hello" },
      { role: "counterparty", text: "Hi" },
    ]);
  } finally {
    await srv.stop();
  }
});

test("Berechtigungen folgen der Tenant-Sprache als lesbarer Satz (ex MCP-09)", async () => {
  await withGateway(AGENT_STATE_FIXTURE, async () => {
    const erwartet = {
      de: "Darf Zusammenfassungen weitergeben",
      en: "May share summaries",
      fr: "Peut partager les résumés",
    };
    for (const language of ["de", "en", "fr"]) {
      const result = await captureTools({ identity: null, scopedTenant: `tenant-${language}`, language })
        .get("get_agent_status")({ language });
      assert.equal(result.structuredContent.permissions, erwartet[language]);
    }
  });
});

test("list_calls: Leertext ist in jeder Tenant-Sprache englisch (P15/T3a)", async () => {
  await withGateway({ calls: [] }, async () => {
    const de = await captureTools({ identity: null, scopedTenant: "tenant-de", language: "de" })
      .get("list_calls")({ language: "de" });
    assert.equal(toolText(de), "No calls yet.", "auch bei deutscher Sitzung kommt der englische Leertext");
    for (const language of SUPPORTED_LANGUAGES) {
      const result = await captureTools({ identity: null, scopedTenant: `tenant-${language}`, language })
        .get("list_calls")({ language });
      assert.equal(toolText(result), MCP_TEXTS.en.emptyCalls, `${language}: der Leertext ist englisch`);
    }
  });
});

test("get_call_result bei laufendem Anruf: Hinweistext ist in jeder Sprache englisch (P15/T3a)", async () => {
  for (const language of SUPPORTED_LANGUAGES) {
    await withGateway({ status: "active", language }, async () => {
      const result = await captureTools({ identity: null, scopedTenant: `tenant-${language}` })
        .get("get_call_result")({ call_id: "call_1", language });
      assert.equal(result.isError, true, `isError fuer Sprache ${language}`);
      assert.equal(toolText(result), MCP_TEXTS.en.callStillRunning, `${language}: der Hinweis ist englisch`);
    });
  }
  await withGateway({ status: "active" }, async () => {
    const de = await captureTools({ identity: null, scopedTenant: "tenant-de", language: "de" })
      .get("get_call_result")({ call_id: "call_1", language: "de" });
    assert.equal(de.isError, true, "isError fuer DE");
    assert.equal(
      toolText(de),
      "Call is still running. Please poll get_call_status and try again later.",
      "der englische SATZ ohne JSON-Huelle (T-19)",
    );
  });
});

const AGENT_STATUS_TEXT_EN =
  "Agent number: +18643028341\n" +
  "Owner: Antonio\n" +
  "Calls so far: 3\n" +
  "Monthly usage: 40% of your included minutes\n" +
  "Permissions: Summaries=true, PersonalData=false, BankData=false\n" +
  `${STATUSFELDER.statusLine}\n${STATUSFELDER.portalUrl}`;

test("get_agent_status-Textblock: Feldnamen sind in jeder Sprache englisch (P15/T3a)", async () => {
  await withConfig("paymentCurrency", "eur", async () => {
    await withGateway(AGENT_STATE_FIXTURE, async () => {
      for (const language of ["de", "en", "fr"]) {
        const result = await captureTools({ identity: null, scopedTenant: `tenant-${language}`, language })
          .get("get_agent_status")({ language });
        assert.equal(toolText(result), AGENT_STATUS_TEXT_EN, `${language}: der Textblock an die KI ist englisch`);
      }
    });
  });
});

test("list_action_items: Leertext + Termin-Praefix sind in jeder Tenant-Sprache englisch", async () => {
  await withGateway({ actionItems: [] }, async () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const result = await captureTools({ identity: null, scopedTenant: `tenant-${language}`, language })
        .get("list_action_items")();
      assert.equal(toolText(result), MCP_TEXTS.en.emptyActionItems, `${language}: der Leertext ist englisch`);
    }
    const de = await captureTools({ identity: null, scopedTenant: "tenant-de", language: "de" })
      .get("list_action_items")();
    assert.equal(toolText(de), "No open action items.", "auch bei deutscher Sitzung englisch");
  });
  await withGateway(
    { actionItems: [{ id: "a1", text: "Zahnarzt", type: "appointment", done: false }] },
    async () => {
      for (const language of SUPPORTED_LANGUAGES) {
        const result = await captureTools({ identity: null, scopedTenant: `tenant-${language}`, language })
          .get("list_action_items")();
        assert.equal(toolText(result), `${MCP_TEXTS.en.appointmentPrefix}Zahnarzt`, `${language}: das Termin-Praefix ist englisch`);
      }
      const de = await captureTools({ identity: null, scopedTenant: "tenant-de", language: "de" })
        .get("list_action_items")();
      assert.equal(toolText(de), "(Appointment) Zahnarzt", "auch bei deutscher Sitzung englisch (ohne ID)");
    },
  );
});

const CONSULT_ANSWER_REJECTED_HTTP = 400;
const CONSULT_ANSWER_CONFLICT_HTTP = 409;

async function answerConsultAgainstGateway({ status, language }) {
  const mock = await startGatewayMock({ body: { error: "abgelehnt" }, status });
  const prev = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = mock.url;
  try {
    return await captureTools({ identity: null, scopedTenant: `tenant-${language}`, language, consultAllowed: true })
      .get("answer_consult")({ call_id: "call_1", event_id: "evt_1", answers: ["Ja"] });
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prev;
    await mock.close();
  }
}

test("answer_consult: verworfene und nicht mehr offene Antwort kommen in jeder Tenant-Sprache als englischer Textblock", async () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const rejected = await answerConsultAgainstGateway({ status: CONSULT_ANSWER_REJECTED_HTTP, language });
    assert.deepEqual(rejected, {
      content: [{ type: "text", text: MCP_TEXTS.en.consultAnswerRejected }],
      structuredContent: { accepted: false, merged_facts: 0 },
    });
    const closed = await answerConsultAgainstGateway({ status: CONSULT_ANSWER_CONFLICT_HTTP, language });
    assert.deepEqual(closed, {
      content: [{ type: "text", text: MCP_TEXTS.en.consultNoLongerOpen }],
      structuredContent: { accepted: false, merged_facts: 0 },
    });
  }
  const deRejected = await answerConsultAgainstGateway({ status: CONSULT_ANSWER_REJECTED_HTTP, language: "de" });
  assert.equal(
    toolText(deRejected),
    "Answer rejected (format or length). The question stays open - please answer more briefly.",
    "auch bei deutscher Sitzung englisch",
  );
});

test("get_agent_status: fehlt agent, usage oder settings in der Gateway-Antwort, kommt in jeder Tenant-Sprache der englische Unvollstaendig-Text", async () => {
  const unvollstaendig = [
    { ...STATUSFELDER, usage: AGENT_STATE_FIXTURE.usage, settings: AGENT_STATE_FIXTURE.settings },
    { ...STATUSFELDER, agent: AGENT_STATE_FIXTURE.agent, settings: AGENT_STATE_FIXTURE.settings },
    { ...STATUSFELDER, agent: AGENT_STATE_FIXTURE.agent, usage: AGENT_STATE_FIXTURE.usage },
  ];
  for (const state of unvollstaendig) {
    await withGateway(state, async () => {
      for (const language of SUPPORTED_LANGUAGES) {
        const result = await captureTools({
          identity: null,
          scopedTenant: `tenant-${language}`,
          language,
        }).get("get_agent_status")({ language });
        assert.equal(
          result?.isError,
          true,
          `${language}: unvollstaendige Antwort ist ein Werkzeugfehler`,
        );
        assert.equal(
          toolText(result),
          MCP_TEXTS.en.errors[MCP_ERROR_CODE.UPSTREAM_INCOMPLETE],
          `${language}: der Fehlertext ist englisch`,
        );
      }
    });
  }
});

test("Darf Hermes waehrend des Anrufs nicht zurueckfragen, nennt die Antwort auf place_call die geschlossene Freigabe und nur sie", async () => {
  await withGateway({ callId: "call_1" }, async () => {
    const handlers = captureTools({ language: "en", consultTore: { mandant: false, kontext: true } });
    const text = toolText(await handlers.get("place_call")({ to: "+491511234567", language: "en", opening_sentence: "Hello." }));
    assert.match(text, /NOT released for this call \(closed: \[mandant\]\)/);
  });
});
