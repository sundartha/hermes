import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

import { anthropicAttrappe, seedState, withFetch, EL_OUTBOUND_BOOT_ENV } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { captureToolHandlers } from "../gemeinsam/werkzeug-registrierung.js";
import { makeLeitungsplaetze } from "../../src/store.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { starteHermesAufPgliteMitBudgets } from "./hilfe-7257-budget-saat.js";

const HTTP_OK = 200;
const HTTP_TOO_MANY = 429;
const ZEITGRENZE_MS = 120_000;
const AUFTRAG = "Tisch fuer zwei reservieren (Kunde)";
const EL_WEG = Object.freeze({
  ...EL_OUTBOUND_BOOT_ENV,
  ELEVENLABS_AGENT_ID: "agent_lk",
  ELEVENLABS_API_KEY: "el-lk-schluessel",
  ELEVENLABS_RESULT_POLL_MS: "60000",
  PRECALL_BRIEFING_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
});
const WAHL_PFAD = "/v2/calls";
const TARIF_ENV = Object.freeze({ VOICE_TARIFF_DEFAULT_CENTS: "30", VOICE_TARIFF_DOMESTIC_CENTS: "30" });
const BUDGET_FUER_DREI_ANRUFE_CENTS = 180;

const kundeVon = (index) => `t_lk_${index}`;
const absenderVon = (index) => `+1202555${String(2000 + index).padStart(4, "0")}`;
const zielVon = (nummer) => `+1202555${String(5000 + nummer).padStart(4, "0")}`;

function seedKunden(anzahl, { mitBudget = false } = {}) {
  const indizes = Array.from({ length: anzahl }, (_, index) => index);
  const stand = seedState({
    tenants: indizes.map((index) => ({
      id: kundeVon(index),
      status: "active",
      kycLevel: "card",
      ownerName: "Eve Example",
      country: "US",
    })),
    numbers: indizes.map((index) => ({
      id: `num_lk_${index}`,
      e164: absenderVon(index),
      tenantId: kundeVon(index),
      provider: "telnyx",
      status: "active",
      providerNumberId: null,
      providerAgentPhoneNumberId: `phnum_lk_${index}`,
    })),
    profiles: Object.fromEntries(indizes.map((index) => [kundeVon(index), { maxCallsPerHour: 100 }])),
  });
  if (!mitBudget) return stand;
  return {
    ...stand,
    usage: { [BOOTSTRAP_TENANT_ID]: stand.usage, ...Object.fromEntries(indizes.map((index) => [kundeVon(index), { costCents: 0 }])) },
    tenantBudgets: indizes.map((index) => ({
      tenantId: kundeVon(index),
      budgetCents: BUDGET_FUER_DREI_ANRUFE_CENTS,
      hardCapCents: BUDGET_FUER_DREI_ANRUFE_CENTS,
    })),
  };
}

const NUMMERNSPRACHE_SQL = "UPDATE number SET language = $1 WHERE id = $2 RETURNING id";

async function starteKunden({ env, anzahl, mitBudget = false, sprache = "en" }) {
  const starte = mitBudget ? starteHermesAufPgliteMitBudgets : starteHermesAufPglite;
  const srv = await starte({ env, seed: seedKunden(anzahl, { mitBudget }) });
  try {
    for (let index = 0; index < anzahl; index += 1) {
      const { rows } = await srv.sql(NUMMERNSPRACHE_SQL, [sprache, `num_lk_${index}`]);
      if (rows.length !== 1) throw new Error(`Sprache der Nummer num_lk_${index} nicht gesät`);
    }
  } catch (fehler) {
    await srv.stop();
    throw fehler;
  }
  return srv.neustart();
}

async function rufeAnMit(srv, index, zusatz) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Tenant": kundeVon(index) },
    body: JSON.stringify({ objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG, zusatz.language), ...zusatz }),
  });
  return { status: res.status, body: await res.json() };
}

const rufeAn = (srv, index, ziel) => rufeAnMit(srv, index, { to: ziel });

const alleKunden = (anzahl) => vorspannMandantenUmgebung(Array.from({ length: anzahl }, (_, index) => kundeVon(index)));

async function mitKunden(lauf, optionen = {}) {
  const srv = await starteKunden({
    env: { ...alleKunden(2), ...(optionen.mitBudget ? TARIF_ENV : {}) },
    anzahl: 2,
    ...optionen,
  });
  try {
    return await lauf(srv);
  } finally {
    await srv.stop();
  }
}

