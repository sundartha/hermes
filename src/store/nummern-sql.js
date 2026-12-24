import { NUMBER_STATUS, PROVISIONING_JOB_STATUS } from "../begriffe/nummern.ts";
import { NUMBER_SWAP_JOB, PROVISION_NUMBER_JOB } from "../begriffe/nummern-vergabe.ts";
import { normNum } from "../begriffe/rufnummern.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";
import { newId } from "./zustand/grundlagen.js";
import { startnummer, swapKey } from "./zustand/nummern.ts";
import { EINSTELLUNGEN_NACHLADEN_FRIST_MS } from "../begriffe/speicher.ts";
import { innerhalbFrist } from "./einstellungen-sql.js";
import { EIGENE_KENNUNG } from "./eigene-kennung.ts";
import { POOL_GRENZEN } from "../utils/pg-pool.ts";
import { findActiveNumber } from "./views.ts";
import { AUFTRAG_SPALTEN, KONTEXT_SQL, alsAuftrag, offeneLesen } from "./offene-auftraege-sql.js";
import { innerhalbSchreibfrist } from "./schreibfrist.ts";
import { onboardingSchreiben } from "./kunde-sql.ts";
import { GLOBAL_CAP_REASON } from "../begriffe/nummern-vergabe.ts";
import { registerTenant, tenantMayRequestNumber } from "./zustand/mandant.ts";

const FEHLER = "[pg] Nummern schreiben fehlgeschlagen:";
export const SPERRE_SQL = `SELECT status, suspended_at, abo_zustand FROM tenant WHERE id = $1 FOR UPDATE`;
const LOGIN_SETZEN_SQL = `UPDATE tenant SET idp_subject = COALESCE(idp_subject, $2) WHERE id = $1`;
const KAUFVERMERK_SQL = `UPDATE tenant SET number_provision_skip_reason = $2, number_provision_skip_at = $3 WHERE id = $1`;
const LEBENDE_SQL = `SELECT count(*)::int AS anzahl FROM number WHERE tenant_id = $1 AND status <> ALL($2) AND id <> $3`;
export const PLATTFORM_SPERRE_SQL = `SELECT pg_advisory_xact_lock(5787, 1)`;
export const PLATTFORM_LEBENDE_SQL = `SELECT (nummern_lebend_gesamt() - (SELECT count(*) FROM number WHERE id = $1 AND status <> ALL($2)))::int AS anzahl`;
const NUMMER_SQL = `INSERT INTO number (id, tenant_id, provider, status, country)
  VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING`;
const STARTNUMMER_SQL = `INSERT INTO number (id, tenant_id, e164, provider, status, country)
  VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING *`;
const AUFTRAG_SQL = `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, last_error, created_at, instanz)
  VALUES ($1, $2, $3, $4, $5, $6, 0, NULL, $7, $8) ON CONFLICT DO NOTHING`;
const AUFTRAG_LESEN_SQL = `SELECT ${AUFTRAG_SPALTEN} FROM provisioning_job WHERE tenant_id = $1 AND idempotency_key = $2`;
const UEBERNEHMEN_SQL = `UPDATE provisioning_job SET instanz = $1
  WHERE tenant_id = $2 AND id = $3 AND status = $4 AND instanz IS NOT DISTINCT FROM $5
  RETURNING ${AUFTRAG_SPALTEN}`;
const NUMMER_ZUM_AUFTRAG_SQL = `SELECT * FROM number WHERE tenant_id = $1 AND id = $2`;
const AUFTRAG_ENTFERNEN_SQL = `DELETE FROM provisioning_job WHERE tenant_id = $1 AND id = $2`;
const NACHLADEN_FEHLER = "[pg] nummer nachladen fehlgeschlagen:";
const FRIST_SQL =`SELECT set_config('statement_timeout', $1, true)`;
const SCHLUESSEL_SQL = `SELECT tenant_id FROM nummer_schluessel WHERE e164_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')`;
const NUMMER_LESEN_SQL = `SELECT * FROM number WHERE tenant_id = $1 AND e164 = $2 AND status = '${NUMBER_STATUS.ACTIVE}' ORDER BY id`;
const ALLE_NUMMERN_SQL = `SELECT * FROM number WHERE tenant_id = $1 ORDER BY created_at, id`;
const ALLE_AUFTRAEGE_SQL = `SELECT ${AUFTRAG_SPALTEN} FROM provisioning_job WHERE tenant_id = $1 ORDER BY created_at, id`;
const AUFTRAG_MARKIEREN_SQL = `UPDATE provisioning_job SET status = $3, last_error = $4, attempts = attempts + 1
  WHERE tenant_id = $1 AND id = $2 AND status <> '${PROVISIONING_JOB_STATUS.DONE}'
  RETURNING ${AUFTRAG_SPALTEN}`;
