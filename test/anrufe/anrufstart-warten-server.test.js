import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { warteBis } from "../pg-helpers.js";
import { mitHermesAufPostgres, mitZweiHermesAufPostgres, neueAnrufe, postgresVorhanden } from "./hermes-mit-postgres.js";
import { makeTelnyxSigner, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const EL_PLAETZE = 4;
const WAHL_PFAD = "/v2/calls";
const DEPLOY_TOKEN = "k5b3a-anrufpause-deploy-token-mindestens-32";
const PAUSE_PFAD = "/intern/anrufpause";
const PLATZ_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  VALUES ($1, 'elevenlabs', $2, now() + interval '1 hour')`;
const PLAETZE_LEEREN_SQL = "DELETE FROM leitungsplatz";
const ANRUF_SQL = `SELECT c.id, c.status, c.failure_reason, c.call_control_id, c.max_duration_s,
  extract(epoch FROM (f.faellig_um - now()))::float8 AS frist_rest_s
  FROM call c LEFT JOIN anruf_frist f ON f.call_id = c.id AND f.art = 'hoechstdauer'`;
const PLATZ_ANZAHL_SQL = "SELECT count(*)::int AS anzahl FROM leitungsplatz WHERE call_id = $1";
const WARTEFRIST_KURZ_MS = "1500";
const WAHL_ABGELEHNT = 422;
const RESERVE_SQL = "SELECT count(*)::int AS anzahl FROM budget_reservierung WHERE call_id = $1";
const KOSTEN_SQL = "SELECT coalesce(sum(cost_eur), 0)::float8 AS eur FROM usage";
const ANRUF_REIHE_SQL = "SELECT id, call_control_id FROM call ORDER BY seq";
const EINEN_PLATZ_FREI_SQL = "DELETE FROM leitungsplatz WHERE call_id = 'voll_0'";
const BUDGET_UMGEBUNG = { MAX_BUDGET_EUR: "10", VOICE_TARIFF_DOMESTIC_CENTS: "20", ALLOWED_COUNTRY_CODES: "*" };
const ZWEI_PLAETZE_FREI_SQL = "DELETE FROM leitungsplatz WHERE call_id IN ('voll_0', 'voll_1')";
const WARTESCHLANGEN = ["memory", "pgboss"];
const SERVER_FRIST_MS = "6000";
const ANRUFSTART_JOBS_SQL = "SELECT state FROM pgboss.job WHERE name = 'anrufstart'";

async function mitWartendemServer(t, { env = {}, wahlAblehnung = null, vorWahl }, lauf) {
  const attrappe = await starteAttrappe(async () => {}, wahlAblehnung, vorWahl);
  t.after(() => attrappe.close());
  const vorspann = vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "wartend" });
  const umgebung = { ...vorspann, HERMES_DEPLOY_TOKEN: DEPLOY_TOKEN, ...env };
  const starts = () => attrappe.pfade.filter((pfad) => pfad === WAHL_PFAD);
  return mitHermesAufPostgres(t, { env: umgebung, aenderungen: true }, (laufzeit) =>
    lauf({ ...laufzeit, starts, bis: (bedingung) => laufzeit.warteBis(t, bedingung) }),
  );
}

async function mitZweiWartendenServern(t, { env = {} }, lauf) {
  const attrappe = await starteAttrappe(async () => {}, null);
  t.after(() => attrappe.close());
  const vorspann = vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "wartend2" });
  const umgebung = { ...vorspann, ...env };
  const starts = () => attrappe.pfade.filter((pfad) => pfad === WAHL_PFAD);
  return mitZweiHermesAufPostgres(t, { env: umgebung }, (laufzeit) =>
    lauf({ ...laufzeit, starts, bis: (bedingung) => warteBis(t, { quellen: [laufzeit.aenderungen] }, bedingung) }),
  );
}

function halteErsteWahl() {
  const zustand = { gehalten: null, abgebrochen: false };
  let freigeben;
  const gehalten = new Promise((fertig) => {
    freigeben = fertig;
  });
  const vorWahl = async (callId, res) => {
    if (zustand.gehalten) return;
    zustand.gehalten = callId;
    res.once("close", () => {
      if (!res.writableEnded) zustand.abgebrochen = true;
    });
    await gehalten;
  };
  return { zustand, vorWahl, freigeben: () => freigeben() };
}

async function fuelleAllePlaetze(sql) {
  for (let index = 0; index < EL_PLAETZE; index += 1) await sql(PLATZ_SQL, [`voll_${index}`, `t_voll_${index}`]);
}

const platzAnzahl = async (sql, callId) => {
  const { rows } = await sql(PLATZ_ANZAHL_SQL, [callId]);
  return rows[0].anzahl;
};
const reserveAnzahl = async (sql, callId) => (await sql(RESERVE_SQL, [callId])).rows[0].anzahl;
const platzFreiBis = (bis, sql, callId) => bis(async () => (await platzAnzahl(sql, callId)) === 0);
const reserveFreiBis = (bis, sql, callId) => bis(async () => (await reserveAnzahl(sql, callId)) === 0);
const kostenEur = async (sql) => (await sql(KOSTEN_SQL)).rows[0].eur;
const anrufe = async (sql) => (await sql(ANRUF_SQL)).rows;
const anrufeBis = (bis, sql, genug) =>
  bis(async () => {
    const zeilen = await anrufe(sql);
    return genug(zeilen) && zeilen;
  });
const gescheitert = (zeilen) => zeilen[0]?.status === "failed";
const einzigerAnruf = async (sql) => {
  const zeilen = await anrufe(sql);
  assert.equal(zeilen.length, 1);
  return zeilen[0];
};

const pause = (srv, an) =>
  abrufMitFrist(`${srv.localUrl}${PAUSE_PFAD}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${DEPLOY_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ an }),
  });

