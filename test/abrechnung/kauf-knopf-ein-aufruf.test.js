import assert from "node:assert/strict";
import { after, test } from "node:test";

import { angehalteneZeit, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { mailadresseVon, OEFFENTLICHE_ADRESSE } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { festgehalteneZustimmung } from "./abo-zustimmung-erwartet.js";
import { FEHLER_VON_STRIPE, zustimmungenAn } from "./bezahlseite-ablauf.js";
import { ABGELAUFEN, BEREIT, FEHLER_VON_WORKOS, STRIPE_GESTOERT, SUCHE_BEI_WORKOS, kurz, starteKaufOhneAnmeldung } from "./kauf-ohne-anmeldung-ablauf.js";

const FUENF_MINUTEN_MS = 300_000;
const ABGELEHNT = Object.freeze({ status: 400, inhalt: JSON.stringify({ error: { type: "invalid_request_error", message: "interner Text von Stripe" } }) });

const { angemeldeterBesucher, kasseBeiStripe, kaufCookieFuer, kauft, legeWorkosNutzerAn, nachbau, neuerBrowser, zugestimmt } = await starteKaufOhneAnmeldung({ after });

const schreiben = (kasse) => ({ methode: "POST", pfad: `/v1/checkout/sessions/${kasse}` });
const lehntSchreibenAb = (kasse) => nachbau.bestelle({ ...schreiben(kasse), ...ABGELEHNT });
const nimmtSchreibenAn = () => undefined;
const laeuftAb = (kasse) => nachbau.beauftrageStripe(`/v1/checkout/sessions/${kasse}/expire`);
const schonBezahlt = (kasse) => ({ status: 409, koerper: { error: "already_paid", rueckkehr: `${OEFFENTLICHE_ADRESSE}/api/self-service/billing/return?session_id=${kasse}` } });

async function aufrufeBeiStripe() {
  const anfragen = await nachbau.anfragen();
  return anfragen.filter(({ pfad }) => pfad.startsWith("/v1/")).map(({ methode, pfad }) => `${methode} ${pfad}`);
}

test("Ein Besucher mit gültiger E-Mail drückt auf Bezahlen: Er kann bezahlen, und Hermes ruft Stripe dafür genau einmal auf", async () => {
  const browser = neuerBrowser();
  const { koerper } = await browser.oeffneKasse();
  const bisher = (await aufrufeBeiStripe()).length;

  assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);

  assert.deepEqual((await aufrufeBeiStripe()).slice(bisher), [`POST /v1/checkout/sessions/${koerper.kasse}`]);
});

test("Ein Besucher stimmt auf der deutschen Seite zu und fünf Minuten später auf der englischen: An der Kasse stehen beide Zeitpunkte, jeder mit den Sätzen zu AGB und Widerruf in der Sprache, die ihm gezeigt wurde", async () => {
  const { koerper: englisch } = await neuerBrowser().oeffneKasse("starter", { sprache: "en" });
  const browser = neuerBrowser();
  const { koerper } = await browser.oeffneKasse();
  steuereTestUhr({ art: "anhalten" });
  const zuerst = angehalteneZeit();
  assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
  steuereTestUhr({ art: "vorstellen", ms: FUENF_MINUTEN_MS });
  const danach = angehalteneZeit();

  assert.deepEqual(kurz(await browser.drueckeKnopf({ sprache: "en", zustimmung: { fassung: englisch.zustimmung.fassung } })), BEREIT);

  assert.deepEqual(zustimmungenAn(await kasseBeiStripe(koerper.kasse)), { [`zustimmung_${zuerst}`]: festgehalteneZustimmung("de"), [`zustimmung_${danach}`]: festgehalteneZustimmung("en") });
});

for (const { fall, name, vorbereiten } of [
  { fall: "nimmt Einträge an der bezahlten Kasse noch an", name: "bezahlt_nimmt_an", vorbereiten: nimmtSchreibenAn },
  { fall: "lehnt Einträge an der bezahlten Kasse ab", name: "bezahlt_lehnt_ab", vorbereiten: lehntSchreibenAb },
]) {
  test(`Der Besucher hat bezahlt, seine E-Mail hat inzwischen ein Konto, und er drückt fünf Minuten später noch einmal (Stripe ${fall}): 409 already_paid mit der Adresse seines Kaufs, und die Zustimmung vor dem Bezahlen bleibt unverändert`, async () => {
    steuereTestUhr({ art: "anhalten" });
    const vorDemBezahlen = `zustimmung_${angehalteneZeit()}`;
    const { browser, kasse } = await kauft(name);
    await legeWorkosNutzerAn(mailadresseVon(name));
    steuereTestUhr({ art: "vorstellen", ms: FUENF_MINUTEN_MS });

    await vorbereiten(kasse.id);
    assert.deepEqual(kurz(await browser.drueckeKnopf({ email: mailadresseVon(name) })), schonBezahlt(kasse.id), "mit der E-Mail, die jetzt ein Konto hat");
    assert.deepEqual(kurz(await browser.drueckeKnopf()), schonBezahlt(kasse.id), "mit einer freien E-Mail");

    assert.equal(zustimmungenAn(await kasseBeiStripe(kasse.id))[vorDemBezahlen], festgehalteneZustimmung("de"));
  });
}

