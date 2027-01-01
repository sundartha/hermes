import { z } from "zod";

import type { Verbindung, Verwerfen } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit, inEigenerTransaktion, kundeFestlegen } from "../db/im-mandanten-arbeit.ts";
import {
  NUMBER_STATUS,
  TENANT_STATUS,
  PROVISIONING_JOB_STATUS,
  NUMBER_SWAP_JOB,
  PROVISION_NUMBER_JOB,
  normNum,
  swapKey,
  tenantMayRequestNumber,
  type GespeicherteNummer,
  type GespeicherterKunde,
  type Nummernauftrag,
} from "../begriffe/eingang.ts";
import { fehler, fehlerText, jetztDatum, ok, type Ergebnis } from "../utils/eingang.ts";
import { newId } from "./zustand/grundlagen.js";
import { startnummer } from "./zustand/nummern.ts";
import { EIGENE_KENNUNG } from "./eigene-kennung.ts";
import { mandantAnlegen } from "./mandant-anlegen-sql.ts";
import { zeileZuNummer } from "./nummern-lesen.ts";
import { AUFTRAG_SPALTEN, alsAuftrag } from "./offene-auftraege-sql.ts";
import { innerhalbSchreibfrist } from "./schreibfrist.ts";
import { onboardingSchreiben } from "./onboarding-sql.ts";
import type { Runner } from "./schreibvorgaenge.ts";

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
const AUFTRAG_MARKIEREN_SQL = `UPDATE provisioning_job SET status = $3, last_error = $4, attempts = attempts + 1
  WHERE tenant_id = $1 AND id = $2 AND status <> '${PROVISIONING_JOB_STATUS.DONE}'
  RETURNING ${AUFTRAG_SPALTEN}`;
const NICHT_ZAEHLEND = [NUMBER_STATUS.RELEASED, NUMBER_STATUS.FAILED];
const AKTIVE_SPERREN_SQL = `SELECT id FROM number WHERE tenant_id = $1 AND e164 = $2 AND status = '${NUMBER_STATUS.ACTIVE}' FOR UPDATE`;
const SPUR_LESEN_SQL = `SELECT id, number_id FROM provisioning_job WHERE tenant_id = $1 AND kind = '${NUMBER_SWAP_JOB}' AND idempotency_key = $2`;
export const SPUR_SQL = `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, created_at)
  VALUES ($1, $2, $3, '${NUMBER_SWAP_JOB}', '${PROVISIONING_JOB_STATUS.DONE}', $4, 1, $5)`;
const REGISTRIERUNG_SQL = `UPDATE number SET provider_agent_phone_number_id = $3
  WHERE tenant_id = $1 AND id = $2 AND provider_agent_phone_number_id IS NULL RETURNING *`;

const NUMMER_FREIGEBEN_SQL = `UPDATE number SET status = '${NUMBER_STATUS.RELEASED}', e164 = NULL, provider_agent_phone_number_id = NULL,
  el_inbound_trunk_belegt_at = NULL, el_inbound_trunk_zugang_fp = NULL
  WHERE tenant_id = $1 AND id = $2 AND status IN ('${NUMBER_STATUS.ACTIVE}', '${NUMBER_STATUS.FAILED}') RETURNING *`;

const TRUNK_BELEG_SQL = {
  setzen: `UPDATE number SET el_inbound_trunk_belegt_at = $3, el_inbound_trunk_zugang_fp = $4
  WHERE tenant_id = $1 AND id = $2 AND status = '${NUMBER_STATUS.ACTIVE}'
    AND (el_inbound_trunk_belegt_at IS NULL OR el_inbound_trunk_zugang_fp IS DISTINCT FROM $4)
  RETURNING *`,
  loeschen: `UPDATE number SET el_inbound_trunk_belegt_at = NULL, el_inbound_trunk_zugang_fp = NULL
  WHERE tenant_id = $1 AND id = $2 AND (el_inbound_trunk_belegt_at IS NOT NULL OR el_inbound_trunk_zugang_fp IS NOT NULL)
  RETURNING *`,
};

