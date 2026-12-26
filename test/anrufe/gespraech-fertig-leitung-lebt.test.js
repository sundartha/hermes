import { test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { makeTelnyxSigner, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { CONVERSATION_DONE_WITH_ANALYSIS } from "../fixtures/elevenlabs-conversations.js";
import { ENDE_SQL, LEBT, calleeVon, elVon, nachfrageUmgebung, starteTelnyxUndElevenLabs } from "./leitung-nachfrage-attrappe.js";

const ZEITGRENZE = { timeout: 120_000 };
const TAKT_MS = 50;
const NACHFRAGE_ABSTAND_MS = 61_000;
const VOR_40_MINUTEN_S = 2_400;
const HOECHSTDAUER_S = 36_000;
const ANRUF = "call_9011_gespraech_fertig";
const STUNDENABGLEICH_LIEF = "[abgleich] stripe";

test("Ein Anruf läuft weiter, solange seine Leitung laut Telnyx lebt, auch wenn ElevenLabs das Gespräch schon als fertig meldet und der stündliche Abgleich gelaufen ist", ZEITGRENZE, async (t) => {
  const attrappe = await starteTelnyxUndElevenLabs({ gespraech: () => CONVERSATION_DONE_WITH_ANALYSIS });
  attrappe.antworte(calleeVon(ANRUF), LEBT);
  let srv;
  try {
    srv = await starteHermesAufPglite({
      env: {
        ...nachfrageUmgebung({ attrappe, signer: makeTelnyxSigner(), kennung: "9011_fertig", taktMs: TAKT_MS }),
        SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
      },
      seed: seedState({
        calls: [
          seedCall({
            id: ANRUF,
            provider: "telnyx",
            costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
            status: "active",
            callControlId: calleeVon(ANRUF),
            elCallControlId: elVon(ANRUF),
            elevenlabsConversationId: "conv_9011_gespraech_fertig",
            startedAt: isoVor(VOR_40_MINUTEN_S),
            answeredAt: isoVor(VOR_40_MINUTEN_S),
            bridgedAt: isoVor(VOR_40_MINUTEN_S),
            maxDurationS: HOECHSTDAUER_S,
          }),
        ],
      }),
    });
    const lies = async () => (await srv.sql(ENDE_SQL, [ANRUF])).rows[0];
    const gefragtOderBeendet = (anzahl) =>
      srv.warteBis(t, async () => srv.stdout.includes(STUNDENABGLEICH_LIEF) && (attrappe.gefragt(calleeVon(ANRUF)) >= anzahl || (await lies()).ended_at !== null));

    await gefragtOderBeendet(1);
    await uhrVorstellen(srv, NACHFRAGE_ABSTAND_MS);
    await gefragtOderBeendet(2);

    const { status, ended_at: ende, buchungen } = await lies();
    assert.deepEqual(
      { status, ende, buchungen },
      { status: "active", ende: null, buchungen: 0 },
      "nur Telnyx entscheidet, ob ein Anruf vorbei ist: Die Leitung lebt, also darf Hermes ihn weder beenden noch abrechnen",
    );
    assert.equal(attrappe.aufgelegt(calleeVon(ANRUF)), 0, "der Angerufene darf nicht aus dem Gespräch geworfen werden");
  } finally {
    await srv?.stop();
    await attrappe.close();
  }
});
