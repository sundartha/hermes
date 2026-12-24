import assert from "node:assert/strict";
import { test } from "node:test";

import { mandantenAbruf } from "../anrufe/hermes-mit-postgres.js";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { MCP_AUDIENCE, mcpPost, startIdp, toolCall } from "../helpers.js";
import { ANLEGEN, kaufGemeldet } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { aufbau, bisHinterDerSperreGewartetWird, genauEinKonto, KUNDE, melde, wartetVergeblichAufDieSperre } from "../helpers/kauf-ohne-anmeldung-zwei-instanzen.js";
import { kaufCookie, meldetAn, meldetNichtAn, ueberWorkosAnmelden, ZIEL, ZUSTAND, zurueckkehren } from "../helpers/rueckkehr-nach-kauf.js";

const ZEITGRENZE = { timeout: 240_000 };
const HTTP_OK = 200;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_NICHT_VERFUEGBAR = 503;
const EXPORT = "/api/tenant-data/export";
const SELBSTBEDIENUNG = { MULTI_TENANT: "true", SELF_SERVICE_ENABLED: "true" };

const zurueck = (prozess, { kauf }) => zurueckkehren(prozess.localUrl, kauf, [kaufCookie(kauf, WEB_SITZUNGS_GEHEIMNIS)]);
const kaeufer = ({ anbieter }) => anbieter.workos.mitKennung(KUNDE);
const anmelden = (prozess, welt) => ueberWorkosAnmelden(prozess.localUrl, welt.anbieter, kaeufer(welt));

async function antwortet({ prozess, sitzung }, status, grund) {
  assert.equal((await request("GET", `${prozess.localUrl}${ZUSTAND}`, { cookie: sitzung })).status, status, `${grund}\n${prozess.stdout}`);
}

test("Kommen Rückkehr und Stripe-Meldung gleichzeitig und mehrfach an zwei Instanzen an, entsteht genau ein Konto mit einer Nummernbestellung, und jede Rückkehr meldet an", ZEITGRENZE, async (t) => {
  const welt = await aufbau(t, SELBSTBEDIENUNG);
  if (!welt) return;
  const { a, b, kauf } = welt;

  const [meldungen, rueckkehren] = await Promise.all([
    Promise.all([a, b].map((prozess) => melde(prozess, kaufGemeldet(kauf)))),
    Promise.all([a, b, a, b].map((prozess) => zurueck(prozess, welt))),
  ]);

  assert.deepEqual(meldungen.map(({ status }) => status), [HTTP_OK, HTTP_OK]);
  for (const antwort of rueckkehren) await antwortet({ prozess: b, sitzung: meldetAn(antwort) }, HTTP_OK, "jede ausgegebene Sitzung gilt auf beiden Instanzen");
  await genauEinKonto(welt);
});

test("Bearbeitet die andere Instanz den Kauf noch, wird der Käufer vertröstet, und erneutes Laden meldet ihn an", ZEITGRENZE, async (t) => {
  const welt = await aufbau(t, SELBSTBEDIENUNG);
  if (!welt) return;
  const { a, b, anbieter, kauf } = welt;
  await Promise.all([a.uhr.anhalten(), b.uhr.anhalten()]);
  const langsam = anbieter.anhalten(ANLEGEN);
  const meldung = melde(a, kaufGemeldet(kauf));
  await Promise.race([langsam.angekommen, meldung]);

  const vertroestet = await wartetVergeblichAufDieSperre(welt, () => zurueck(b, welt));
  langsam.weiter();
  assert.equal((await meldung).status, HTTP_OK);

  meldetNichtAn(vertroestet, ZIEL.GLEICH, "wer nicht an die Reihe kommt, hört, dass die Nummer gleich kommt");
  meldetAn(await zurueck(b, welt));
  await genauEinKonto(welt);
});

const HALT = 868_704;
const SITZUNG_ANLEGEN_ANHALTEN = `
  CREATE FUNCTION test_halt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock_shared(${HALT}); RETURN NEW; END $$;
  CREATE TRIGGER test_halt BEFORE INSERT ON session FOR EACH ROW EXECUTE FUNCTION test_halt();`;

