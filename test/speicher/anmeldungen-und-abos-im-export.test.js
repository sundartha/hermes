import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { abosJeTarif, anmeldungenHeute, merkmaleVon, punkteVon, starteTageszahlenExport } from "../gemeinsam/tageszahlen-export.js";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE = { timeout: 120_000 };

const { speicher, db } = await oeffneFassadeAufTestdatenbank();

beforeEach(() => db.query("DELETE FROM tenant WHERE id LIKE 'kunde-%'"));

function stelleUhrAuf(zeitpunkt) {
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: Date.parse(zeitpunkt) - jetztMs() });
}

const starteExport = (t) => starteTageszahlenExport(t, speicher.tagessummen);

async function legeKundenAn(id, { status = "active", abo = null, tarif = null, aboZustand = null, konten = [] } = {}) {
  await db.query("INSERT INTO tenant (id, status, stripe_subscription_id, stripe_plan_slug, abo_zustand) VALUES ($1, $2, $3, $4, $5)", [id, status, abo, tarif, aboZustand]);
  for (const [stelle, angelegt] of konten.entries()) {
    await db.query("INSERT INTO account (sub, email, tenant_id, created_at) VALUES ($1, $2, $3, $4)", [`sub-${id}-${stelle}`, `${id}-${stelle}@example.invalid`, id, angelegt]);
  }
}

test("Melden sich heute zwei neue Kunden an und kam einer gestern, stehen 2 Anmeldungen im nächsten Export", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-05-01T12:00:00.000Z");
  await legeKundenAn("kunde-heute-a", { konten: ["2027-05-01T08:00:00.000Z"] });
  await legeKundenAn("kunde-heute-b", { konten: ["2027-05-01T09:00:00.000Z"] });
  await legeKundenAn("kunde-gestern", { konten: ["2027-04-30T08:00:00.000Z"] });
  const naechsterExport = await starteExport(t);

  assert.deepEqual(anmeldungenHeute(await naechsterExport()), [2]);
});

test("Ein weiteres Konto zählt nicht als Anmeldung: weder bei einem alten Kunden noch bei einem, der sich heute angemeldet hat", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-05-02T12:00:00.000Z");
  await legeKundenAn("kunde-alt", { konten: ["2027-04-01T08:00:00.000Z", "2027-05-02T08:00:00.000Z"] });
  await legeKundenAn("kunde-neu", { konten: ["2027-05-02T09:00:00.000Z", "2027-05-02T10:00:00.000Z"] });
  const naechsterExport = await starteExport(t);

  assert.deepEqual(anmeldungenHeute(await naechsterExport()), [1]);
});

test("Der Tag der Anmeldungen beginnt um 00:00 UTC, auch wenn die Datenbank auf Berliner Zeit steht", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-05-03T12:00:00.000Z");
  await db.exec("SET TIME ZONE 'Europe/Berlin'");
  t.after(() => db.exec("RESET TIME ZONE"));
  await legeKundenAn("kunde-gestern-a", { konten: ["2027-05-02T22:30:00.000Z"] });
  await legeKundenAn("kunde-gestern-b", { konten: ["2027-05-02T23:59:59.999Z"] });
  await legeKundenAn("kunde-heute", { konten: ["2027-05-03T00:00:00.000Z"] });
  const naechsterExport = await starteExport(t);

  assert.deepEqual(anmeldungenHeute(await naechsterExport()), [1]);
});

test("Zahlen zwei Kunden Starter, einer Plus, einer Business und einer nichts, stehen die Abos mit 2, 1 und 1 im nächsten Export", ZEITGRENZE, async (t) => {
  await legeKundenAn("kunde-starter-a", { abo: "sub_a", tarif: "starter", aboZustand: "aktiv" });
  await legeKundenAn("kunde-starter-b", { abo: "sub_b", tarif: "starter", aboZustand: "aktiv" });
  await legeKundenAn("kunde-plus", { abo: "sub_c", tarif: "plus", aboZustand: "aktiv" });
  await legeKundenAn("kunde-business", { abo: "sub_d", tarif: "business", aboZustand: "aktiv" });
  await legeKundenAn("kunde-ohne-abo");
  const naechsterExport = await starteExport(t);

  assert.deepEqual(abosJeTarif(await naechsterExport()), { starter: 2, plus: 1, business: 1 });
});

