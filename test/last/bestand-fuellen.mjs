const S1 = Object.freeze({ kundenAb: 0, kunden: 1000, anrufe: 50 });
const ISO_JETZT = `to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const MANDANTEN_SQL = `INSERT INTO tenant (id, status, idp_subject, country) SELECT 'bestand-' || n, 'active', 'bestand-' || n, 'US' FROM generate_series($1::int, $2::int) n`;
const KONTEN_SQL = `INSERT INTO account (sub, email, tenant_id) SELECT 'bestand-' || n, 'k6-bestand-' || n || '@last.invalid', 'bestand-' || n FROM generate_series($1::int, $2::int) n`;
const ANRUFE_SQL = `WITH neu AS (
    INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at, billed_at)
    SELECT tenant_id || '-anruf-' || m, tenant_id, tenant_id || '-anruf-' || m, 'outbound', 'completed', ${ISO_JETZT}, ${ISO_JETZT}, ${ISO_JETZT}
    FROM account CROSS JOIN generate_series(1, $1::int) m
    WHERE m > (SELECT count(*) FROM call vorhanden WHERE vorhanden.tenant_id = account.tenant_id)
    RETURNING id, tenant_id)
  INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, telnyx_minuten, telnyx_mikro_usd) SELECT id, tenant_id, 1, 1, 1 FROM neu`;
const NUMMERN_SQL = `INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id, provider_agent_phone_number_id, country)
  SELECT 'nummer-' || n, 'bestand-' || n, '+1212' || (5550000 + n), 'telnyx', 'active', 'telnyx-' || n, 'phnum_bestand_' || n, 'US' FROM generate_series($1::int, $2::int) n`;
const INHALT_SQL = `SELECT (SELECT count(*)::int FROM account) AS kunden, (SELECT md5(string_agg(email, ',' ORDER BY email)) FROM account) AS kundenliste,
  (SELECT count(*)::int FROM call) AS anrufe, (SELECT md5(string_agg(id, ',' ORDER BY id)) FROM call) AS anrufliste`;
const NUMMERN_JE_TRANSAKTION = 1000;

const grenzen = ({ kundenAb, kunden }) => [kundenAb, kundenAb + kunden - 1];

export async function fuelleBestand(verbindung, { anrufe, ...bereich } = S1) {
  await verbindung.query(MANDANTEN_SQL, grenzen(bereich));
  await verbindung.query(KONTEN_SQL, grenzen(bereich));
  await verbindung.query(ANRUFE_SQL, [anrufe]);
}

export async function gibJedemKundenEineNummer(verbindung, bereich = S1) {
  const [erste, letzte] = grenzen(bereich);
  for (let ab = erste; ab <= letzte; ab += NUMMERN_JE_TRANSAKTION) {
    await verbindung.query(NUMMERN_SQL, [ab, Math.min(ab + NUMMERN_JE_TRANSAKTION - 1, letzte)]);
  }
}

export async function leseInhalt(verbindung) {
  const { rows } = await verbindung.query(INHALT_SQL);
  return rows[0];
}
