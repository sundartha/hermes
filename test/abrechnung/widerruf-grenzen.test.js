import assert from "node:assert/strict";
import { after, test } from "node:test";

import { uhrVorstellen } from "../helpers/test-uhr.js";
import { angaben, neuerAnschluss, starteHermesAmNachbau, widerrufe } from "./widerruf-hilfen.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_TOO_MANY_REQUESTS = 429;
const MS_JE_MINUTE = 60_000;
const MS_JE_STUNDE = 3_600_000;
const FENSTER_MINUTEN = 15;
const FENSTER_SEKUNDEN = 900;
const TAG_SEKUNDEN = 86_400;
const VERSUCHE_JE_ANSCHLUSS = 10;
const WIDERRUFE_JE_ADRESSE = 5;
const WEBSITE = "https://sundartha.com";
const LABOR = "https://hermes-web-staging.onrender.com";
const FREMDE_SEITE = "https://fremd.example";
const FREIGABE = "access-control-allow-origin";
const MIT_COOKIES = "access-control-allow-credentials";

const { srv, mailsAn } = await starteHermesAmNachbau({ after });

const UNGUELTIG = angaben({ email: "ohne-at" });

async function anschlussAusschoepfen(von) {
  for (let versuch = 1; versuch <= VERSUCHE_JE_ANSCHLUSS; versuch += 1) {
    const { status } = await widerrufe(srv, UNGUELTIG, { von });
    assert.equal(status, HTTP_BAD_REQUEST, `Versuch ${versuch} wird noch geprüft`);
  }
}

async function adresseAusschoepfen(email) {
  for (let nummer = 1; nummer <= WIDERRUFE_JE_ADRESSE; nummer += 1) {
    const { status } = await widerrufe(srv, angaben({ email }));
    assert.equal(status, HTTP_OK, `Widerruf ${nummer} wird angenommen`);
  }
}

function pruefeRetryAfter(antwort) {
  const sekunden = Number(antwort.kopf("retry-after"));
  assert.ok(sekunden > 0, `Retry-After nennt eine Wartezeit, war ${antwort.kopf("retry-after")}`);
  return sekunden;
}

test("Der 11. Versuch desselben Anschlusses in 15 Minuten bekommt 429, auch nach ungültigen Versuchen; danach geht es wieder", async () => {
  const von = neuerAnschluss();
  const gueltig = angaben({ email: "anschluss@kunde.example" });
  await anschlussAusschoepfen(von);

  const gesperrt = await widerrufe(srv, gueltig, { von });
  assert.equal(gesperrt.status, HTTP_TOO_MANY_REQUESTS);
  assert.ok(pruefeRetryAfter(gesperrt) <= FENSTER_SEKUNDEN);
  assert.equal((await mailsAn(gueltig.email)).length, 0, "der gesperrte Versuch verschickt nichts");

  const andererAnschluss = await widerrufe(srv, angaben({ email: "nachbar@kunde.example" }));
  assert.equal(andererAnschluss.status, HTTP_OK, "ein anderer Anschluss ist nicht betroffen");

  await uhrVorstellen(srv, (FENSTER_MINUTEN - 1) * MS_JE_MINUTE);
  assert.equal((await widerrufe(srv, gueltig, { von })).status, HTTP_TOO_MANY_REQUESTS, "nach 14 Minuten noch gesperrt");

  await uhrVorstellen(srv, MS_JE_MINUTE);
  assert.equal((await widerrufe(srv, gueltig, { von })).status, HTTP_OK, "nach 15 Minuten wieder frei");
});

test("Der 6. Widerruf derselben E-Mail-Adresse in 24 Stunden bekommt 429 und keine Mail, auch groß geschrieben und von anderen Anschlüssen", async () => {
  const email = "vielfach@kunde.example";
  const gross = "Vielfach@Kunde.Example";
  await adresseAusschoepfen(email);

  for (const schreibweise of [email, gross]) {
    const gesperrt = await widerrufe(srv, angaben({ email: schreibweise }));
    assert.equal(gesperrt.status, HTTP_TOO_MANY_REQUESTS, `gesperrt als ${schreibweise}`);
    assert.ok(pruefeRetryAfter(gesperrt) <= TAG_SEKUNDEN, `höchstens einen Tag warten, war ${gesperrt.kopf("retry-after")}`);
  }
  assert.equal((await mailsAn(email)).length, WIDERRUFE_JE_ADRESSE);
  assert.equal((await mailsAn(gross)).length, 0);

  const andereAdresse = await widerrufe(srv, angaben({ email: "andere@kunde.example" }));
  assert.equal(andereAdresse.status, HTTP_OK, "eine andere Adresse ist nicht betroffen");

  await uhrVorstellen(srv, 23 * MS_JE_STUNDE);
  assert.equal((await widerrufe(srv, angaben({ email }))).status, HTTP_TOO_MANY_REQUESTS, "nach 23 Stunden noch gesperrt");

  await uhrVorstellen(srv, MS_JE_STUNDE + MS_JE_MINUTE);
  assert.equal((await widerrufe(srv, angaben({ email }))).status, HTTP_OK, "nach 24 Stunden wieder frei");
});

function pruefeFreigabe(antwort, freigabe) {
  assert.deepEqual([antwort.kopf(FREIGABE), antwort.kopf(MIT_COOKIES)], [freigabe, null], "Freigabe zum Lesen, nie mit Cookies");
  assert.match(antwort.kopf("vary") ?? "", /\borigin\b/i, "sonst liefert ein Zwischenspeicher die Freigabe für eine andere Seite aus");
}

for (const { fall, seite, email, freigabe } of [
  { fall: "Unsere Staging-Seite darf die Antwort auf einen Widerruf lesen", seite: LABOR, email: "staging@kunde.example", freigabe: LABOR },
  { fall: "Eine fremde Seite darf die Antwort auf einen Widerruf nicht lesen", seite: FREMDE_SEITE, email: "fremd@kunde.example", freigabe: null },
]) {
  test(fall, async () => {
    const antwort = await widerrufe(srv, angaben({ email }), { origin: seite });
    assert.equal(antwort.status, HTTP_OK);
    pruefeFreigabe(antwort, freigabe);
  });
}

test("Unsere Website darf auch die Ablehnung wegen zu vieler Versuche lesen, damit sie dem Kunden den Grund zeigen kann", async () => {
  const von = neuerAnschluss();
  await anschlussAusschoepfen(von);
  const antwort = await widerrufe(srv, UNGUELTIG, { von, origin: WEBSITE });
  assert.equal(antwort.status, HTTP_TOO_MANY_REQUESTS);
  pruefeFreigabe(antwort, WEBSITE);
});
