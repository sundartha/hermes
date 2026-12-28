import assert from "node:assert/strict";
import { after, test } from "node:test";

import { starteNachbau } from "../gemeinsam/nachbau.js";
import { aboVon, kennungenVon, mitEingerichteterKarte, mitNeuerKarte, proMitVorgemerktemStarter, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { ZUGANGS_KOPF } from "./ersatz-starten.js";

const EINRICHTUNGEN = "/v1/setup_intents";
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
const einrichtungFuer = (name) => ({ customer: kennungenVon(name).kunde, usage: "off_session", "automatic_payment_methods[enabled]": "true" });
const richteEin = (name) => verlange(EINRICHTUNGEN, einrichtungFuer(name));
const bestaetige = (id, karte) => frage(`${EINRICHTUNGEN}/${id}/confirm`, { payment_method: karte });
const kundeMitNeuerKarte = (name) => nachbau.legeStripeBestandAn(mitNeuerKarte(name, starterBestand(name)));

test("Einrichtung anlegen: sie gehört dem Kunden, wartet auf ein Zahlungsmittel, und ihr client_secret beginnt mit ihrer Kennung; beim Lesen steht dasselbe da", async () => {
  await kundeMitNeuerKarte("anlegen");
  const angelegt = await richteEin("anlegen");

  const { customer, usage, status, payment_method: karte, automatic_payment_methods: arten } = angelegt;
  assert.deepEqual({ customer, usage, status, karte, automatisch: arten.enabled }, { customer: "cus_anlegen", usage: "off_session", status: "requires_payment_method", karte: null, automatisch: true });
  assert.ok(angelegt.client_secret.startsWith(`${angelegt.id}_secret_`), `client_secret ist ${angelegt.client_secret}`);
  assert.deepEqual(await verlange(`${EINRICHTUNGEN}/${angelegt.id}`), angelegt);
});

for (const { fall, name, felder } of [
  { fall: "es den Kunden nicht gibt", name: "kunde_fehlt", felder: { customer: "cus_gibt_es_nicht" } },
  { fall: "Stripe das Feld nicht kennt", name: "fremdes_feld", felder: { karte: "ja" } },
]) {
  test(`Einrichtung anlegen: 400, wenn ${fall}`, async () => {
    await kundeMitNeuerKarte(name);
    assert.equal((await frage(EINRICHTUNGEN, { ...einrichtungFuer(name), ...felder })).status, 400);
  });
}

test("Zahlungsmittel eingeben: die Einrichtung ist gelungen und nennt es, und danach lässt es sich am Abo hinterlegen, wo sich sonst nichts ändert", async () => {
  await kundeMitNeuerKarte("eingeben");
  const { id } = await richteEin("eingeben");

  const { body } = await bestaetige(id, "pm_neu_eingeben");
  assert.deepEqual({ status: body.status, karte: body.payment_method }, { status: "succeeded", karte: "pm_neu_eingeben" });

  const vorher = await verlange(aboPfad("eingeben"));
  await verlange(aboPfad("eingeben"), { default_payment_method: "pm_neu_eingeben" });
  assert.deepEqual(await verlange(aboPfad("eingeben")), { ...vorher, default_payment_method: "pm_neu_eingeben" });
});

test("Zahlungsmittel eingeben: 400, wenn es das nicht gibt, und die Einrichtung wartet weiter", async () => {
  await kundeMitNeuerKarte("mittel_fehlt");
  const { id } = await richteEin("mittel_fehlt");
  assert.equal((await bestaetige(id, "pm_gibt_es_nicht")).status, 400);
  assert.equal((await verlange(`${EINRICHTUNGEN}/${id}`)).status, "requires_payment_method");
});

test("In eine gelungene Einrichtung lässt sich kein zweites Zahlungsmittel eingeben: 400, und das erste bleibt", async () => {
  await nachbau.legeStripeBestandAn(mitEingerichteterKarte("zweites", starterBestand("zweites")));
  assert.equal((await bestaetige("seti_zweites", "pm_zweites")).status, 400);
  assert.equal((await verlange(`${EINRICHTUNGEN}/seti_zweites`)).payment_method, "pm_neu_zweites");
});

for (const { was, pfad, felder } of [
  { was: "lesen", pfad: `${EINRICHTUNGEN}/seti_gibt_es_nicht` },
  { was: "mit einem Zahlungsmittel füllen", pfad: `${EINRICHTUNGEN}/seti_gibt_es_nicht/confirm`, felder: { payment_method: "pm_egal" } },
]) {
  test(`Eine Einrichtung ${was}, die es bei Stripe nicht gibt: 404`, async () => {
    assert.equal((await frage(pfad, felder)).status, 404);
  });
}

test("Zahlungsmittel am Abo hinterlegen geht auch, solange ein Zeitplan am Abo hängt; der Zeitplan bleibt, wie er war", async () => {
  await nachbau.legeStripeBestandAn(mitEingerichteterKarte("zeitplan", proMitVorgemerktemStarter("zeitplan")));
  const vorher = await verlange(`${aboPfad("zeitplan")}?expand[]=schedule`);
  await verlange(aboPfad("zeitplan"), { default_payment_method: "pm_neu_zeitplan" });
  assert.deepEqual(await verlange(`${aboPfad("zeitplan")}?expand[]=schedule`), { ...vorher, default_payment_method: "pm_neu_zeitplan" });
});

for (const { fall, name, karte, felder } of [
  { fall: "es das Zahlungsmittel nicht gibt", name: "karte_fehlt", karte: "pm_gibt_es_nicht" },
  { fall: "der Kunde es noch nicht eingerichtet hat", name: "nicht_eingerichtet", karte: "pm_neu_nicht_eingerichtet" },
  { fall: "es einem anderen Kunden gehört", name: "fremde_karte", karte: "pm_neu_anderer" },
  { fall: "das Abo beendet ist", name: "beendet", karte: "pm_neu_anderer", felder: { customer: "cus_anderer", status: "canceled" } },
]) {
  test(`Zahlungsmittel am Abo hinterlegen: 400, und das alte bleibt, wenn ${fall}`, async () => {
    await nachbau.legeStripeBestandAn(mitEingerichteterKarte("anderer", starterBestand("anderer")));
    await nachbau.legeStripeBestandAn(mitNeuerKarte(name, starterBestand(name, { abos: [aboVon(name, felder)] })));
    const vorher = await verlange(aboPfad(name));
    assert.equal((await frage(aboPfad(name), { default_payment_method: karte })).status, 400);
    assert.deepEqual(await verlange(aboPfad(name)), vorher);
  });
}