test("K5b-3a: bei belegten Leitungen antwortet place_call sofort mit dialing und waehlt nicht, wird ein Platz frei, wird genau einmal gewaehlt und die Timer zaehlen ab der Wahl", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitWartendemServer(t, {}, async ({ srv, sql, starts, bis }) => {
    await fuelleAllePlaetze(sql);
    const anrufer = neueAnrufe();
    const ziel = anrufer.ziel();
    const antwort = await anrufer.rufeAn(srv, { to: ziel });
    assert.equal(antwort.status, HTTP_OK);
    const koerper = await antwort.json();
    assert.equal(koerper.status, "dialing");
    assert.equal(koerper.deduplicated, false);
    assert.equal(starts().length, 0);
    const doppelt = await (await anrufer.rufeAn(srv, { to: ziel, objective: "anderes Ziel" })).json();
    assert.equal(doppelt.deduplicated, true);
    assert.equal(doppelt.callId, koerper.callId);
    const wartend = await einzigerAnruf(sql);
    assert.equal(wartend.id, koerper.callId);
    assert.equal(wartend.status, "active");
    assert.equal(wartend.call_control_id, null);
    assert.equal(wartend.frist_rest_s, null);

    await sql(PLAETZE_LEEREN_SQL);
    const gewaehlt = await anrufeBis(bis, sql, (zeilen) => zeilen[0]?.call_control_id);
    assert.equal(starts().length, 1);
    assert.equal(gewaehlt[0].call_control_id, `cc_callee_${koerper.callId}`);
    assert.equal(gewaehlt[0].status, "active");
    assert.equal(gewaehlt[0].frist_rest_s, null, "die Hoechstdauer zaehlt weder ab dem Warten noch ab der Wahl, erst ab call.answered");
    assert.equal(await platzAnzahl(sql, koerper.callId), 2);
  });
});