const ERSATZ_GRUND = Object.freeze({
  ALTE_NICHT_AKTIV: "alte_nummer_nicht_aktiv",
  NEUE_NICHT_AKTIV: "neue_nummer_nicht_aktiv",
  ANDERER_ERSATZ: "andere_ersatz_spur",
  KEINE_SPUR: "keine_spur",
});

const SPERRZEILE = z.object({ status: z.string(), suspended_at: z.string().nullable(), abo_zustand: z.string().nullable() });
const ANZAHL = z.tuple([z.object({ anzahl: z.number() })]);
const KENNUNGEN = z.array(z.object({ id: z.string() }));
const SPUREN = z.array(z.object({ id: z.string(), number_id: z.string() }));

type Sperrzeile = z.infer<typeof SPERRZEILE>;
type NeueNummer = Pick<GespeicherteNummer, "id" | "provider" | "status" | "country">;
type ErsatzGrund = (typeof ERSATZ_GRUND)[keyof typeof ERSATZ_GRUND];
type Ersatzspur = Ergebnis<null, ErsatzGrund>;
type Angelegt = Ergebnis<{ job: Nummernauftrag | null }, "mandant">;
type Angemeldet = Angelegt | Ergebnis<never, "inaktiv">;

interface Optionen {
  kennung: string;
  standortSpalten: Readonly<Record<string, string>>;
}

interface Abhaengigkeiten extends Omit<Optionen, "kennung"> {
  schreiber: Runner<[client: Verbindung, verwerfen: Verwerfen]>;
  kennung?: string | undefined;
}

interface Ziel {
  tenantId: string;
  numberId: string;
}

interface Auftragsdaten {
  idempotencyKey: string;
  jetztIso: string;
}

interface Anlage {
  tenantId: string;
  number: NeueNummer;
  hoechstens: number;
  auftrag?: Auftragsdaten | null;
  ergaenzung?: Record<string, unknown> | null;
}

interface Anmeldung extends Anlage {
  idpSubject?: string | null;
}

interface Startnummer {
  tenantId: string;
  number: (NeueNummer & Pick<GespeicherteNummer, "e164">) | null;
}

interface Ersatzeingabe {
  e164: string;
  alteE164: string;
  tenantId: string;
}

interface Registrierung extends Ziel {
  phoneNumberId: string;
}

interface Markierung {
  tenantId: string;
  jobId: string;
  status: string;
  lastError?: string | null;
}

interface Uebernahme {
  tenantId: string;
  jobId: string;
  alt?: string | null;
  neu: string;
}

interface Uebernommen {
  job: Nummernauftrag;
  nummer: GespeicherteNummer | null;
}

export interface NummernSchreiben {
  nummerAnlegen: (eingabe: Anlage) => Promise<Angelegt>;
  anmeldungEintragen: (eingabe: Anmeldung) => Promise<Angemeldet>;
  startnummerAnlegen: (eingabe: Startnummer & { mandant?: Pick<GespeicherterKunde, "id" | "status"> | undefined }) => Promise<GespeicherteNummer | null>;
  ersatzSpurEintragen: (eingabe: Ersatzeingabe & { provider: string }) => Promise<Ersatzspur>;
  ersatzSpurEntfernen: (eingabe: Ersatzeingabe) => Promise<Ersatzspur>;
  registrierungEintragen: (eingabe: Registrierung) => Promise<GespeicherteNummer>;
  auftragAnlegen: (eingabe: Ziel & Auftragsdaten) => Promise<Nummernauftrag>;
  auftragMarkieren: (eingabe: Markierung) => Promise<Nummernauftrag | null>;
  auftragUebernommen: (eingabe: Uebernahme) => Promise<Uebernommen | null>;
  auftragUebernehmen: (eingabe: Uebernahme) => Promise<boolean>;
  nummerFreigeben: (eingabe: Ziel) => Promise<GespeicherteNummer | null>;
  trunkBelegSetzen: (eingabe: Ziel & { nowIso: string; zugangFp: string | null }) => Promise<GespeicherteNummer | null>;
  trunkBelegLoeschen: (eingabe: Ziel) => Promise<GespeicherteNummer | null>;
}