async function mitElWeg(anzahlKunden, lauf, zusatzEnv = {}) {
  const srv = await starteKunden({
    env: { ...EL_WEG, ...alleKunden(anzahlKunden), ...zusatzEnv },
    anzahl: anzahlKunden,
  });
  const anbieter = { starts: () => srv.vorspannAttrappe.pfade.filter((pfad) => pfad === WAHL_PFAD) };
  try {
    return await lauf({ srv, anbieter });
  } finally {
    await srv.stop();
  }
}

async function startePlaetze(srv, index, anzahl) {
  for (let nummer = 1; nummer <= anzahl; nummer += 1)
    assert.equal((await rufeAn(srv, index, zielVon(nummer))).status, HTTP_OK);
}

test("S7: ein Kunde mit zwei laufenden ausgehenden Anrufen bekommt beim dritten 429 gleichzeitig_limit, ein anderer Kunde nicht", async () => {
  await mitKunden(async (srv) => {
    await startePlaetze(srv, 0, 2);
    const abgelehnt = await rufeAn(srv, 0, zielVon(3));
    assert.equal(abgelehnt.status, HTTP_TOO_MANY);
    assert.equal(abgelehnt.body.reason, "gleichzeitig_limit");
    assert.equal(
      abgelehnt.body.error,
      "Fuer dieses Hermes-Konto laufen bereits so viele Anrufe gleichzeitig wie erlaubt. Bitte warten, bis ein laufender Anruf endet.",
    );
    assert.equal((await rufeAn(srv, 1, zielVon(4))).status, HTTP_OK);
  });
});

test("S7: ein erneuter Start desselben Ziels beim vollen Kunden meldet weiter den laufenden Anruf", async () => {
  await mitKunden(async (srv) => {
    await startePlaetze(srv, 0, 2);
    const wieder = await rufeAn(srv, 0, zielVon(2));
    assert.equal(wieder.status, HTTP_OK);
    assert.equal(wieder.body.deduplicated, true);
  });
});

const HTTP_TEXT = {
  de: "Fuer dieses Hermes-Konto laufen bereits so viele Anrufe gleichzeitig wie erlaubt. Bitte warten, bis ein laufender Anruf endet.",
  fr: "Ce compte Hermes a déjà atteint le nombre d'appels simultanés autorisé. Veuillez attendre la fin d'un appel en cours.",
};

for (const [sprache, erwartet] of Object.entries(HTTP_TEXT))
  test(`S8: die HTTP-Ablehnung gleichzeitig_limit kommt in der Sprache des Kunden (${sprache})`, async () => {
    const srv = await starteKunden({ env: alleKunden(1), anzahl: 1, sprache });
    try {
      await startePlaetze(srv, 0, 2);
      const abgelehnt = await rufeAnMit(srv, 0, { to: zielVon(3), language: sprache });
      assert.equal(abgelehnt.status, HTTP_TOO_MANY);
      assert.equal(abgelehnt.body.error, erwartet);
    } finally {
      await srv.stop();
    }
  });

const GATEWAY_ABLEHNUNG = {
  de: "Fuer dieses Hermes-Konto laufen bereits so viele Anrufe gleichzeitig wie erlaubt. Es wurde kein Anruf gestartet. Bitte warten, bis ein laufender Anruf endet.",
  en: "This Hermes account already has as many calls running at once as allowed. No call was placed. Please wait until a running call ends.",
  fr: "Ce compte Hermes a déjà atteint le nombre d'appels simultanés autorisé. Aucun appel n'a été passé. Veuillez attendre la fin d'un appel en cours.",
};

for (const [sprache, erwartet] of Object.entries(GATEWAY_ABLEHNUNG))
  test(`S8: place_call meldet gleichzeitig_limit auf ${sprache} mit dem Text des Kunden`, async () => {
    const aufruf = captureToolHandlers({ scopedTenant: "t_lk", language: sprache, consultAllowed: true }).get("place_call");
    const stub = async () => new Response(JSON.stringify({ reason: "gleichzeitig_limit" }), { status: HTTP_TOO_MANY });
    const ergebnis = await withFetch(stub, () => aufruf({ to: zielVon(1), objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG, sprache), language: sprache }));
    assert.equal(ergebnis.isError, true);
    assert.equal(ergebnis.content.map((teil) => teil.text).join("\n"), erwartet);
  });

test("S9: die Ablehnung gleichzeitig_limit hinterlaesst keinen Anrufdatensatz und gibt die Budget-Reserve zurueck", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitKunden(
    async (srv) => {
      await startePlaetze(srv, 0, 2);
      for (const versuch of [3, 4]) {
        const abgelehnt = await rufeAn(srv, 0, zielVon(versuch));
        assert.equal(abgelehnt.status, HTTP_TOO_MANY);
        assert.equal(abgelehnt.body.reason, "gleichzeitig_limit", "die Reserve ist zurueck: kein Budget-Grund beim zweiten Versuch");
      }
      const stand = await srv.warteBis(t, async () => {
        const gelesen = await srv.leseSpeicher();
        return gelesen.calls.length >= 2 && gelesen;
      });
      assert.equal(stand.calls.length, 2);
    },
    { mitBudget: true },
  );
});

