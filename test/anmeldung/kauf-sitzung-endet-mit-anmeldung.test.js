import assert from "node:assert/strict";
import { test } from "node:test";

import { mitHermes } from "../helpers/kauf-ohne-anmeldung.js";
import { kaufGemeldet } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { bestehendesKonto, EMAIL, kaufe, KONTEN_FREIGEBEN, KONTEN_SPERREN, KUNDE } from "../helpers/kauf-ohne-anmeldung-faelle.js";
import { leitetWeiter, meldetAn, meldetNichtAn, ZAHLUNGSSTATUS, ZIEL, ZUSTAND } from "../helpers/rueckkehr-nach-kauf.js";

const ZEITGRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_VERBOTEN = 403;
const ANDERE_EMAIL = "zweite.adresse@kunde.de";
const BETREIBERWEGE = ["/api/admin/tenants", "/api/billing/platform-costs"];

const kaeufer = ({ anbieter }) => anbieter.workos.mitKennung(KUNDE);

async function gekauft(hermes) {
  const kauf = kaufe(hermes);
  const sitzung = meldetAn(await hermes.zurueck(kauf));
  await antwortet({ hermes, sitzung }, HTTP_OK, "Ausgangslage: die Sitzung aus dem Kauf gilt");
  return { kauf, sitzung };
}

async function antwortet({ hermes, sitzung }, status, grund) {
  assert.equal((await hermes.hole(ZUSTAND, sitzung)).status, status, grund);
}

function inhaberMitNeuemWorkosNutzer({ anbieter }) {
  anbieter.workos.vergessen(kaeufer({ anbieter }).id);
  return anbieter.workos.anlegen({ email: EMAIL });
}

for (const [wer, nutzer] of [
  ["Meldet sich der Inhaber der E-Mail zum ersten Mal an", kaeufer],
  ["Meldet sich der Inhaber der E-Mail mit einem anderen WorkOS-Nutzer an", inhaberMitNeuemWorkosNutzer],
]) {
  test(`${wer}, enden alle Sitzungen aus dem Kauf, und die Rückkehr-Adresse gibt keine neue mehr aus`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const { kauf, sitzung } = await gekauft(hermes);
      const zweite = meldetAn(await hermes.zurueck(kauf));

      const angemeldet = await hermes.anmelden(nutzer(hermes));

      await antwortet({ hermes, sitzung }, HTTP_NICHT_ANGEMELDET, "wer nur bezahlt hat, liest nach der bestätigten Anmeldung nicht mehr mit");
      await antwortet({ hermes, sitzung: zweite }, HTTP_NICHT_ANGEMELDET, "das gilt für jede Sitzung aus dem Kauf");
      await antwortet({ hermes, sitzung: angemeldet }, HTTP_OK, "der Inhaber ist angemeldet");
      assert.equal((await hermes.bestand()).mandanten.length, 1, "er landet im gekauften Konto");
      meldetNichtAn(await hermes.zurueck(kauf), ZIEL.ANMELDEN, "das Kauf-Cookie öffnet ein bestätigtes Konto nicht mehr");
    });
  });
}

test("Trägt der Käufer bei WorkOS inzwischen die E-Mail eines anderen Hermes-Kontos, beendet seine Anmeldung trotzdem die Sitzungen aus seinem Kauf", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { workos } = hermes.anbieter;
    const anderer = workos.anlegen({ email: ANDERE_EMAIL });
    const sitzungDesAnderen = await hermes.anmelden(anderer);
    const { kauf, sitzung } = await gekauft(hermes);
    workos.vergessen(anderer.id);
    kaeufer(hermes).email = ANDERE_EMAIL;

    const angemeldet = await hermes.anmelden(kaeufer(hermes));

    await antwortet({ hermes, sitzung }, HTTP_NICHT_ANGEMELDET, "wer nur bezahlt hat, liest nach der bestätigten Anmeldung nicht mehr mit");
    await antwortet({ hermes, sitzung: angemeldet }, HTTP_OK, "der Käufer ist angemeldet");
    meldetNichtAn(await hermes.zurueck(kauf), ZIEL.ANMELDEN, "das Kauf-Cookie öffnet ein bestätigtes Konto nicht mehr");
    assert.equal((await hermes.hole(ZAHLUNGSSTATUS, sitzungDesAnderen)).status, HTTP_OK, "das andere Konto bleibt angemeldet");
  });
});

test("Meldet sich der Käufer ab, kommt über die Rückkehr-Adresse im selben Browser niemand mehr in sein Konto", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { kauf, sitzung } = await gekauft(hermes);

    const uebrigeCookies = await hermes.abmelden([hermes.kaufCookie(kauf), sitzung]);

    await antwortet({ hermes, sitzung }, HTTP_NICHT_ANGEMELDET, "die Sitzung aus dem Kauf ist beendet");
    const naechster = await hermes.zurueck(kauf, uebrigeCookies);
    assert.deepEqual(
      { status: naechster.status, sitzung: naechster.sitzung },
      { status: HTTP_NICHT_ANGEMELDET, sitzung: null },
      "wer danach am selben Rechner sitzt, wird nicht als Käufer angemeldet",
    );
  });
});