const nichtAbgelehnt = (ergebnis: unknown): boolean =>
  !(typeof ergebnis === "object" && ergebnis !== null && "ok" in ergebnis && ergebnis.ok === false);

async function unterMandantenSperre<T>(
  client: Verbindung,
  { tenantId, vorher }: { tenantId: string; vorher?: (() => Promise<void>) | undefined },
  arbeit: (zeile: Sperrzeile) => Promise<T>,
): Promise<T> {
  try {
    return await inEigenerTransaktion(client, { grund: SPERRE_GRUND, speichern: nichtAbgelehnt }, async () => {
      await vorher?.();
      await kundeFestlegen(client, tenantId);
      const { rows } = await client.query(SPERRE_SQL, [tenantId]);
      if (rows.length === 0) throw new Error("Mandant nicht in der Datenbank");
      return arbeit(SPERRZEILE.parse(rows[0]));
    });
  } catch (ursache) {
    console.error(FEHLER, fehlerText(ursache));
    throw ursache;
  }
}

const nummerEinfuegen = (client: Verbindung, tenantId: string, number: NeueNummer) =>
  client.query(NUMMER_SQL, [
    number.id,
    tenantId,
    number.provider,
    number.status,
    number.country,
  ]);

async function nummerAnlegen(client: Verbindung, { kennung, standortSpalten }: Optionen, eingabe: Anlage): Promise<Angelegt> {
  const { tenantId, number, hoechstens, auftrag = null, ergaenzung = null } = eingabe;
  const [{ anzahl }] = ANZAHL.parse((await client.query(LEBENDE_SQL, [tenantId, NICHT_ZAEHLEND, number.id])).rows);
  if (anzahl >= hoechstens) return fehler("mandant");
  if (ergaenzung) await onboardingSchreiben(client, { standortSpalten, tenantId, werte: ergaenzung });
  await nummerEinfuegen(client, tenantId, number);
  const job = auftrag && (await auftragSchreiben(client, kennung, { ...auftrag, tenantId, numberId: number.id }));
  return ok({ job });
}

async function anmelden(client: Verbindung, optionen: Optionen, { zeile, eingabe }: { zeile: Sperrzeile; eingabe: Anmeldung }): Promise<Angemeldet> {
  const { tenantId, idpSubject } = eingabe;
  const gesperrt = { status: zeile.status, suspendedAt: zeile.suspended_at, stripeAboZustand: zeile.abo_zustand };
  if (!tenantMayRequestNumber(gesperrt)) return fehler("inaktiv");
  const gebucht = await nummerAnlegen(client, optionen, eingabe);
  if (idpSubject) await client.query(LOGIN_SETZEN_SQL, [tenantId, idpSubject]);
  return gebucht;
}

async function startnummerAnlegen(client: Verbindung, { tenantId, number }: Startnummer): Promise<unknown> {
  if (!number) return null;
  const werte = [number.id, tenantId, number.e164, number.provider, number.status, number.country];
  return (await client.query(STARTNUMMER_SQL, werte)).rows[0];
}

async function aktiveSperren(client: Verbindung, tenantId: string, e164: string): Promise<string | null> {
  const [nummer] = KENNUNGEN.parse((await client.query(AKTIVE_SPERREN_SQL, [tenantId, normNum(e164)])).rows);
  return nummer?.id ?? null;
}

async function spurLesen(client: Verbindung, tenantId: string, alteNummerId: string) {
  const [spur] = SPUREN.parse((await client.query(SPUR_LESEN_SQL, [tenantId, swapKey(alteNummerId)])).rows);
  return spur ?? null;
}