const BEKANNTE_SQL = `SELECT id, status, provider_number_id, e164 FROM nummern_aller_mandanten() WHERE status <> $1`;
const AKTIVE_VORHANDEN_SQL = `SELECT EXISTS (SELECT 1 FROM nummern_aller_mandanten() WHERE status = '${NUMBER_STATUS.ACTIVE}') AS vorhanden`;
const ALLE_AKTIV_SQL = `SELECT * FROM nummern_aller_mandanten() WHERE ($1::text IS NULL OR status = $1::text) ORDER BY created_at, id`;
const BINDUNGEN_SQL = `SELECT provider_number_id, e164 FROM platform_number_use WHERE released_at IS NULL`;
export const NICHT_ZAEHLEND = [NUMBER_STATUS.RELEASED, NUMBER_STATUS.FAILED];
const AKTIVE_SPERREN_SQL = `SELECT id FROM number WHERE tenant_id = $1 AND e164 = $2 AND status = '${NUMBER_STATUS.ACTIVE}' FOR UPDATE`;
export const SPUR_LESEN_SQL = `SELECT id, number_id FROM provisioning_job WHERE tenant_id = $1 AND kind = '${NUMBER_SWAP_JOB}' AND idempotency_key = $2`;
export const SPUR_SQL = `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, created_at)
  VALUES ($1, $2, $3, '${NUMBER_SWAP_JOB}', '${PROVISIONING_JOB_STATUS.DONE}', $4, 1, $5)`;
const REGISTRIERUNG_SQL = `UPDATE number SET provider_agent_phone_number_id = $3
  WHERE tenant_id = $1 AND id = $2 AND provider_agent_phone_number_id IS NULL RETURNING *`;

export const ERSATZ_GRUND = Object.freeze({
  ALTE_NICHT_AKTIV: "alte_nummer_nicht_aktiv",
  NEUE_NICHT_AKTIV: "neue_nummer_nicht_aktiv",
  ANDERER_ERSATZ: "andere_ersatz_spur",
  KEINE_SPUR: "keine_spur",
});

async function unterMandantenSperre(client, { tenantId, vorher }, arbeit) {
  await client.query("BEGIN");
  try {
    await vorher?.();
    await client.query(KONTEXT_SQL, [tenantId]);
    const { rows } = await client.query(SPERRE_SQL, [tenantId]);
    if (rows.length === 0) throw new Error("Mandant nicht in der Datenbank");
    const ergebnis = await arbeit(rows[0]);
    await client.query(ergebnis?.ok === false && !ergebnis.festhalten ? "ROLLBACK" : "COMMIT");
    return ergebnis;
  } catch (fehler) {
    await client.query("ROLLBACK").catch(() => {});
    console.error(FEHLER, fehler.message);
    throw fehler;
  }
}

const nummerEinfuegen = (client, tenantId, number) =>
  client.query(NUMMER_SQL, [
    number.id,
    tenantId,
    number.provider,
    number.status,
    number.country ?? null,
  ]);

