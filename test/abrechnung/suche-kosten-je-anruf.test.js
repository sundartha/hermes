import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { EXA_SCHLUESSEL_BEISPIEL, OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const HTTP_STOERUNG = 503;
const KENNZAHL = "hermes.cost.collect_failed";
const NICHTS_FEHLT = Object.freeze({ elevenlabs: 0, telnyx: 0, ki: 0, speicher: 0, suche: 0 });

const LOOKUP_PATH = "/webhooks/elevenlabs/lookup";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const TOOL_TOKEN = "suche-kosten-tool-token-testgeheim";
const FAKT_TITEL = "Grove Street Auto Repair";
const FAKT_TEXT = "Open Monday to Friday, 8am to 6pm";

const ELEVENLABS_MIKRO_USD = 120_000;
const TELNYX_MIKRO_USD = 80_200;
const KI_MIKRO_USD = 10_500;
const OHNE_SUCHE_GESAMT_MIKRO_USD = ELEVENLABS_MIKRO_USD + TELNYX_MIKRO_USD + KI_MIKRO_USD;
const GEBUEHR_JE_SUCHE_CENTS = 1;

const ANRUF = Object.freeze({
  ausgehend: { id: "call_sk_ausgehend", konversation: "conv_sk_ausgehend", richtung: "outbound" },
  eingehend: { id: "call_sk_eingehend", konversation: "conv_sk_eingehend", richtung: "inbound" },
  ohneSuche: { id: "call_sk_ohne_suche", konversation: "conv_sk_ohne_suche", richtung: "outbound" },
  ohneBetrag: { id: "call_sk_ohne_betrag", konversation: "conv_sk_ohne_betrag", richtung: "outbound" },
  gestoert: { id: "call_sk_gestoert", konversation: "conv_sk_gestoert", richtung: "outbound" },
  teuer: { id: "call_sk_teuer", konversation: "conv_sk_teuer", richtung: "outbound" },
  billig: { id: "call_sk_billig", konversation: "conv_sk_billig", richtung: "inbound" },
});

const exaVerhalten = new Map();

function exaAntwort(query) {
  const verhalten = exaVerhalten.get(query) ?? {};
  if (verhalten.status) return { status: verhalten.status, body: { error: "gestoert" } };
  const body = { results: [{ title: FAKT_TITEL, url: "https://x.invalid", highlights: [FAKT_TEXT] }] };
  if ("costDollars" in verhalten) body.costDollars = verhalten.costDollars;
  return { status: HTTP_OK, body };
}

async function starteExaAttrappe() {
  const anfragen = [];
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (stueck) => (roh += stueck));
    req.on("end", () => {
      const anfrage = JSON.parse(roh || "{}");
      anfragen.push(anfrage);
      const { status, body } = exaAntwort(anfrage.query);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    anfragen,
    schliessen: () => new Promise((resolve) => server.close(resolve)),
  };
}

const laufenderAnruf = ({ id, konversation, richtung }) =>
  seedCall({ id, direction: richtung, status: "active", maxDurationS: 600, elevenlabsConversationId: konversation });

const KOSTENZEILE_ANLEGEN = `INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, elevenlabs_geprueft_am, telnyx_minuten, telnyx_mikro_usd)
  VALUES ($1, $2, $3, now(), 2, $4)`;
const KI_ANLEGEN = `INSERT INTO anruf_ki_kosten (id, tenant_id, call_id, zweck, modell,
    eingabe_tokens, cache_schreib_tokens, cache_lese_tokens, ausgabe_tokens, kosten_mikro_usd)
  VALUES ($1, $2, $3, 'zusammenfassung', 'claude-sonnet-5', 1000, 0, 0, 500, $4)`;
const SUCHE_ZEILEN = `SELECT tenant_id, kosten_mikro_usd::float8 AS kosten
  FROM anruf_suche_kosten WHERE call_id = $1 ORDER BY kosten_mikro_usd`;
const SICHT = `SELECT call_id, ki_mikro_usd::float8 AS ki, suche_mikro_usd::float8 AS suche, gesamt_mikro_usd::float8 AS gesamt
  FROM anruf_kosten_gesamt`;
const STOERUNG_FUNKTION = `CREATE OR REPLACE FUNCTION test_suche_stoerung() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'test: Schreiben gestoert'; END $$`;
const STOERUNG_AN = (callId) =>
  `CREATE TRIGGER test_suche_stoerung BEFORE INSERT ON anruf_suche_kosten FOR EACH ROW
    WHEN (NEW.call_id = '${callId}') EXECUTE FUNCTION test_suche_stoerung()`;

const KUNDENSTAND = [
  ["SELECT row_to_json(b)::text AS z FROM tenant_budget b WHERE tenant_id = $1", "tenant_budget"],
  ["SELECT count(*)::int::text AS z FROM usage_event WHERE tenant_id = $1", "usage_event"],
  ["SELECT id || ':' || coalesce(estimated_cost_cents::text, '-') || ':' || coalesce(actual_cost_micro_cents::text, '-') AS z FROM call WHERE tenant_id = $1 ORDER BY id", "call"],
];

async function kundenstand(srv) {
  const stand = {};
  for (const [abfrage, name] of KUNDENSTAND) stand[name] = (await srv.sql(abfrage, [BOOTSTRAP_TENANT_ID])).rows.map((r) => r.z);
  const { usage } = await srv.leseSpeicher();
  stand.usage_cents = usage?.[BOOTSTRAP_TENANT_ID]?.costCents ?? 0;
  return stand;
}

function quelleVon(punkt) {
  const attribut = punkt.attributes.find(({ key }) => key === "quelle");
  return attribut.value.stringValue;
}

function fehlend(export_) {
  const metriken = export_.resourceMetrics.flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics);
  const punkte = metriken.filter(({ name }) => name === KENNZAHL).flatMap((m) => m.sum.dataPoints);
  return Object.fromEntries(punkte.map((punkt) => [quelleVon(punkt), Number(punkt.asInt ?? punkt.asDouble)]));
}

