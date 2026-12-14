import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { registerTools } from "../../src/mcp-tools.js";
import { config } from "../../src/config.ts";
import { SUPPORTED_LANGUAGES } from "../../src/i18n/locales.ts";
import { MCP_TEXTS, MCP_ERROR_CODE } from "../../src/i18n/mcp-texts.ts";
import { setWorldDefaultLanguageEnabled } from "../../src/konfiguration/standardsprache.ts";
import { makeConfigOverrides, seedState, seedCall, mcpPost, toolCall, readToolResult } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { withConfig } = makeConfigOverrides(config);

function captureTools(ctx) {
  const handlers = new Map();
  const fakeServer = {
    registerTool(name, _config, handler) {
      handlers.set(name, handler);
    },
    registerResource() {},
  };
  registerTools(fakeServer, ctx);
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

test("Transkript-Rollen-Praefix folgt der Tenant-Sprache (ex MCP-06)", async () => {
  const cases = [
    ["en", "Other party:"],
    ["fr", "Interlocuteur:"],
    ["de", "Gegenseite:"],
  ];
  for (const [language, prefix] of cases) {
    await withGateway({ ...RICH_CALL(CALL_LINES_EN), language }, async () => {
      const handlers = captureTools({ identity: null, scopedTenant: `tenant-${language}`, language });
      const result = await handlers.get("get_call_status")({ call_id: "call_1", language });
      const lines = result.structuredContent.last_transcript_lines;
      assert.ok(
        lines.some((line) => line.startsWith(prefix)),
        `Sprache ${language} muss das Rollen-Praefix "${prefix}" tragen`,
      );
    });
  }
});

test("list_calls formatiert startedAt nach dateLocale der Anrufsprache, nicht der Sitzungssprache (ex FMT-03)", async () => {
  const calls = [
    { id: "c1", direction: "outbound", to: "+491511234", status: "completed", language: "de", startedAt: "2026-06-26T09:59:50.000Z" },
    { id: "c3", direction: "outbound", to: "+491511235", status: "completed", language: "en", startedAt: "2026-06-26T09:59:50.000Z" },
  ];
  await withGateway({ calls }, async () => {
    for (const sitzung of ["de", "en", "fr"]) {
      const handlers = captureTools({ identity: null, scopedTenant: `tenant-${sitzung}`, language: sitzung });
      const result = await handlers.get("list_calls")({ language: sitzung });
      const [startedAtDe, startedAtEn] = result.structuredContent.calls.map((eintrag) => eintrag.startedAt);
      assert.match(startedAtDe, /\d{2}\.\d{2}\./, `Sitzung ${sitzung}: der de-Anruf nutzt das de-DE-Format mit Punkt-Trenner`);
      assert.match(startedAtEn, /\d{2}\/\d{2}/, `Sitzung ${sitzung}: der en-Anruf nutzt das en-GB-Format mit Schraegstrich-Trenner`);
    }
  });
});

test("mcp-tools.js traegt kein hartes de-DE-Literal mehr: die Textzeile traegt das Datum in der Anrufsprache (ex PROMPT-09)", async () => {
  const calls = [
    { id: "c2", direction: "inbound", to: "+491517654", status: "missed", language: "de", startedAt: "2026-12-03T15:04:00.000Z" },
    { id: "c4", direction: "inbound", to: "+491517655", status: "missed", language: "en", startedAt: "2026-12-03T15:04:00.000Z" },
  ];
  await withGateway({ calls }, async () => {
    for (const sitzung of ["de", "en"]) {
      const handlers = captureTools({ identity: null, scopedTenant: `tenant-${sitzung}`, language: sitzung });
      const text = toolText(await handlers.get("list_calls")({ language: sitzung }));
      assert.match(text, /\[c2\].*03\.12\./, `Sitzung ${sitzung}: die Zeile des de-Anrufs traegt das de-DE-Datum`);
      assert.match(text, /\[c4\].*03\/12/, `Sitzung ${sitzung}: die Zeile des en-Anrufs traegt das en-GB-Datum`);
      assert.doesNotMatch(text, /\[c4\][^\n]*\d{2}\.\d{2}\./, `Sitzung ${sitzung}: in der Zeile des en-Anrufs steht kein de-DE-Datum`);
    }
  });
});

test("get_agent_status-Textblock nennt ueberhaupt keine Waehrung mehr (ex MCP-08, KS-P8/E4)", async () => {
  await withConfig("paymentCurrency", "usd", async () => {
    await withGateway(AGENT_STATE_FIXTURE, async () => {
      const handlers = captureTools({ identity: null, scopedTenant: "tenant-us" });
      const text = toolText(await handlers.get("get_agent_status")({ language: "en" }));
      assert.doesNotMatch(text, /\bEUR\b|\bUSD\b|€|\$/, "kein Kostenbetrag in der Nutzer-Sicht");
    });
  });
  await withConfig("paymentCurrency", "eur", async () => {
    await withGateway(AGENT_STATE_FIXTURE, async () => {
      const handlers = captureTools({ identity: null, scopedTenant: "tenant-eu" });
      const text = toolText(await handlers.get("get_agent_status")({ language: "en" }));
      assert.doesNotMatch(text, /\bEUR\b|\bUSD\b|€|\$/, "kein Kostenbetrag in der Nutzer-Sicht");
    });
  });
});

test("Tenant mit language=de bekommt Fehlertexte englisch und die Gegenseite deutsch, auch bei scharfem Weltdefault", async () => {
  setWorldDefaultLanguageEnabled(true);
  try {
    await withGateway({}, async () => {
      const handlers = captureTools({ identity: null, scopedTenant: "tenant-de", language: "de" });
      const callsResult = await handlers.get("list_calls")({ language: "de" });
      assert.equal(
        toolText(callsResult),
        MCP_TEXTS.en.errors[MCP_ERROR_CODE.UPSTREAM_INCOMPLETE],
        "der Fehlertext an die KI ist englisch",
      );
    });
    await withGateway({ ...RICH_CALL(CALL_LINES_EN), language: "de" }, async () => {
      const handlers = captureTools({ identity: null, scopedTenant: "tenant-de", language: "de" });
      const result = await handlers.get("get_call_status")({ call_id: "call_1", language: "de" });
      assert.ok(result.structuredContent.last_transcript_lines.some((line) => line.startsWith("Gegenseite:")));
    });
  } finally {
    setWorldDefaultLanguageEnabled(false);
  }
});

test("leere oder unbekannte Sprache liefert den englischen Fehlertext", async () => {
  const englisch = MCP_TEXTS.en.errors[MCP_ERROR_CODE.UPSTREAM_INCOMPLETE];
  const faelle = [
    ["xx", englisch],
    ["", englisch],
    [null, englisch],
  ];
  for (const [language, expected] of faelle) {
    await withGateway({}, async () => {
      const handlers = captureTools({ identity: null, scopedTenant: "tenant-unknown", language });
      const result = await handlers.get("list_calls")({ language });
      assert.equal(toolText(result), expected, `language=${JSON.stringify(language)} faellt auf den erwarteten Text`);
    });
  }
});

function assertErrorTextsComplete(texts, language) {
  for (const code of Object.values(MCP_ERROR_CODE)) {
    const entry = texts.errors[code];
    const rendered = typeof entry === "function" ? entry("feld") : entry;
    assert.ok(
      typeof rendered === "string" && rendered.length > 0,
      `Fehlertext fuer Code "${code}" fehlt in Sprache "${language}" (sonst landet der rohe Code im Chat)`,
    );
  }
}

function assertPermissionLabelsComplete(texts, language) {
  for (const key of ["summaries", "personalData", "bankData"])
    assert.ok(texts.permissionLabels?.[key], `permissionLabels.${key} fehlt fuer ${language}`);
}

function assertPlainTextsComplete(texts, language) {
  for (const key of [
    "emptyCalls",
    "callStillRunning",
    "emptyInbox",
    "inboxSummaryUnavailable",
    "callAlreadyRunningHint",
  ])
    assert.ok(
      typeof texts[key] === "string" && texts[key].length > 0,
      `${key} fehlt fuer ${language}`,
    );
}

function assertAgentStatusTextsComplete(texts, language) {
  for (const key of ["number", "owner", "calls", "permissions", "planUsageUnknown"])
    assert.ok(texts.agentStatus?.[key], `agentStatus.${key} fehlt fuer ${language}`);
  for (const key of ["planUsage"])
    assert.equal(
      typeof texts.agentStatus?.[key],
      "function",
      `agentStatus.${key} fehlt fuer ${language}`,
    );
}

test("MCP_TEXTS ist fuer jede unterstuetzte Sprache vollstaendig", () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const texts = MCP_TEXTS[language];
    assert.ok(texts, `MCP_TEXTS[${language}] fehlt`);
    assert.ok(texts.roleAgent, `roleAgent fehlt fuer ${language}`);
    assert.ok(texts.roleCounterparty, `roleCounterparty fehlt fuer ${language}`);
    assertErrorTextsComplete(texts, language);
    assertPermissionLabelsComplete(texts, language);
    assertPlainTextsComplete(texts, language);
    assertAgentStatusTextsComplete(texts, language);
    assert.equal(
      typeof texts.callFailedSummary,
      "function",
      `callFailedSummary fehlt fuer ${language}`,
    );
  }
});

