import assert from "node:assert/strict";
import { after, mock, test } from "node:test";

import { gemeinsamerStart } from "../gemeinsam/gemeinsamer-start.js";
import { mitHermes } from "../helpers/kauf-ohne-anmeldung.js";
import { kaufGemeldet } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { bestehendesKonto, kaufe, KONTEN_FREIGEBEN, KONTEN_SPERREN, mandantZu } from "../helpers/kauf-ohne-anmeldung-faelle.js";
import { leitetWeiter, meldetAn, meldetNichtAn, ZAHLUNGSSTATUS, ZIEL, ZUSTAND } from "../helpers/rueckkehr-nach-kauf.js";

const ZEITGRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_VERBOTEN = 403;
const BETREIBERWEGE = ["/api/admin/tenants", "/api/billing/platform-costs"];
const BETREIBER_EMAIL = "betreiber@hermes.test";
const KAEUFER_IN_ADMIN_EMAILS = "max.liste@kunde.de";

const hermes = await gemeinsamerStart({ after, mock }, (kontext, lauf) =>
  mitHermes(kontext, lauf, { adminEmails: [BETREIBER_EMAIL, KAEUFER_IN_ADMIN_EMAILS], aufrufeJeMinute: 1000 }),
);
const { workos } = hermes.anbieter;

const kundeZu = (name) => `cus_${name}`;
const kaufVon = (name) => kaufe(hermes, { kunde: kundeZu(name), email: `Max.${name}@Kunde.DE` });
const kaeufer = (name) => workos.mitKennung(kundeZu(name));

async function antwortet(sitzung, status, grund) {
  assert.equal((await hermes.hole(ZUSTAND, sitzung)).status, status, grund);
}

async function gekauft(name) {
  const kauf = kaufVon(name);
  const sitzung = meldetAn(await hermes.zurueck(kauf));
  await antwortet(sitzung, HTTP_OK, "Ausgangslage: die Sitzung aus dem Kauf gilt");
  return { kauf, sitzung };
}

function inhaberMitNeuemWorkosNutzer(name) {
  const { id, email } = kaeufer(name);
  workos.vergessen(id);
  return workos.anlegen({ email });
}

for (const { wer, name, nutzer } of [
  { wer: "Meldet sich der Inhaber der E-Mail zum ersten Mal an", name: "erstmals", nutzer: kaeufer },
  { wer: "Meldet sich der Inhaber der E-Mail mit einem anderen WorkOS-Nutzer an", name: "andererNutzer", nutzer: inhaberMitNeuemWorkosNutzer },
]) {
  test(`${wer}, enden alle Sitzungen aus dem Kauf, und die Rückkehr-Adresse gibt keine neue mehr aus`, ZEITGRENZE, async () => {
    const { kauf, sitzung } = await gekauft(name);
    const zweite = meldetAn(await hermes.zurueck(kauf));
    const inhaber = nutzer(name);

    const angemeldet = await hermes.anmelden(inhaber);

    await antwortet(sitzung, HTTP_NICHT_ANGEMELDET, "wer nur bezahlt hat, liest nach der bestätigten Anmeldung nicht mehr mit");
    await antwortet(zweite, HTTP_NICHT_ANGEMELDET, "das gilt für jede Sitzung aus dem Kauf");
    await antwortet(angemeldet, HTTP_OK, "der Inhaber ist angemeldet");
    const bestand = await hermes.bestand();
    const [gekauftesKonto] = mandantZu(bestand, kundeZu(name));
    const konten = bestand.konten.filter(({ email }) => email === inhaber.email);
    assert.deepEqual([...new Set(konten.map((konto) => konto.tenant_id))], [gekauftesKonto.id], "er landet im gekauften Konto");
    meldetNichtAn(await hermes.zurueck(kauf), ZIEL.ANMELDEN, "das Kauf-Cookie öffnet ein bestätigtes Konto nicht mehr");
  });
}

