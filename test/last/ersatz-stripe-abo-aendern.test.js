import assert from "node:assert/strict";
import { after, test } from "node:test";

import { starteNachbau } from "../gemeinsam/nachbau.js";
import { FOLGEPERIODE, PERIODE, PRO, STARTER, aboVon, kennungenVon, rechnungVon, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { ZUGANGS_KOPF } from "./ersatz-starten.js";

const nachbau = await starteNachbau({ after });

async function frage(pfad, felder) {
  const antwort = await nachbau.hole(pfad, { headers: ZUGANGS_KOPF, ...(felder && { method: "POST", body: new URLSearchParams(felder) }) });
  return { status: antwort.status, body: await antwort.json() };
}

async function verlange(pfad, felder) {
  const { status, body } = await frage(pfad, felder);
  assert.equal(status, 200, `${felder ? "POST" : "GET"} ${pfad} antwortet 200, bekam: ${JSON.stringify(body)}`);
  return body;
}

const aboPfad = (name) => `/v1/subscriptions/${kennungenVon(name).abo}`;
const loesePfad = (name) => `/v1/subscription_schedules/${kennungenVon(name).zeitplan}/release`;
const stornoPfad = (kennung) => `/v1/invoices/${kennung}/void`;
const endeVon = ({ cancel_at_period_end, cancel_at }) => ({ cancel_at_period_end, cancel_at });

const GEKUENDIGT = Object.freeze({ cancel_at_period_end: true, cancel_at: PERIODE.ende, canceled_at: PERIODE.beginn });
const FESTES_DATUM = Object.freeze({ cancel_at: FOLGEPERIODE.ende, canceled_at: PERIODE.beginn });
const OHNE_ENDE = Object.freeze({ cancel_at_period_end: false, cancel_at: null });

const legeAboAn = (name, felder) => nachbau.legeStripeBestandAn(starterBestand(name, { abos: [aboVon(name, felder)] }));

function legeAboMitZeitplanAn(name) {
  const { kunde: customer, abo: subscription, zeitplan } = kennungenVon(name);
  const phase = ({ id }, { beginn, ende }) => ({ start_date: beginn, end_date: ende, items: [{ price: id }] });
  return nachbau.legeStripeBestandAn(
    starterBestand(name, {
      abos: [aboVon(name, { schedule: zeitplan })],
      zeitplaene: [{ id: zeitplan, customer, subscription, phases: [phase(STARTER, PERIODE), phase(PRO, FOLGEPERIODE)] }],
    }),
  );
}

for (const { fall, name, vorher, felder, erwartet } of [
  { fall: "cancel_at_period_end=true: das Abo endet mit der laufenden Periode", name: "kuendigen", vorher: {}, felder: { cancel_at_period_end: "true" }, erwartet: { cancel_at_period_end: true, cancel_at: PERIODE.ende } },
  { fall: "cancel_at_period_end=false: das Abo läuft weiter", name: "zuruecknehmen", vorher: GEKUENDIGT, felder: { cancel_at_period_end: "false" }, erwartet: OHNE_ENDE },
  { fall: "leeres cancel_at: ein festes Enddatum entfällt", name: "datum_weg", vorher: FESTES_DATUM, felder: { cancel_at: "", proration_behavior: "none" }, erwartet: OHNE_ENDE },
  { fall: "cancel_at_period_end=false bei einem festen Enddatum: das Datum bleibt", name: "datum_bleibt", vorher: FESTES_DATUM, felder: { cancel_at_period_end: "false" }, erwartet: { cancel_at_period_end: false, cancel_at: FOLGEPERIODE.ende } },
]) {
  test(`Abo ändern, ${fall}`, async () => {
    await legeAboAn(name, vorher);
    assert.deepEqual(endeVon(await verlange(aboPfad(name), felder)), erwartet, "die Antwort nennt den neuen Stand");
    assert.deepEqual(endeVon(await verlange(aboPfad(name))), erwartet, "beim nächsten Lesen steht derselbe Stand da");
  });
}

test("Abo kündigen und zurücknehmen: canceled_at nennt den Zeitpunkt der Kündigung und ist nach dem Zurücknehmen leer", async () => {
  await legeAboAn("zeitpunkt");
  const { canceled_at: gekuendigtAm } = await verlange(aboPfad("zeitpunkt"), { cancel_at_period_end: "true" });
  assert.ok(Number.isInteger(gekuendigtAm), `canceled_at ist ein Zeitpunkt in Sekunden, bekam: ${gekuendigtAm}`);
  assert.equal((await verlange(aboPfad("zeitpunkt"), { cancel_at_period_end: "false" })).canceled_at, null);
});

test("Merkmal an einem zum Periodenende gekündigten Abo setzen: canceled_at nennt jetzt diese letzte Änderung statt der Kündigung, wie bei Stripe", async () => {
  await legeAboAn("merkmal_gekuendigt", GEKUENDIGT);
  const { canceled_at: danach, cancel_at: ende } = await verlange(aboPfad("merkmal_gekuendigt"), { "metadata[pro_auftrag]": "5:gekuendigt" });
  assert.ok(danach > GEKUENDIGT.canceled_at, `canceled_at liegt nach der Kündigung vom ${GEKUENDIGT.canceled_at}, bekam: ${danach}`);
  assert.equal(ende, PERIODE.ende, "die Kündigung selbst bleibt");
});

for (const { fall, name, vorher, felder } of [
  { fall: "das Abo beendet ist", name: "beendet", vorher: { status: "canceled", ended_at: PERIODE.beginn }, felder: { cancel_at_period_end: "true" } },
  { fall: "Stripe das Feld nicht kennt", name: "unbekanntes_feld", vorher: {}, felder: { cancel_at_period_end: "true", kuendigen: "ja" } },
  { fall: "beide Arten der Kündigung genannt sind", name: "beide_arten", vorher: {}, felder: { cancel_at_period_end: "true", cancel_at: "" } },
  { fall: "ein neues festes Enddatum verlangt ist, das der Nachbau nicht kennt", name: "neues_datum", vorher: {}, felder: { cancel_at: String(FOLGEPERIODE.ende) } },
]) {
  test(`Abo ändern: 400, und das Abo bleibt, wie es war, wenn ${fall}`, async () => {
    await legeAboAn(name, vorher);
    const bisher = await verlange(aboPfad(name));
    assert.equal((await frage(aboPfad(name), felder)).status, 400);
    assert.deepEqual(await verlange(aboPfad(name)), bisher);
  });
}

test("Merkmale am Abo setzen: neue kommen dazu, ein leerer Wert löscht, die übrigen bleiben, auch solange ein Zeitplan am Abo hängt", async () => {
  await legeAboMitZeitplanAn("merkmale");
  await verlange(aboPfad("merkmale"), { "metadata[sprache]": "de", "metadata[alt]": "1" });
  await verlange(aboPfad("merkmale"), { "metadata[pro_auftrag]": "5:laufend", "metadata[alt]": "" });
  assert.deepEqual((await verlange(aboPfad("merkmale"))).metadata, { sprache: "de", pro_auftrag: "5:laufend" });
});

test("Solange ein Zeitplan am Abo hängt, lehnt Stripe die Kündigung mit 400 ab; ist er gelöst, nimmt Stripe sie an", async () => {
  await legeAboMitZeitplanAn("zeitplan");
  assert.equal((await frage(aboPfad("zeitplan"), { cancel_at_period_end: "true" })).status, 400);

  const { status, subscription, released_subscription: geloestVon } = await verlange(loesePfad("zeitplan"), {});
  assert.deepEqual({ status, subscription, geloestVon }, { status: "released", subscription: null, geloestVon: kennungenVon("zeitplan").abo });
  assert.equal((await verlange(aboPfad("zeitplan"))).schedule, null, "das Abo nennt keinen Zeitplan mehr");

  assert.equal((await verlange(aboPfad("zeitplan"), { cancel_at_period_end: "true" })).cancel_at, PERIODE.ende);
});

test("Ein schon gelöster Zeitplan lässt sich nicht noch einmal lösen: 400", async () => {
  await legeAboMitZeitplanAn("zweimal");
  await verlange(loesePfad("zweimal"), {});
  assert.equal((await frage(loesePfad("zweimal"), {})).status, 400);
});

test("Rechnung eines wartenden Tarifwechsels stornieren: sie ist void, und am Abo wartet kein Wechsel mehr", async () => {
  await nachbau.legeStripeBestandAn(
    starterBestand("storno", {
      abos: [aboVon("storno", { pending_update: { expires_at: FOLGEPERIODE.beginn }, latest_invoice: "in_storno" })],
      rechnungen: [rechnungVon("storno", { status: "open", amount_remaining: 594 })],
    }),
  );
  assert.equal((await verlange(stornoPfad("in_storno"), {})).status, "void");
  assert.deepEqual((await verlange("/v1/invoices?customer=cus_storno")).data.map(({ id, status }) => ({ id, status })), [{ id: "in_storno", status: "void" }]);
  assert.equal((await verlange(aboPfad("storno"))).pending_update, null);
});

test("Eine bezahlte Rechnung lässt sich nicht stornieren: 400, und sie bleibt bezahlt", async () => {
  await legeAboAn("bezahlt");
  assert.equal((await frage(stornoPfad("in_bezahlt"), {})).status, 400);
  assert.deepEqual((await verlange("/v1/invoices?customer=cus_bezahlt")).data.map(({ status }) => status), ["paid"]);
});

for (const { was, pfad } of [
  { was: "Abo", pfad: aboPfad("gibt_es_nicht") },
  { was: "Zeitplan", pfad: loesePfad("gibt_es_nicht") },
  { was: "Rechnung", pfad: stornoPfad("in_gibt_es_nicht") },
]) {
  test(`Ändern, was es bei Stripe nicht gibt (${was}): 404`, async () => {
    assert.equal((await frage(pfad, { cancel_at_period_end: "true" })).status, 404);
  });
}