async function erwarteFehlend({ t, srv, empfaenger }, erwartet, meldung) {
  const nachLaufendemExport = empfaenger.exporte.length + 1;
  const steht = (export_) => {
    const stand = fehlend(export_);
    return Object.keys(stand).length === 0 || Object.entries(erwartet).every(([quelle, anzahl]) => !(quelle in stand) || stand[quelle] >= anzahl);
  };
  const export_ = await srv.warteBis(t, () => empfaenger.exporte.slice(nachLaufendemExport).findLast(steht), [empfaenger.ereignisse]);
  assert.deepEqual(fehlend(export_), erwartet, meldung);
}

async function mitDienst(t, ablauf) {
  exaVerhalten.clear();
  const exa = await starteExaAttrappe();
  const empfaenger = await startEmpfaenger();
  let srv;
  try {
    srv = await starteHermesAufPglite({
      seed: seedState({ calls: Object.values(ANRUF).map(laufenderAnruf) }),
      env: {
        EXA_API_KEY: EXA_SCHLUESSEL_BEISPIEL,
        EXA_API_BASE: exa.url,
        ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
        SKIP_TWILIO_SIGNATURE_CHECK: "false",
        MULTI_TENANT: "true",
        METRIKEN_OTLP_URL: empfaenger.url,
        METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN,
        METRIKEN_INTERVALL_MS: "50",
      },
    });
    await ablauf({ t, srv, exa, empfaenger });
  } finally {
    await srv?.stop();
    await empfaenger.stop();
    await exa.schliessen();
  }
}

