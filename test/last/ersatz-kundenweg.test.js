import assert from "node:assert/strict";
import test from "node:test";

import { postgresAenderungen, postgresVorhanden, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ERSATZ_OIDC_CLIENT_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { warteBis } from "../pg-helpers.js";
import { starteDurchleitung, starteErsatz } from "./ersatz-starten.js";
import {
  bezahleUeberStripe,
  CLIENT_ID,
  ersatzUmgebung,
  hermesUmgebung,
  KURZE_GESPRAECHE,
  HTTP_OK,
  HTTP_WEITERLEITUNG,
  meldeBeiHermesAn,
  meldeMcpClientAn,
  neuesPkce,
  nichtLeer,
  rufeAnBisErgebnis,
  RUECKRUF,
  SPRACHE,
  warteAufNummer,
  werkzeug,
  zustand,
} from "./kundenweg-gegen-ersatz.js";

const ZEITGRENZE_MS = 240_000;
const ABGELEHNT = new Set([401, 403]);
const KUNDEN_MAIL = "kundin.kundenweg@last.invalid";
const STRIPE_MELDUNG_PFAD = "/webhooks/stripe";
const WORKOS_AUTHORIZE_PFAD = "/user_management/authorize";
const WORKOS_AUTHENTICATE_PFAD = "/user_management/authenticate";
const WORKOS_NUTZER_PFAD = "/user_management/users";
const ERSATZ_KUNDENNAME = "Erika Lastkunde";

test("ERSATZ-KUNDENWEG-1: ein neuer Kunde kommt gegen den Ersatz vom Login über WorkOS, Checkout, Nummernkauf und MCP-Anmeldung bis zum Anrufergebnis mit Zusammenfassung über MCP, ohne unbekannten Pfad", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const durchleitung = await starteDurchleitung(t);
  const ersatz = await starteErsatz(t, ersatzUmgebung(durchleitung.url), KURZE_GESPRAECHE);
  const telnyxSchluessel = (await (await ersatz.hole("/ersatz/telnyx-schluessel")).text()).trim();
  const db = await echteDatenbankMitRolle(t);
  const srv = await starteHermesAufEchtemPostgres(db.adresse, hermesUmgebung(ersatz, telnyxSchluessel));
  try {
    const aenderungen = await postgresAenderungen(t, db.adresse);
    durchleitung.zeigeAuf(srv.localUrl);
    const quellen = { quellen: [aenderungen, durchleitung.quelle], kind: srv.child, ausgabe: () => srv.stdout };
    const hermes = (pfad, optionen = {}) => abrufMitFrist(`${srv.localUrl}${pfad}`, { redirect: "manual", ...optionen });

    const sitzung = await meldeBeiHermesAn(hermes, ersatz, KUNDEN_MAIL);
    await bezahleUeberStripe(hermes, ersatz, sitzung);
    const meldung = await warteBis(t, quellen, () => durchleitung.meldungen().find((eintrag) => eintrag.pfad === STRIPE_MELDUNG_PFAD && eintrag.status !== null));
    assert.equal(meldung.status, HTTP_OK, `Hermes nimmt die Checkout-Meldung des Ersatzes mit 200 an, war ${meldung.status}`);

    const mitNummer = await warteAufNummer(t, quellen, { hermes, sitzung });
    const nummer = mitNummer.agent.number;
    assert.equal(mitNummer.agent.owner, ERSATZ_KUNDENNAME, "Hermes übernimmt beim Login über WorkOS den festen Vor- und Nachnamen des Ersatz-Nutzers als Namen des Kunden");

    const mcp = { srv, token: await meldeMcpClientAn(ersatz, KUNDEN_MAIL) };
    const { callId, ergebnis } = await rufeAnBisErgebnis(t, quellen, mcp);
    assert.equal(ergebnis.daten.reached, "person", "der Ersatz fuehrt ein Gespraech mit einer Person: daran erkennt der Lastlauf einen abweichenden Anruf");

    const anrufe = await werkzeug(mcp, "list_calls", { language: SPRACHE });
    const eigener = (anrufe.daten?.calls ?? []).find((anruf) => anruf.id === callId);
    assert.ok(eigener, `der Anruf steht in der Anrufliste desselben Kunden über MCP: ${anrufe.text}`);

    const nachher = await zustand(hermes, sitzung);
    assert.equal(nachher?.agent?.number, nummer, "die Web-Sitzung aus dem WorkOS-Login gehört zum selben Kunden mit der gekauften Nummer");

    assert.deepEqual(durchleitung.meldungen().filter((eintrag) => ABGELEHNT.has(eintrag.status)), [], "Hermes lehnt keine Meldung des Ersatzes mit 401 oder 403 ab");
    assert.deepEqual((await ersatz.status()).unbekanntePfade, [], "während des ganzen Kundenwegs ruft Hermes keinen Pfad auf, den der Ersatz nicht kennt");
  } finally {
    await srv.stop();
  }
});

async function workosLoginAmErsatz(ersatz) {
  const pkce = neuesPkce();
  const abfrage = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: RUECKRUF,
    provider: "authkit",
    code_challenge: pkce.herausforderung,
    code_challenge_method: "S256",
    state: "zustand-name",
    login_hint: KUNDEN_MAIL,
  });
  const weiter = await ersatz.hole(`${WORKOS_AUTHORIZE_PFAD}?${abfrage}`, { redirect: "manual" });
  await weiter.arrayBuffer();
  assert.equal(weiter.status, HTTP_WEITERLEITUNG, "authorize leitet sofort mit Code weiter");
  const ziel = new URL(weiter.headers.get("location"));
  const code = ziel.searchParams.get("code");
  const antwort = await ersatz.hole(WORKOS_AUTHENTICATE_PFAD, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ grant_type: "authorization_code", code, code_verifier: pkce.pruefwert, client_id: CLIENT_ID, client_secret: ERSATZ_OIDC_CLIENT_GEHEIMNIS }),
  });
  assert.equal(antwort.status, HTTP_OK, "authenticate mit dem Code aus authorize antwortet 200");
  return (await antwort.json()).user;
}

test("ERSATZ-KUNDENWEG-2: authenticate und users/{id} des WorkOS-Ersatzes liefern denselben festen, nicht leeren Vor- und Nachnamen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const angemeldet = await workosLoginAmErsatz(ersatz);
  assert.ok(nichtLeer(angemeldet?.first_name), `authenticate liefert einen nicht leeren first_name, war ${JSON.stringify(angemeldet?.first_name)}`);
  assert.ok(nichtLeer(angemeldet?.last_name), `authenticate liefert einen nicht leeren last_name, war ${JSON.stringify(angemeldet?.last_name)}`);
  const nachgeschlagen = await ersatz.hole(`${WORKOS_NUTZER_PFAD}/${encodeURIComponent(angemeldet.id)}`);
  assert.equal(nachgeschlagen.status, HTTP_OK, "users/{id} kennt den angemeldeten Nutzer");
  const nutzer = await nachgeschlagen.json();
  assert.equal(nutzer.first_name, angemeldet.first_name, "users/{id} liefert denselben first_name wie authenticate");
  assert.equal(nutzer.last_name, angemeldet.last_name, "users/{id} liefert denselben last_name wie authenticate");
});