test("K5b-3a: kein Platz bis zum Ende der Frist, der Anruf endet mit klarem Grund, ohne Wahl, ohne Platz", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const env = { ANRUFSTART_WARTEFRIST_MS: WARTEFRIST_KURZ_MS, ...BUDGET_UMGEBUNG };
  await mitWartendemServer(t, { env }, async ({ srv, sql, starts, bis }) => {
    await fuelleAllePlaetze(sql);
    const antwort = await neueAnrufe().rufeAn(srv);
    assert.equal(antwort.status, HTTP_OK);
    const { callId } = await antwort.json();
    assert.equal(await reserveAnzahl(sql, callId), 0, "der wartende Anruf haelt keine Budget-Reserve");
    const ende = await anrufeBis(bis, sql, gescheitert);
    assert.equal(ende[0].failure_reason, "at-capacity:queue-timeout");
    assert.equal(starts().length, 0);
    await platzFreiBis(bis, sql, callId);
    await reserveFreiBis(bis, sql, callId);
    assert.equal(await kostenEur(sql), 0);
  });
});

test("K5b-3a: wird waehrend des Wartens die Anrufpause aktiv, wird nie gewaehlt und der Anruf endet, auch wenn danach ein Platz frei wird", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitWartendemServer(t, { env: BUDGET_UMGEBUNG }, async ({ srv, sql, starts, bis }) => {
    await fuelleAllePlaetze(sql);
    const antwort = await neueAnrufe().rufeAn(srv);
    assert.equal(antwort.status, HTTP_OK);
    const { callId } = await antwort.json();
    assert.equal(await reserveAnzahl(sql, callId), 0, "der wartende Anruf haelt keine Budget-Reserve");
    assert.equal((await pause(srv, true)).status, HTTP_OK);
    const ende = await anrufeBis(bis, sql, gescheitert);
    assert.equal(ende[0].failure_reason, "not-placed:anrufpause");
    await sql(PLAETZE_LEEREN_SQL);
    assert.equal(starts().length, 0);
    await platzFreiBis(bis, sql, callId);
    await reserveFreiBis(bis, sql, callId);
    assert.equal(await kostenEur(sql), 0);
    const nochmal = await neueAnrufe().rufeAn(srv);
    assert.equal(nochmal.status, HTTP_FORBIDDEN);
  });
});

test("K5b-3a: lehnt der Anbieter die Wahl des wartenden Anrufs ab, endet der Anruf und es gibt nie eine zweite Wahl", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitWartendemServer(t, { wahlAblehnung: WAHL_ABGELEHNT }, async ({ srv, sql, starts, bis }) => {
    await fuelleAllePlaetze(sql);
    const antwort = await neueAnrufe().rufeAn(srv);
    assert.equal(antwort.status, HTTP_OK);
    await sql(PLAETZE_LEEREN_SQL);
    const [ende] = await anrufeBis(bis, sql, gescheitert);
    assert.equal(ende.failure_reason, "not-placed:start-422");
    assert.equal(starts().length, 1);
    await platzFreiBis(bis, sql, ende.id);
  });
});

test("K5b-3a: warten zwei Anrufe des Kunden und wird ein einziger Platz frei, wird genau einer genau einmal gewaehlt und der andere erst, wenn ein zweiter Platz frei wird", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitWartendemServer(t, {}, async ({ srv, sql, starts, bis }) => {
    await fuelleAllePlaetze(sql);
    const anrufer = neueAnrufe();
    const erster = await (await anrufer.rufeAn(srv)).json();
    const zweiter = await (await anrufer.rufeAn(srv)).json();
    assert.equal((await anrufe(sql)).length, 2);
    assert.equal(starts().length, 0);

    await sql(EINEN_PLATZ_FREI_SQL);
    await bis(async () => (await sql(ANRUF_REIHE_SQL)).rows.some((zeile) => zeile.call_control_id));
    const reihe = (await sql(ANRUF_REIHE_SQL)).rows;
    const gewaehlt = reihe.filter((zeile) => zeile.call_control_id);
    assert.equal(gewaehlt.length, 1, "ein freier Platz, genau ein gewaehlter Anruf");
    assert.equal(gewaehlt[0].call_control_id, `cc_callee_${gewaehlt[0].id}`);
    assert.ok([erster.callId, zweiter.callId].includes(gewaehlt[0].id));
    assert.equal(starts().length, 1);

    await sql("DELETE FROM leitungsplatz WHERE call_id = 'voll_1'");
    const beide = await bis(async () => {
      const zeilen = (await sql(ANRUF_REIHE_SQL)).rows;
      return zeilen.every((zeile) => zeile.call_control_id) && zeilen;
    });
    for (const zeile of beide) assert.equal(zeile.call_control_id, `cc_callee_${zeile.id}`);
    assert.equal(starts().length, 2, "jeder wartende Anruf wird genau einmal gewaehlt");
  });
});

