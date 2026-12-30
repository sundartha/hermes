import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const MARKER_SAAT_SQL = `INSERT INTO outage_alert
    (id, code, first_seen_at, last_seen_at, last_attempt_at, reported_at, delivered_channels, closed_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING code`;

async function saeeMarker(srv, outageAlerts) {
  for (const marker of outageAlerts) {
    const { id, code, firstSeenAt, lastSeenAt, lastAttemptAt, reportedAt, deliveredChannels, closedAt } = marker;
    const werte = [id ?? `otg_${code}`, code, firstSeenAt, lastSeenAt, lastAttemptAt ?? null, reportedAt ?? null, deliveredChannels ?? null, closedAt ?? null];
    const { rows } = await srv.sql(MARKER_SAAT_SQL, werte);
    if (rows.length !== 1) throw new Error(`Ausfallmarker ${code} nicht gesät`);
  }
}

export async function starteHermesAufTestdatenbankGesaet({ seed, ...optionen }) {
  const { outageAlerts = [], ...bestand } = seed ?? {};
  const gestartet = await starteHermesAufTestdatenbank({ ...optionen, seed: seed === undefined ? undefined : bestand });
  if (outageAlerts.length === 0) return gestartet;
  try {
    await saeeMarker(gestartet, outageAlerts);
  } catch (fehler) {
    await gestartet.stop();
    throw fehler;
  }
  return gestartet.neustart();
}