async function nummerAnlegen(client, { kennung, stammdatenSpalten }, eingabe) {
  const { tenantId, number, hoechstens, plattformHoechstens, auftrag = null, ergaenzung = null } = eingabe;
  await client.query(PLATTFORM_SPERRE_SQL);
  const { rows: plattform } = await client.query(PLATTFORM_LEBENDE_SQL, [number.id, NICHT_ZAEHLEND]);
  if (plattform[0].anzahl >= plattformHoechstens) {
    await client.query(KAUFVERMERK_SQL, [tenantId, GLOBAL_CAP_REASON, jetztDatum().toISOString()]);
    return { ok: false, grund: "plattform", festhalten: true };
  }
  const { rows } = await client.query(LEBENDE_SQL, [tenantId, NICHT_ZAEHLEND, number.id]);
  if (rows[0].anzahl >= hoechstens) return { ok: false, grund: "mandant" };
  if (ergaenzung) await onboardingSchreiben(client, { spalteJeFeld: stammdatenSpalten, tenantId, werte: ergaenzung });
  await nummerEinfuegen(client, tenantId, number);
  await client.query(KAUFVERMERK_SQL, [tenantId, null, null]);
  const job = auftrag && (await auftragSchreiben(client, kennung, { ...auftrag, tenantId, numberId: number.id }));
  return { ok: true, ...(job && { job }) };
}

function neuerMandant({ tenantId, idpSubject, ergaenzung }) {
  const { firstName, lastName, privateNumber, ...standort } = ergaenzung;
  const mandant = registerTenant({ tenants: [] }, tenantId, { firstName, lastName, privateNumber, idpSubject, country: standort.country });
  return Object.assign(mandant, standort);
}

async function anmelden(client, optionen, { zeile, eingabe }) {
  const { tenantId, idpSubject } = eingabe;
  const gesperrt = { id: tenantId, status: zeile.status, suspendedAt: zeile.suspended_at, stripeAboZustand: zeile.abo_zustand };
  if (!tenantMayRequestNumber({ tenants: [gesperrt] }, tenantId)) return { ok: false, grund: "inaktiv" };
  const gebucht = await nummerAnlegen(client, optionen, eingabe);
  if (idpSubject) await client.query(LOGIN_SETZEN_SQL, [tenantId, idpSubject]);
  return gebucht;
}

async function startnummerAnlegen(client, { tenantId, number }) {
  const werte = number && [number.id, tenantId, number.e164, number.provider, number.status, number.country];
  const zeile = werte ? (await client.query(STARTNUMMER_SQL, werte)).rows[0] : null;
  return zeile;
}

async function aktiveSperren(client, tenantId, e164) {
  const { rows } = await client.query(AKTIVE_SPERREN_SQL, [tenantId, normNum(e164)]);
  return rows[0]?.id ?? null;
}

async function spurLesen(client, tenantId, alteNummerId) {
  const { rows } = await client.query(SPUR_LESEN_SQL, [tenantId, swapKey(alteNummerId)]);
  return rows[0] ?? null;
}

async function ersatzSpurEintragen(client, { e164, alteE164, tenantId, provider }) {
  const alt = await aktiveSperren(client, tenantId, alteE164);
  if (!alt) return { ok: false, grund: ERSATZ_GRUND.ALTE_NICHT_AKTIV };
  await startnummerAnlegen(client, { tenantId, number: startnummer(e164, { tenantId, provider }) });
  const neu = await aktiveSperren(client, tenantId, e164);
  if (!neu) return { ok: false, grund: ERSATZ_GRUND.NEUE_NICHT_AKTIV };
  const spur = await spurLesen(client, tenantId, alt);
  if (spur) return spur.number_id === neu ? { ok: true } : { ok: false, grund: ERSATZ_GRUND.ANDERER_ERSATZ };
  await client.query(SPUR_SQL, [newId("job"), tenantId, neu, swapKey(alt), jetztDatum().toISOString()]);
  return { ok: true };
}

async function ersatzSpurEntfernen(client, { e164, alteE164, tenantId }) {
  const alt = await aktiveSperren(client, tenantId, alteE164);
  if (!alt) return { ok: false, grund: ERSATZ_GRUND.ALTE_NICHT_AKTIV };
  const neu = await aktiveSperren(client, tenantId, e164);
  const spur = await spurLesen(client, tenantId, alt);
  if (!spur) return neu ? { ok: true } : { ok: false, grund: ERSATZ_GRUND.KEINE_SPUR };
  if (spur.number_id !== neu) return { ok: false, grund: ERSATZ_GRUND.ANDERER_ERSATZ };
  await client.query(AUFTRAG_ENTFERNEN_SQL, [tenantId, spur.id]);
  return { ok: true };
}

