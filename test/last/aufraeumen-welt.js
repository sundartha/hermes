import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { laufeMitDateien } from "../../scripts/last/lauf.mjs";
import { fuehreStagingLastlaufAus } from "../../scripts/last/staging.mjs";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import {
  befuellteDatenbank,
  gestellterBestand,
  KONTO_SQL,
  MANDANT_SQL,
  verbunden,
} from "./bestand-welt.js";
import { baueErsatz } from "./ersatz-attrappe.js";
import { baueStaging, stelleRenderNach, stelleUhr } from "./staging-welt.js";
import { UMGEBUNG } from "./staging-zugaenge.js";

const ART = "aufraeumen";
const K6_ATTRAPPE = fileURLToPath(new URL("./k6-attrappe-kundenweg.mjs", import.meta.url));
const MINUTE_MS = 60_000;
const START_MS = 1_800_000_000_000;
const EIGENE_MESSUNG_DES_LAUFS = /pg_|application_name/;
const VORGABE_ANRUF = Object.freeze({ richtung: "outbound", status: "completed", vorMinuten: 0 });
const VORGABE_ENDE = Object.freeze({
  status: "completed",
  abgehoben: false,
  klingeltS: 0,
  dauerS: 0,
});
const MIT_ERGEBNIS = Object.freeze({ auswertung: "fertig" });
const VORGABE_BELEG = Object.freeze({ art: "voice_minute", vorMinuten: 0 });
const VORGABE_PLATZ = Object.freeze({
  anbieter: ["telnyx"],
  richtung: "ausgehend",
  ablauf: "infinity",
});
const alsText = (zeitpunkt) =>
  `to_char((${zeitpunkt}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const vorMinutenSql = (stelle) => alsText(`now() - make_interval(mins => ${stelle})`);
const nachBeginnSql = (sekunden) =>
  alsText(`started_at::timestamptz + make_interval(secs => ${sekunden})`);
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at, max_duration_s, provider)
  VALUES ($1, $2, $1, $3, $4, '+4930555000401', '+4915112345678', 'Lastlauf', ${vorMinutenSql("$5")}, 600, 'telnyx')`;
const FAKTOR_SQL = "UPDATE call SET minutenfaktor = $2 WHERE id = $1";
const ENDE_SQL = `UPDATE call SET status = $2, auswertung = $3, objective_achieved = $4, result = $5::jsonb,
  answered_at = CASE WHEN $6::boolean THEN ${nachBeginnSql("$7::int")} END, ended_at = ${nachBeginnSql("$7::int + $8::int")} WHERE id = $1`;
const BELEG_SQL = `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at)
  VALUES ($1, $2, $3, $4, $5, 0, COALESCE((SELECT answered_at FROM call WHERE id = $3), ${vorMinutenSql("$6")}))
  ON CONFLICT (id) DO NOTHING`;
