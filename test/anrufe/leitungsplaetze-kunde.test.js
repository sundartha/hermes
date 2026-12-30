import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

import { seedState, withFetch } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { captureToolHandlers } from "../gemeinsam/werkzeug-registrierung.js";
import { makeLeitungsplaetze } from "../../src/store/eingang.js";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { starteAttrappe } from "./attrappen-server.js";

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_TOO_MANY = 429;
const ZEITGRENZE_MS = 120_000;
const AUFTRAG = "Tisch fuer zwei reservieren (Kunde)";
const GRUND = "gleichzeitig_limit";
const ZWEI_ANFRAGEN = 2;
const NUR_VIER_AUSGEHENDE = Object.freeze({ ELEVENLABS_PLAETZE: "6", ELEVENLABS_PLAETZE_RESERVE: "2" });

const zielVon = (nummer) => `+1202555${String(5000 + nummer).padStart(4, "0")}`;
const auftragVon = (kunde) => `${AUFTRAG} [${kunde.id}]`;

const mandanten = vorspannMandanten({ kennung: "lk", anzahl: 12, angaben: { ownerName: "Eve Example", country: "US" } });

async function starteSprachmodell() {
  const anfragen = [];
  const gehalten = [];
  let kundeImRennen = null;
  const lehneAb = (antwort) => antwort.writeHead(HTTP_UNAUTHORIZED, { "content-type": "application/json" }).end("{}");
  const vonKunde = (kunde) => (text) => text.includes(`[${kunde.id}]`);
  const attrappe = await starteAttrappe(async (anfrage, antwort) => {
    const teile = [];
    for await (const teil of anfrage) teile.push(teil);
    const text = Buffer.concat(teile).toString();
    anfragen.push(text);
    if (!kundeImRennen || !vonKunde(kundeImRennen)(text)) return lehneAb(antwort);
    gehalten.push(antwort);
    if (gehalten.length < ZWEI_ANFRAGEN) return undefined;
    kundeImRennen = null;
    return gehalten.splice(0).forEach(lehneAb);
  });
  return {
    url: attrappe.url,
    close: attrappe.close,
    anfragenVon: (kunde) => anfragen.filter(vonKunde(kunde)).length,
    halteBisZweiAnfragenVon: (kunde) => (kundeImRennen = kunde),
  };
}

let modell;
let srv;