async function registrierungEintragen(client, { tenantId, numberId, phoneNumberId }) {
  const { rows } = await client.query(REGISTRIERUNG_SQL, [tenantId, numberId, phoneNumberId]);
  if (rows[0]) return rows[0];
  const { rows: vorhandene } = await client.query(NUMMER_ZUM_AUFTRAG_SQL, [tenantId, numberId]);
  if (!vorhandene[0]) throw new Error(`Registrierung ohne Nummer: number=${numberId}`);
  return vorhandene[0];
}

async function auftragAnlegen(client, kennung, eingabe) {
  const { rows } = await client.query(NUMMER_ZUM_AUFTRAG_SQL, [eingabe.tenantId, eingabe.numberId]);
  if (!rows.length) throw new Error(`Auftrag ohne Nummer: number=${eingabe.numberId}`);
  return auftragSchreiben(client, kennung, eingabe);
}

async function auftragSchreiben(client, kennung, { tenantId, numberId, idempotencyKey, jetztIso }) {
  await client.query(AUFTRAG_SQL, [
    `job_${numberId}`,
    tenantId,
    numberId,
    PROVISION_NUMBER_JOB,
    PROVISIONING_JOB_STATUS.QUEUED,
    idempotencyKey,
    jetztIso,
    kennung,
  ]);
  const { rows } = await client.query(AUFTRAG_LESEN_SQL, [tenantId, idempotencyKey]);
  return alsAuftrag(rows[0]);
}

async function imMandanten(client, tenantId, arbeit) {
  await client.query("BEGIN");
  try {
    await client.query(KONTEXT_SQL, [tenantId]);
    const ergebnis = await arbeit();
    await client.query("COMMIT");
    return ergebnis;
  } catch (fehler) {
    await client.query("ROLLBACK").catch(() => {});
    console.error(FEHLER, fehler.message);
    throw fehler;
  }
}

async function auftragMarkieren(client, { tenantId, jobId, status, lastError = null }) {
  const { rows } = await imMandanten(client, tenantId, () => client.query(AUFTRAG_MARKIEREN_SQL, [tenantId, jobId, status, lastError]));
  return rows[0] ? alsAuftrag(rows[0]) : null;
}

async function auftragUebernehmen(client, zeileZuNummer, { tenantId, jobId, alt, neu }) {
  await client.query("BEGIN");
  try {
    await client.query(KONTEXT_SQL, [tenantId]);
    const { rows } = await client.query(UEBERNEHMEN_SQL, [neu, tenantId, jobId, PROVISIONING_JOB_STATUS.QUEUED, alt ?? null]);
    if (rows.length !== 1) {
      await client.query("COMMIT");
      return null;
    }
    const { rows: nummern } = await client.query(NUMMER_ZUM_AUFTRAG_SQL, [tenantId, rows[0].number_id]);
    await client.query("COMMIT");
    return { job: alsAuftrag(rows[0]), nummer: nummern[0] ? zeileZuNummer(nummern[0]) : null };
  } catch (fehler) {
    await client.query("ROLLBACK").catch(() => {});
    throw fehler;
  }
}

async function nummerLesen(client, e164, fristMs) {
  await client.query("BEGIN");
  try {
    await client.query(FRIST_SQL, [String(fristMs)]);
    const { rows: schluessel } = await client.query(SCHLUESSEL_SQL, [e164]);
    if (schluessel.length === 0) {
      await client.query("COMMIT");
      return null;
    }
    await client.query(KONTEXT_SQL, [schluessel[0].tenant_id]);
    const { rows } = await client.query(NUMMER_LESEN_SQL, [schluessel[0].tenant_id, e164]);
    await client.query("COMMIT");
    return rows[0] ?? null;
  } catch (fehler) {
    await client.query("ROLLBACK").catch(() => {});
    throw fehler;
  }
}