async function ersatzSpurEintragen(
  client: Verbindung,
  { e164, alteE164, tenantId, provider }: Ersatzeingabe & { provider: string },
): Promise<Ersatzspur> {
  const alt = await aktiveSperren(client, tenantId, alteE164);
  if (!alt) return fehler(ERSATZ_GRUND.ALTE_NICHT_AKTIV);
  await startnummerAnlegen(client, { tenantId, number: startnummer(e164, { tenantId, provider }) });
  const neu = await aktiveSperren(client, tenantId, e164);
  if (!neu) return fehler(ERSATZ_GRUND.NEUE_NICHT_AKTIV);
  const spur = await spurLesen(client, tenantId, alt);
  if (spur) return spur.number_id === neu ? ok(null) : fehler(ERSATZ_GRUND.ANDERER_ERSATZ);
  await client.query(SPUR_SQL, [newId("job"), tenantId, neu, swapKey(alt), jetztDatum().toISOString()]);
  return ok(null);
}

async function ersatzSpurEntfernen(client: Verbindung, { e164, alteE164, tenantId }: Ersatzeingabe): Promise<Ersatzspur> {
  const alt = await aktiveSperren(client, tenantId, alteE164);
  if (!alt) return fehler(ERSATZ_GRUND.ALTE_NICHT_AKTIV);
  const neu = await aktiveSperren(client, tenantId, e164);
  const spur = await spurLesen(client, tenantId, alt);
  if (!spur) return neu ? ok(null) : fehler(ERSATZ_GRUND.KEINE_SPUR);
  if (spur.number_id !== neu) return fehler(ERSATZ_GRUND.ANDERER_ERSATZ);
  await client.query(AUFTRAG_ENTFERNEN_SQL, [tenantId, spur.id]);
  return ok(null);
}

async function registrierungEintragen(client: Verbindung, { tenantId, numberId, phoneNumberId }: Registrierung): Promise<unknown> {
  const { rows } = await client.query(REGISTRIERUNG_SQL, [tenantId, numberId, phoneNumberId]);
  if (rows[0]) return rows[0];
  const { rows: vorhandene } = await client.query(NUMMER_ZUM_AUFTRAG_SQL, [tenantId, numberId]);
  if (!vorhandene[0]) throw new Error(`Registrierung ohne Nummer: number=${numberId}`);
  return vorhandene[0];
}

async function auftragAnlegen(client: Verbindung, kennung: string, eingabe: Ziel & Auftragsdaten): Promise<Nummernauftrag> {
  const { rows } = await client.query(NUMMER_ZUM_AUFTRAG_SQL, [eingabe.tenantId, eingabe.numberId]);
  if (!rows.length) throw new Error(`Auftrag ohne Nummer: number=${eingabe.numberId}`);
  return auftragSchreiben(client, kennung, eingabe);
}