test("Meldet sich der Inhaber der E-Mail an, während die Rückkehr gerade eine Sitzung ausgibt, gilt auch diese danach nicht mehr", ZEITGRENZE, async (t) => {
  const welt = await aufbau(t, SELBSTBEDIENUNG);
  if (!welt) return;
  const { a, b, kauf, sql, verwaltung } = welt;
  assert.equal((await melde(a, kaufGemeldet(kauf))).status, HTTP_OK);
  await sql(SITZUNG_ANLEGEN_ANHALTEN);

  const [rueckkehr, angemeldet] = await mitVerbindung(verwaltung, async (halter) => {
    await halter.query("SELECT pg_advisory_lock($1)", [HALT]);
    const ausgabe = zurueck(b, welt);
    const gibtAus = await bisHinterDerSperreGewartetWird(welt, { halter, anfrage: ausgabe });
    assert.ok(gibtAus, "die Rückkehr vom Bezahlen gibt dem Käufer eine Sitzung aus");
    const anmeldung = anmelden(a, welt);
    await bisHinterDerSperreGewartetWird(welt, { halter, anfrage: anmeldung, anzahl: 2 });
    await halter.query("SELECT pg_advisory_unlock($1)", [HALT]);
    return Promise.all([ausgabe, anmeldung]);
  });

  const ausDemKauf = meldetAn(rueckkehr);
  await antwortet({ prozess: b, sitzung: ausDemKauf }, HTTP_NICHT_ANGEMELDET, "eine gleichzeitig ausgegebene Sitzung wird nicht übersehen");
  await antwortet({ prozess: b, sitzung: angemeldet }, HTTP_OK, "der Inhaber ist angemeldet");
});

async function mitMcp(t, ablauf) {
  const idp = await startIdp();
  t.after(() => idp.close());
  const welt = await aufbau(t, { ...SELBSTBEDIENUNG, MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, PUBLIC_URL: new URL(MCP_AUDIENCE).origin });
  if (!welt) return;
  const sitzung = meldetAn(await zurueck(welt.a, welt));
  const { id: sub, email } = kaeufer(welt);
  const assistentFragt = async (prozess) => {
    const antwort = await mcpPost(`${prozess.localUrl}/mcp`, await idp.sign({ sub, email }), toolCall("list_calls", { language: "de" }));
    await antwort.text();
    return antwort.status;
  };
  await ablauf({ ...welt, welt, sitzung, sub, assistentFragt });
}

test("Verbindet der Inhaber seinen KI-Assistenten, endet die Sitzung aus dem Kauf, seine spätere Anmeldung überlebt weitere MCP-Aufrufe", ZEITGRENZE, async (t) => {
  await mitMcp(t, async ({ a, b, welt, sitzung, sub, assistentFragt }) => {
    assert.equal((await mandantenAbruf(a, sub).hole(EXPORT)).status, HTTP_OK);
    await antwortet({ prozess: b, sitzung }, HTTP_OK, "ein interner Aufruf ist keine Anmeldung des Inhabers");

    assert.equal(await assistentFragt(a), HTTP_OK);

    await antwortet({ prozess: b, sitzung }, HTTP_NICHT_ANGEMELDET, "das geprüfte Token des Inhabers beendet die Sitzung aus dem Kauf");
    meldetNichtAn(await zurueck(b, welt), ZIEL.ANMELDEN, "das Kauf-Cookie öffnet das bestätigte Konto nicht mehr");
    const angemeldet = await anmelden(b, welt);
    assert.equal(await assistentFragt(a), HTTP_OK);
    await antwortet({ prozess: b, sitzung: angemeldet }, HTTP_OK, "weitere MCP-Aufrufe melden den Inhaber nicht ab");
  });
});

const BESTAETIGEN_SPERREN = `
  CREATE FUNCTION test_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
  CREATE TRIGGER test_sperre BEFORE UPDATE ON account FOR EACH ROW EXECUTE FUNCTION test_sperre();`;

test("Lässt sich das Ende der Kauf-Sitzung beim ersten MCP-Aufruf nicht speichern, wird der Aufruf abgelehnt, und der nächste holt es nach", ZEITGRENZE, async (t) => {
  await mitMcp(t, async ({ a, b, sql, sitzung, assistentFragt }) => {
    await sql(BESTAETIGEN_SPERREN);
    assert.equal(await assistentFragt(a), HTTP_NICHT_VERFUEGBAR, "Hermes arbeitet nicht weiter, solange ein Fremder mitlesen könnte");

    await sql("DROP TRIGGER test_sperre ON account");
    assert.equal(await assistentFragt(a), HTTP_OK);
    await antwortet({ prozess: b, sitzung }, HTTP_NICHT_ANGEMELDET, "danach ist die Sitzung aus dem Kauf beendet");
  });
});
