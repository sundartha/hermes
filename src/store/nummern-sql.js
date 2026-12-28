import { imMandantenArbeit, inEigenerTransaktion, kundeFestlegen } from "../db/im-mandanten-arbeit.ts";
import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import {
  NUMBER_STATUS,
  TENANT_STATUS,
  PROVISIONING_JOB_STATUS,
  NUMBER_SWAP_JOB,
  PROVISION_NUMBER_JOB,
  normNum,
  EINSTELLUNGEN_NACHLADEN_FRIST_MS,
} from "../begriffe/eingang.ts";
import { innerhalbFrist, jetztDatum, POOL_GRENZEN } from "../utils/eingang.ts";
import { newId } from "./zustand/grundlagen.js";
import { startnummer, swapKey } from "./zustand/nummern.ts";
import { EIGENE_KENNUNG } from "./eigene-kennung.ts";
import { findActiveNumber } from "./views.ts";
import { AUFTRAG_SPALTEN, alsAuftrag, offeneLesen } from "./offene-auftraege-sql.js";
import { innerhalbSchreibfrist } from "./schreibfrist.ts";
import { onboardingSchreiben } from "./kunde-sql.ts";
import { tenantMayRequestNumber } from "./zustand/mandant.ts";

const SPERRE_GRUND = "Eine Ablehnung nimmt auch den neu angelegten Kunden zurueck";
const FEHLER = "[pg] Nummern schreiben fehlgeschlagen:";
export const SPERRE_SQL = `SELECT status, suspended_at, abo_zustand FROM tenant WHERE id = $1 FOR UPDATE`;
const LOGIN_SETZEN_SQL = `UPDATE tenant SET idp_subject = COALESCE(idp_subject, $2) WHERE id = $1`;
const LEBENDE_SQL = `SELECT count(*)::int AS anzahl FROM number WHERE tenant_id = $1 AND status <> ALL($2) AND id <> $3`;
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
const KUNDE_ZUR_NUMMER_SQL = `SELECT tenant_id FROM number WHERE e164 = $1`;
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
const NICHT_ZAEHLEND = [NUMBER_STATUS.RELEASED, NUMBER_STATUS.FAILED];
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

const nichtAbgelehnt = (ergebnis) => ergebnis?.ok !== false;

