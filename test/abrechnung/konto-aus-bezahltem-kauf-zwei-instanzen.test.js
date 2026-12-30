import assert from "node:assert/strict";
import { test } from "node:test";

import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { aboGemeldet, ANLEGEN, HTTP_STOERUNG, kaufGemeldet, SUCHE_NACH_EMAIL } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import {
  aufbau,
  bisVerarbeitet,
  genauEinKonto,
  melde,
  meldeUndVerarbeite,
  SPERREN_ABLAUFEN_LASSEN,
  wartetVergeblichAufDieSperre,
} from "../helpers/kauf-ohne-anmeldung-zwei-instanzen.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE = { timeout: 240_000 };
const HTTP_OK = 200;
const HTTP_NICHT_VERFUEGBAR = 503;
const BESTELL_PFAD = "/v2/number_orders";

const alarmeZu = ({ anbieter }, { kunde }) => anbieter.alarme.filter(({ status, text }) => status === "alert" && text.includes(kunde));

function kaufMitVergebenerEmail({ anbieter }) {
  const email = "vergeben@kunde.de";
  anbieter.workos.anlegen({ email });
  return anbieter.stripe.kaufAnlegen({ kunde: "cus_email_vergeben", preis: PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID, email });
}

async function andererKaufAlarmiert(t, welt) {
  const kauf = kaufMitVergebenerEmail(welt);
  assert.equal((await meldeUndVerarbeite(t, welt, { an: welt.b, ereignis: kaufGemeldet(kauf), kunde: kauf.kunde })).status, HTTP_OK);
  assert.equal(alarmeZu(welt, kauf).length, 1, "Gegenprobe: ein bezahlter Kauf ohne Konto löst im selben Aufbau einen Alarm aus");
}

test("Meldet Stripe denselben Kauf gleichzeitig und mehrfach an zwei Instanzen, entstehen ein WorkOS-Nutzer, ein Mandant und eine Nummernbestellung", ZEITGRENZE, async (t) => {
  const welt = await aufbau(t);
  if (!welt) return;
  const { a, b, kauf, telnyx, aenderungen } = welt;

  const gleichzeitig = [a, b].flatMap((prozess) => [kaufGemeldet(kauf), aboGemeldet(kauf), kaufGemeldet(kauf)].map((ereignis) => melde(prozess, ereignis)));
  const antworten = await Promise.all(gleichzeitig);
  antworten.push(await melde(b, kaufGemeldet(kauf)), await melde(a, aboGemeldet(kauf)));

  assert.deepEqual([...new Set(antworten.map(({ status }) => status))], [HTTP_OK]);
  await bisVerarbeitet(t, welt);
  await genauEinKonto(welt);
  const beiTelnyx = () => telnyx.requests.filter(({ method, path }) => method === "POST" && path === BESTELL_PFAD).length;
  await warteBis(t, { quellen: [aenderungen] }, () => beiTelnyx() > 0);
  assert.equal(beiTelnyx(), 1, "bei Telnyx wird eine Nummer bestellt");
});

const zweiterLaufWirdZuerstFertig = async (t, welt, { langsam, ablaufen }) => {
  const { a, b, kauf } = welt;
  const ersteMeldung = melde(a, kaufGemeldet(kauf));
  await langsam.angekommen;
  await ablaufen();
  const zweite = await meldeUndVerarbeite(t, welt, { an: b, ereignis: kaufGemeldet(kauf) });
  langsam.weiter();
  await a.stop();
  return [await ersteMeldung, zweite];
};

const zweiterLaufSuchtWaehrendDerErsteAnlegt = async (t, welt, { langsam, ablaufen }) => {
  const { a, b, kauf, anbieter } = welt;
  const ersteMeldung = melde(a, kaufGemeldet(kauf));
  await langsam.angekommen;
  await ablaufen();
  const suche = anbieter.anhalten(SUCHE_NACH_EMAIL);
  const zweiteMeldung = melde(b, kaufGemeldet(kauf));
  await suche.angekommen;
  langsam.weiter();
  await a.stop();
  suche.weiter();
  const antworten = [await ersteMeldung, await zweiteMeldung];
  await bisVerarbeitet(t, welt);
  return antworten;
};

const UEBERLAPPUNGEN = [
  ["der zweite Lauf legt den Nutzer an, bevor WorkOS den Auftrag des ersten bearbeitet", {}, zweiterLaufWirdZuerstFertig],
  ["der erste Lauf hat den Nutzer schon angelegt und wartet nur noch auf die Antwort", { nachAusfuehrung: true }, zweiterLaufWirdZuerstFertig],
  ["der erste Lauf legt den Nutzer an, während der zweite noch nach ihm sucht", {}, zweiterLaufSuchtWaehrendDerErsteAnlegt],
];

