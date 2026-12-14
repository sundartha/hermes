import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";

import { OWNER_TEST_FIRST_NAME, OWNER_TEST_LAST_NAME, mcpPost, readRpcMessage, seedState, toolCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const EIGENE_NUMMER = "+491713920012";
const AUFTRAG = "Termin vereinbaren";
const SATZ = "Ich rufe an, um einen Termin für einen Herrenhaarschnitt am Samstagvormittag zu vereinbaren.";
const MODELL_WERKZEUG_ANLASS = "eroeffnungszeile";
const MODELL_WERKZEUG_BRIEFING = "hintergrund";
const MESSZEILE = "[el-vorspann] place_call_bis_wahl";
const RESERVEN_SQL = "SELECT count(*)::int AS anzahl FROM budget_reservierung";

function starteModellAttrappe() {
  const anfragen = [];
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (stueck) => (roh += stueck));
    req.on("end", () => {
      anfragen.push(roh);
      const [erstesWerkzeug] = JSON.parse(roh).tools ?? [];
      const werkzeug = erstesWerkzeug?.name ?? MODELL_WERKZEUG_BRIEFING;
      const eingabe =
        werkzeug === MODELL_WERKZEUG_ANLASS ? { reason: "Ich rufe an, um etwas ganz anderes zu besprechen." } : { summary: AUFTRAG };
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "msg_7685_pflicht",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-5",
          content: [{ type: "tool_use", id: "tu_7685_pflicht", name: werkzeug, input: eingabe }],
          stop_reason: "tool_use",
          stop_sequence: null,
          usage: { input_tokens: 60, output_tokens: 25 },
        }),
      );
    });
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        anfragen,
        close: async () => {
          server.closeAllConnections();
          await new Promise((fertig) => server.close(fertig));
        },
      }),
    ),
  );
}

const ZEITGRENZE_MS = 120_000;

let modell;

before(async () => {
  modell = await starteModellAttrappe();
});

after(async () => {
  await modell.close();
});

async function mitHermes(lauf) {
  const srv = await starteHermesAufPglite({
    env: {
      ELEVENLABS_OUTBOUND_ENABLED: "true",
      ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
      ELEVENLABS_OUTBOUND_VORSPANN: "true",
      ELEVENLABS_RESULT_POLL_MS: "60000",
      OWNER_SELF_CALL_ENABLED: "true",
      OWNER_SELF_CALL_TENANT_IDS: BOOTSTRAP_TENANT_ID,
      ELEVENLABS_OPENING_LINE_LLM_ENABLED: "true",
      PRECALL_BRIEFING_ENABLED: "true",
      ASSISTANT_CONTEXT_ENABLED: "true",
      ANTHROPIC_BASE_URL: modell.url,
    },
    seed: seedState({
      tenants: [
        {
          id: BOOTSTRAP_TENANT_ID,
          status: "active",
          ownerName: `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`,
          firstName: OWNER_TEST_FIRST_NAME,
          privateNumber: EIGENE_NUMMER,
        },
      ],
      profiles: { [BOOTSTRAP_TENANT_ID]: { maxCallsPerHour: null } },
    }),
  });
  try {
    return await lauf(srv);
  } finally {
    await srv.stop();
  }
}

async function perHttp(srv, koerper) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(koerper),
  });
  const text = await res.text();
  return { status: res.status, text, callId: res.status === HTTP_OK ? JSON.parse(text).callId : undefined };
}

