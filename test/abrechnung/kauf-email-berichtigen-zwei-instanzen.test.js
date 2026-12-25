import assert from "node:assert/strict";
import { test } from "node:test";

import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { NUTZER_AENDERN } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { aufbau, bisEineAnfrageBlockiertIst, EMAIL, KUNDE } from "../helpers/kauf-ohne-anmeldung-zwei-instanzen.js";
import { kaufCookie, meldetAn, ueberWorkosAnmelden, ZUSTAND, zurueckkehren } from "../helpers/rueckkehr-nach-kauf.js";

const ZEITGRENZE = { timeout: 240_000 };
const HTTP_OK = 200;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_SCHON_BESTAETIGT = 409;
const NEU = "richtig@kunde.de";

for (const { wann, nachAusfuehrung, status, koerper, email } of [
  { wann: "nachdem WorkOS die neue E-Mail übernommen hat", nachAusfuehrung: true, status: HTTP_OK, koerper: { email: NEU }, email: NEU },
  { wann: "bevor WorkOS die neue E-Mail übernimmt", nachAusfuehrung: false, status: HTTP_SCHON_BESTAETIGT, koerper: { error: "email_confirmed" }, email: EMAIL },
]) {
  test(`Meldet sich der Inhaber an der anderen Instanz an, ${wann}, bleibt eine E-Mail für alle, und die Sitzung aus dem Kauf endet`, ZEITGRENZE, async (t) => {
    const welt = await aufbau(t, { MULTI_TENANT: "true", SELF_SERVICE_ENABLED: "true" });
    if (!welt) return;
    const { a, b, anbieter, kauf, sql } = welt;
    const sitzung = meldetAn(await zurueckkehren(a.localUrl, kauf, [kaufCookie(kauf, WEB_SITZUNGS_GEHEIMNIS)]));
    const halt = anbieter.anhalten(NUTZER_AENDERN, { nachAusfuehrung });

    const berichtigung = request("POST", `${a.localUrl}/api/self-service/konto-email`, { cookie: sitzung, body: { email: NEU } });
    const erreicht = await Promise.race([halt.angekommen.then(() => true), berichtigung.then(() => false)]);
    assert.ok(erreicht, `das Berichtigen ändert die E-Mail bei WorkOS: ${erreicht ? "" : JSON.stringify(await berichtigung)}`);
    const anmeldung = ueberWorkosAnmelden(b.localUrl, anbieter, anbieter.workos.mitKennung(KUNDE));
    await bisEineAnfrageBlockiertIst(welt, anmeldung);
    halt.weiter();
    const [berichtigt, angemeldet] = await Promise.all([berichtigung, anmeldung]);

    assert.deepEqual({ status: berichtigt.status, koerper: JSON.parse(berichtigt.body) }, { status, koerper }, a.stdout);
    assert.deepEqual(await sql("SELECT email FROM account"), [{ email }], "unser Konto");
    assert.equal(anbieter.workos.mitKennung(KUNDE).email, email, "WorkOS");
    const zustandMit = async (cookie) => (await request("GET", `${b.localUrl}${ZUSTAND}`, { cookie })).status;
    assert.equal(await zustandMit(sitzung), HTTP_NICHT_ANGEMELDET, "wer nur bezahlt hat, liest nicht mehr mit");
    assert.equal(await zustandMit(angemeldet), HTTP_OK, "der Inhaber ist angemeldet");
  });
}
