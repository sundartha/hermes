import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { uhrVorstellen } from "../helpers/test-uhr.js";
import { angaben, gehtEin, macheRueckgaengig, neuerAnschluss, starteHermesMitMail, widerrufe } from "./widerruf-hilfen.js";

const ZEITGRENZE = { timeout: 30_000 };
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_TOO_MANY_REQUESTS = 429;
const MS_JE_MINUTE = 60_000;
const FENSTER_MINUTEN = 15;
const FENSTER_SEKUNDEN = 900;
const VERSUCHE_JE_ANSCHLUSS = 10;
const WEBSITES = ["https://sundartha.com", "https://www.sundartha.com", "https://hermes-web-staging.onrender.com"];
const FREMDE_SEITE = "https://fremd.example";
const FREIGABE = "access-control-allow-origin";
const UNBEKANNT = { schluessel: "999999.11111111-2222-4333-8444-555555555555" };

let hermes;
before(async () => {
  hermes = await starteHermesMitMail();
});
after(() => hermes?.beenden());

async function rateSchluessel(von, anzahl) {
  for (let versuch = 1; versuch <= anzahl; versuch += 1) {
    const { status } = await macheRueckgaengig(hermes.srv, UNBEKANNT, { von });
    assert.equal(status, HTTP_NOT_FOUND, `Versuch ${versuch} wird noch geprüft`);
  }
}

test("Wer Schlüssel rät, bekommt beim 11. Versuch in 15 Minuten 429, auch mit einem richtigen; danach geht es wieder", ZEITGRENZE, async (t) => {
  const von = neuerAnschluss();
  const { schluessel } = await gehtEin(hermes, t, { email: "raten@kunde.example" });
  await rateSchluessel(von, VERSUCHE_JE_ANSCHLUSS);

  const gesperrt = await macheRueckgaengig(hermes.srv, { schluessel }, { von });
  assert.equal(gesperrt.status, HTTP_TOO_MANY_REQUESTS);
  const sekunden = Number(gesperrt.kopf("retry-after"));
  assert.ok(sekunden > 0 && sekunden <= FENSTER_SEKUNDEN, `Retry-After nennt die Wartezeit, war ${gesperrt.kopf("retry-after")}`);

  await uhrVorstellen(hermes.srv, FENSTER_MINUTEN * MS_JE_MINUTE);
  assert.equal((await macheRueckgaengig(hermes.srv, { schluessel }, { von })).status, HTTP_OK, "nach 15 Minuten wieder frei");
});

test("Widerrufen und Rückgängigmachen zählen je Anschluss zusammen: nach 5 und 5 Versuchen sind beide gesperrt", async () => {
  const von = neuerAnschluss();
  const ungueltig = angaben({ email: "ohne-at" });
  for (let versuch = 1; versuch <= VERSUCHE_JE_ANSCHLUSS / 2; versuch += 1) {
    assert.equal((await widerrufe(hermes.srv, ungueltig, { von })).status, HTTP_BAD_REQUEST);
  }
  await rateSchluessel(von, VERSUCHE_JE_ANSCHLUSS / 2);

  assert.equal((await macheRueckgaengig(hermes.srv, UNBEKANNT, { von })).status, HTTP_TOO_MANY_REQUESTS);
  assert.equal((await widerrufe(hermes.srv, ungueltig, { von })).status, HTTP_TOO_MANY_REQUESTS);
});

const ANTWORTEN = [
  {
    fall: "rückgängig gemacht",
    status: HTTP_OK,
    senden: async (origin, t) => {
      const { schluessel } = await gehtEin(hermes, t, { email: `lesen-${new URL(origin).hostname}@kunde.example` });
      return macheRueckgaengig(hermes.srv, { schluessel }, { origin });
    },
  },
  { fall: "unbekannter Schlüssel", status: HTTP_NOT_FOUND, senden: (origin) => macheRueckgaengig(hermes.srv, UNBEKANNT, { origin }) },
  {
    fall: "zu viele Versuche",
    status: HTTP_TOO_MANY_REQUESTS,
    senden: async (origin) => {
      const von = neuerAnschluss();
      await rateSchluessel(von, VERSUCHE_JE_ANSCHLUSS);
      return macheRueckgaengig(hermes.srv, UNBEKANNT, { von, origin });
    },
  },
];

for (const { fall, status, senden } of ANTWORTEN) {
  for (const { seite, freigabe } of [...WEBSITES.map((website) => ({ seite: website, freigabe: website })), { seite: FREMDE_SEITE, freigabe: null }]) {
    test(`${seite} darf die Antwort auf das Rückgängigmachen ${freigabe ? "" : "nicht "}lesen: ${fall}`, ZEITGRENZE, async (t) => {
      const antwort = await senden(seite, t);
      assert.equal(antwort.status, status);
      assert.equal(antwort.kopf(FREIGABE), freigabe);
      assert.match(antwort.kopf("vary") ?? "", /\borigin\b/i, "sonst liefert ein Zwischenspeicher die Freigabe für eine andere Seite aus");
    });
  }
}
