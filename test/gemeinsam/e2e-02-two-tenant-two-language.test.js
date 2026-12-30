import { test } from "node:test";
import assert from "node:assert/strict";
import { postTelnyxIncoming, postElRueckfall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { kontingentSaat } from "./kontingent-saat.js";
import { gesprocheneSaetze, inhaberVon } from "../helpers/gesprochene-saetze.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { LOCALES } from "../../src/i18n/locales.ts";

const DID_A = "+4915100000101";
const DID_B = "+12025550101";
const EINSTELLUNGSSPRACHE_B = "fr";
const INHABER_B = "Jörg Müller";

const KUNDEN_AKTIV = [{ text: "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = ANY($1)", werte: [["t_a_de", "t_b_en"]] }];

function twoTenantSeed() {
  const s = {
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      { id: "t_a_de", status: "active", firstName: "Anna", ownerName: "Anna A", ...kontingentSaat() },
      { id: "t_b_en", status: "active", firstName: "Jörg", ownerName: INHABER_B, ...kontingentSaat() },
    ],
    numbers: [],
  };
  s.numbers.push({
    id: "num_owner",
    e164: "+4915199999999",
    tenantId: BOOTSTRAP_TENANT_ID,
    provider: "telnyx",
    status: "active",
    providerNumberId: null,
  });
  s.numbers.push(
    { id: "num_a", e164: DID_A, tenantId: "t_a_de", provider: "telnyx", status: "active", providerNumberId: null },
    { id: "num_b", e164: DID_B, tenantId: "t_b_en", provider: "telnyx", status: "active", providerNumberId: null },
  );
  return s;
}

test("Inbound-Greeting - Tenant A (Einstellung de) und Tenant B (Einstellung fr) sprechen englisch, die Einstellung wirkt nicht, und Umlaute im Namen kommen als UTF-8 an (ex E2E-02, Issue #5986 Kriterium 7)", async () => {
  const srv = await starteHermesAufTestdatenbank({ seed: twoTenantSeed(), vorStart: KUNDEN_AKTIV });
  try {
    const [resA, resB] = await Promise.all([
      postTelnyxIncoming(srv, { to: DID_A, callSid: "CAe2e02a" }),
      postTelnyxIncoming(srv, { to: DID_B, callSid: "CAe2e02b" }),
    ]);
    assert.equal(resA.status, 200);
    assert.equal(resB.status, 200);
    assert.match(await resA.text(), /<Dial/);
    assert.match(await resB.text(), /<Dial/);
    const { calls } = await srv.leseSpeicher();
    const callIdVon = (sid) => calls.find((call) => call.twilioSid === sid).id;
    const xmlA = await (await postElRueckfall(srv, { callId: callIdVon("CAe2e02a") })).text();
    const ansageB = await postElRueckfall(srv, { callId: callIdVon("CAe2e02b") });
    const xmlB = await ansageB.text();
    const inhaberA = await inhaberVon(srv, "t_a_de");
    const inhaberB = await inhaberVon(srv, "t_b_en");
    assert.ok(
      gesprocheneSaetze(xmlA).includes(LOCALES.en.inboundFehlersatz(inhaberA)),
      `Tenant A (Einstellung de) startet eingehend auf Englisch: ${xmlA}`,
    );
    assert.ok(
      gesprocheneSaetze(xmlB).includes(LOCALES.en.inboundFehlersatz(inhaberB)),
      `Tenant B (Einstellung ${EINSTELLUNGSSPRACHE_B}) startet eingehend auf Englisch: ${xmlB}`,
    );
    assert.ok(
      !gesprocheneSaetze(xmlB).includes(LOCALES[EINSTELLUNGSSPRACHE_B].inboundFehlersatz(inhaberB)),
      `Einstellung ${EINSTELLUNGSSPRACHE_B} wirkt bei eingehenden Anrufen nicht (war "${xmlB}")`,
    );
    assert.ok(gesprocheneSaetze(xmlB).join(" ").includes(INHABER_B), `die Ansage nennt den Namen mit echten Umlauten: ${xmlB}`);
    assert.match(ansageB.headers.get("content-type"), /charset=utf-8/i);
    assert.match(xmlB, /<\/Response>\s*$/, "die Ansage kommt vollstaendig an, eine in Zeichen gezaehlte content-length schnitte das Ende ab");
    assert.equal(Number(ansageB.headers.get("content-length")), Buffer.byteLength(xmlB, "utf8"), "content-length zaehlt Bytes, nicht Zeichen");
  } finally {
    await srv.stop();
  }
});
