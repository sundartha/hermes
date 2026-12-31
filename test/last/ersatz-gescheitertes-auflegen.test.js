import assert from "node:assert/strict";
import { before, describe, test } from "node:test";

import { ERSATZ_ZUGANG_FALSCH } from "../gemeinsam/erfundene-geheimnisse.js";
import {
  antworteMit,
  bisZumEndeDerGruppe,
  starteEmpfaenger,
  starteErsatz,
  waehleAngerufenen,
  ZUGANGS_KOPF,
} from "./ersatz-starten.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const HTTP_OK = 200;
const HTTP_UNGUELTIG = 400;
const HTTP_NICHT_BERECHTIGT = 401;
const HTTP_NICHT_VERARBEITBAR = 422;
const HTTP_FEHLER = 500;
const ALLES_SCHEITERT = Object.freeze({ fehlerquote: 100 });
const NICHTS_SCHEITERT = Object.freeze({ fehlerquote: 0 });
const VON = "+4930555000317";
const ZIEL = "+4915112340797";
const TEXML_PFAD = "/v2/texml/Accounts/acct_ersatz/Calls/CA_eingehend";
const FALSCHER_ZUGANG = Object.freeze({ authorization: `Bearer ${ERSATZ_ZUGANG_FALSCH}` });

const aktion = (kennung, name) => `/v2/calls/${kennung}/actions/${name}`;
const auflegenAusgehend = (kennung) => ({ pfad: aktion(kennung, "hangup"), koerper: "{}" });
const auflegenEingehend = Object.freeze({
  pfad: TEXML_PFAD,
  koerper: new URLSearchParams({ Status: "completed" }),
});

async function sende(ersatz, { methode = "POST", pfad, koerper, kopf = ZUGANGS_KOPF }) {
  const json = typeof koerper === "string" ? { "content-type": "application/json" } : {};
  const antwort = await ersatz.hole(pfad, {
    method: methode,
    headers: { ...json, ...kopf },
    body: koerper,
  });
  return { status: antwort.status, text: await antwort.text() };
}

async function erwarteAntwort(ersatz, anfrage, erwartet) {
  const { status, text } = await sende(ersatz, anfrage);
  const fall = `${anfrage.methode ?? "POST"} ${anfrage.pfad} ${anfrage.koerper ?? ""}`;
  assert.equal(status, erwartet, `${fall} antwortet ${erwartet}, bekam ${status} ${text}`);
  return text;
}

const stelleEin = (ersatz, werte, { kopf, erwartet = HTTP_OK } = {}) =>
  erwarteAntwort(
    ersatz,
    { pfad: "/ersatz/einstellungen", koerper: JSON.stringify(werte), kopf },
    erwartet,
  );

async function erwarteGezaehlt(ersatz, anzahl, fall) {
  const { gescheiterteAuflegebefehle } = await ersatz.status();
  assert.equal(
    gescheiterteAuflegebefehle,
    anzahl,
    `${fall}: GET /status nennt gescheiterteAuflegebefehle ${anzahl}`,
  );
}

for (const [richtung, befehle] of [
  ["ausgehender", ["cc_callee_a", "cc_el_a", "cc_callee_b"].map(auflegenAusgehend)],
  ["eingehender", [auflegenEingehend, auflegenEingehend, auflegenEingehend]],
]) {
  test(
    `Ersatz-Server: scheitern drei Auflegebefehle ${richtung} Anrufe an erfundenen Fehlern, nennt /status drei gescheiterte Auflegebefehle`,
    ZEITGRENZE,
    async (t) => {
      const ersatz = await starteErsatz(t, {}, ALLES_SCHEITERT);
      for (const befehl of befehle) await erwarteAntwort(ersatz, befehl, HTTP_FEHLER);
      await erwarteGezaehlt(ersatz, befehle.length, "nach drei mit 500 beantworteten Befehlen");
    },
  );
}

test(
  "Ersatz-Server: angenommenes Auflegen und die Antworten 90018 und 90015 zählen nicht als gescheiterte Auflegebefehle",
  ZEITGRENZE,
  async (t) => {
    const hermes = await starteEmpfaenger(t, (meldung, antwort) => antworteMit(antwort, HTTP_OK));
    const ersatz = await starteErsatz(t, { HERMES_ADRESSE: hermes.url }, NICHTS_SCHEITERT);
    await waehleAngerufenen(ersatz, { callId: "a", von: VON, ziel: ZIEL });
    const laufend = auflegenAusgehend("cc_callee_a");
    await erwarteAntwort(ersatz, laufend, HTTP_OK);
    assert.match(await erwarteAntwort(ersatz, laufend, HTTP_NICHT_VERARBEITBAR), /90018/);
    const unbekannt = auflegenAusgehend("cc_callee_nie");
    assert.match(await erwarteAntwort(ersatz, unbekannt, HTTP_NICHT_VERARBEITBAR), /90015/);
    await erwarteAntwort(ersatz, auflegenEingehend, HTTP_OK);
    await erwarteGezaehlt(ersatz, 0, "nach Befehlen ohne erfundenen Fehler");
  },
);