async function unterMandantenSperre(client, { tenantId, vorher, verwerfen }, arbeit) {
  try {
    return await inEigenerTransaktion(client, { grund: SPERRE_GRUND, verwerfen, speichern: nichtAbgelehnt }, async () => {
      await vorher?.();
      await kundeFestlegen(client, tenantId);
      const { rows } = await client.query(SPERRE_SQL, [tenantId]);
      if (rows.length === 0) throw new Error("Mandant nicht in der Datenbank");
      return arbeit(rows[0]);
    });
  } catch (fehler) {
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
  const { tenantId, number, hoechstens, auftrag = null, ergaenzung = null } = eingabe;
  const { rows } = await client.query(LEBENDE_SQL, [tenantId, NICHT_ZAEHLEND, number.id]);
  if (rows[0].anzahl >= hoechstens) return { ok: false, grund: "mandant" };
  if (ergaenzung) await onboardingSchreiben(client, { spalteJeFeld: stammdatenSpalten, tenantId, werte: ergaenzung });
  await nummerEinfuegen(client, tenantId, number);
  const job = auftrag && (await auftragSchreiben(client, kennung, { ...auftrag, tenantId, numberId: number.id }));
  return { ok: true, ...(job && { job }) };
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

async function imMandanten(client, mandant, arbeit) {
  try {
    return await imMandantenArbeit(client, mandant, arbeit);
  } catch (fehler) {
    console.error(FEHLER, fehler.message);
    throw fehler;
  }
}

async function auftragMarkieren(client, { tenantId, jobId, status, lastError = null }, verwerfen) {
  const { rows } = await imMandanten(client, { tenantId, verwerfen }, () => client.query(AUFTRAG_MARKIEREN_SQL, [tenantId, jobId, status, lastError]));
  return rows[0] ? alsAuftrag(rows[0]) : null;
}

const auftragUebernehmen = (client, { tenantId, jobId, alt, neu }, { zeileZuNummer, verwerfen }) =>
  imMandantenArbeit(client, { tenantId, verwerfen }, async () => {
    const { rows } = await client.query(UEBERNEHMEN_SQL, [neu, tenantId, jobId, PROVISIONING_JOB_STATUS.QUEUED, alt ?? null]);
    if (rows.length !== 1) return null;
    const { rows: nummern } = await client.query(NUMMER_ZUM_AUFTRAG_SQL, [tenantId, rows[0].number_id]);
    return { job: alsAuftrag(rows[0]), nummer: nummern[0] ? zeileZuNummer(nummern[0]) : null };
  });

async function kundeZurNummer(runner, e164, fristMs) {
  const [zeile] = await liesUeberAlleKunden(runner, KUNDE_ZUR_NUMMER_SQL, { werte: [e164], fristMs });
  return zeile?.tenant_id;
}

async function nummerLesen(runner, { e164, nurUnter, fristMs }) {
  const tenantId = nurUnter ? nurUnter.mandant : await kundeZurNummer(runner, e164, fristMs);
  if (!tenantId) return null;
  return runner.withClient((client, verwerfen) =>
    imMandantenArbeit(client, { tenantId, verwerfen, fristMs }, async () => {
      const { rows } = await client.query(NUMMER_LESEN_SQL, [tenantId, e164]);
      return rows[0] ?? null;
    }),
  );
}

const macheNummernbild = ({ runner, zeileZuNummer }) => (tenantId) =>
  runner.withClient((client, verwerfen) =>
    imMandantenArbeit(client, { tenantId, verwerfen, fristMs: POOL_GRENZEN.statementTimeoutMs }, async () => {
      const { rows: nummern } = await client.query(ALLE_NUMMERN_SQL, [tenantId]);
      const { rows: auftraege } = await client.query(ALLE_AUFTRAEGE_SQL, [tenantId]);
      return {
        numbers: nummern.map(zeileZuNummer),
        provisioningJobs: auftraege.map(alsAuftrag),
      };
    }),
  );

function macheNachladen({ runner, zeileZuNummer, fristMs }) {
  const bei = (meldung) => console.error(NACHLADEN_FEHLER, meldung);
  return async (e164, nurUnter) => {
    const lesen = nummerLesen(runner, { e164, nurUnter, fristMs }).then(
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
  const schreiben = (arbeit) => schreiber.withClient((client, verwerfen) => innerhalbSchreibfrist(arbeit(client, verwerfen), verwerfen));
  const unterSperre = (tenantId, arbeit, vorher) =>
    schreiben((client, verwerfen) =>
      unterMandantenSperre(client, { tenantId, vorher: vorher && (() => vorher(client)), verwerfen }, (zeile) => arbeit(client, zeile)),
    );
  const nummernbildVon = macheNummernbild({ runner, zeileZuNummer });
  const uebernehmen = (eingabe) =>
    schreiber.withClient((client, verwerfen) => auftragUebernehmen(client, eingabe, { zeileZuNummer, verwerfen }));
  const nummerAendern = async (tenantId, sql, werte) => {
    const { rows } = await schreiben((client, verwerfen) => imMandanten(client, { tenantId, verwerfen }, () => client.query(sql, werte)));
    return rows[0] ? zeileZuNummer(rows[0]) : null;
  };
  return {
    nummerZurRufnummer: macheNachladen({ runner, zeileZuNummer, fristMs }),
    aktiveNummerVon: async (tenantId) => findActiveNumber(await nummernbildVon(tenantId), tenantId) ?? null,
    nummernbildVon,
    nummerAnlegen: (eingabe) => unterSperre(eingabe.tenantId, (client) => nummerAnlegen(client, { kennung, stammdatenSpalten }, eingabe)),
    anmeldungEintragen: (eingabe) =>
      unterSperre(
        eingabe.tenantId,
        (client, zeile) => anmelden(client, { kennung, stammdatenSpalten }, { zeile, eingabe }),
        (client) => anleger.anlegen(client, { id: eingabe.tenantId, status: TENANT_STATUS.ACTIVE }),
      ),
    startnummerAnlegen: async ({ mandant, ...eingabe }) => {
      const zeile = await unterSperre(
        eingabe.tenantId,
        (client) => startnummerAnlegen(client, eingabe),
        mandant && ((client) => anleger.anlegen(client, mandant)),
      );
      return zeile ? zeileZuNummer(zeile) : null;
    },
    ersatzSpurEintragen: (eingabe) => unterSperre(eingabe.tenantId, (client) => ersatzSpurEintragen(client, eingabe)),
    ersatzSpurEntfernen: (eingabe) => unterSperre(eingabe.tenantId, (client) => ersatzSpurEntfernen(client, eingabe)),
    registrierungEintragen: async (eingabe) =>
      zeileZuNummer(
        await schreiben((client, verwerfen) => imMandanten(client, { tenantId: eingabe.tenantId, verwerfen }, () => registrierungEintragen(client, eingabe))),
      ),
    auftragAnlegen: (eingabe) => unterSperre(eingabe.tenantId, (client) => auftragAnlegen(client, kennung, eingabe)),
    auftragMarkieren: (eingabe) => schreiber.withClient((client, verwerfen) => auftragMarkieren(client, eingabe, verwerfen)),
    bekannte: () => runner.withClient(bekannteLesen),
    aktiveNummerVorhanden: () => runner.withClient(aktiveVorhandenLesen),
    alleNummern: ({ status } = {}) => runner.withClient((client) => alleNummernLesen(client, zeileZuNummer, status)),
    offene: () => runner.withClient((client, verwerfen) => offeneLesen(client, zeileZuNummer, verwerfen)),
    auftragUebernommen: uebernehmen,
    auftragUebernehmen: async (eingabe) => (await uebernehmen(eingabe)) !== null,
    nummerFreigeben: async ({ tenantId, numberId }) => {
      const zeile = (await nummerAendern(tenantId, freigabeSql, [tenantId, numberId]));
      return zeile;
    },
    trunkBelegSetzen: async ({ tenantId, numberId, nowIso, zugangFp }) => {
      if (!nowIso || !zugangFp) throw new Error("trunkBelegSetzen: nowIso und zugangFp sind Pflicht");
      return nummerAendern(tenantId, belegSql.setzen, [tenantId, numberId, nowIso, zugangFp]);
    },
    trunkBelegLoeschen: ({ tenantId, numberId }) => nummerAendern(tenantId, belegSql.loeschen, [tenantId, numberId]),
  };
}
