import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { after, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STDIN_FUER_ELTERNWAECHTER } from "../gemeinsam/elternwaechter.mjs";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { BASE_ENV, ROOT, elFakeFuerStart } from "../helpers.js";
import { MANDANT_A, abzugMit, warteBis, zahlungsUmgebung } from "./nachbuchlauf-hilfen.js";

const HTTP_OK = 200;
const FRIST_MS = 30_000;
const BEREIT = /laeuft auf http:\/\/localhost:(\d+)/;
const KIND_SKRIPT = "test/abrechnung/hermes-aus-datenbankabzug-kind.js";
const BETREIBER = "betreiber@vormerkung.invalid";
const MARKE_STOERUNG_SQL = `CREATE TRIGGER marke_weg BEFORE UPDATE ON usage_event
  FOR EACH ROW WHEN (NEW.stripe_meter_sent AND NOT OLD.stripe_meter_sent) EXECUTE FUNCTION schreiben_weg()`;
const MARKE_HEILUNG_SQL = "DROP TRIGGER marke_weg ON usage_event";
const ZEILEN_SQL = `SELECT id, stripe_meter_sent AS gesendet, meter_schluessel AS schluessel
  FROM usage_event WHERE tenant_id = $1 AND id LIKE 'ue_neustart_%' ORDER BY id`;
const KONTO_FREIGEBEN_SQL = "UPDATE tenant SET status = 'active' WHERE id IN (SELECT tenant_id FROM account)";
const ALTES = "ue_neustart_a";
const NEUES = "ue_neustart_b";
const SCHLUESSEL_ALT = `meter_${MANDANT_A}_voice_minute_${ALTES}`;
const SCHLUESSEL_NEU = `meter_${MANDANT_A}_voice_minute_${NEUES}`;

const meterAnfragen = [];

const aussenwelt = http.createServer((anfrage, antwort) => {
  let koerper = "";
  anfrage.on("data", (teil) => {
    koerper += teil;
  });
  anfrage.on("end", () => {
    if (anfrage.url === "/v1/billing/meter_events") {
      meterAnfragen.push({
        schluessel: anfrage.headers["idempotency-key"],
        menge: new URLSearchParams(koerper).get("payload[value]"),
      });
    }
    const user = { id: "vormerkung-betreiber", email: BETREIBER, email_verified: true };
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end(JSON.stringify(anfrage.url === "/user_management/authenticate" ? { user } : {}));
  });
});
aussenwelt.listen(0, "127.0.0.1");
await once(aussenwelt, "listening");
after(() => {
  aussenwelt.closeAllConnections();
  aussenwelt.close();
});
const AUSSENWELT = `http://127.0.0.1:${aussenwelt.address().port}`;

const ereignis = (id, menge) => ({ id, tenantId: MANDANT_A, kind: "voice_minute", quantity: menge, costCents: menge });

async function beende(kind) {
  if (kind.exitCode !== null || kind.signalCode !== null) return;
  const beendet = once(kind, "exit");
  kind.kill("SIGTERM");
  await beendet;
}

async function auftragAn(kind, auftrag) {
  const antwort = once(kind, "message", { signal: AbortSignal.timeout(FRIST_MS) });
  kind.send(auftrag);
  const [{ ergebnis, fehler }] = await antwort;
  assert.equal(fehler, undefined);
  return ergebnis;
}

const cookiesAus = (antwort) => antwort.headers.getSetCookie().map((zeile) => zeile.split(";")[0]);

async function anmelden(basis) {
  const start = await abrufMitFrist(`${basis}/auth/login`, { redirect: "manual" });
  const weiterleitung = new URL(start.headers.get("location"));
  const state = weiterleitung.searchParams.get("state");
  const rueckruf = await abrufMitFrist(`${basis}/auth/callback?code=vormerkung&state=${encodeURIComponent(state)}`, {
    headers: { cookie: cookiesAus(start).join("; ") },
    redirect: "manual",
  });
  return cookiesAus(rueckruf).find((cookie) => cookie.startsWith("__Host-session="));
}

