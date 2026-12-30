import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { LOCALES } from "../../src/i18n/locales.ts";
import { halteDatenbankAn } from "../gemeinsam/datenbank-stoerung.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannMandantenUmgebung, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { postTelnyxIncoming, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const KUNDE = "t_datenbank_steht";
const NUMMER = "+12025553201";
const ANRUF = { callSid: "CA_datenbank_steht", from: "+12025557001", to: NUMMER };
const STOERUNGSANSAGE = LOCALES.en.turnErrorSpeech;
const ANNAHME_DER_MELDUNG = { tabelle: "webhook_zustellung", bei: "INSERT" };

const umgebung = {};

before(async () => {
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: {
      ...vorspannMandantenUmgebung([KUNDE]),
      MULTI_TENANT: "true",
      ELEVENLABS_AGENT_ID: "agent_datenbank_steht",
      WEBHOOK_ZUSTELLUNG_SECRET,
      WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS: "1000",
    },
    seed: seedState({
      tenants: [{ id: KUNDE, status: "active", idpSubject: `sub-${KUNDE}`, kycLevel: "card", ownerName: "Eve Example", country: "US", ...kontingentSaat() }],
      numbers: [vorspannSeedNummer({ tenantId: KUNDE, nummer: NUMMER })],
    }),
    vorStart: [{ text: "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1", werte: [KUNDE] }],
  });
}, GRENZE);

after(() => umgebung.srv?.stop());

async function telnyxMeldetAnruf(srv) {
  const antwort = await postTelnyxIncoming(srv, ANRUF);
  return { status: antwort.status, typ: antwort.headers.get("content-type") ?? "", texml: await antwort.text() };
}

const anrufe = async (srv) => (await srv.sql("SELECT direction, from_e164, to_e164 FROM call")).rows;

test("Antwortet die Datenbank ab Eintreffen des Anrufs gar nicht, hört der Anrufer nach 13,5 Sekunden die Störungsansage ohne Anruf; meldet Telnyx ihn nach der Störung erneut, wird er angenommen", GRENZE, async (t) => {
  const { srv } = umgebung;
  t.after(() => srv.stoeren.aufheben());
  await srv.uhr.anhalten();
  const annahme = await halteDatenbankAn(t, srv, ANNAHME_DER_MELDUNG);

  const anruf = telnyxMeldetAnruf(srv);
  await annahme.erreicht(t);
  await srv.stoeren.haengend(/./);
  await srv.uhr.vorstellen(13_500);
  const waehrendDerStoerung = await anruf;
  await srv.stoeren.aufheben();
  await annahme.beheben();

  assert.equal(waehrendDerStoerung.status, HTTP_OK);
  assert.ok(waehrendDerStoerung.typ.startsWith("text/xml"), `Telnyx erkennt die Ansage nur als text/xml, Content-Type war: "${waehrendDerStoerung.typ}"`);
  assert.ok(waehrendDerStoerung.texml.includes(STOERUNGSANSAGE), `der Anrufer soll „${STOERUNGSANSAGE}“ hören, bekommen:\n${waehrendDerStoerung.texml}`);
  assert.match(waehrendDerStoerung.texml, /<Hangup\/>/);
  assert.deepEqual(await anrufe(srv), []);

  const danach = await telnyxMeldetAnruf(srv);
  assert.match(danach.texml, /<Dial\b/, `erwartet wird die Annahme, bekommen:\n${danach.texml}`);
  assert.deepEqual(await anrufe(srv), [{ direction: "inbound", from_e164: ANRUF.from, to_e164: NUMMER }]);
});