for (const warteschlange of WARTESCHLANGEN)
  test(`Gleichzeitig (${warteschlange}): werden zwei Plaetze frei, waehlt der zweite wartende Anruf, waehrend die Wahl des ersten noch keine Antwort hat`, { timeout: ZEITGRENZE_MS }, async (t) => {
    if (!postgresVorhanden()) return t.skip("kein Postgres");
    const halt = halteErsteWahl();
    t.after(halt.freigeben);
    const env = { QUEUE_BACKEND: warteschlange, SHUTDOWN_DRAIN_TIMEOUT_MS: SERVER_FRIST_MS };
    await mitWartendemServer(t, { env, vorWahl: halt.vorWahl }, async ({ srv, sql, starts, bis }) => {
      await fuelleAllePlaetze(sql);
      const anrufer = neueAnrufe();
      for (let index = 0; index < 2; index += 1) {
        const antwort = await anrufer.rufeAn(srv);
        assert.equal(antwort.status, HTTP_OK);
        assert.equal((await antwort.json()).status, "dialing");
      }
      assert.equal(starts().length, 0);

      await sql(ZWEI_PLAETZE_FREI_SQL);
      await bis(async () => starts().length >= 2 || halt.zustand.abgebrochen);
      assert.equal(halt.zustand.abgebrochen, false, "der zweite Anruf hat gewartet, bis die Wahl des ersten abgebrochen war");
      assert.equal(starts().length, 2);
      halt.freigeben();
      const beide = await bis(async () => {
        const zeilen = (await sql(ANRUF_REIHE_SQL)).rows;
        return zeilen.every((zeile) => zeile.call_control_id) && zeilen;
      });
      for (const zeile of beide) assert.equal(zeile.call_control_id, `cc_callee_${zeile.id}`);
      assert.equal(starts().length, 2);
    });
  });

test("Gleichzeitig: zwei wartende Anrufe ohne freien Platz enden beide nach der Wartefrist mit demselben Grund, ohne Wahl, ohne Platz", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const env = { ANRUFSTART_WARTEFRIST_MS: WARTEFRIST_KURZ_MS, ...BUDGET_UMGEBUNG };
  await mitWartendemServer(t, { env }, async ({ srv, sql, starts, bis }) => {
    await fuelleAllePlaetze(sql);
    const anrufer = neueAnrufe();
    const ids = [];
    for (let index = 0; index < 2; index += 1) ids.push((await (await anrufer.rufeAn(srv)).json()).callId);
    const ende = await anrufeBis(bis, sql, (zeilen) => zeilen.length === 2 && zeilen.every((zeile) => zeile.status === "failed"));
    for (const zeile of ende) assert.equal(zeile.failure_reason, "at-capacity:queue-timeout");
    assert.equal(starts().length, 0);
    for (const callId of ids) await platzFreiBis(bis, sql, callId);
  });
});