for (const [fall, halt, ablauf] of UEBERLAPPUNGEN) {
  test(`WorkOS ist langsamer als die Sperre des Kaufs, und ${fall}: beide Meldungen gelingen, es gibt genau ein Konto`, ZEITGRENZE, async (t) => {
    const welt = await aufbau(t);
    if (!welt) return;
    const { a, b, sql, anbieter } = welt;
    await Promise.all([a.uhr.anhalten(), b.uhr.anhalten()]);
    const langsam = anbieter.anhalten(ANLEGEN, halt);

    const antworten = await ablauf(t, welt, { langsam, ablaufen: () => sql(SPERREN_ABLAUFEN_LASSEN) });

    assert.deepEqual(antworten.map(({ status }) => status), [HTTP_OK, HTTP_OK], `--- A ---\n${a.stdout}\n--- B ---\n${b.stdout}`);
    await genauEinKonto(welt);
    assert.deepEqual(alarmeZu(welt, welt.kauf), [], "ein gelungener Kauf löst keinen Alarm aus");
  });
}

test("Meldet Stripe einen Kauf mit vergebener E-Mail gleichzeitig und mehrfach an zwei Instanzen, kommt genau ein Alarm", ZEITGRENZE, async (t) => {
  const welt = await aufbau(t);
  if (!welt) return;
  const { a, b } = welt;
  const kauf = kaufMitVergebenerEmail(welt);

  const antworten = await Promise.all([a, b].flatMap((prozess) => [kaufGemeldet(kauf), aboGemeldet(kauf)].map((ereignis) => melde(prozess, ereignis))));
  antworten.push(await melde(b, kaufGemeldet(kauf)), await melde(a, kaufGemeldet(kauf)));

  assert.deepEqual([...new Set(antworten.map(({ status }) => status))], [HTTP_OK]);
  await bisVerarbeitet(t, welt, kauf.kunde);
  assert.equal(alarmeZu(welt, kauf).length, 1, `zwei Instanzen melden denselben Kauf nur einmal: ${JSON.stringify(welt.anbieter.alarme)}`);
});

test("Scheitert ein langsamer Lauf, während ein zweiter das Konto schon angelegt hat, kommt kein Alarm", ZEITGRENZE, async (t) => {
  const welt = await aufbau(t);
  if (!welt) return;
  const { a, b, sql, anbieter, kauf } = welt;
  await Promise.all([a.uhr.anhalten(), b.uhr.anhalten()]);
  const langsam = anbieter.anhalten(ANLEGEN);

  const ersteMeldung = melde(a, kaufGemeldet(kauf));
  await langsam.angekommen;
  await sql(SPERREN_ABLAUFEN_LASSEN);
  assert.equal((await meldeUndVerarbeite(t, welt, { an: b, ereignis: kaufGemeldet(kauf) })).status, HTTP_OK);
  langsam.weiter({ status: HTTP_STOERUNG, koerper: { message: "Internal Server Error" } });
  await ersteMeldung;
  await a.stop();

  await genauEinKonto(welt);
  assert.deepEqual(alarmeZu(welt, kauf), [], "das Konto ist da, es gibt nichts zu alarmieren");
  await andererKaufAlarmiert(t, welt);
});

test("Wartet eine Instanz vergeblich, weil die andere den Kauf noch bearbeitet, entsteht trotzdem genau ein Konto, und es kommt kein Alarm", ZEITGRENZE, async (t) => {
  const welt = await aufbau(t);
  if (!welt) return;
  const { a, b, anbieter, kauf } = welt;
  await Promise.all([a.uhr.anhalten(), b.uhr.anhalten()]);
  const langsam = anbieter.anhalten(ANLEGEN);
  const ersteMeldung = melde(a, kaufGemeldet(kauf));
  await langsam.angekommen;

  const vergeblich = await wartetVergeblichAufDieSperre(welt, () => meldeUndVerarbeite(t, welt, { an: b, ereignis: kaufGemeldet(kauf) }));
  assert.equal(vergeblich.status, HTTP_OK, "die Meldung ist gespeichert, Stripe muss sie nicht erneut zustellen");
  langsam.weiter();
  assert.equal((await ersteMeldung).status, HTTP_OK);
  await a.stop();

  await genauEinKonto(welt);
  assert.deepEqual(alarmeZu(welt, kauf), [], "Warten allein ist kein verlorener Kauf");
  await andererKaufAlarmiert(t, welt);
});

const trennungNachFuenfzehnSekundenIstGewollt = () => {};

function waehrendDieDatenbankFuenfzehnSekundenHaengt({ verwaltung }, arbeit) {
  return mitVerbindung(verwaltung, async (halter) => {
    halter.on("error", trennungNachFuenfzehnSekundenIstGewollt);
    await halter.query("SET idle_in_transaction_session_timeout = '15s'");
    await halter.query("BEGIN");
    await halter.query("LOCK TABLE stripe_kunde_abgleich IN EXCLUSIVE MODE");
    return arbeit();
  });
}

test("Hängt die Datenbank 15 Sekunden, während Stripe einen bezahlten Kauf meldet, bekommt Stripe schon vorher eine Absage und meldet ihn erneut", ZEITGRENZE, async (t) => {
  const welt = await aufbau(t);
  if (!welt) return;

  const antwort = await waehrendDieDatenbankFuenfzehnSekundenHaengt(welt, () => melde(welt.b, kaufGemeldet(welt.kauf)));

  assert.equal(antwort.status, HTTP_NICHT_VERFUEGBAR, "Hermes sagt nach 5 s ab, statt zu warten, bis die Datenbank wieder antwortet");
});