for (const { fall, vorbereiten } of [
  { fall: "nimmt Einträge an der abgelaufenen Kasse noch an", vorbereiten: nimmtSchreibenAn },
  { fall: "lehnt Einträge an der abgelaufenen Kasse ab", vorbereiten: lehntSchreibenAb },
]) {
  test(`Die Kasse des Besuchers ist abgelaufen, und Stripe ${fall}: 409 checkout_expired statt einer Freigabe`, async () => {
    const browser = neuerBrowser();
    const { koerper } = await browser.oeffneKasse();
    await laeuftAb(koerper.kasse);
    await vorbereiten(koerper.kasse);

    assert.deepEqual(kurz(await browser.drueckeKnopf()), ABGELAUFEN);
  });
}

for (const { fall, email, vorbereiten } of [
  { fall: "die E-Mail hat schon ein Konto", email: mailadresseVon("abgelaufen_vergeben"), vorbereiten: () => legeWorkosNutzerAn(mailadresseVon("abgelaufen_vergeben")) },
  { fall: "die E-Mail ist ungültig", email: "max.kunde.de", vorbereiten: () => {} },
  { fall: "WorkOS ist gestört", email: mailadresseVon("abgelaufen_gestoert"), vorbereiten: () => nachbau.bestelle({ ...SUCHE_BEI_WORKOS, ...FEHLER_VON_WORKOS }) },
]) {
  test(`Die Kasse des Besuchers ist abgelaufen, und ${fall}: Er erfährt mit 409 checkout_expired zuerst, dass er eine neue Kasse braucht`, async (t) => {
    const browser = neuerBrowser();
    const { koerper } = await browser.oeffneKasse();
    await laeuftAb(koerper.kasse);
    const bestellung = await vorbereiten();
    t.after(() => typeof bestellung === "string" && nachbau.nimmZurueck(bestellung));

    assert.deepEqual(kurz(await browser.drueckeKnopf({ email })), ABGELAUFEN);
  });
}

test("Ein Kunde öffnet angemeldet eine Kasse, meldet sich ab und drückt dann den Knopf: 409 checkout_expired, denn die Kasse gehört zu seinem Konto", async () => {
  const browser = neuerBrowser();
  browser.setze((await angemeldeterBesucher("meldet_sich_ab")).cookie);
  await browser.oeffneKasse();
  browser.verliertAnmeldung();

  assert.deepEqual(kurz(await browser.drueckeKnopf()), ABGELAUFEN);
});

test("Stripe kennt die Kasse des Besuchers nicht: 409 checkout_expired statt einer Störung", async () => {
  const browser = neuerBrowser();
  await browser.oeffneKasse();
  browser.setze(kaufCookieFuer("cs_unbekannt"));

  assert.deepEqual(kurz(await browser.drueckeKnopf({ kasse: "cs_unbekannt" })), ABGELAUFEN);
});

test("Die Kasse des Besuchers ist offen, und Stripe lehnt die Zustimmung mit 400 ab: 502 statt einer Freigabe ohne Zustimmung, der nächste Knopfdruck gelingt", async () => {
  const browser = neuerBrowser();
  const { koerper } = await browser.oeffneKasse();
  await lehntSchreibenAb(koerper.kasse);

  assert.deepEqual(kurz(await browser.drueckeKnopf()), STRIPE_GESTOERT);
  assert.equal(await zugestimmt(koerper.kasse), false, "an der Kasse steht keine Zustimmung");
  assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
});

test("Stripe ist gestört und beantwortet das Festhalten der Zustimmung mit 500: 502 statt einer Freigabe ohne Zustimmung, Hermes fragt Stripe nicht noch einmal, und der nächste Knopfdruck gelingt", async () => {
  const browser = neuerBrowser();
  const { koerper } = await browser.oeffneKasse();
  await nachbau.bestelle({ ...schreiben(koerper.kasse), ...FEHLER_VON_STRIPE });
  const bisher = (await aufrufeBeiStripe()).length;

  assert.deepEqual(kurz(await browser.drueckeKnopf()), STRIPE_GESTOERT);

  assert.deepEqual((await aufrufeBeiStripe()).slice(bisher), [`POST /v1/checkout/sessions/${koerper.kasse}`], "Aufrufe bei Stripe für diesen Knopfdruck");
  assert.equal(await zugestimmt(koerper.kasse), false, "an der Kasse steht keine Zustimmung");
  assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
});