const PLATZ_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um, richtung)
  SELECT $1, anbieter, $2, $4::timestamptz, $5 FROM unnest($3::text[]) AS anbieter`;
const PLATZ_FREI_SQL = "DELETE FROM leitungsplatz WHERE call_id = $1";
const ERGEBNIS_SQL = "UPDATE call SET auswertung = 'fertig' WHERE id = $1";

export const AUSGEHEND = 1;
export const EINGEHEND = 0;
export const OBERGRENZE_MIN = 45;
export const anrufVon = (kunde) => `call_ausfall_${kunde}`;

const mandantVon = (email) => `mandant-${email}`;
const alsMandant = (verbindung, email) =>
  verbindung.query("SELECT set_config('app.current_tenant', $1, false)", [mandantVon(email)]);

async function legeKontoAn(verbindung, email) {
  await alsMandant(verbindung, email);
  await verbindung.query(MANDANT_SQL, [mandantVon(email)]);
  await verbindung.query(KONTO_SQL, [`sub-${email}`, email, mandantVon(email)]);
}

async function buche(verbindung, { email, anruf, minuten, ...eigenes }) {
  const { id = `ue_voice_${anruf}`, art, vorMinuten } = { ...VORGABE_BELEG, ...eigenes };
  await alsMandant(verbindung, email);
  await verbindung.query(BELEG_SQL, [id, mandantVon(email), anruf, art, minuten, vorMinuten]);
}

async function belegePlatz(verbindung, { email, anruf, ...eigenes }) {
  const { anbieter, richtung, ablauf } = { ...VORGABE_PLATZ, ...eigenes };
  await verbindung.query(PLATZ_SQL, [anruf, mandantVon(email), anbieter, ablauf, richtung]);
}

async function beende(verbindung, { id, email, gebucht, ergebnis, ...eigenes }) {
  const { status, abgehoben, klingeltS, dauerS } = { ...VORGABE_ENDE, ...eigenes };
  const vorgabe = status === "completed" ? MIT_ERGEBNIS : {};
  const { auswertung, zielErreicht, karte } = ergebnis ?? vorgabe;
  await alsMandant(verbindung, email);
  await verbindung.query(ENDE_SQL, [
    id,
    status,
    auswertung ?? null,
    zielErreicht ?? null,
    karte === undefined ? null : JSON.stringify(karte),
    abgehoben,
    klingeltS,
    dauerS,
  ]);
  if (gebucht !== undefined) await buche(verbindung, { email, anruf: id, minuten: gebucht });
}

async function liefereErgebnis(verbindung, { id, email }) {
  await alsMandant(verbindung, email);
  await verbindung.query(ERGEBNIS_SQL, [id]);
}

async function legeAnrufAn(verbindung, { email, ...eigenes }) {
  const { id, richtung, status, vorMinuten } = { ...VORGABE_ANRUF, ...eigenes };
  await alsMandant(verbindung, email);
  await verbindung.query(ANRUF_SQL, [id, mandantVon(email), richtung, status, vorMinuten]);
  if (eigenes.minutenfaktor) await verbindung.query(FAKTOR_SQL, [id, eigenes.minutenfaktor]);
  if (status !== "active") await beende(verbindung, { ...eigenes, id, email, status });
}

function emailsDerKunden(anfragen) {
  const emails = new Map();
  for (const { iteration, loginHinweis } of anfragen)
    if (iteration !== undefined && loginHinweis !== undefined) emails.set(iteration, loginHinweis);
  return emails;
}

const mitEmail =
  (emails) =>
  ({ kunde, email = emails.get(kunde), ...eigenes }) => ({ email, ...eigenes });

function anrufeInHermes({ protokoll, emails, anrufe, weitere }) {
  const vomKundenweg = protokoll.anrufe
    .filter(({ iteration }) => anrufe[iteration] !== null)
    .map(({ iteration, id, richtung }) => ({
      id,
      email: emails.get(iteration),
      richtung: richtung === "eingehend" ? "inbound" : "outbound",
      ...anrufe[iteration],
    }));
  return [...vomKundenweg, ...weitere.map(mitEmail(emails))];
}

async function schreibeWieHermes(
  verbindung,
  { protokoll, ohneKonto = [], anrufe = {}, weitere = [], belege = [], plaetze = [] },
) {
  const emails = emailsDerKunden(protokoll.anfragen);
  const angelegt = anrufeInHermes({ protokoll, emails, anrufe, weitere });
  const mitKonto = [...emails]
    .filter(([kunde]) => !ohneKonto.includes(kunde))
    .map(([, email]) => email);
  for (const email of new Set([...mitKonto, ...angelegt.map((anruf) => anruf.email)]))
    await legeKontoAn(verbindung, email);
  for (const anruf of angelegt) await legeAnrufAn(verbindung, anruf);
  for (const beleg of belege.map(mitEmail(emails))) await buche(verbindung, beleg);
  for (const platz of plaetze.map(mitEmail(emails))) await belegePlatz(verbindung, platz);
  return { emails, angelegt };
}

function baueDatenbank(db, { nachK6Min, stoerung }) {
  const bestand = gestellterBestand();
  const nachschau = { abfragen: 0 };
  return async (adresse) => {
    const gestellt = await bestand(adresse);
    const verbindung = await verbunden(db.adresse);
    return {
      ...gestellt,
      abfrage: async (text, werte) => {
        if (EIGENE_MESSUNG_DES_LAUFS.test(text)) return gestellt.abfrage(text, werte);
        const minute = nachK6Min();
        if (minute !== undefined) nachschau.abfragen += 1;
        if (minute !== undefined && stoerung({ minute, abfrage: nachschau.abfragen }))
          throw Object.assign(new Error(`Verbindung zu ${adresse} getrennt`), {
            code: "ECONNRESET",
          });
        return verbindung.query(text, werte);
      },
      schliessen: () => verbindung.end(),
    };
  };
}

function baueUhr({ stand, ersatz, beende: beendeFaellige }) {
  const uhr = stelleUhr();
  return {
    ...uhr,
    warten: async (ms) => {
      if (stand.k6EndeMs !== undefined) stand.fehlerquoten.push(ersatz.werte().fehlerquote);
      await uhr.warten(ms);
      if (stand.k6EndeMs !== undefined)
        await beendeFaellige((uhr.jetzt() - stand.k6EndeMs) / MINUTE_MS);
    },
  };
}

function baueK6({ stand, ersatz, verbindung }, fall) {
  const { kunden, faelle, gescheiterteAuflegebefehle, k6Fehler } = fall;
  return async (_befehl, konfiguration) => {
    const protokollDatei = join(neuerTempOrdner(), "protokoll.json");
    const welt = {
      kunden,
      faelle,
      protokoll: protokollDatei,
      token: "mcp-zugriff-aufraeumen",
      eigeneNummer: "+493012345678",
      zusammenfassung: "Tisch reserviert",
    };
    const ergebnis = await laufeMitDateien(
      [process.execPath, K6_ATTRAPPE, JSON.stringify(welt)],
      konfiguration,
    );
    ersatz.lasseAuflegenScheitern(gescheiterteAuflegebefehle);
    const protokoll = JSON.parse(await readFile(protokollDatei, "utf8"));
    Object.assign(stand, await schreibeWieHermes(verbindung, { ...fall, protokoll }), {
      k6EndeMs: stand.uhr.jetzt(),
    });
    if (k6Fehler) throw k6Fehler;
    return ergebnis;
  };
}

export async function laufeAufraeumen(t, eigenes = {}) {
  const fall = {
    kunden: [0, 1, 2],
    faelle: {},
    gescheiterteAuflegebefehle: 3,
    endetNachMin: {},
    ergebnisNachMin: {},
    belegNachMin: {},
    platzFreiNachMin: {},
    ersatz: baueErsatz(),
    stoerung: () => false,
    ...eigenes,
  };
  const db = await befuellteDatenbank(t, []);
  if (!db) return null;
  const { ersatz } = fall;
  const verbindung = await verbunden(db.adresse);
  const stand = { fehlerquoten: [], angelegt: [] };
  const beendeFaellige = async (minute) => {
    for (const anruf of stand.angelegt) {
      if (fall.endetNachMin[anruf.id] <= minute)
        await beende(verbindung, { ...anruf, status: "completed" });
      if (fall.ergebnisNachMin[anruf.id] <= minute) await liefereErgebnis(verbindung, anruf);
      if (fall.belegNachMin[anruf.id] <= minute)
        await buche(verbindung, {
          email: anruf.email,
          anruf: anruf.id,
          minuten: anruf.nachgebucht,
        });
    }
    for (const [anruf, frei] of Object.entries(fall.platzFreiNachMin))
      if (frei <= minute) await verbindung.query(PLATZ_FREI_SQL, [anruf]);
  };
  stand.uhr = baueUhr({ stand, ersatz, beende: beendeFaellige });
  const nachK6Min = () =>
    stand.k6EndeMs === undefined ? undefined : (stand.uhr.jetzt() - stand.k6EndeMs) / MINUTE_MS;
  stelleRenderNach(t, [], { art: ART });
  const stumm = t.mock.method(process.stderr, "write", () => true);
  try {
    const ausgang = await fuehreStagingLastlaufAus({
      umgebung: { ...UMGEBUNG, ART },
      abfrage: baueStaging({ art: ART, ersatz: ersatz.abfrage }),
      oeffneDatenbank: baueDatenbank(db, { nachK6Min, stoerung: fall.stoerung }),
      fuehreAus: baueK6({ stand, ersatz, verbindung }, fall),
      jetztMs: () => START_MS,
      uhr: stand.uhr,
    }).then(
      (lauf) => lauf,
      (fehler) => ({ abbruch: fehler.message }),
    );
    return {
      ...ausgang,
      emails: stand.emails,
      gewartetMin: nachK6Min(),
      fehlerquoten: stand.fehlerquoten,
      fehlerquoteDanach: ersatz.werte().fehlerquote,
    };
  } finally {
    stumm.mock.restore();
    await verbindung.end();
  }
}

export function urteilVon(lauf) {
  assert.equal(lauf.abbruch, undefined, "der Lauf endet mit einem Urteil");
  return lauf.urteil;
}

export function istGruen(lauf) {
  assert.deepEqual(urteilVon(lauf), { gruen: true, gruende: [] });
}

export function einzigerGrund(lauf) {
  const { gruen, gruende } = urteilVon(lauf);
  assert.equal(gruen, false, "der Lauf ist rot");
  assert.equal(
    gruende.length,
    1,
    `der Lauf nennt genau einen Grund, waren: ${gruende.join(" | ")}`,
  );
  return gruende[0];
}

export function nenntGenauDieAnrufe(grund, ids) {
  assert.deepEqual(
    [...new Set(grund.match(/\bcall_\w+/g))].toSorted(),
    ids.toSorted(),
    `der Grund nennt genau die Kennungen der betroffenen Anrufe, war: ${grund}`,
  );
  const ohneKennungen = grund.replace(/\bcall_\w+/g, "");
  assert.match(
    ohneKennungen,
    new RegExp(`(?<!\\d)${ids.length}(?!\\d)`),
    `der Grund nennt ihre Zahl, war: ${grund}`,
  );
}