async function instanz(t, { ordner, abzug }) {
  const umgebung = pgStartUmgebung(
    "postgres://vormerkung.invalid/hermes",
    zahlungsUmgebung({
      DATA_DIR: ordner,
      STRIPE_API_BASE: AUSSENWELT,
      WORKOS_API_BASE: AUSSENWELT,
      SESSION_SECRET: "vormerkung-test-signierwert",
      ADMIN_EMAILS: BETREIBER,
      BILLING_FLUSH_EPOCH: "2000-01-01T00:00:00.000Z",
    }),
  );
  const kind = spawn(process.execPath, [KIND_SKRIPT, abzug], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, ...elFakeFuerStart(umgebung) }),
    stdio: [STDIN_FUER_ELTERNWAECHTER, "pipe", "pipe", "ipc"],
  });
  t.after(() => beende(kind));
  let text = "";
  const sammeln = (teil) => {
    text += teil;
  };
  kind.stdout.on("data", sammeln);
  kind.stderr.on("data", sammeln);
  await warteBis(() => {
    assert.equal(kind.exitCode, null, text);
    return BEREIT.test(text);
  }, () => text);
  const basis = `http://127.0.0.1:${BEREIT.exec(text)[1]}`;
  const sitzung = await anmelden(basis);
  await auftragAn(kind, { art: "fuehreAus", text: KONTO_FREIGEBEN_SQL });
  return {
    lauf: async () => {
      meterAnfragen.length = 0;
      const antwort = await abrufMitFrist(`${basis}/api/billing/flush-meters`, { method: "POST", headers: { cookie: sitzung } });
      assert.equal(antwort.status, HTTP_OK);
      return antwort.json();
    },
    zeilen: () => auftragAn(kind, { art: "lies", mandant: MANDANT_A, text: ZEILEN_SQL, werte: [MANDANT_A] }),
    fuehreAus: (sql) => auftragAn(kind, { art: "fuehreAus", text: sql }),
    zieheAb: () => auftragAn(kind, { art: "zieheAb", ziel: abzug }),
    hartBeenden: () => beende(kind),
  };
}

test("Nach gescheiterter Gesendet-Marke und hartem Neustart geht das alte Bündel mit gleichem Schlüssel und gleicher Menge raus, das neue Ereignis getrennt", async (t) => {
  const abzug = await abzugMit(({ speicher }) => {
    speicher.recordUsageEvent(ereignis(ALTES, 2));
  }, { stoerung: MARKE_STOERUNG_SQL });
  const alt = await instanz(t, abzug);

  assert.deepEqual(await alt.lauf(), { sent: 0, failed: 1, skipped: 0, skipReason: null });
  assert.deepEqual(meterAnfragen, [{ schluessel: SCHLUESSEL_ALT, menge: "2" }]);

  await alt.fuehreAus(MARKE_HEILUNG_SQL);
  await alt.fuehreAus(`SELECT set_config('app.current_tenant', '${MANDANT_A}', false);
    INSERT INTO usage_event (id, tenant_id, kind, quantity, cost_cents, occurred_at)
    VALUES ('${NEUES}', '${MANDANT_A}', 'voice_minute', 7, 7, '2026-11-01T00:00:00.000Z')`);
  await alt.zieheAb();
  await alt.hartBeenden();
  const neu = await instanz(t, abzug);

  assert.deepEqual(await neu.lauf(), { sent: 2, failed: 0, skipped: 0, skipReason: null });
  assert.deepEqual(
    [...meterAnfragen].sort((a, b) => a.schluessel.localeCompare(b.schluessel)),
    [{ schluessel: SCHLUESSEL_ALT, menge: "2" }, { schluessel: SCHLUESSEL_NEU, menge: "7" }],
  );
  assert.deepEqual(await neu.zeilen(), [
    { id: ALTES, gesendet: true, schluessel: SCHLUESSEL_ALT },
    { id: NEUES, gesendet: true, schluessel: SCHLUESSEL_NEU },
  ]);
});