async function perMcp(srv, koerper) {
  const rpc = await readRpcMessage(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", koerper)));
  const inhalt = rpc.result?.content ?? [];
  const text = rpc.error ? rpc.error.message : inhalt.map((teil) => teil.text).join("\n");
  const abgelehnt = Boolean(rpc.error) || rpc.result?.isError === true;
  return { abgelehnt, text, callId: rpc.result?.structuredContent?.call_id };
}

const ohneSatz = { to: EIGENE_NUMMER, objective: AUFTRAG, language: "de" };
const mitSatz = { ...ohneSatz, opening_sentence: SATZ };

async function ausgehendeAnrufe(srv) {
  const { calls } = await srv.leseSpeicher();
  return calls.filter((anruf) => anruf.direction === "outbound").map((anruf) => anruf.id);
}

async function reservenAnzahl(srv) {
  const { rows } = await srv.sql(RESERVEN_SQL);
  return rows[0].anzahl;
}

const anfragenMitWerkzeug = (werkzeug) => modell.anfragen.filter((roh) => roh.includes(`"${werkzeug}"`));

test("Begrüßungssatz ist Pflicht: POST /api/calls ohne opening_sentence antwortet 400 mit Hinweis auf das Feld, kein Anruf, keine Reserve", { timeout: ZEITGRENZE_MS }, async () => {
  await mitHermes(async (srv) => {
    const antwort = await perHttp(srv, ohneSatz);
    assert.equal(antwort.status, HTTP_BAD_REQUEST, `POST /api/calls ohne opening_sentence wird abgelehnt: ${antwort.text}`);
    assert.match(antwort.text, /opening_sentence/, "die Meldung nennt das fehlende Feld opening_sentence");
    assert.deepEqual(await ausgehendeAnrufe(srv), [], "ohne opening_sentence entsteht kein Anruf");
    assert.equal(await reservenAnzahl(srv), 0, "ohne opening_sentence wird keine Reserve angelegt");
  });
});

test("Begrüßungssatz ist Pflicht: place_call (MCP) ohne opening_sentence ergibt einen Eingabefehler des Werkzeugs, kein Anruf, keine Reserve", { timeout: ZEITGRENZE_MS }, async () => {
  await mitHermes(async (srv) => {
    const antwort = await perMcp(srv, ohneSatz);
    assert.equal(antwort.abgelehnt, true, `place_call ohne opening_sentence wird abgelehnt: ${antwort.text}`);
    assert.match(antwort.text, /opening_sentence/, "der Eingabefehler nennt das fehlende Feld opening_sentence");
    assert.deepEqual(await ausgehendeAnrufe(srv), [], "ohne opening_sentence entsteht kein Anruf");
    assert.equal(await reservenAnzahl(srv), 0, "ohne opening_sentence wird keine Reserve angelegt");
  });
});

test("Begrüßungssatz ist Pflicht: ohne to oder objective bleibt die Kennung to_and_objective_required", { timeout: ZEITGRENZE_MS }, async () => {
  await mitHermes(async (srv) => {
    for (const [fall, koerper] of [
      ["ohne objective, mit Satz", { to: EIGENE_NUMMER, opening_sentence: SATZ, language: "de" }],
      ["ohne to, mit Satz", { objective: AUFTRAG, opening_sentence: SATZ, language: "de" }],
      ["ohne objective und ohne Satz", { to: EIGENE_NUMMER, language: "de" }],
    ]) {
      const antwort = await perHttp(srv, koerper);
      assert.equal(antwort.status, HTTP_BAD_REQUEST, fall);
      assert.deepEqual(JSON.parse(antwort.text), { error: "to_and_objective_required" }, `${fall}: Kennung statt Satz`);
    }
    assert.deepEqual(await ausgehendeAnrufe(srv), []);
  });
});

async function messzeileUndLogs(t, srv, anrufen) {
  const anlassVorher = anfragenMitWerkzeug(MODELL_WERKZEUG_ANLASS).length;
  const briefingVorher = anfragenMitWerkzeug(MODELL_WERKZEUG_BRIEFING).length;
  const callId = await anrufen();
  await srv.warteBis(t, () => new RegExp(`place_call_bis_wahl .* call=${callId}`).test(srv.stdout));
  const zeilen = srv.stdout.split("\n");
  return {
    messzeilen: zeilen.filter((zeile) => zeile.includes(MESSZEILE)),
    oeffnungszeilen: zeilen.filter((zeile) => zeile.includes("[opening-line]")),
    anlassAnfragen: anfragenMitWerkzeug(MODELL_WERKZEUG_ANLASS).length - anlassVorher,
    briefingAnfragen: anfragenMitWerkzeug(MODELL_WERKZEUG_BRIEFING).length - briefingVorher,
  };
}

function erwarteOhneAnlassModell(ergebnis) {
  assert.equal(ergebnis.messzeilen.length, 1, ergebnis.messzeilen.join("\n"));
  const [zeile] = ergebnis.messzeilen;
  assert.match(zeile, / ms_briefing=\d+ /, `die Messzeile misst weiter das Briefing: ${zeile}`);
  assert.doesNotMatch(zeile, /ms_eroeffnung/, `die Messzeile hat kein Feld ms_eroeffnung mehr: ${zeile}`);
  assert.equal(ergebnis.anlassAnfragen, 0, "für die Anlass-Zeile wird kein Sprachmodell gefragt");
  assert.ok(ergebnis.briefingAnfragen > 0, "das Vorab-Briefing läuft weiter");
  assert.deepEqual(ergebnis.oeffnungszeilen, [], "es gibt keine Logzeile [opening-line] mehr");
}

test("Begrüßungssatz ist Pflicht: ein gültiger Aufruf per POST /api/calls fragt kein Sprachmodell nach der Anlass-Zeile, misst nur das Briefing und schreibt keine Zeile [opening-line]", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(async (srv) => {
    const ergebnis = await messzeileUndLogs(t, srv, async () => {
      const antwort = await perHttp(srv, mitSatz);
      assert.equal(antwort.status, HTTP_OK, antwort.text);
      return antwort.callId;
    });
    erwarteOhneAnlassModell(ergebnis);
  });
});

test("Begrüßungssatz ist Pflicht: ein gültiger Aufruf per place_call (MCP) fragt kein Sprachmodell nach der Anlass-Zeile, misst nur das Briefing und schreibt keine Zeile [opening-line]", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(async (srv) => {
    const ergebnis = await messzeileUndLogs(t, srv, async () => {
      const antwort = await perMcp(srv, mitSatz);
      assert.equal(antwort.abgelehnt, false, antwort.text);
      assert.ok(antwort.callId, `place_call liefert eine call_id: ${antwort.text}`);
      return antwort.callId;
    });
    erwarteOhneAnlassModell(ergebnis);
  });
});
