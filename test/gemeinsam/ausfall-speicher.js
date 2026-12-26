import { legeAnrufeAn, makePgStoreMitSperre, makePgTestStore } from "../pg-helpers.js";

const MARKE_SAEEN_SQL = `INSERT INTO outage_alert
    (id, code, first_seen_at, last_seen_at, last_attempt_at, reported_at, delivered_channels, closed_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING code`;

const ALLE_MARKEN_SQL = `SELECT id, code, first_seen_at, last_seen_at, last_attempt_at, reported_at, delivered_channels, closed_at
  FROM outage_alert ORDER BY first_seen_at, id`;

const BINDUNG_SAEEN_SQL = `INSERT INTO platform_number_use
    (id, e164, purpose, provider, tenant_id, provider_number_id, bound_at, released_at, note)
  VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now()), $8, $9)`;

let laufend = 0;

const iso = (wert) => (wert instanceof Date ? wert.toISOString() : (wert ?? null));

function alsMarke(zeile) {
  return {
    id: zeile.id,
    code: zeile.code,
    firstSeenAt: iso(zeile.first_seen_at),
    lastSeenAt: iso(zeile.last_seen_at),
    lastAttemptAt: iso(zeile.last_attempt_at),
    reportedAt: iso(zeile.reported_at),
    deliveredChannels: zeile.delivered_channels ?? null,
    closedAt: iso(zeile.closed_at),
  };
}

export async function markeSaeen(db, marke) {
  laufend += 1;
  const { id, code, firstSeenAt, lastSeenAt, lastAttemptAt, reportedAt, deliveredChannels, closedAt } = marke;
  const erstmals = firstSeenAt ?? lastSeenAt ?? new Date(0).toISOString();
  const werte = [
    id ?? `otg_saat_${laufend}`,
    code,
    erstmals,
    lastSeenAt ?? erstmals,
    lastAttemptAt ?? null,
    reportedAt ?? null,
    deliveredChannels ?? null,
    closedAt ?? null,
  ];
  const { rows } = await db.query(MARKE_SAEEN_SQL, werte);
  if (rows.length !== 1) throw new Error(`Ausfallmarke ${code} nicht gesät`);
}

export async function bindungSaeen(db, bindung) {
  const { id, e164, purpose, provider = "telnyx", tenantId = null, providerNumberId = null, boundAt = null, releasedAt = null, note = null } = bindung;
  await db.query(BINDUNG_SAEEN_SQL, [id, e164, purpose, provider, tenantId, providerNumberId, boundAt, releasedAt, note]);
}

export async function markenLesen(db) {
  const { rows } = await db.query(ALLE_MARKEN_SQL);
  return rows.map(alsMarke);
}

export function eineVerbindungNacheinander(db) {
  let schlange = Promise.resolve();
  const client = { query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) };
  return {
    withClient: (arbeit) => {
      const lauf = schlange.then(() => arbeit(client));
      schlange = lauf.then(() => {}, () => {});
      return lauf;
    },
  };
}

const LIEST_ANRUFE = /\b(?:FROM|JOIN)\s+call\b/i;

export const liestAnrufe = (text) => LIEST_ANRUFE.test(text);

export function anrufLesungenBeobachten(db) {
  const gesehen = { abfragen: 0, zeilen: [] };
  let gestoert = false;
  return {
    gesehen,
    vonVorn: () => Object.assign(gesehen, { abfragen: 0, zeilen: [] }),
    stoeren: () => { gestoert = true; },
    db: {
      exec: (sql) => db.exec(sql),
      query: async (text, werte) => {
        if (!liestAnrufe(text)) return db.query(text, werte);
        gesehen.abfragen += 1;
        if (gestoert) throw new Error("anrufe-lesen-ausgefallen");
        const ergebnis = await db.query(text, werte);
        gesehen.zeilen.push(...ergebnis.rows);
        return ergebnis;
      },
    },
  };
}

export async function ausfallSpeicher({ calls = [], outageAlerts = [], zustand = {}, db: vorhandeneDb, umRunner = (runner) => runner } = {}) {
  const db = vorhandeneDb ?? (await makePgTestStore()).db;
  const { platformNumberUse = [], ...ohneBindungen } = zustand;
  for (const marke of outageAlerts) await markeSaeen(db, marke);
  for (const bindung of platformNumberUse) await bindungSaeen(db, bindung);
  await legeAnrufeAn(db, calls);
  const echt = makePgStoreMitSperre(umRunner(eineVerbindungNacheinander(db)));
  await echt.init();
  const kopie = { calls, numbers: [], ...ohneBindungen };
  const eigene = new Map();
  const store = new Proxy(echt, {
    set: (_ziel, name, wert) => {
      eigene.set(name, wert);
      return true;
    },
    get: (ziel, name) => {
      if (eigene.has(name)) return eigene.get(name);
      if (name === "load") return () => kopie;
      return Reflect.get(ziel, name);
    },
  });
  return {
    store,
    db,
    kopie,
    marken: () => markenLesen(db),
    markeSaeen: (marke) => markeSaeen(db, marke),
  };
}
