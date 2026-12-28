import assert from "node:assert/strict";
import { after, test } from "node:test";

import { ERSATZ_ZUGANG_FALSCH } from "../gemeinsam/erfundene-geheimnisse.js";
import { sendeMonatswechsel, starteNachbau } from "../gemeinsam/nachbau.js";
import { FOLGEPERIODE, GEKUENDIGT, PERIODE, PRO, STARTER, bestandMitZeitplan, kennungenVon, phaseZu, postenZu, proBestand, proMitVorgemerktemStarter } from "../gemeinsam/stripe-bestand.js";
import { ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITPLAENE = "/v1/subscription_schedules";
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

const aboMitZeitplan = (name) => verlange(`/v1/subscriptions/${kennungenVon(name).abo}?expand[]=schedule`);
const legeZeitplanAn = (name) => verlange(ZEITPLAENE, { from_subscription: kennungenVon(name).abo });
const monatswechsel = async (auftrag, kopf) => {
  const antwort = await sendeMonatswechsel(nachbau, auftrag, kopf);
  await antwort.arrayBuffer();
  return antwort.status;
};
const wechsleMonat = (name, jetzt) => nachbau.wechsleMonat({ abo: kennungenVon(name).abo, jetzt });

const phasenVon = ({ phases }) => phases.map(({ start_date, end_date, items }) => ({ start_date, end_date, preis: items[0].price }));
const tarifVon = ({ status, schedule, items: { data: [posten] } }) => ({ status, schedule, preis: posten.price.id, beginn: posten.current_period_start, ende: posten.current_period_end });

const PRO_DANN_STARTER = Object.freeze({
  end_behavior: "release",
  proration_behavior: "none",
  "default_settings[automatic_tax][enabled]": "true",
  "phases[0][start_date]": String(PERIODE.beginn),
  "phases[0][end_date]": String(PERIODE.ende),
  "phases[0][items][0][price]": PRO.id,
  "phases[0][items][0][quantity]": "1",
  "phases[1][duration][interval]": "month",
  "phases[1][duration][interval_count]": "1",
  "phases[1][proration_behavior]": "none",
  "phases[1][items][0][price]": STARTER.id,
  "phases[1][items][0][quantity]": "1",
});

test("Zeitplan aus einem Abo anlegen: er beginnt mit dem laufenden Monat zum laufenden Preis und hängt am Abo, eine Kündigung bleibt", async () => {
  await nachbau.legeStripeBestandAn(proBestand("anlegen", GEKUENDIGT));
  const angelegt = await legeZeitplanAn("anlegen");
  assert.deepEqual(phasenVon(angelegt), [{ start_date: PERIODE.beginn, end_date: PERIODE.ende, preis: PRO.id }]);
  assert.deepEqual(angelegt.current_phase, { start_date: PERIODE.beginn, end_date: PERIODE.ende });

  const abo = await aboMitZeitplan("anlegen");
  assert.equal(abo.schedule.id, angelegt.id);
  assert.deepEqual([abo.cancel_at_period_end, abo.cancel_at], [true, PERIODE.ende]);
});

for (const { fall, name, bestand, weitere } of [
  { fall: "schon ein Zeitplan am Abo hängt", name: "zweiter", bestand: proMitVorgemerktemStarter("zweiter") },
  { fall: "das Abo beendet ist", name: "beendet", bestand: proBestand("beendet", { status: "canceled", ended_at: PERIODE.beginn }) },
  { fall: "neben from_subscription schon Phasen genannt sind", name: "mit_phasen", bestand: proBestand("mit_phasen"), weitere: { end_behavior: "release" } },
]) {
  test(`Zeitplan anlegen: 400, und das Abo bleibt, wie es war, wenn ${fall}`, async () => {
    await nachbau.legeStripeBestandAn(bestand);
    const vorher = await aboMitZeitplan(name);
    assert.equal((await frage(ZEITPLAENE, { from_subscription: kennungenVon(name).abo, ...weitere })).status, 400);
    assert.deepEqual(await aboMitZeitplan(name), vorher);
  });
}

test("Phasen setzen: die zweite schließt an die erste an und dauert einen Kalendermonat, eine Kündigung am Abo ist damit aufgehoben", async () => {
  await nachbau.legeStripeBestandAn(proBestand("phasen", GEKUENDIGT));
  const { id } = await legeZeitplanAn("phasen");
  await verlange(`${ZEITPLAENE}/${id}`, PRO_DANN_STARTER);

  const abo = await aboMitZeitplan("phasen");
  assert.deepEqual(phasenVon(abo.schedule), [
    { start_date: PERIODE.beginn, end_date: PERIODE.ende, preis: PRO.id },
    { start_date: FOLGEPERIODE.beginn, end_date: FOLGEPERIODE.ende, preis: STARTER.id },
  ]);
  assert.deepEqual([abo.cancel_at_period_end, abo.cancel_at, abo.canceled_at], [false, null, null]);
  assert.equal(tarifVon(abo).preis, PRO.id, "bis zum Monatsende gilt Pro");
});

for (const { fall, name, felder } of [
  { fall: "Stripe ein Feld nicht kennt", name: "fremdes_feld", felder: { "phases[1][starter]": "ja" } },
  { fall: "der Beginn der laufenden Phase verschoben ist", name: "beginn", felder: { "phases[0][start_date]": String(PERIODE.beginn + 1) } },
  { fall: "eine Phase Ende und Dauer zugleich nennt", name: "ende_und_dauer", felder: { "phases[1][end_date]": String(FOLGEPERIODE.ende) } },
  { fall: "eine Phase keinen Preis nennt", name: "ohne_preis", felder: { "phases[1][items][0][price]": "" } },
  { fall: "die Änderung Teilbeträge verrechnen würde, das kennt der Nachbau nicht", name: "verrechnung", felder: { proration_behavior: "create_prorations" } },
  { fall: "die Starter-Phase Teilbeträge verrechnen würde, das kennt der Nachbau nicht", name: "verrechnung_phase", felder: { "phases[1][proration_behavior]": "create_prorations" } },
]) {
  test(`Phasen setzen: 400, und Abo und Zeitplan bleiben, wie sie waren, wenn ${fall}`, async () => {
    await nachbau.legeStripeBestandAn(proBestand(name));
    const { id } = await legeZeitplanAn(name);
    const vorher = await aboMitZeitplan(name);
    assert.equal((await frage(`${ZEITPLAENE}/${id}`, { ...PRO_DANN_STARTER, ...felder })).status, 400);
    assert.deepEqual(await aboMitZeitplan(name), vorher);
  });
}

test("Phasen an einem gelösten Zeitplan setzen: 400", async () => {
  await nachbau.legeStripeBestandAn(proBestand("geloest"));
  const { id } = await legeZeitplanAn("geloest");
  await verlange(`${ZEITPLAENE}/${id}/release`, {});
  assert.equal((await frage(`${ZEITPLAENE}/${id}`, PRO_DANN_STARTER)).status, 400);
});

test("Phasen eines Zeitplans setzen, den es nicht gibt: 404", async () => {
  assert.equal((await frage(`${ZEITPLAENE}/sub_sched_gibt_es_nicht`, PRO_DANN_STARTER)).status, 404);
});

test("Monatswechsel ohne Zeitplan: derselbe Preis läuft einen Kalendermonat weiter", async () => {
  await nachbau.legeStripeBestandAn(proBestand("weiter"));
  await wechsleMonat("weiter", PERIODE.ende);
  assert.deepEqual(tarifVon(await aboMitZeitplan("weiter")), { status: "active", schedule: null, preis: PRO.id, beginn: FOLGEPERIODE.beginn, ende: FOLGEPERIODE.ende });
});

test("Monatswechsel eines gekündigten Abos: es ist beendet", async () => {
  await nachbau.legeStripeBestandAn(proBestand("gekuendigt", GEKUENDIGT));
  await wechsleMonat("gekuendigt", PERIODE.ende);
  const { status, ended_at: beendetAm } = await aboMitZeitplan("gekuendigt");
  assert.deepEqual({ status, beendetAm }, { status: "canceled", beendetAm: PERIODE.ende });
});

test("Monatswechsel mit Zeitplan: es gilt die Phase, die jetzt beginnt; nach der letzten löst sich der Zeitplan, und ihr Preis läuft weiter", async () => {
  await nachbau.legeStripeBestandAn(proMitVorgemerktemStarter("phase"));
  await wechsleMonat("phase", PERIODE.ende);
  const imErstenMonat = await aboMitZeitplan("phase");
  assert.deepEqual(imErstenMonat.schedule.current_phase, { start_date: FOLGEPERIODE.beginn, end_date: FOLGEPERIODE.ende });
  assert.deepEqual(imErstenMonat.items.data.map(({ price }) => price.id), [STARTER.id]);

  await wechsleMonat("phase", FOLGEPERIODE.ende);
  assert.deepEqual(tarifVon(await aboMitZeitplan("phase")), { status: "active", schedule: null, preis: STARTER.id, beginn: FOLGEPERIODE.ende, ende: 1898553600 });
});

test("Monatswechsel nach der letzten Phase eines Zeitplans mit end_behavior=cancel: das Abo ist beendet", async () => {
  const bestand = bestandMitZeitplan("endet", [phaseZu(PRO, PERIODE)], { items: postenZu(PRO) });
  await nachbau.legeStripeBestandAn({ ...bestand, zeitplaene: bestand.zeitplaene.map((zeitplan) => ({ ...zeitplan, end_behavior: "cancel" })) });
  await wechsleMonat("endet", PERIODE.ende);
  assert.equal((await aboMitZeitplan("endet")).status, "canceled");
});

for (const { fall, karte, felder, erwartet } of [
  { fall: "der Zeitplan nennt beides: es gilt weiter", karte: "pm_nennt_beides", felder: { "default_settings[default_payment_method]": "pm_nennt_beides" }, erwartet: { steuer: true, karte: "pm_nennt_beides" } },
  { fall: "der Zeitplan nennt keines: beides entfällt", karte: "pm_nennt_keines", felder: { "default_settings[automatic_tax][enabled]": "false" }, erwartet: { steuer: false, karte: null } },
]) {
  test(`Monatswechsel mit Zeitplan, Steuer und Zahlungsmittel kommen aus dem Zeitplan, ${fall}`, async () => {
    const name = karte.replace("pm_", "");
    await nachbau.legeStripeBestandAn(proBestand(name));
    const { id } = await legeZeitplanAn(name);
    await verlange(`${ZEITPLAENE}/${id}`, { ...PRO_DANN_STARTER, ...felder });
    await wechsleMonat(name, PERIODE.ende);
    const abo = await aboMitZeitplan(name);
    assert.deepEqual({ steuer: abo.automatic_tax.enabled, karte: abo.default_payment_method }, erwartet);
  });
}

for (const { fall, jetzt } of [
  { fall: "eine Sekunde vor dem Ende der Periode", jetzt: PERIODE.ende - 1 },
  { fall: "ohne Zeitpunkt", jetzt: undefined },
]) {
  test(`Monatswechsel ${fall}: 400, und das Abo bleibt, wie es war`, async () => {
    await nachbau.legeStripeBestandAn(proBestand("zu_frueh"));
    const vorher = await aboMitZeitplan("zu_frueh");
    assert.equal(await monatswechsel({ abo: kennungenVon("zu_frueh").abo, jetzt }), 400);
    assert.deepEqual(await aboMitZeitplan("zu_frueh"), vorher);
  });
}

test("Monatswechsel eines Abos, das es nicht gibt: 404", async () => {
  assert.equal(await monatswechsel({ abo: "sub_gibt_es_nicht", jetzt: PERIODE.ende }), 404);
});

for (const { fall, kopf } of [
  { fall: "Ohne Zugang", kopf: { authorization: "" } },
  { fall: "Mit falschem Zugang", kopf: { authorization: `Bearer ${ERSATZ_ZUGANG_FALSCH}` } },
]) {
  test(`${fall} lässt niemand den Monat wechseln: 401, und das Abo bleibt, wie es war`, async () => {
    await nachbau.legeStripeBestandAn(proBestand("zugang"));
    const vorher = await aboMitZeitplan("zugang");
    assert.equal(await monatswechsel({ abo: kennungenVon("zugang").abo, jetzt: PERIODE.ende }, kopf), 401);
    assert.deepEqual(await aboMitZeitplan("zugang"), vorher);
  });
}