async function auftragSchreiben(
  client: Verbindung,
  kennung: string,
  { tenantId, numberId, idempotencyKey, jetztIso }: Ziel & Auftragsdaten,
): Promise<Nummernauftrag> {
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

async function imMandanten<T>(client: Verbindung, mandant: { tenantId: string }, arbeit: () => Promise<T>): Promise<T> {
  try {
    return await imMandantenArbeit(client, mandant, arbeit);
  } catch (ursache) {
    console.error(FEHLER, fehlerText(ursache));
    throw ursache;
  }
}

async function auftragMarkieren(
  client: Verbindung,
  { tenantId, jobId, status, lastError = null }: Markierung,
): Promise<Nummernauftrag | null> {
  const { rows } = await imMandanten(client, { tenantId }, () => client.query(AUFTRAG_MARKIEREN_SQL, [tenantId, jobId, status, lastError]));
  return rows[0] ? alsAuftrag(rows[0]) : null;
}

const auftragUebernehmen = (client: Verbindung, { tenantId, jobId, alt, neu }: Uebernahme): Promise<Uebernommen | null> =>
  imMandantenArbeit(client, { tenantId }, async () => {
    const { rows } = await client.query(UEBERNEHMEN_SQL, [neu, tenantId, jobId, PROVISIONING_JOB_STATUS.QUEUED, alt ?? null]);
    if (rows.length !== 1) return null;
    const job = alsAuftrag(rows[0]);
    const { rows: nummern } = await client.query(NUMMER_ZUM_AUFTRAG_SQL, [tenantId, job.numberId]);
    return { job, nummer: nummern[0] ? zeileZuNummer(nummern[0]) : null };
  });

export function macheNummernSchreiben({ schreiber, standortSpalten, kennung = EIGENE_KENNUNG }: Abhaengigkeiten): NummernSchreiben {
  const schreiben = <T>(arbeit: (client: Verbindung) => Promise<T>): Promise<T> => schreiber.withClient((client, verwerfen) => innerhalbSchreibfrist(arbeit(client), verwerfen));
  const unterSperre = <T>(
    tenantId: string,
    arbeit: (client: Verbindung, zeile: Sperrzeile) => Promise<T>,
    vorher?: (client: Verbindung) => Promise<void>,
  ): Promise<T> =>
    schreiben((client) =>
      unterMandantenSperre(client, { tenantId, vorher: vorher && (() => vorher(client)) }, (zeile) => arbeit(client, zeile)),
    );
  const uebernehmen = (eingabe: Uebernahme): Promise<Uebernommen | null> => schreiber.withClient((client) => auftragUebernehmen(client, eingabe));
  const nummerAendern = async (tenantId: string, sql: string, werte: unknown[]): Promise<GespeicherteNummer | null> => {
    const { rows } = await schreiben((client) => imMandanten(client, { tenantId }, () => client.query(sql, werte)));
    return rows[0] ? zeileZuNummer(rows[0]) : null;
  };
  return {
    nummerAnlegen: (eingabe) => unterSperre(eingabe.tenantId, (client) => nummerAnlegen(client, { kennung, standortSpalten }, eingabe)),
    anmeldungEintragen: (eingabe) =>
      unterSperre(
        eingabe.tenantId,
        (client, zeile) => anmelden(client, { kennung, standortSpalten }, { zeile, eingabe }),
        (client) => mandantAnlegen(client, { id: eingabe.tenantId, status: TENANT_STATUS.ACTIVE }),
      ),
    startnummerAnlegen: async ({ mandant, ...eingabe }) => {
      const zeile = await unterSperre(
        eingabe.tenantId,
        (client) => startnummerAnlegen(client, eingabe),
        mandant && ((client) => mandantAnlegen(client, mandant)),
      );
      return zeile ? zeileZuNummer(zeile) : null;
    },
    ersatzSpurEintragen: (eingabe) => unterSperre(eingabe.tenantId, (client) => ersatzSpurEintragen(client, eingabe)),
    ersatzSpurEntfernen: (eingabe) => unterSperre(eingabe.tenantId, (client) => ersatzSpurEntfernen(client, eingabe)),
    registrierungEintragen: async (eingabe) =>
      zeileZuNummer(
        await schreiben((client) => imMandanten(client, { tenantId: eingabe.tenantId }, () => registrierungEintragen(client, eingabe))),
      ),
    auftragAnlegen: (eingabe) => unterSperre(eingabe.tenantId, (client) => auftragAnlegen(client, kennung, eingabe)),
    auftragMarkieren: (eingabe) => schreiber.withClient((client) => auftragMarkieren(client, eingabe)),
    auftragUebernommen: uebernehmen,
    auftragUebernehmen: async (eingabe) => (await uebernehmen(eingabe)) !== null,
    nummerFreigeben: ({ tenantId, numberId }) => nummerAendern(tenantId, NUMMER_FREIGEBEN_SQL, [tenantId, numberId]),
    trunkBelegSetzen: async ({ tenantId, numberId, nowIso, zugangFp }) => {
      if (!nowIso || !zugangFp) throw new Error("trunkBelegSetzen: nowIso und zugangFp sind Pflicht");
      return nummerAendern(tenantId, TRUNK_BELEG_SQL.setzen, [tenantId, numberId, nowIso, zugangFp]);
    },
    trunkBelegLoeschen: ({ tenantId, numberId }) => nummerAendern(tenantId, TRUNK_BELEG_SQL.loeschen, [tenantId, numberId]),
  };
}