async function nummernbildLesen(client, tenantId, zeileZuNummer) {
  await client.query("BEGIN");
  try {
    await client.query(FRIST_SQL, [String(POOL_GRENZEN.statementTimeoutMs)]);
    await client.query(KONTEXT_SQL, [tenantId]);
    const { rows: nummern } = await client.query(ALLE_NUMMERN_SQL, [tenantId]);
    const { rows: auftraege } = await client.query(ALLE_AUFTRAEGE_SQL, [tenantId]);
    await client.query("COMMIT");
    return {
      numbers: nummern.map(zeileZuNummer),
      provisioningJobs: auftraege.map(alsAuftrag),
    };
  } catch (fehler) {
    await client.query("ROLLBACK").catch(() => {});
    throw fehler;
  }
}

async function aktiveNummerLesen(client, tenantId, zeileZuNummer) {
  const bild = await nummernbildLesen(client, tenantId, zeileZuNummer);
  return findActiveNumber(bild, tenantId) ?? null;
}

function macheNachladen({ runner, zeileZuNummer, fristMs }) {
  const bei = (meldung) => console.error(NACHLADEN_FEHLER, meldung);
  return async (e164) => {
    const lesen = runner
      .withClient((client) => nummerLesen(client, e164, fristMs))
      .then(
        (zeile) => (zeile ? zeileZuNummer(zeile) : null),
        (fehler) => {
          bei(fehler.message);
          return null;
        },
      );
    return (await innerhalbFrist(lesen, fristMs, () => bei("Frist abgelaufen"))) || null;
  };
}

async function alleNummernLesen(client, zeileZuNummer, status) {
  const { rows } = await client.query(ALLE_AKTIV_SQL, [status ?? null]);
  return rows.map(zeileZuNummer);
}

async function bekannteLesen(client) {
  const bekannte = [...(await client.query(BEKANNTE_SQL, [NUMBER_STATUS.RELEASED])).rows];
  bekannte.push(...(await client.query(BINDUNGEN_SQL)).rows);
  return bekannte.map((zeile) => ({
    anbieterId: zeile.provider_number_id ?? null,
    e164: zeile.e164 ?? null,
    offeneNummerId: zeile.status === NUMBER_STATUS.PROVISIONING ? zeile.id : null,
  }));
}

const isoZeitpunktOderNull = (wert) => (wert instanceof Date ? wert.toISOString() : (wert ?? null));

export function zeileZuNummer(zeile) {
  const belegtAt = isoZeitpunktOderNull(zeile.el_inbound_trunk_belegt_at);
  const aufgegebenAt = isoZeitpunktOderNull(zeile.kauf_aufgegeben_at);
  return {
    id: zeile.id, e164: zeile.e164, tenantId: zeile.tenant_id, provider: zeile.provider, status: zeile.status,
    providerNumberId: zeile.provider_number_id,
    country: zeile.country ?? null,
    providerAgentPhoneNumberId: zeile.provider_agent_phone_number_id ?? null,
    ...(belegtAt === null ? {} : { elInboundTrunkBelegtAt: belegtAt, elInboundTrunkZugangFp: zeile.el_inbound_trunk_zugang_fp ?? null }),
    ...(aufgegebenAt === null ? {} : { kaufAufgegebenAt: aufgegebenAt }),
    ...(zeile.monthly_cost_cents === null || zeile.monthly_cost_cents === undefined
      ? {} : { monthlyCostCents: zeile.monthly_cost_cents }),
  };
}

async function aktiveVorhandenLesen(client) {
  const [zeile] = (await client.query(AKTIVE_VORHANDEN_SQL)).rows;
  return zeile.vorhanden;
}