test("Trägt der Käufer bei WorkOS inzwischen die E-Mail eines anderen Hermes-Kontos, beendet seine Anmeldung trotzdem die Sitzungen aus seinem Kauf", ZEITGRENZE, async () => {
  const andereEmail = "zweite.adresse@kunde.de";
  const anderer = workos.anlegen({ email: andereEmail });
  const sitzungDesAnderen = await hermes.anmelden(anderer);
  const { kauf, sitzung } = await gekauft("andereEmail");
  workos.vergessen(anderer.id);
  kaeufer("andereEmail").email = andereEmail;

  const angemeldet = await hermes.anmelden(kaeufer("andereEmail"));

  await antwortet(sitzung, HTTP_NICHT_ANGEMELDET, "wer nur bezahlt hat, liest nach der bestätigten Anmeldung nicht mehr mit");
  await antwortet(angemeldet, HTTP_OK, "der Käufer ist angemeldet");
  meldetNichtAn(await hermes.zurueck(kauf), ZIEL.ANMELDEN, "das Kauf-Cookie öffnet ein bestätigtes Konto nicht mehr");
  assert.equal((await hermes.hole(ZAHLUNGSSTATUS, sitzungDesAnderen)).status, HTTP_OK, "das andere Konto bleibt angemeldet");
});

test("Meldet sich der Käufer ab, kommt über die Rückkehr-Adresse im selben Browser niemand mehr in sein Konto", ZEITGRENZE, async () => {
  const { kauf, sitzung } = await gekauft("abgemeldet");

  const uebrigeCookies = await hermes.abmelden([hermes.kaufCookie(kauf), sitzung]);

  await antwortet(sitzung, HTTP_NICHT_ANGEMELDET, "die Sitzung aus dem Kauf ist beendet");
  const naechster = await hermes.zurueck(kauf, uebrigeCookies);
  assert.deepEqual(
    { status: naechster.status, sitzung: naechster.sitzung },
    { status: HTTP_NICHT_ANGEMELDET, sitzung: null },
    "wer danach am selben Rechner sitzt, wird nicht als Käufer angemeldet",
  );
});

test("Lädt der Inhaber nach seiner Anmeldung die Rückkehr-Adresse noch einmal, bleibt er angemeldet und kommt in sein Konto", ZEITGRENZE, async () => {
  const { kauf } = await gekauft("nochmal");
  const angemeldet = await hermes.anmelden(kaeufer("nochmal"));

  const antwort = await hermes.zurueck(kauf, [hermes.kaufCookie(kauf), angemeldet]);

  leitetWeiter(antwort, ZIEL.FERTIG, "wer schon angemeldet ist, muss sich nicht noch einmal anmelden");
  await antwortet(antwort.sitzung ?? angemeldet, HTTP_OK, "er bleibt angemeldet");
});

test("Hat sich der Käufer selbst angemeldet, bevor sein Kauf im Konto ankam, führt die Rückkehr zur Anmeldung statt eine Sitzung auszugeben", ZEITGRENZE, async () => {
  const kauf = kaufVon("vorDemKauf");
  await hermes.db.exec(KONTEN_SPERREN);
  try {
    assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK, "Ausgangslage: Hermes nimmt die Meldung an");
  } finally {
    await hermes.db.exec(`${KONTEN_FREIGEBEN}; DROP FUNCTION test_sperre()`);
  }
  const { id } = kaeufer("vorDemKauf");
  const { konten } = await hermes.bestand();
  assert.ok(!konten.some(({ sub }) => sub === id), "Ausgangslage: das Konto ließ sich noch nicht speichern");
  const angemeldet = await hermes.anmelden(kaeufer("vorDemKauf"));

  meldetNichtAn(await hermes.zurueck(kauf), ZIEL.ANMELDEN, "sein Konto ist schon bestätigt");

  const antwort = await hermes.hole(ZAHLUNGSSTATUS, angemeldet);
  assert.equal(antwort.status, HTTP_OK, "seine eigene Anmeldung gilt weiter");
  assert.equal(JSON.parse(antwort.body).planSlug, "starter", "sein Kauf ist trotzdem in seinem Konto angekommen");
});

for (const { wer, vorbereiten } of [
  { wer: "Hat ein Käufer sein Konto einmal bestätigt,", vorbereiten: () => gekauft("mehrereGeraete").then(() => kaeufer("mehrereGeraete")) },
  {
    wer: "Bei einem Kunden, der sich ohne Kauf registriert hat,",
    vorbereiten: async () => (await bestehendesKonto(hermes, { email: "ohne.kauf@kunde.de" })).nutzer,
  },
]) {
  test(`${wer} bleiben bei jeder weiteren Anmeldung die Sitzungen auf seinen anderen Geräten gültig`, ZEITGRENZE, async () => {
    const nutzer = await vorbereiten();
    const geraete = [await hermes.anmelden(nutzer), await hermes.anmelden(nutzer), await hermes.anmelden(nutzer)];
    for (const sitzung of geraete) assert.equal((await hermes.hole(ZAHLUNGSSTATUS, sitzung)).status, HTTP_OK);
  });
}