const starteHermes = (env) =>
  starteHermesAufTestdatenbank({
    env: { ...mandanten.env, ANTHROPIC_BASE_URL: modell.url, PRECALL_BRIEFING_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true", ...env },
    seed: seedState(mandanten.saat),
  });

before(async () => {
  modell = await starteSprachmodell();
  srv = await starteHermes();
});

after(async () => {
  await srv?.stop();
  await modell?.close();
});

async function rufeAn(hermes, kunde, { to, language }) {
  const objective = auftragVon(kunde);
  const res = await abrufMitFrist(`${hermes.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...kunde.kopf },
    body: JSON.stringify({ to, objective, opening_sentence: satzAusAuftrag(objective, language), language }),
  });
  return { status: res.status, body: await res.json() };
}

async function startePlaetze(hermes, kunde, anzahl) {
  for (let nummer = 1; nummer <= anzahl; nummer += 1)
    assert.equal((await rufeAn(hermes, kunde, { to: zielVon(nummer) })).status, HTTP_OK);
}

const wahlenVon = (hermes, kunde) => hermes.vorspannAttrappe.waehlaufrufe.filter(({ from }) => from === kunde.e164);
const anrufeVon = async (kunde) => (await srv.leseSpeicher()).calls.filter(({ tenantId }) => tenantId === kunde.id);

test("S7: ein Kunde mit zwei laufenden ausgehenden Anrufen bekommt beim dritten 429 gleichzeitig_limit, ein anderer Kunde nicht", async () => {
  const kunde = mandanten.naechster();
  await startePlaetze(srv, kunde, 2);
  const abgelehnt = await rufeAn(srv, kunde, { to: zielVon(3) });
  assert.equal(abgelehnt.status, HTTP_TOO_MANY);
  assert.equal(abgelehnt.body.reason, GRUND);
  assert.equal(abgelehnt.body.error, GRUND, "error ist die Kennung des Sperrgrunds, kein Satz");
  assert.equal((await rufeAn(srv, mandanten.naechster(), { to: zielVon(4) })).status, HTTP_OK);
});

test("S7: ein erneuter Start desselben Ziels beim vollen Kunden meldet weiter den laufenden Anruf", async () => {
  const kunde = mandanten.naechster();
  await startePlaetze(srv, kunde, 2);
  const wieder = await rufeAn(srv, kunde, { to: zielVon(2) });
  assert.equal(wieder.status, HTTP_OK);
  assert.equal(wieder.body.deduplicated, true);
});

for (const language of ["de", "fr"])
  test(`S8: die HTTP-Ablehnung gleichzeitig_limit nennt auch bei Anrufsprache ${language} die Kennung`, async () => {
    const kunde = mandanten.naechster();
    await startePlaetze(srv, kunde, 2);
    const abgelehnt = await rufeAn(srv, kunde, { to: zielVon(3), language });
    assert.equal(abgelehnt.status, HTTP_TOO_MANY);
    assert.equal(abgelehnt.body.error, GRUND, `${language}: error ist die Kennung gleichzeitig_limit, kein Satz`);
  });

const GATEWAY_ABLEHNUNG =
  "This Hermes account already has as many calls running at once as allowed. No call was placed. Please wait until a running call ends.";

for (const sprache of ["de", "en", "fr"])
  test(`S8: place_call meldet gleichzeitig_limit bei Auftrag auf ${sprache} mit dem englischen Text`, async () => {
    const aufruf = captureToolHandlers({ scopedTenant: "t_lk", language: sprache, consultAllowed: true }).get("place_call");
    const stub = async () => new Response(JSON.stringify({ reason: "gleichzeitig_limit" }), { status: HTTP_TOO_MANY });
    const ergebnis = await withFetch(stub, () => aufruf({ to: zielVon(1), objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG, sprache), language: sprache }));
    assert.equal(ergebnis.isError, true);
    assert.equal(ergebnis.content.map((teil) => teil.text).join("\n"), GATEWAY_ABLEHNUNG, `${sprache}: der Sperrtext an die KI ist englisch`);
  });

test("S9: die Ablehnung gleichzeitig_limit hinterlaesst keinen Anrufdatensatz, auch der zweite Versuch nennt gleichzeitig_limit", { timeout: ZEITGRENZE_MS }, async (t) => {
  const kunde = mandanten.naechster();
  await startePlaetze(srv, kunde, 2);
  for (const versuch of [3, 4]) {
    const abgelehnt = await rufeAn(srv, kunde, { to: zielVon(versuch) });
    assert.equal(abgelehnt.status, HTTP_TOO_MANY);
    assert.equal(abgelehnt.body.reason, GRUND, `Versuch ${versuch}`);
  }
  const anrufe = await srv.warteBis(t, async () => {
    const gelesen = await anrufeVon(kunde);
    return gelesen.length >= 2 && gelesen;
  });
  assert.equal(anrufe.length, 2);
});

test("Vorpruefung: eine Ablehnung wegen Kunden-Hoechstzahl kostet keinen Sprachmodellaufruf", async () => {
  const kunde = mandanten.naechster();
  await startePlaetze(srv, kunde, 2);
  const fuerZweiAnrufe = modell.anfragenVon(kunde);
  assert.ok(fuerZweiAnrufe > 0, "angenommene Anrufe fragen das Sprachmodell");
  assert.equal((await rufeAn(srv, kunde, { to: zielVon(3) })).status, HTTP_TOO_MANY);
  assert.equal(modell.anfragenVon(kunde), fuerZweiAnrufe);
  assert.equal(wahlenVon(srv, kunde).length, 2);
});

test("Vorpruefung: ein Anruf bei voller Plattform wartet, waehlt nicht und fragt das Sprachmodell nur einmal", async () => {
  const voll = await starteHermes(NUR_VIER_AUSGEHENDE);
  try {
    for (const anzahl of [2, 1, 1]) await startePlaetze(voll, mandanten.naechster(), anzahl);
    const kunde = mandanten.naechster();
    const wartend = await rufeAn(voll, kunde, { to: zielVon(900) });
    assert.equal(wartend.status, HTTP_OK);
    assert.equal(wartend.body.status, "dialing");
    assert.equal(modell.anfragenVon(kunde), 1);
    assert.equal(wahlenVon(voll, kunde).length, 0);
    assert.equal(voll.vorspannAttrappe.waehlaufrufe.length, 4);
  } finally {
    await voll.stop();
  }
});

test("Rennen: nehmen zwei Starts den letzten Kundenplatz gleichzeitig, bekommt genau einer 200 und der andere 429 ohne Anbieterstart", async () => {
  const kunde = mandanten.naechster();
  await startePlaetze(srv, kunde, 1);
  modell.halteBisZweiAnfragenVon(kunde);
  const antworten = await Promise.all([2, 3].map((nummer) => rufeAn(srv, kunde, { to: zielVon(nummer) })));
  assert.deepEqual(antworten.map((antwort) => antwort.status).sort(), [HTTP_OK, HTTP_TOO_MANY]);
  assert.equal(antworten.find((antwort) => antwort.status === HTTP_TOO_MANY).body.reason, GRUND);
  assert.equal(wahlenVon(srv, kunde).length, 2);
  assert.equal((await anrufeVon(kunde)).length, 2);
});

test("Entscheidung: die Kunden-Hoechstzahl meldet kunde_voll beim Pruefen und beim Belegen, ohne zu belegen", async () => {
  const plaetze = makeLeitungsplaetze();
  const anfrage = { tenantId: "t_kunde", weg: "telnyx", hoechstzahlKunde: 2 };
  await plaetze.belegenAusgehend({ ...anfrage, callId: "call_a" });
  await plaetze.belegenAusgehend({ ...anfrage, callId: "call_b" });
  assert.equal(await plaetze.pruefenAusgehend(anfrage), "kunde_voll");
  assert.deepEqual(await plaetze.belegenAusgehend({ ...anfrage, callId: "call_c" }), {
    entscheidung: "kunde_voll",
  });
  assert.equal(await plaetze.pruefenAusgehend({ ...anfrage, tenantId: "t_anderer" }), "frei");
  plaetze.freigeben("call_a");
  assert.equal(await plaetze.pruefenAusgehend(anfrage), "frei");
});