async function suche(srv, { anruf, query, verhalten = {} }) {
  exaVerhalten.set(query, verhalten);
  const res = await abrufMitFrist(`${srv.localUrl}${LOOKUP_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [TOOL_TOKEN_HEADER]: TOOL_TOKEN },
    body: JSON.stringify({ conversation_id: anruf.konversation, query }),
  });
  const text = await res.text();
  assert.equal(res.status, HTTP_OK, `${anruf.id} „${query}“: ${text}`);
  return JSON.parse(text);
}

const sucheZeilen = async (srv, callId) => (await srv.sql(SUCHE_ZEILEN, [callId])).rows;
const sicht = async (srv) => Object.fromEntries((await srv.sql(SICHT)).rows.map(({ call_id: callId, ...werte }) => [callId, werte]));
const zeilenMit = (...betraege) => betraege.map((kosten) => ({ tenant_id: BOOTSTRAP_TENANT_ID, kosten }));

async function legeKostenAn(srv, anruf) {
  await srv.sql(KOSTENZEILE_ANLEGEN, [anruf.id, BOOTSTRAP_TENANT_ID, ELEVENLABS_MIKRO_USD, TELNYX_MIKRO_USD]);
  await srv.sql(KI_ANLEGEN, [`ki_${anruf.id}`, BOOTSTRAP_TENANT_ID, anruf.id, KI_MIKRO_USD]);
}

test("suche-kosten: nach je zwei Suchen im ausgehenden und im eingehenden Anruf stehen am Anruf genau die Beträge, die Exa nannte, und die Sicht zählt sie mit", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitDienst(t, async (dienst) => {
    const { srv } = dienst;
    for (const anruf of [ANRUF.ausgehend, ANRUF.eingehend, ANRUF.ohneSuche]) await legeKostenAn(srv, anruf);

    for (const anruf of [ANRUF.ausgehend, ANRUF.eingehend]) {
      for (const [query, total] of [[`${anruf.id} opening hours`, 0.008], [`${anruf.id} address`, 0.012]]) {
        const antwort = await suche(srv, { anruf, query, verhalten: { costDollars: { total } } });
        assert.equal(antwort.status, "ok", `${anruf.id}: die Suche wird beantwortet`);
        assert.ok(antwort.answer.includes(FAKT_TEXT), `${anruf.id}: die Antwort trägt den Fakt`);
      }
      assert.deepEqual(
        await sucheZeilen(srv, anruf.id),
        zeilenMit(8000, 12000),
        `${anruf.id} (${anruf.richtung}): je Suche eine Zeile mit dem Exa-Betrag in Mikro-USD und dem Mandanten des Anrufs`,
      );
    }

    const stand = await sicht(srv);
    for (const anruf of [ANRUF.ausgehend, ANRUF.eingehend])
      assert.deepEqual(
        stand[anruf.id],
        { ki: KI_MIKRO_USD, suche: 20000, gesamt: OHNE_SUCHE_GESAMT_MIKRO_USD + 20000 },
        `${anruf.id}: die Sicht zeigt die Summe der Suchen als suche_mikro_usd und zählt sie in die Gesamtsumme`,
      );
    assert.deepEqual(
      stand[ANRUF.ohneSuche.id],
      { ki: KI_MIKRO_USD, suche: 0, gesamt: OHNE_SUCHE_GESAMT_MIKRO_USD },
      "ein Anruf ohne Suche zeigt suche_mikro_usd 0 und eine unveränderte Gesamtsumme",
    );
    await erwarteFehlend(dienst, NICHTS_FEHLT, "nennt Exa jeden Betrag, fehlt nichts");
  });
});

test("suche-kosten: nennt Exa keinen brauchbaren Betrag oder scheitert die Suche, steht kein Wert am Anruf, der Agent bekommt seine Antwort wie heute und suche zählt je Suche", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitDienst(t, async (dienst) => {
    const { srv } = dienst;
    await erwarteFehlend(dienst, NICHTS_FEHLT, "nach dem Start steht auch die Quelle suche mit 0 im Export");
    const anruf = ANRUF.ohneBetrag;
    const ohneBrauchbarenBetrag = [
      ["ohne costDollars", {}],
      ["costDollars ohne total", { costDollars: {} }],
      ["total null", { costDollars: { total: null } }],
      ["total negativ", { costDollars: { total: -0.01 } }],
      ["total als Text", { costDollars: { total: "0.01" } }],
    ];
    let gezaehlt = 0;
    for (const [lage, verhalten] of ohneBrauchbarenBetrag) {
      const antwort = await suche(srv, { anruf, query: `ohne Betrag: ${lage}`, verhalten });
      assert.equal(antwort.status, "ok", `${lage}: die Antwort an den Agenten bleibt ok`);
      assert.ok(antwort.answer.includes(FAKT_TEXT), `${lage}: die Antwort trägt die Fakten`);
      gezaehlt += 1;
      await erwarteFehlend(dienst, { ...NICHTS_FEHLT, suche: gezaehlt }, `${lage}: suche steigt um 1`);
    }

    const gescheitert = await suche(srv, { anruf, query: "Suche scheitert", verhalten: { status: HTTP_STOERUNG } });
    assert.equal(gescheitert.status, "no_results", "scheitert die Suche, antwortet Hermes wie heute no_results");
    gezaehlt += 1;
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, suche: gezaehlt }, "eine gescheiterte Suche zählt als fehlender Betrag");

    assert.deepEqual(await sucheZeilen(srv, anruf.id), [], "ohne Betrag wird nichts geschätzt, es steht keine Zeile am Anruf");
  });
});

test("suche-kosten: scheitert das Ablegen, antwortet die Suche trotzdem mit denselben Fakten, suche zählt und das Protokoll nennt den Anruf ohne Suchtext", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitDienst(t, async (dienst) => {
    const { srv } = dienst;
    const anruf = ANRUF.gestoert;
    const ungestoert = await suche(srv, { anruf: ANRUF.ausgehend, query: "Vergleich ohne Stoerung", verhalten: { costDollars: { total: 0.01 } } });

    await srv.sql(STOERUNG_FUNKTION);
    await srv.sql(STOERUNG_AN(anruf.id));
    const query = "Werkstatt von Erika Mustermann Telefonnummer";
    const antwort = await suche(srv, { anruf, query, verhalten: { costDollars: { total: 0.01 } } });
    assert.deepEqual(antwort, ungestoert, "scheitert das Ablegen, bekommt der Agent dieselbe Antwort wie ohne Störung");
    assert.deepEqual(await sucheZeilen(srv, anruf.id), [], "Voraussetzung: das Ablegen ist gescheitert");
    await erwarteFehlend(dienst, { ...NICHTS_FEHLT, suche: 1 }, "ein gescheitertes Ablegen zählt als suche");

    const zeilen = () => srv.stdout.split("\n").filter((zeile) => zeile.includes("[suche-kosten]") && zeile.includes(`call=${anruf.id}`));
    await srv.warteBis(t, () => zeilen().length > 0);
    for (const zeile of zeilen()) assert.ok(!zeile.includes("Mustermann") && !zeile.includes(query), `der Suchtext steht nicht im Protokoll: ${zeile}`);
  });
});

test("suche-kosten: auch ein hoher Exa-Betrag ändert weder Nutzung noch Kostendecke noch die Kosten des Anrufs, je Suche wird genau der feste Cent gebucht", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitDienst(t, async (dienst) => {
    const { srv } = dienst;
    const vorher = await kundenstand(srv);

    for (const query of ["teuer eins", "teuer zwei"]) await suche(srv, { anruf: ANRUF.teuer, query, verhalten: { costDollars: { total: 5 } } });
    assert.deepEqual(await sucheZeilen(srv, ANRUF.teuer.id), zeilenMit(5_000_000, 5_000_000), "Voraussetzung: die hohen Beträge stehen am Anruf");
    const nachTeuer = await kundenstand(srv);

    for (const query of ["ohne Betrag eins", "ohne Betrag zwei"]) await suche(srv, { anruf: ANRUF.billig, query });
    assert.deepEqual(await sucheZeilen(srv, ANRUF.billig.id), [], "Voraussetzung: ohne Betrag steht nichts am Anruf");
    const nachBillig = await kundenstand(srv);

    assert.equal(nachTeuer.usage_cents - vorher.usage_cents, 2 * GEBUEHR_JE_SUCHE_CENTS, "zwei Suchen mit 5 $ kosten den Kunden je den festen Cent");
    assert.equal(nachBillig.usage_cents - nachTeuer.usage_cents, 2 * GEBUEHR_JE_SUCHE_CENTS, "zwei Suchen ohne Betrag kosten den Kunden gleich viel");
    assert.deepEqual(nachTeuer.tenant_budget, vorher.tenant_budget, "der Exa-Betrag ändert die Kostendecke nicht");
    assert.deepEqual(nachBillig.tenant_budget, nachTeuer.tenant_budget, "ohne Betrag ändert sich die Kostendecke ebenso wenig");
    assert.deepEqual(nachTeuer.call, vorher.call, "der Exa-Betrag ändert die Kostenfelder der Anrufe nicht");
    assert.deepEqual(nachBillig.call, nachTeuer.call, "ohne Betrag ändern sich die Kostenfelder der Anrufe ebenso wenig");
    assert.equal(
      Number(nachTeuer.usage_event[0]) - Number(vorher.usage_event[0]),
      Number(nachBillig.usage_event[0]) - Number(nachTeuer.usage_event[0]),
      "mit und ohne Exa-Betrag entstehen gleich viele Nutzungsereignisse",
    );
  });
});