test("Vorpruefung: eine Ablehnung wegen Kunden-Hoechstzahl kostet keinen Sprachmodellaufruf", async () => {
  await mitElWeg(2, async ({ srv, anbieter }) => {
    const vorher = anthropicAttrappe.anfragen();
    await startePlaetze(srv, 0, 2);
    const fuerZweiAnrufe = anthropicAttrappe.anfragen() - vorher;
    assert.ok(fuerZweiAnrufe > 0, "angenommene Anrufe fragen das Sprachmodell");
    const abgelehnt = await rufeAn(srv, 0, zielVon(3));
    assert.equal(abgelehnt.status, HTTP_TOO_MANY);
    assert.equal(anthropicAttrappe.anfragen() - vorher, fuerZweiAnrufe);
    assert.equal(anbieter.starts().length, 2);
  });
});

test("Vorpruefung: ein Anruf bei voller Plattform wartet und kostet keinen Sprachmodellaufruf", async () => {
  await mitElWeg(4, async ({ srv, anbieter }) => {
    const vorher = anthropicAttrappe.anfragen();
    await startePlaetze(srv, 0, 2);
    await startePlaetze(srv, 1, 1);
    await startePlaetze(srv, 2, 1);
    const fuerVierAnrufe = anthropicAttrappe.anfragen() - vorher;
    const wartend = await rufeAn(srv, 3, zielVon(900));
    assert.equal(wartend.status, HTTP_OK);
    assert.equal(wartend.body.status, "dialing");
    assert.equal(anthropicAttrappe.anfragen() - vorher, fuerVierAnrufe + 1);
    assert.equal(anbieter.starts().length, 4);
  });
});

const ZWEI_ANFRAGEN = 2;

async function starteHaltendesSprachmodell() {
  const wartend = [];
  let scharf = false;
  const server = http.createServer((anfrage, antwort) => {
    anfrage.resume();
    wartend.push(antwort);
    if (!scharf || wartend.length >= ZWEI_ANFRAGEN) for (const offen of wartend.splice(0)) offen.writeHead(401).end("{}");
  });
  await new Promise((bereit) => server.listen(0, "127.0.0.1", bereit));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    schaerfen: () => (scharf = true),
    schliessen: () => new Promise((fertig) => server.close(fertig)),
  };
}

test("Rennen: nehmen zwei Starts den letzten Kundenplatz gleichzeitig, bekommt genau einer 200 und der andere 429 ohne Anbieterstart", async () => {
  const modell = await starteHaltendesSprachmodell();
  try {
    await mitElWeg(
      1,
      async ({ srv, anbieter }) => {
        await startePlaetze(srv, 0, 1);
        modell.schaerfen();
        const antworten = await Promise.all([rufeAn(srv, 0, zielVon(2)), rufeAn(srv, 0, zielVon(3))]);
        assert.deepEqual(antworten.map((antwort) => antwort.status).sort(), [HTTP_OK, HTTP_TOO_MANY]);
        const abgelehnt = antworten.find((antwort) => antwort.status === HTTP_TOO_MANY);
        assert.equal(abgelehnt.body.reason, "gleichzeitig_limit");
        assert.equal(anbieter.starts().length, 2);
        assert.equal((await srv.leseSpeicher()).calls.length, 2);
      },
      { ANTHROPIC_BASE_URL: modell.url },
    );
  } finally {
    await modell.schliessen();
  }
});

test("Entscheidung: die Kunden-Hoechstzahl meldet kunde_voll beim Pruefen und beim Belegen, ohne zu belegen", async () => {
  const plaetze = makeLeitungsplaetze();
  const anfrage = { tenantId: "t_kunde", weg: "telnyx", hoechstzahlKunde: 2 };
  await plaetze.belegenAusgehend({ ...anfrage, callId: "call_a", maxDauerS: 300 });
  await plaetze.belegenAusgehend({ ...anfrage, callId: "call_b", maxDauerS: 300 });
  assert.equal(await plaetze.pruefenAusgehend(anfrage), "kunde_voll");
  assert.deepEqual(await plaetze.belegenAusgehend({ ...anfrage, callId: "call_c", maxDauerS: 300 }), {
    entscheidung: "kunde_voll",
  });
  assert.equal(await plaetze.pruefenAusgehend({ ...anfrage, tenantId: "t_anderer" }), "frei");
  plaetze.freigeben("call_a");
  assert.equal(await plaetze.pruefenAusgehend(anfrage), "frei");
});