test(
  "Ersatz-Server: Auflegebefehle ohne gültigen Zugang zählen nicht als gescheiterte Auflegebefehle",
  ZEITGRENZE,
  async (t) => {
    const ersatz = await starteErsatz(t, {}, ALLES_SCHEITERT);
    for (const kopf of [{}, FALSCHER_ZUGANG])
      for (const befehl of [auflegenAusgehend("cc_callee_a"), auflegenEingehend])
        await erwarteAntwort(ersatz, { ...befehl, kopf }, HTTP_NICHT_BERECHTIGT);
    await erwarteGezaehlt(ersatz, 0, "nach mit 401 abgelehnten Befehlen");
  },
);

test(
  "Ersatz-Server: erfundene Fehler auf anderen Wegen als dem Auflegen zählen nicht als gescheiterte Auflegebefehle",
  ZEITGRENZE,
  async (t) => {
    const ersatz = await starteErsatz(t, {}, ALLES_SCHEITERT);
    const wahl = JSON.stringify({ command_id: "vorspann-a", from: VON, to: ZIEL });
    const umleitung = new URLSearchParams({ Url: "https://hermes.example/voice/ende" });
    for (const anfrage of [
      { pfad: "/v2/calls", koerper: wahl },
      { pfad: aktion("cc_callee_a", "playback_start"), koerper: "{}" },
      { pfad: aktion("cc_callee_a", "bridge"), koerper: "{}" },
      { methode: "GET", pfad: "/v2/calls/cc_callee_a" },
      { methode: "GET", pfad: TEXML_PFAD },
      { pfad: TEXML_PFAD, koerper: umleitung },
    ])
      await erwarteAntwort(ersatz, anfrage, HTTP_FEHLER);
    await erwarteGezaehlt(ersatz, 0, "nach erfundenen Fehlern ohne Auflegebefehl");
  },
);

test("Ersatz-Server: nach dem Start ist die Zahl gescheiterter Auflegebefehle 0", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  await erwarteGezaehlt(ersatz, 0, "nach dem Start");
});

describe("Ersatz-Server: Einstellen und die Zahl gescheiterter Auflegebefehle", ZEITGRENZE, () => {
  const gruppe = bisZumEndeDerGruppe();
  let ersatz;
  before(async () => {
    ersatz = await starteErsatz(gruppe);
  });

  async function zweiGescheiterteBefehle() {
    await stelleEin(ersatz, ALLES_SCHEITERT);
    await erwarteAntwort(ersatz, auflegenAusgehend("cc_callee_a"), HTTP_FEHLER);
    await erwarteAntwort(ersatz, auflegenEingehend, HTTP_FEHLER);
  }

  for (const angenommen of [{ fehlerquote: 100 }, { gespraechMs: 2000 }, { fehlerquote: 0 }]) {
    test(`Ersatz-Server: ein angenommenes Einstellen von ${JSON.stringify(angenommen)} setzt die Zahl gescheiterter Auflegebefehle auf 0`, async () => {
      await zweiGescheiterteBefehle();
      await stelleEin(ersatz, angenommen);
      await erwarteGezaehlt(ersatz, 0, `nach dem Einstellen von ${JSON.stringify(angenommen)}`);
    });
  }

  test("Ersatz-Server: ein Einstellen mit ungültigem Wert (400) lässt die Zahl gescheiterter Auflegebefehle stehen", async () => {
    await zweiGescheiterteBefehle();
    await stelleEin(ersatz, { fehlerquote: 101 }, { erwartet: HTTP_UNGUELTIG });
    await erwarteGezaehlt(ersatz, 2, "nach dem mit 400 abgelehnten Einstellen");
  });

  for (const [art, kopf] of [
    ["ohne Zugang", {}],
    ["mit falschem Zugang", FALSCHER_ZUGANG],
  ]) {
    test(`Ersatz-Server: ein Einstellen ${art} (401) lässt die Zahl gescheiterter Auflegebefehle stehen`, async () => {
      await zweiGescheiterteBefehle();
      await stelleEin(ersatz, NICHTS_SCHEITERT, { kopf, erwartet: HTTP_NICHT_BERECHTIGT });
      await erwarteGezaehlt(ersatz, 2, "nach dem mit 401 abgelehnten Einstellen");
    });
  }

  test("Ersatz-Server: nach dem Einstellen zählen neue gescheiterte Auflegebefehle wieder von 0 an", async () => {
    await zweiGescheiterteBefehle();
    await stelleEin(ersatz, ALLES_SCHEITERT);
    await erwarteAntwort(ersatz, auflegenEingehend, HTTP_FEHLER);
    await erwarteGezaehlt(ersatz, 1, "nach einem gescheiterten Befehl seit dem Einstellen");
  });
});
