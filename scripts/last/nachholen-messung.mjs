// Wegwerf-Messung, nie mergen: Werden bezahlte, noch gesperrte Käufer von selbst frei?
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as warte } from "node:timers/promises";
import { promisify } from "node:util";

import pg from "pg";

import { serverName } from "./nachbau-container.mjs";

const fuehreAus = promisify(execFile);
const TAKT_MS = 5000;
const HOECHSTENS_MS = 50 * 60_000;
const SQL = `SELECT a.email, t.id AS tenant, t.status, t.abo_zustand, t.stripe_customer_id AS kunde, t.stripe_subscription_id AS abo,
  s.gemeldet_am, s.gelesen_am, s.versuche::int, s.naechster_versuch_am,
  (SELECT count(*)::int FROM number n WHERE n.tenant_id = t.id) AS nummern,
  (SELECT count(*)::int FROM number n WHERE n.tenant_id = t.id AND n.status = 'active' AND n.e164 IS NOT NULL) AS aktive_nummern
  FROM tenant t JOIN account a ON a.tenant_id = t.id LEFT JOIN stripe_kunde_abgleich s ON s.kunde = t.stripe_customer_id
  WHERE a.email LIKE 'k6-%'`;

export function starteBeobachtung(aufbau) {
  const beginnMs = Date.now();
  const kunden = new Map();
  const verlauf = [];
  const fehler = [];
  let lastFertig = false;
  let abbruch = false;
  const lauf = (async () => {
    const db = new pg.Client({ connectionString: aufbau.datenbank });
    db.on("error", (e) => fehler.push(e.message));
    await db.connect();
    for (;;) {
      const um = Date.now();
      try {
        const { rows } = await db.query(SQL);
        for (const r of rows) {
          const k = kunden.get(r.tenant) ?? { gesehenUm: um, hoechsteVersuche: 0 };
          Object.assign(k, r, { hoechsteVersuche: Math.max(k.hoechsteVersuche, r.versuche ?? 0) });
          if (r.status === "active") k.freiUm ??= um;
          if (r.aktive_nummern > 0) k.nummerUm ??= um;
          kunden.set(r.tenant, k);
        }
        verlauf.push({ um, konten: rows.length, frei: rows.filter((r) => r.status === "active").length, mitNummer: rows.filter((r) => r.aktive_nummern > 0).length, offen: rows.filter((r) => r.versuche > 0).length });
        const fertig = rows.length > 0 && rows.every((r) => r.status === "active" && r.aktive_nummern > 0);
        if (abbruch || (lastFertig && fertig) || um - beginnMs > HOECHSTENS_MS) break;
      } catch (e) {
        fehler.push(e.message);
        if (abbruch || fehler.length > 20 || um - beginnMs > HOECHSTENS_MS) break;
      }
      await warte(TAKT_MS);
    }
    await db.end();
  })();
  return {
    async beende() { lastFertig = true; await lauf; return { beginnMs, verlauf, fehler, kunden: [...kunden.values()] }; },
    brichAb() { abbruch = true; },
  };
}

async function vomErsatz(aufbau, pfad) {
  const antwort = await fetch(`${aufbau.ersatz}${pfad}`, { headers: { authorization: `Bearer ${aufbau.ersatzZugang}` } });
  return antwort.json();
}

export async function legeAb(aufbau, { ergebnisse, beobachtet, belege }) {
  const ordner = join(ergebnisse, "nachholen");
  mkdirSync(ordner, { recursive: true });
  const schreibe = (name, wert) => writeFileSync(join(ordner, name), typeof wert === "string" ? wert : JSON.stringify(wert));
  schreibe("beobachtet.json", beobachtet);
  schreibe("belege.json", belege);
  for (let n = 1; n <= aufbau.groesse.server.anzahl; n += 1) {
    const { stdout, stderr } = await fuehreAus("docker", ["logs", "--timestamps", serverName(aufbau.kennung, n)], { maxBuffer: 1024 ** 3 });
    schreibe(`server-${n}.log`, `${stdout}\n${stderr}`);
  }
  const abos = await vomErsatz(aufbau, "/v1/subscriptions?status=all&limit=100").catch((e) => ({ fehler: e.message }));
  schreibe("stripe-abos.json", { fehler: abos.fehler ?? abos.error, hatMehr: abos.has_more, abos: abos.data?.map(({ id, customer, status }) => ({ id, customer, status })) });
  const nummern = [];
  for (let seite = 1; seite <= 60; seite += 1) {
    const { data = [] } = await vomErsatz(aufbau, `/v2/phone_numbers?page[size]=250&page[number]=${seite}`);
    nummern.push(...data.map((e) => e.phone_number));
    if (data.length === 0) break;
  }
  schreibe("telnyx-nummern.json", nummern);
}
