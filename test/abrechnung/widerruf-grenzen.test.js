import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { uhrVorstellen } from "../helpers/test-uhr.js";
import { angaben, neuerAnschluss, starteHermesMitMail, widerrufe } from "./widerruf-hilfen.js";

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
const WEBSITES = ["https://sundartha.com", "https://www.sundartha.com", "https://hermes-web-staging.onrender.com"];
const FREMDE_SEITE = "https://fremd.example";
const FREIGABE = "access-control-allow-origin";

let hermes;
before(async () => {
  hermes = await starteHermesMitMail();
});
after(() => hermes?.beenden());

const UNGUELTIG = angaben({ email: "ohne-at" });

async function anschlussAusschoepfen(von) {
  for (let versuch = 1; versuch <= VERSUCHE_JE_ANSCHLUSS; versuch += 1) {
    const { status } = await widerrufe(hermes.srv, UNGUELTIG, { von });
    assert.equal(status, HTTP_BAD_REQUEST, `Versuch ${versuch} wird noch geprüft`);
  }
}

async function adresseAusschoepfen(email) {
  for (let nummer = 1; nummer <= WIDERRUFE_JE_ADRESSE; nummer += 1) {
    const { status } = await widerrufe(hermes.srv, angaben({ email }));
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

  const gesperrt = await widerrufe(hermes.srv, gueltig, { von });
  assert.equal(gesperrt.status, HTTP_TOO_MANY_REQUESTS);
  assert.ok(pruefeRetryAfter(gesperrt) <= FENSTER_SEKUNDEN);
  assert.equal(hermes.mail.an(gueltig.email).length, 0, "der gesperrte Versuch verschickt nichts");

  const andererAnschluss = await widerrufe(hermes.srv, angaben({ email: "nachbar@kunde.example" }));
  assert.equal(andererAnschluss.status, HTTP_OK, "ein anderer Anschluss ist nicht betroffen");

  await uhrVorstellen(hermes.srv, (FENSTER_MINUTEN - 1) * MS_JE_MINUTE);
  assert.equal((await widerrufe(hermes.srv, gueltig, { von })).status, HTTP_TOO_MANY_REQUESTS, "nach 14 Minuten noch gesperrt");

  await uhrVorstellen(hermes.srv, MS_JE_MINUTE);
  assert.equal((await widerrufe(hermes.srv, gueltig, { von })).status, HTTP_OK, "nach 15 Minuten wieder frei");
});

test("Der 6. Widerruf derselben E-Mail-Adresse in 24 Stunden bekommt 429 und keine Mail, auch groß geschrieben und von anderen Anschlüssen", async () => {
  const email = "vielfach@kunde.example";
  const gross = "Vielfach@Kunde.Example";
  await adresseAusschoepfen(email);

  for (const schreibweise of [email, gross]) {
    const gesperrt = await widerrufe(hermes.srv, angaben({ email: schreibweise }));
    assert.equal(gesperrt.status, HTTP_TOO_MANY_REQUESTS, `gesperrt als ${schreibweise}`);
    assert.ok(pruefeRetryAfter(gesperrt) <= TAG_SEKUNDEN, `höchstens einen Tag warten, war ${gesperrt.kopf("retry-after")}`);
  }
  assert.equal(hermes.mail.an(email).length, WIDERRUFE_JE_ADRESSE);
  assert.equal(hermes.mail.an(gross).length, 0);

  const andereAdresse = await widerrufe(hermes.srv, angaben({ email: "andere@kunde.example" }));
  assert.equal(andereAdresse.status, HTTP_OK, "eine andere Adresse ist nicht betroffen");

  await uhrVorstellen(hermes.srv, 23 * MS_JE_STUNDE);
  assert.equal((await widerrufe(hermes.srv, angaben({ email }))).status, HTTP_TOO_MANY_REQUESTS, "nach 23 Stunden noch gesperrt");

  await uhrVorstellen(hermes.srv, MS_JE_STUNDE + MS_JE_MINUTE);
  assert.equal((await widerrufe(hermes.srv, angaben({ email }))).status, HTTP_OK, "nach 24 Stunden wieder frei");
});

const ANTWORTEN = [
  {
    fall: "angenommen",
    status: HTTP_OK,
    senden: (origin) => widerrufe(hermes.srv, angaben({ email: `website-ok-${new URL(origin).hostname}@kunde.example` }), { origin }),
  },
  { fall: "ungültig", status: HTTP_BAD_REQUEST, senden: (origin) => widerrufe(hermes.srv, UNGUELTIG, { origin }) },
  {
    fall: "zu viele Versuche des Anschlusses",
    status: HTTP_TOO_MANY_REQUESTS,
    senden: async (origin) => {
      const von = neuerAnschluss();
      await anschlussAusschoepfen(von);
      return widerrufe(hermes.srv, UNGUELTIG, { von, origin });
    },
  },
];

function pruefeVary(antwort) {
  const vary = (antwort.kopf("vary") ?? "").split(",").map((teil) => teil.trim().toLowerCase());
  assert.ok(vary.includes("origin"), `Vary nennt Origin, damit kein Zwischenspeicher die Freigabe für eine andere Seite ausliefert, war ${antwort.kopf("vary")}`);
}

for (const { fall, status, senden } of ANTWORTEN) {
  for (const website of WEBSITES) {
    test(`Unsere Website ${website} darf die Antwort lesen: ${fall}`, async () => {
      const eigene = await senden(website);
      assert.equal(eigene.status, status);
      assert.equal(eigene.kopf(FREIGABE), website);
      pruefeVary(eigene);
    });
  }

  test(`Eine fremde Seite darf die Antwort nicht lesen: ${fall}`, async () => {
    const fremde = await senden(FREMDE_SEITE);
    assert.equal(fremde.status, status);
    assert.equal(fremde.kopf(FREIGABE), null);
    pruefeVary(fremde);
  });
}