test("/mcp loest die Sprache aus dem Startsprache-Feld des Anrufs auf (Wiring, Spawn)", async () => {
  const seed = seedState({
    calls: [seedCall({ language: "en", transcript: [{ role: "agent", text: "Hello" }, { role: "callee", text: "Hi" }] })],
  });
  const srv = await starteHermesAufPglite({ seed });
  try {
    const res = await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("get_call_status", { call_id: "call_test1", language: "en" }));
    assert.equal(res.status, HTTP_OK);
    const result = await readToolResult(res);
    const lines = result.structuredContent.last_transcript_lines;
    assert.ok(lines.some((line) => line.startsWith("Other party: ")));
    assert.ok(!lines.some((line) => line.includes("Gegenseite")));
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

test("list_calls: Leertext folgt der Tenant-Sprache; DE byte-identisch (P15/T3a)", async () => {
  await withGateway({ calls: [] }, async () => {
    const de = await captureTools({ identity: null, scopedTenant: "tenant-de", language: "de" })
      .get("list_calls")({ language: "de" });
    assert.equal(toolText(de), "Noch keine Anrufe.", "DE bleibt byte-identisch zum Bestand");
    for (const language of SUPPORTED_LANGUAGES) {
      const result = await captureTools({ identity: null, scopedTenant: `tenant-${language}`, language })
        .get("list_calls")({ language });
      assert.equal(toolText(result), MCP_TEXTS[language].emptyCalls);
    }
  });
});

test("get_call_result bei laufendem Anruf: Hinweistext folgt der Tenant-Sprache (P15/T3a)", async () => {
  for (const language of SUPPORTED_LANGUAGES) {
    await withGateway({ status: "active", language }, async () => {
      const result = await captureTools({ identity: null, scopedTenant: `tenant-${language}` })
        .get("get_call_result")({ call_id: "call_1", language });
      assert.equal(result.isError, true, `isError fuer Sprache ${language}`);
      assert.equal(toolText(result), MCP_TEXTS[language].callStillRunning);
    });
  }
  await withGateway({ status: "active" }, async () => {
    const de = await captureTools({ identity: null, scopedTenant: "tenant-de", language: "de" })
      .get("get_call_result")({ call_id: "call_1", language: "de" });
    assert.equal(de.isError, true, "isError fuer DE");
    assert.equal(
      toolText(de),
      "Anruf laeuft noch. Bitte get_call_status pollen und spaeter erneut versuchen.",
      "der SATZ bleibt byte-identisch, die JSON-Huelle faellt weg (T-19)",
    );
  });
});

const AGENT_STATUS_TEXT_DE =
  "Agent-Nummer: +18643028341\n" +
  "Besitzer: Antonio\n" +
  "Calls bisher: 3\n" +
  "Monatsnutzung: 40 % des Minuten-Kontingents\n" +
  "Berechtigungen: Summaries=true, PersoenlicheDaten=false, Bankdaten=false";

test("get_agent_status-Textblock: Feldnamen folgen der Sprache; DE byte-identisch (P15/T3a)", async () => {
  await withConfig("paymentCurrency", "eur", async () => {
    await withGateway(AGENT_STATE_FIXTURE, async () => {
      const de = await captureTools({ identity: null, scopedTenant: "tenant-de", language: "de" })
        .get("get_agent_status")({ language: "de" });
      assert.equal(toolText(de), AGENT_STATUS_TEXT_DE, "DE-Textblock byte-identisch zum Bestand");

      for (const language of ["en", "fr"]) {
        const result = await captureTools({ identity: null, scopedTenant: `tenant-${language}`, language })
          .get("get_agent_status")({ language });
        const text = toolText(result);
        const labels = MCP_TEXTS[language].agentStatus;
        assert.match(text, new RegExp(`^${labels.number}: `), `${language}: uebersetztes Nummern-Label`);
        assert.ok(text.includes(`\n${labels.permissions}: `), `${language}: uebersetztes Berechtigungs-Label`);
        assert.doesNotMatch(
          text,
          /Agent-Nummer|Besitzer|Modell|Berechtigungen|Monatsnutzung/,
          `${language}: keine deutschen Feldnamen im Textblock`,
        );
      }
    });
  });
});

test("registerTools ohne language-Argument nutzt den Weltdefault (P15/T3a)", async () => {
  setWorldDefaultLanguageEnabled(true);
  try {
    await withGateway({ calls: [] }, async () => {
      const result = await captureTools({}).get("list_calls")({ language: "en" });
      assert.equal(toolText(result), MCP_TEXTS.en.emptyCalls);
    });
  } finally {
    setWorldDefaultLanguageEnabled(false);
  }
});

test("Bestandstests der MCP-Schicht decken ein EN-Sprachszenario ab (ex MCP-12)", () => {
  const files = ["mcp-tools.test.js", "mcp-ui.test.js", "mcp-ui-widget-i18n.test.js"];
  let hits = 0;
  for (const file of files) {
    const src = fs.readFileSync(path.join(ROOT, "test", "gemeinsam", file), "utf8");
    hits += (src.match(/language\s*[:=]\s*["']en/g) || []).length;
  }
  assert.ok(
    hits > 0,
    "kein bestehender Bestandstest deckt heute ein EN-/US-Sprachszenario der MCP-Schicht ab",
  );
});

test("list_action_items: Leertext + Termin-Praefix folgen der Tenant-Sprache; DE byte-identisch", async () => {
  await withGateway({ actionItems: [] }, async () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const result = await captureTools({ identity: null, scopedTenant: `tenant-${language}`, language })
        .get("list_action_items")();
      assert.equal(toolText(result), MCP_TEXTS[language].emptyActionItems);
    }
    const de = await captureTools({ identity: null, scopedTenant: "tenant-de", language: "de" })
      .get("list_action_items")();
    assert.equal(toolText(de), "Keine offenen Action Items.", "DE bleibt byte-identisch");
  });
  await withGateway(
    { actionItems: [{ id: "a1", text: "Zahnarzt", type: "appointment", done: false }] },
    async () => {
      for (const language of SUPPORTED_LANGUAGES) {
        const result = await captureTools({ identity: null, scopedTenant: `tenant-${language}`, language })
          .get("list_action_items")();
        assert.equal(toolText(result), `${MCP_TEXTS[language].appointmentPrefix}Zahnarzt`);
      }
      const de = await captureTools({ identity: null, scopedTenant: "tenant-de", language: "de" })
        .get("list_action_items")();
      assert.equal(toolText(de), "(Termin) Zahnarzt", "DE bleibt byte-identisch (bis auf die entfallene ID)");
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

test("answer_consult: verworfene und nicht mehr offene Antwort kommen als Textblock in der Tenant-Sprache", async () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const rejected = await answerConsultAgainstGateway({ status: CONSULT_ANSWER_REJECTED_HTTP, language });
    assert.deepEqual(rejected, {
      content: [{ type: "text", text: MCP_TEXTS[language].consultAnswerRejected }],
      structuredContent: { accepted: false, merged_facts: 0 },
    });
    const closed = await answerConsultAgainstGateway({ status: CONSULT_ANSWER_CONFLICT_HTTP, language });
    assert.deepEqual(closed, {
      content: [{ type: "text", text: MCP_TEXTS[language].consultNoLongerOpen }],
      structuredContent: { accepted: false, merged_facts: 0 },
    });
  }
  const deRejected = await answerConsultAgainstGateway({ status: CONSULT_ANSWER_REJECTED_HTTP, language: "de" });
  assert.equal(
    toolText(deRejected),
    "Antwort verworfen (Format oder Laenge). Die Rueckfrage bleibt offen - bitte kuerzer antworten.",
    "DE bleibt byte-identisch",
  );
});

test("get_agent_status: fehlt agent, usage oder settings in der Gateway-Antwort, kommt in jeder Tenant-Sprache der englische Unvollstaendig-Text", async () => {
  const unvollstaendig = [
    { usage: AGENT_STATE_FIXTURE.usage, settings: AGENT_STATE_FIXTURE.settings },
    { agent: AGENT_STATE_FIXTURE.agent, settings: AGENT_STATE_FIXTURE.settings },
    { agent: AGENT_STATE_FIXTURE.agent, usage: AGENT_STATE_FIXTURE.usage },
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

const WORTLAUT_JE_SPRACHE = {
  de: {
    hinweis: "Hinweis: Die Rueckfrage an den Auftraggeber ist fuer diesen Anruf NICHT freigegeben (geschlossen: [a], [b]). Hermes kann bei einem Problem im Anruf nicht rueckfragen.",
    angaben: ["1 Angabe an den Anruf uebergeben.", "2 Angaben an den Anruf uebergeben."],
    darf: ["Darf x weitergeben", "Darf x, y und z weitergeben"],
    nutzung: "Monatsnutzung: 42 % des Minuten-Kontingents",
    zusammenfassung: ["Der Anruf ist nicht zustande gekommen. Grund: die Leitung war besetzt", "Der Anruf ist nicht zustande gekommen."],
    karte: "Nicht gesendet: das Feld F enthaelt offenbar eine Zahlungskartennummer. Hermes nimmt keine Zahlungskartendaten entgegen - bitte entfernen und erneut versuchen.",
    ausweis: "Nicht gesendet: das Feld F enthaelt offenbar eine behoerdliche Kennnummer (z.B. Sozialversicherungs-, Steuer- oder Ausweisnummer). Hermes nimmt solche Nummern nicht entgegen - bitte entfernen und erneut versuchen.",
    zugang: "Nicht gesendet: das Feld F enthaelt offenbar Zugangsdaten (Passwort, PIN, Einmalcode, Schluessel oder Token). Hermes nimmt keine Zugangsdaten entgegen - bitte entfernen und erneut versuchen.",
  },
  en: {
    hinweis: "Note: the consult question to the principal is NOT released for this call (closed: [a], [b]). Hermes cannot ask the principal if a problem comes up during the call.",
    angaben: ["1 detail passed on to the call.", "2 details passed on to the call."],
    darf: ["May share x", "May share x, y and z"],
    nutzung: "Monthly usage: 42% of your included minutes",
    zusammenfassung: ["The call did not go through. reason: the line was busy", "The call did not go through."],
    karte: "Not sent: the field F contains what looks like a payment card number. Hermes does not accept payment card data - remove it and try again.",
    ausweis: "Not sent: the field F contains what looks like a government identifier (such as a social security, tax, or passport number). Hermes does not accept such numbers - remove it and try again.",
    zugang: "Not sent: the field F contains what looks like a credential (password, PIN, one-time code, key, or token). Hermes does not accept credentials - remove it and try again.",
  },
  fr: {
    hinweis: "Remarque : la question au mandant n'est PAS autorisée pour cet appel (fermé : [a], [b]). Hermes ne peut pas interroger le mandant en cas de problème pendant l'appel.",
    angaben: ["1 information transmise à l'appel.", "2 informations transmises à l'appel."],
    darf: ["Peut partager x", "Peut partager x, y et z"],
    nutzung: "Utilisation mensuelle : 42 % des minutes incluses",
    zusammenfassung: ["L'appel n'a pas abouti. motif : la ligne était occupée", "L'appel n'a pas abouti."],
    karte: "Non envoyé : le champ F semble contenir un numéro de carte de paiement. Hermes n'accepte pas les données de carte de paiement - veuillez le supprimer et réessayer.",
    ausweis: "Non envoyé : le champ F semble contenir un identifiant officiel (par exemple un numéro de sécurité sociale, fiscal ou de passeport). Hermes n'accepte pas ces numéros - veuillez le supprimer et réessayer.",
    zugang: "Non envoyé : le champ F semble contenir des identifiants de connexion (mot de passe, code PIN, code à usage unique, clé ou jeton). Hermes n'accepte pas ces identifiants - veuillez les supprimer et réessayer.",
  },
};

for (const sprache of ["de", "en", "fr"]) {
  test(`MCP-Texte ${sprache}: Hinweise, Zählformen, Berechtigungen und Sperrtexte stehen wörtlich fest`, () => {
    const t = MCP_TEXTS[sprache];
    const soll = WORTLAUT_JE_SPRACHE[sprache];
    assert.equal(t.consultNotReleasedHint(["a", "b"]), soll.hinweis);
    assert.deepEqual([t.consultAnswerAccepted(1), t.consultAnswerAccepted(2)], soll.angaben);
    assert.deepEqual([t.agentStatus.permissionsAllowed(["x"]), t.agentStatus.permissionsAllowed(["x", "y", "z"])], soll.darf);
    assert.equal(t.agentStatus.planUsage(42), soll.nutzung);
    assert.deepEqual([t.callFailedSummary("busy"), t.callFailedSummary("weird")], soll.zusammenfassung);
    assert.equal(t.callFailedSummary(null), null);
    const fehler = t.errors;
    assert.deepEqual(
      [MCP_ERROR_CODE.RESTRICTED_PAYMENT_CARD, MCP_ERROR_CODE.RESTRICTED_GOVERNMENT_ID, MCP_ERROR_CODE.RESTRICTED_CREDENTIAL].map((code) => fehler[code]("F")),
      [soll.karte, soll.ausweis, soll.zugang],
    );
  });
}
