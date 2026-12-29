import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { makeTelnyxSigner } from "../helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { warteBis } from "../pg-helpers.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { NEUER_WEG } from "./elevenlabs-waehlt-hermes.js";
import { adminAdresse, mitZweiHermesAufPostgres, postgresVorhanden } from "./hermes-mit-postgres.js";
import { leitungsmeldung, stelleMeldungZu } from "./telnyx-leitung-melden.js";

const ZEITGRENZE = { timeout: 180_000 };
const ZIEL = "+4915112997466";
const ANRUFE_SQL = "SELECT id, from_e164 AS von, call_control_id AS leitung, answered_at IS NOT NULL AS abgehoben FROM call WHERE to_e164 = $1 ORDER BY seq";
const DOPPELSCHUTZ_VORBEI_SQL = "UPDATE call SET started_at = $2 WHERE id = $1";
const ZUORDNUNG_SPERREN_SQL = "LOCK TABLE anrufstart_marker IN EXCLUSIVE MODE";

async function starteNeuenAnruf(srv) {
  const { status, koerper } = await starteAnruf(srv, ZIEL);
  assert.deepEqual({ status, doppelt: koerper.deduplicated === true }, { status: 200, doppelt: false }, JSON.stringify(koerper));
  return koerper.callId;
}

async function gleichzeitigZugestellt(t, adresse, zustellungen) {
  const sperren = await sperrAenderungen(t, adresse);
  const beantwortet = new EventEmitter();
  return mitVerbindung(adresse, async (halter) => {
    await halter.query("BEGIN");
    await halter.query(ZUORDNUNG_SPERREN_SQL);
    let fertig = 0;
    const antworten = zustellungen.map((stelleZu) =>
      stelleZu().finally(() => {
        fertig += 1;
        beantwortet.emit("aenderung");
      }),
    );
    try {
      await warteBis(t, { quellen: [sperren, beantwortet] }, async () => {
        const { sitzungen } = await sperren.lesen();
        return fertig + sitzungen.filter(({ wartet }) => wartet).length >= zustellungen.length;
      });
    } finally {
      await halter.query("COMMIT");
    }
    return Promise.all(antworten);
  });
}

async function mitZweiOffenenAnrufen(t, lauf) {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const signer = makeTelnyxSigner();
  const env = { ...NEUER_WEG, SKIP_TWILIO_SIGNATURE_CHECK: "false", TELNYX_PUBLIC_KEY: signer.publicKeyBase64 };
  await mitZweiHermesAufPostgres(t, { env }, async ({ a, b, db, sql }) => {
    const aelterer = await starteNeuenAnruf(a);
    await sql(DOPPELSCHUTZ_VORBEI_SQL, [aelterer, isoVor(181)]);
    const neuerer = await starteNeuenAnruf(a);
    const anrufe = async () => (await sql(ANRUFE_SQL, [ZIEL])).rows;
    const [{ von }] = await anrufe();
    const zustellung = (srv, angaben) => () => stelleMeldungZu(srv, leitungsmeldung(signer, { von, an: ZIEL, ...angaben }));
    const gleichzeitig = (zustellungen) => gleichzeitigZugestellt(t, adminAdresse(db.adresse), zustellungen);
    await lauf({ a, b, aelterer, neuerer, anrufe, zustellung, gleichzeitig });
  });
}

test("Treffen Klingeln und Abheben derselben Leitung gleichzeitig auf zwei Servern ein, trägt genau der neueste Anruf die Leitung und gilt als abgehoben", ZEITGRENZE, async (t) => {
  await mitZweiOffenenAnrufen(t, async ({ a, b, aelterer, neuerer, anrufe, zustellung, gleichzeitig }) => {
    const antworten = await gleichzeitig([
      zustellung(a, { typ: "call.initiated", leitung: "leitung_1" }),
      zustellung(b, { typ: "call.answered", leitung: "leitung_1" }),
    ]);

    assert.deepEqual(antworten, [200, 200]);
    const staende = (await anrufe()).map(({ id, leitung, abgehoben }) => ({ id, leitung, abgehoben }));
    assert.deepEqual(staende, [
      { id: aelterer, leitung: null, abgehoben: false },
      { id: neuerer, leitung: "leitung_1", abgehoben: true },
    ]);
  });
});

test("Heben zwei Anrufe mit denselben Nummern gleichzeitig auf zwei Servern ab, bekommt jeder Anruf genau eine der beiden Leitungen", ZEITGRENZE, async (t) => {
  await mitZweiOffenenAnrufen(t, async ({ a, b, anrufe, zustellung, gleichzeitig }) => {
    const antworten = await gleichzeitig([
      zustellung(a, { typ: "call.answered", leitung: "leitung_1" }),
      zustellung(b, { typ: "call.answered", leitung: "leitung_2" }),
    ]);

    assert.deepEqual(antworten, [200, 200]);
    const staende = await anrufe();
    assert.deepEqual(staende.map(({ leitung }) => leitung).toSorted(), ["leitung_1", "leitung_2"], "Leitungen an den beiden Anrufen");
    assert.deepEqual(staende.map(({ abgehoben }) => abgehoben), [true, true], "beide Anrufe sind abgehoben");
  });
});