test("Gleichzeitig: wird waehrend des Wartens zweier Anrufe die Anrufpause aktiv, wird keiner gewaehlt und beide enden", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitWartendemServer(t, { env: BUDGET_UMGEBUNG }, async ({ srv, sql, starts, bis }) => {
    await fuelleAllePlaetze(sql);
    const anrufer = neueAnrufe();
    const ids = [];
    for (let index = 0; index < 2; index += 1) ids.push((await (await anrufer.rufeAn(srv)).json()).callId);
    assert.equal((await pause(srv, true)).status, HTTP_OK);
    const ende = await anrufeBis(bis, sql, (zeilen) => zeilen.length === 2 && zeilen.every((zeile) => zeile.status === "failed"));
    for (const zeile of ende) assert.equal(zeile.failure_reason, "not-placed:anrufpause");
    await sql(PLAETZE_LEEREN_SQL);
    for (const callId of ids) await platzFreiBis(bis, sql, callId);
    assert.equal(starts().length, 0);
  });
});

for (const warteschlange of WARTESCHLANGEN)
  test(`Gleichzeitig (${warteschlange}): zwei Instanzen an einer Datenbank, auf beiden wartet ein Anruf, ein Platz wird frei, genau ein Start`, { timeout: ZEITGRENZE_MS }, async (t) => {
    if (!postgresVorhanden()) return t.skip("kein Postgres");
    await mitZweiWartendenServern(t, { env: { QUEUE_BACKEND: warteschlange } }, async ({ a, b, sql, starts, bis }) => {
      await fuelleAllePlaetze(sql);
      const anrufer = neueAnrufe();
      for (const instanz of [a, b]) {
        const antwort = await anrufer.rufeAn(instanz);
        assert.equal(antwort.status, HTTP_OK);
        assert.equal((await antwort.json()).status, "dialing");
      }
      assert.equal(starts().length, 0);
      await sql(EINEN_PLATZ_FREI_SQL);
      await bis(async () => (await sql(ANRUF_REIHE_SQL)).rows.some((zeile) => zeile.call_control_id));
      const reihe = (await sql(ANRUF_REIHE_SQL)).rows;
      assert.equal(reihe.filter((zeile) => zeile.call_control_id).length, 1);
      assert.equal(starts().length, 1, "ein freier Platz, genau ein Start ueber beide Instanzen");
    });
  });

test("Gleichzeitig (pgboss): SIGTERM einer von zwei Instanzen, waehrend auf beiden Anrufe warten: jeder Anruf endet ohne Wahl mit abschalten oder wird genau einmal gewaehlt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const env = { QUEUE_BACKEND: "pgboss", SHUTDOWN_DRAIN_TIMEOUT_MS: SERVER_FRIST_MS };
  await mitZweiWartendenServern(t, { env }, async ({ a, b, sql, starts, bis }) => {
    await fuelleAllePlaetze(sql);
    const anrufer = neueAnrufe();
    const ids = [];
    for (const instanz of [a, b]) ids.push((await (await anrufer.rufeAn(instanz)).json()).callId);
    await bis(async () => {
      const { rows } = await sql(ANRUFSTART_JOBS_SQL);
      return rows.length === 2 && rows.every((zeile) => zeile.state === "active");
    });
    const beendet = new Promise((fertig) => a.child.once("exit", fertig));
    a.child.kill("SIGTERM");
    await beendet;
    assert.equal(starts().length, 0);

    await sql(ZWEI_PLAETZE_FREI_SQL);
    const ende = await bis(async () => {
      const zeilen = (await sql(ANRUF_SQL)).rows;
      return zeilen.every((zeile) => zeile.call_control_id || zeile.status === "failed") && zeilen;
    });
    const abgeschaltet = ende.filter((zeile) => zeile.status === "failed");
    const gewaehlt = ende.filter((zeile) => zeile.call_control_id);
    for (const zeile of abgeschaltet) {
      assert.equal(zeile.failure_reason, "not-placed:abschalten");
      assert.equal(zeile.call_control_id, null);
    }
    for (const zeile of gewaehlt) assert.equal(zeile.call_control_id, `cc_callee_${zeile.id}`);
    assert.equal(abgeschaltet.length + gewaehlt.length, ids.length);
    assert.equal(starts().length, gewaehlt.length, "jeder nicht abgeschaltete Anruf wird genau einmal gewaehlt");
  });
});