export function macheNummernSql({ freigabeSql, runner, schreiber = runner, anleger, belegSql, stammdatenSpalten, kennung = EIGENE_KENNUNG, fristMs = EINSTELLUNGEN_NACHLADEN_FRIST_MS }) {
  const schreiben = (arbeit) => schreiber.withClient((client, verwerfen) => innerhalbSchreibfrist(arbeit(client), verwerfen));
  const unterSperre = (tenantId, arbeit, vorher) =>
    schreiben((client) => unterMandantenSperre(client, { tenantId, vorher: vorher && (() => vorher(client)) }, (zeile) => arbeit(client, zeile)));
  const nummerAendern = async (tenantId, sql, werte) => {
    const { rows } = await schreiben((client) => imMandanten(client, tenantId, () => client.query(sql, werte)));
    return rows[0] ? zeileZuNummer(rows[0]) : null;
  };
  return {
    nummerZurRufnummer: macheNachladen({ runner, zeileZuNummer, fristMs }),
    aktiveNummerVon: (tenantId) => runner.withClient((client) => aktiveNummerLesen(client, tenantId, zeileZuNummer)),
    nummernbildVon: (tenantId) => runner.withClient((client) => nummernbildLesen(client, tenantId, zeileZuNummer)),
    nummerAnlegen: (eingabe) => unterSperre(eingabe.tenantId, (client) => nummerAnlegen(client, { kennung, stammdatenSpalten }, eingabe)),
    anmeldungEintragen: (eingabe) =>
      unterSperre(
        eingabe.tenantId,
        (client, zeile) => anmelden(client, { kennung, stammdatenSpalten }, { zeile, eingabe }),
        (client) => anleger.anlegen(client, [neuerMandant(eingabe)]),
      ),
    startnummerAnlegen: async ({ mandant, ...eingabe }) => {
      const zeile = await unterSperre(
        eingabe.tenantId,
        (client) => startnummerAnlegen(client, eingabe),
        mandant && ((client) => anleger.anlegen(client, [mandant])),
      );
      return zeile ? zeileZuNummer(zeile) : null;
    },
    ersatzSpurEintragen: (eingabe) => unterSperre(eingabe.tenantId, (client) => ersatzSpurEintragen(client, eingabe)),
    ersatzSpurEntfernen: (eingabe) => unterSperre(eingabe.tenantId, (client) => ersatzSpurEntfernen(client, eingabe)),
    registrierungEintragen: async (eingabe) =>
      zeileZuNummer(
        await schreiben((client) => imMandanten(client, eingabe.tenantId, () => registrierungEintragen(client, eingabe))),
      ),
    auftragAnlegen: (eingabe) => unterSperre(eingabe.tenantId, (client) => auftragAnlegen(client, kennung, eingabe)),
    auftragMarkieren: (eingabe) => schreiber.withClient((client) => auftragMarkieren(client, eingabe)),
    bekannte: () => runner.withClient(bekannteLesen),
    aktiveNummerVorhanden: () => runner.withClient(aktiveVorhandenLesen),
    alleNummern: ({ status } = {}) => runner.withClient((client) => alleNummernLesen(client, zeileZuNummer, status)),
    offene: () => runner.withClient((client) => offeneLesen(client, zeileZuNummer)),
    auftragUebernommen: (eingabe) => schreiber.withClient((client) => auftragUebernehmen(client, zeileZuNummer, eingabe)),
    auftragUebernehmen: async (eingabe) =>
      (await schreiber.withClient((client) => auftragUebernehmen(client, zeileZuNummer, eingabe))) !== null,
    nummerFreigeben: async ({ tenantId, numberId }) => {
      const zeile = (await nummerAendern(tenantId, freigabeSql, [tenantId, numberId]));
      return zeile;
    },
    auftragEntfernen: ({ tenantId, jobId }) =>
      schreiben((client) => imMandanten(client, tenantId, () => client.query(AUFTRAG_ENTFERNEN_SQL, [tenantId, jobId]))),
    trunkBelegSetzen: async ({ tenantId, numberId, nowIso, zugangFp }) => {
      if (!nowIso || !zugangFp) throw new Error("trunkBelegSetzen: nowIso und zugangFp sind Pflicht");
      return nummerAendern(tenantId, belegSql.setzen, [tenantId, numberId, nowIso, zugangFp]);
    },
    trunkBelegLoeschen: ({ tenantId, numberId }) => nummerAendern(tenantId, belegSql.loeschen, [tenantId, numberId]),
  };
}