const LAUFENDES_ABO = { status: "active", abo: "sub_x", tarif: "starter", aboZustand: "aktiv" };
const EINZELNE_KUNDEN = [
  { kunde: "Ein laufendes Abo aus der Zeit, bevor Hermes den Zustand gespeichert hat,", stand: { aboZustand: null }, erwartet: { starter: 1, plus: 0, business: 0 } },
  { kunde: "Ein Abo mit offener Zahlung", stand: { aboZustand: "zahlung_offen" }, erwartet: { starter: 0, plus: 0, business: 0 } },
  { kunde: "Ein beendetes Abo", stand: { aboZustand: "beendet" }, erwartet: { starter: 0, plus: 0, business: 0 } },
  { kunde: "Das Abo eines gesperrten Kunden", stand: { status: "suspended" }, erwartet: { starter: 0, plus: 0, business: 0 } },
  { kunde: "Ein Tarif ohne Abo bei Stripe", stand: { abo: null }, erwartet: { starter: 0, plus: 0, business: 0 } },
  { kunde: "Ein Abo in einem Tarif, den es nicht gibt,", stand: { tarif: "sondertarif" }, erwartet: { starter: 0, plus: 0, business: 0 } },
];

for (const { kunde, stand, erwartet } of EINZELNE_KUNDEN) {
  test(`${kunde} zählt in Grafana ${erwartet.starter}-mal, und jeder Tarif ohne Abos steht mit 0 da`, ZEITGRENZE, async (t) => {
    await legeKundenAn("kunde-einzeln", { ...LAUFENDES_ABO, ...stand });
    const naechsterExport = await starteExport(t);

    assert.deepEqual(abosJeTarif(await naechsterExport()), erwartet);
  });
}

test("Um Mitternacht (UTC) beginnen die Anmeldungen des Tages bei null, und die Abos bleiben stehen", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-05-04T23:59:30.000Z");
  await legeKundenAn("kunde-vor-mitternacht", { ...LAUFENDES_ABO, konten: ["2027-05-04T23:58:00.000Z"] });
  const naechsterExport = await starteExport(t);
  const stand = (export_) => ({ anmeldungen: anmeldungenHeute(export_), abos: abosJeTarif(export_) });
  assert.deepEqual(stand(await naechsterExport()), { anmeldungen: [1], abos: { starter: 1, plus: 0, business: 0 } }, "um 23:59:30 Uhr");

  stelleUhrAuf("2027-05-05T00:01:00.000Z");

  assert.deepEqual(stand(await naechsterExport()), { anmeldungen: [0], abos: { starter: 1, plus: 0, business: 0 } }, "um 00:01 Uhr");
});

test("Anmeldungen haben im Export kein Merkmal, Abos nur den Tarif, und nichts nennt Kunde, Konto, E-Mail-Adresse oder Abo-Kennung", ZEITGRENZE, async (t) => {
  stelleUhrAuf("2027-05-06T12:00:00.000Z");
  await legeKundenAn("kunde-geheim", { ...LAUFENDES_ABO, abo: "sub_vertraulich", konten: ["2027-05-06T08:00:00.000Z"] });
  const naechsterExport = await starteExport(t);

  const export_ = await naechsterExport();

  const merkmalnamen = (name) => punkteVon(export_, name).map((punkt) => Object.keys(merkmaleVon(punkt)));
  assert.deepEqual(
    { anmeldungen: merkmalnamen("hermes.today.signups"), abos: merkmalnamen("hermes.subscriptions") },
    { anmeldungen: [[]], abos: [["plan"], ["plan"], ["plan"]] },
    "Merkmale je Messwert",
  );
  const text = JSON.stringify(export_);
  assert.deepEqual(["kunde-geheim", "example.invalid", "sub_vertraulich"].filter((geheim) => text.includes(geheim)), [], "Kundendaten im Export");
});
