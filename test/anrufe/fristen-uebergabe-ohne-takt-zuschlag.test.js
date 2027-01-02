import { test, after } from "node:test";
import assert from "node:assert/strict";
import { BASE_ENV, TELNYX_TEST_SIGNATURE_HEADERS } from "../helpers.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { sitzungsSperre } from "../gemeinsam/sitzungs-sperre.js";
import { aufraeumenVormerken, vorlage } from "../testdatenbank.js";
import { poolAufTestdatenbank, serverImportieren, zwischenAusleihen } from "../abrechnung/server-mit-testdatenbank.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const MANDANT = "t_uebergabe_ohne_zuschlag";
const ANRUF = "call_uebergabe_ohne_zuschlag";
const ZEITGRENZE_MS = 120_000;
const STANDARD_TAKT_MS = "15000";
const EL_BINDING_AFTER_ANSWER_MS = 8000;
const ANGENOMMEN = "in-progress";

Object.assign(process.env, BASE_ENV, pgSpeicherUmgebung("postgres://uebergabe-ohne-zuschlag-attrappe.invalid/hermes"), {
  SESSION_SECRET: "uebergabe-ohne-zuschlag-signierwert",
  TELNYX_API_KEY: "KEYtest-uebergabe-ohne-zuschlag",
  TELNYX_API_BASE: "https://telnyx.uebergabe-ohne-zuschlag.invalid",
  TELNYX_ACCOUNT_SID: "AC_uebergabe_ohne_zuschlag",
  FRISTEN_TAKT_MS: STANDARD_TAKT_MS,
});
const { jetztMs, offeneArbeitAbwarten } = await import("../../src/utils/eingang.ts");
const { steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");

let store = null;
const anlegen = aufraeumenVormerken(() => store);
const sitzung = await anlegen(await vorlage("leer", async () => {}, []));
await sitzung.exec(`CREATE ROLE uebergabe_ohne_zuschlag_app NOSUPERUSER NOBYPASSRLS CREATEROLE;
  GRANT CREATE, USAGE ON SCHEMA public TO uebergabe_ohne_zuschlag_app;
  SET ROLE uebergabe_ohne_zuschlag_app;`);
const ausleihen = sitzungsSperre();
poolAufTestdatenbank(sitzung, { ausleihen });
const db = zwischenAusleihen(sitzung, ausleihen);

const imMandanten = (anweisung, parameter = []) =>
  db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    return (await tx.query(anweisung, parameter)).rows;
  });

store = await import("../../src/store/eingang.ts");
await store.oeffneSpeicher();
const { legeMandantAn, legeNummernAn } = await import("../pg-helpers.js");
await legeMandantAn(db, MANDANT, { kycLevel: "card", ownerName: "Uebergabe Ohne Zuschlag", ...kontingentSaat() });
await db.query("SELECT set_config('app.current_tenant', '', false)");
await db.transaction((tx) =>
  legeNummernAn(tx, {
    numbers: [{
      id: "num_uebergabe_ohne_zuschlag",
      tenantId: MANDANT,
      e164: "+4915799990072",
      provider: "telnyx",
      status: "active",
      providerNumberId: "pnum_uebergabe_ohne_zuschlag",
      country: "DE",
    }],
  }),
);
const server = await serverImportieren();
after(() => {
  server.closeAllConnections();
  server.close();
});

const UEBERGABE_FRIST_SQL = "SELECT faellig_um AS frist FROM anruf_frist WHERE call_id = $1 AND art = 'uebergabe'";

test("Kriterium: die Uebergabe-Frist eines angenommenen Beins steht genau 8 Sekunden nach der Annahme, ohne Zuschlag des Boot-Takts", { timeout: ZEITGRENZE_MS }, async () => {
  await imMandanten(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, provider, max_duration_s,
       twilio_sid, cost_profile)
     VALUES ($1, $2, $3, 'inbound', 'active', now()::text, to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
       'telnyx', 600, 'CA_uebergabe_ohne_zuschlag', 'telnyx_inbound_el_convai')`,
    [ANRUF, MANDANT, `tok_${ANRUF}`],
  );
  steuereTestUhr({ art: "anhalten" });
  const angenommenMs = jetztMs();
  const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/voice/el-bein?callId=${ANRUF}`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ CallStatus: ANGENOMMEN }),
  });
  assert.equal(antwort.status, 200);
  await offeneArbeitAbwarten();

  const fristen = await imMandanten(UEBERGABE_FRIST_SQL, [ANRUF]);
  assert.deepEqual(
    fristen.map(({ frist }) => new Date(frist).toISOString()),
    [new Date(angenommenMs + EL_BINDING_AFTER_ANSWER_MS).toISOString()],
  );
});