test("Lädt der Inhaber nach seiner Anmeldung die Rückkehr-Adresse noch einmal, bleibt er angemeldet und kommt in sein Konto", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { kauf } = await gekauft(hermes);
    const angemeldet = await hermes.anmelden(kaeufer(hermes));

    const antwort = await hermes.zurueck(kauf, [hermes.kaufCookie(kauf), angemeldet]);

    leitetWeiter(antwort, ZIEL.FERTIG, "wer schon angemeldet ist, muss sich nicht noch einmal anmelden");
    await antwortet({ hermes, sitzung: antwort.sitzung ?? angemeldet }, HTTP_OK, "er bleibt angemeldet");
  });
});

test("Hat sich der Käufer selbst angemeldet, bevor sein Kauf im Konto ankam, führt die Rückkehr zur Anmeldung statt eine Sitzung auszugeben", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes);
    await hermes.db.exec(KONTEN_SPERREN);
    assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK, "Ausgangslage: Hermes nimmt die Meldung an");
    assert.deepEqual((await hermes.bestand()).konten, [], "Ausgangslage: das Konto ließ sich noch nicht speichern");
    await hermes.db.exec(KONTEN_FREIGEBEN);
    const angemeldet = await hermes.anmelden(kaeufer(hermes));

    meldetNichtAn(await hermes.zurueck(kauf), ZIEL.ANMELDEN, "sein Konto ist schon bestätigt");

    const antwort = await hermes.hole(ZAHLUNGSSTATUS, angemeldet);
    assert.equal(antwort.status, HTTP_OK, "seine eigene Anmeldung gilt weiter");
    assert.equal(JSON.parse(antwort.body).planSlug, "starter", "sein Kauf ist trotzdem in seinem Konto angekommen");
  });
});

for (const [wer, vorbereiten] of [
  ["Hat ein Käufer sein Konto einmal bestätigt,", async (hermes) => gekauft(hermes).then(() => kaeufer(hermes))],
  ["Bei einem Kunden, der sich ohne Kauf registriert hat,", async (hermes) => (await bestehendesKonto(hermes)).nutzer],
]) {
  test(`${wer} bleiben bei jeder weiteren Anmeldung die Sitzungen auf seinen anderen Geräten gültig`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const nutzer = await vorbereiten(hermes);
      const geraete = [await hermes.anmelden(nutzer), await hermes.anmelden(nutzer), await hermes.anmelden(nutzer)];
      for (const sitzung of geraete) assert.equal((await hermes.hole(ZAHLUNGSSTATUS, sitzung)).status, HTTP_OK);
    });
  });
}

const alsAdminEingetragen = ({ db }) => db.query("UPDATE account SET role = 'admin' WHERE email = $1", [EMAIL]);

for (const [weshalb, einstellungen, vorbereiten] of [
  ["die eingetippte E-Mail in ADMIN_EMAILS steht", { adminEmails: [EMAIL] }, async () => {}],
  ["das Konto die Rolle admin trägt", {}, alsAdminEingetragen],
]) {
  test(`Ein Kauf gibt keine Betreiberrechte, auch wenn ${weshalb}, erst die bestätigte Anmeldung gibt sie`, ZEITGRENZE, async (t) => {
    await mitHermes(
      t,
      async (hermes) => {
        const { sitzung } = await gekauft(hermes);
        await vorbereiten(hermes);
        for (const weg of BETREIBERWEGE) {
          assert.equal((await hermes.hole(weg, sitzung)).status, HTTP_VERBOTEN, `${weg} bleibt mit einer nur eingetippten E-Mail gesperrt`);
        }

        const angemeldet = await hermes.anmelden(kaeufer(hermes));
        for (const weg of BETREIBERWEGE) {
          const antwort = await hermes.hole(weg, angemeldet);
          assert.equal(antwort.status, HTTP_OK, `${weg} steht dem bestätigten Betreiber offen: ${antwort.body}`);
        }
      },
      einstellungen,
    );
  });
}

const BETREIBER_EMAIL = "betreiber@hermes.test";
const FREIGESCHALTET = "UPDATE tenant SET status = 'active' WHERE id = (SELECT tenant_id FROM account WHERE email = $1)";

test("Legt der Betreiber für den Käufer eine Nummer an, gilt die Sitzung aus dem Kauf weiter, denn nur die eigene Anmeldung des Käufers bestätigt sein Konto", ZEITGRENZE, async (t) => {
  await mitHermes(
    t,
    async (hermes) => {
      const { kauf, sitzung } = await gekauft(hermes);
      const betreiber = await hermes.anmelden(hermes.anbieter.workos.anlegen({ email: BETREIBER_EMAIL }));
      await hermes.db.query(FREIGESCHALTET, [BETREIBER_EMAIL]);

      const antwort = await hermes.sende("/api/onboard", betreiber, { idpSubject: kaeufer(hermes).id, country: "DE" });
      assert.ok(![HTTP_NICHT_ANGEMELDET, HTTP_VERBOTEN].includes(antwort.status), `der Betreiber kommt durch die Anmeldung: ${antwort.status} ${antwort.body}`);

      await antwortet({ hermes, sitzung }, HTTP_OK, "der Aufruf des Betreibers beendet die Sitzung des Käufers nicht");
      meldetAn(await hermes.zurueck(kauf));
    },
    { adminEmails: [BETREIBER_EMAIL] },
  );
});
