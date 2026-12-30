import assert from "node:assert/strict";
import test from "node:test";

import { EL_INBOUND_ACCESS_BOOT_ENV, seedState, EL_OUTBOUND_BOOT_ENV } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannMandantenUmgebung, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const KUNDEN = ["t_el_ein", "t_el_ein_2", "t_el_ein_3"];
const [KUNDE] = KUNDEN;
const nummerVon = (kunde) => `+1202555${2100 + KUNDEN.indexOf(kunde)}`;
const EL_PLAETZE = 6;
const AUFTRAG = "Tisch fuer zwei reservieren (ElevenLabs eingehend)";
const anruferVon = (nummer) => `+1202555${String(7100 + nummer).padStart(4, "0")}`;
const zielVon = (nummer) => `+1202555${String(5100 + nummer).padStart(4, "0")}`;

const seed = () =>
  seedState({
    tenants: KUNDEN.map((id) => ({ id, status: "active", kycLevel: "card", ownerName: "Eve Example", country: "US", ...kontingentSaat() })),
    numbers: KUNDEN.map((tenantId) => vorspannSeedNummer({ tenantId, nummer: nummerVon(tenantId) })),
    profiles: Object.fromEntries(KUNDEN.map((id) => [id, { maxCallsPerHour: 100 }])),
  });

const rufeAusgehendAn = async (srv, nummer) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Tenant": KUNDE },
    body: JSON.stringify({ to: zielVon(nummer), objective: AUFTRAG, opening_sentence: `Es geht um Folgendes: ${AUFTRAG}.` }),
  });

const nimmEingehendAn = (srv, nummer) =>
  abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
    method: "POST",
    body: new URLSearchParams({ CallSid: `CAelein${nummer}`, From: anruferVon(nummer), To: nummerVon(KUNDEN[nummer % KUNDEN.length]) }),
  });

test("Eingehend ElevenLabs: sechs ueber /voice/incoming angenommene ElevenLabs-Anrufe dreier Kunden fuellen die ElevenLabs-Plaetze, der naechste ausgehende ElevenLabs-Anruf wartet mit dialing", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    env: {
      ...EL_INBOUND_ACCESS_BOOT_ENV,
      ...EL_OUTBOUND_BOOT_ENV,
      ...vorspannMandantenUmgebung(KUNDEN),
      ELEVENLABS_INBOUND_ENABLED: "true",
      ELEVENLABS_AGENT_ID: "agent_el_ein",
      ELEVENLABS_API_KEY: "el-ein-schluessel",
    },
    seed: seed(),
    vorStart: [{ text: "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = ANY($1)", werte: [KUNDEN] }],
  });
  try {
    assert.equal((await rufeAusgehendAn(srv, 0)).status, HTTP_OK);
    for (let nummer = 1; nummer <= EL_PLAETZE; nummer += 1) assert.equal((await nimmEingehendAn(srv, nummer)).status, HTTP_OK);
    const stand = await srv.warteBis(t, async () => {
      const zustand = await srv.leseSpeicher();
      return zustand.calls.filter((call) => call.direction === "inbound").length >= EL_PLAETZE && zustand;
    });
    assert.ok(stand.calls.filter((call) => call.direction === "inbound").every((call) => call.costProfile === "telnyx_inbound_el_convai"));
    const wartend = await rufeAusgehendAn(srv, 1);
    assert.equal(wartend.status, HTTP_OK);
    const koerper = await wartend.json();
    assert.equal(koerper.status, "dialing");
    assert.equal(koerper.deduplicated, false);
    const warteAnruf = (await srv.leseSpeicher()).calls.find((call) => call.id === koerper.callId);
    assert.equal(warteAnruf.status, "active");
    assert.equal(warteAnruf.callControlId, null);
  } finally {
    await srv.stop();
  }
});