test("Meldet sich ein Kunde ohne Kauf mit derselben E-Mail über einen neuen WorkOS-Nutzer an, bleibt er auf seinem anderen Gerät angemeldet", ZEITGRENZE, async () => {
  const email = "neuer.nutzer@kunde.de";
  const { nutzer } = await bestehendesKonto(hermes, { email });
  const erstesGeraet = await hermes.anmelden(nutzer);
  workos.vergessen(nutzer.id);

  const zweitesGeraet = await hermes.anmelden(workos.anlegen({ email }));

  const konten = (await hermes.bestand()).konten.filter((konto) => konto.email === email);
  assert.equal(konten.length, 2, "Ausgangslage: Hermes kennt den alten und den neuen WorkOS-Nutzer");
  assert.equal(konten[0].tenant_id, konten[1].tenant_id, "Ausgangslage: beide gehören zum selben Kunden");
  assert.equal((await hermes.hole(ZAHLUNGSSTATUS, erstesGeraet)).status, HTTP_OK, "das erste Gerät bleibt angemeldet");
  assert.equal((await hermes.hole(ZAHLUNGSSTATUS, zweitesGeraet)).status, HTTP_OK, "das zweite Gerät ist angemeldet");
});

const alsAdminEingetragen = async (name) => {
  const { affectedRows, rowCount = affectedRows } = await hermes.db.query("UPDATE account SET role = 'admin' WHERE sub = $1", [kaeufer(name).id]);
  assert.equal(rowCount, 1, "Ausgangslage: das Konto des Käufers trägt die Rolle admin");
};

for (const { weshalb, name, vorbereiten } of [
  { weshalb: "die eingetippte E-Mail in ADMIN_EMAILS steht", name: "Liste", vorbereiten: async () => {} },
  { weshalb: "das Konto die Rolle admin trägt", name: "rolle", vorbereiten: alsAdminEingetragen },
]) {
  test(`Ein Kauf gibt keine Betreiberrechte, auch wenn ${weshalb}, erst die bestätigte Anmeldung gibt sie`, ZEITGRENZE, async () => {
    const { sitzung } = await gekauft(name);
    await vorbereiten(name);
    for (const weg of BETREIBERWEGE) {
      assert.equal((await hermes.hole(weg, sitzung)).status, HTTP_VERBOTEN, `${weg} bleibt mit einer nur eingetippten E-Mail gesperrt`);
    }

    const angemeldet = await hermes.anmelden(kaeufer(name));
    for (const weg of BETREIBERWEGE) {
      const antwort = await hermes.hole(weg, angemeldet);
      assert.equal(antwort.status, HTTP_OK, `${weg} steht dem bestätigten Betreiber offen: ${antwort.body}`);
    }
  });
}

const FREIGESCHALTET = "UPDATE tenant SET status = 'active' WHERE id = (SELECT tenant_id FROM account WHERE email = $1)";

test("Legt der Betreiber für den Käufer eine Nummer an, gilt die Sitzung aus dem Kauf weiter, denn nur die eigene Anmeldung des Käufers bestätigt sein Konto", ZEITGRENZE, async () => {
  const { kauf, sitzung } = await gekauft("nummer");
  const betreiber = await hermes.anmelden(workos.anlegen({ email: BETREIBER_EMAIL }));
  await hermes.db.query(FREIGESCHALTET, [BETREIBER_EMAIL]);

  const antwort = await hermes.sende("/api/onboard", betreiber, { idpSubject: kaeufer("nummer").id, country: "DE" });
  assert.ok(![HTTP_NICHT_ANGEMELDET, HTTP_VERBOTEN].includes(antwort.status), `der Betreiber kommt durch die Anmeldung: ${antwort.status} ${antwort.body}`);

  await antwortet(sitzung, HTTP_OK, "der Aufruf des Betreibers beendet die Sitzung des Käufers nicht");
  meldetAn(await hermes.zurueck(kauf));
});
