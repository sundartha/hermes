import assert from "node:assert/strict";
import { test } from "node:test";

import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { makeTelnyxSigner, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const KUNDEN = 4;
const TELNYX_PLAETZE = 3;
const WAHL_PFAD = "/v2/calls";
const WARTEPLATZ_SQL = "SELECT count(*)::int AS anzahl FROM leitungsplatz WHERE call_id = $1 AND anbieter = 'warteschlange'";
const warteplaetze = async (srv, callId) => {
  const { rows } = await srv.sql(WARTEPLATZ_SQL, [callId]);
  return rows[0].anzahl;
};
const kundeVon = (index) => `t_telnyx_voll_${index}`;
const absenderVon = (index) => `+1202555${String(3100 + index).padStart(4, "0")}`;
const zielVon = (nummer) => `+1202555${String(6100 + nummer).padStart(4, "0")}`;

function seedKunden() {
  const indizes = Array.from({ length: KUNDEN }, (_, index) => index);
  return seedState({
    tenants: indizes.map((index) => ({
      id: kundeVon(index),
      status: "active",
      kycLevel: "card",
      ownerName: "Eve Example",
      country: "US",
      ...kontingentSaat(),
    })),
    numbers: indizes.map((index) => ({
      id: `num_telnyx_voll_${index}`,
      e164: absenderVon(index),
      tenantId: kundeVon(index),
      provider: "telnyx",
      status: "active",
      providerNumberId: null,
      providerAgentPhoneNumberId: `phnum_telnyx_voll_${index}`,
    })),
    profiles: Object.fromEntries(indizes.map((index) => [kundeVon(index), { maxCallsPerHour: 100 }])),
  });
}

async function rufeAn(srv, index, ziel) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Tenant": kundeVon(index) },
    body: JSON.stringify({
      to: ziel,
      objective: "Tisch fuer zwei reservieren (Telnyx voll)",
      opening_sentence: "Es geht um Folgendes: Tisch fuer zwei reservieren (Telnyx voll).",
    }),
  });
  return { status: res.status, body: await res.json() };
}

test("Anrufstart: mit TELNYX_PLAETZE=3 und Reserve 0 werden 3 Anrufe gewaehlt, der vierte antwortet 200 dialing und wartet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await starteAttrappe();
  const kunden = Array.from({ length: KUNDEN }, (_, index) => kundeVon(index));
  const env = {
    ...vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "telnyxvoll" }),
    ...vorspannMandantenUmgebung(kunden),
    TELNYX_PLAETZE: String(TELNYX_PLAETZE),
    TELNYX_PLAETZE_RESERVE: "0",
  };
  let srv = null;
  try {
    srv = await starteHermesAufTestdatenbank({ env, seed: seedKunden() });
    for (let index = 0; index < TELNYX_PLAETZE; index += 1) {
      const antwort = await rufeAn(srv, index, zielVon(index));
      assert.equal(antwort.status, HTTP_OK, JSON.stringify([index, antwort.body]));
    }
    const wartend = await rufeAn(srv, KUNDEN - 1, zielVon(900));
    assert.equal(wartend.status, HTTP_OK, JSON.stringify(wartend.body));
    assert.equal(wartend.body.status, "dialing");
    assert.ok(wartend.body.callId, JSON.stringify(wartend.body));
    await srv.warteBis(t, async () => (await warteplaetze(srv, wartend.body.callId)) === 1);
    const stand = await srv.warteBis(t, async () => {
      const gelesen = await srv.leseSpeicher();
      return gelesen.calls.length >= KUNDEN && gelesen;
    });
    const gewaehlt = attrappe.pfade.filter((pfad) => pfad === WAHL_PFAD);
    assert.equal(gewaehlt.length, TELNYX_PLAETZE, "der vierte Anruf wartet auf einen freien Telnyx-Platz und wird nicht gewaehlt");
    assert.equal(stand.calls.filter((call) => call.callControlId).length, TELNYX_PLAETZE);
  } finally {
    await srv?.stop();
    await attrappe.close();
  }
});
