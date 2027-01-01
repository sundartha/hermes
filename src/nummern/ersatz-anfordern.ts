import { z } from "zod";

import {
  NUMBER_STATUS,
  DEFAULT_PROVIDER,
  NUMBER_SWAP_JOB,
  kauflandFuer,
  swapKey,
  type GespeicherteNummer,
} from "../begriffe/eingang.ts";
import type { Laeufer, Verbindung } from "../kundendaten/eingang.ts";
import { newIdImZustand as newId } from "../store/eingang.js";
import { jetztDatum, ok, type Ergebnis } from "../utils/eingang.ts";
import { ersatzEntscheidung, type ErsatzLage } from "./ersatz-regeln.ts";
import { zeileZuNummer } from "./nummern-lesen.ts";
import { SPERRE_SQL, SPUR_SQL } from "./nummern-schreiben.ts";
import { anspruchSetzen, inTransaktion } from "./nummernkauf-anspruch.ts";
import { AUFTRAG_SPALTEN } from "./offene-auftraege.ts";

const ALT_LESEN_SQL = `SELECT * FROM number WHERE tenant_id = $1 AND id = $2`;
const SPUR_MIT_ZEILE_SQL = `SELECT ${AUFTRAG_SPALTEN} FROM provisioning_job
  WHERE tenant_id = $1 AND kind = '${NUMBER_SWAP_JOB}' AND idempotency_key = $2`;
const ERSATZ_LESEN_SQL = `SELECT *, coalesce(kauf_anspruch_bis > now(), false) AS anspruch_gilt FROM number WHERE tenant_id = $1 AND id = $2`;
const ERSATZ_ANLEGEN_SQL = `INSERT INTO number (id, tenant_id, provider, status, country) VALUES ($1, $2, $3, '${NUMBER_STATUS.PROVISIONING}', $4)`;
const ERSATZ_WIEDER_OEFFNEN_SQL = `UPDATE number SET status = '${NUMBER_STATUS.PROVISIONING}' WHERE tenant_id = $1 AND id = $2 AND status IN ('${NUMBER_STATUS.FAILED}', '${NUMBER_STATUS.PROVISIONING}')`;
const VERSUCH_SQL = `UPDATE provisioning_job SET attempts = attempts + 1 WHERE tenant_id = $1 AND id = $2 RETURNING ${AUFTRAG_SPALTEN}`;

const ZEILEN = z.array(z.record(z.unknown()));

type Zeile = z.infer<typeof ZEILEN>[number];

interface Anspruchseingabe {
  tenantId: string;
  oldNumberId: string;
  lauf: string;
}

type Ersatz = Ergebnis<{ number: GespeicherteNummer; purchase: boolean }>;

export interface ErsatzAnfordern {
  ersatzAnfordern: (eingabe: Anspruchseingabe) => Promise<Ersatz>;
}

function text(zeile: Zeile, spalte: string): string {
  const wert = zeile[spalte];
  if (typeof wert !== "string") throw new Error(`ersatzAnfordern: Spalte ${spalte} ist kein Text`);
  return wert;
}

const textOderNull = (zeile: Zeile, spalte: string): string | null => (zeile[spalte] == null ? null : text(zeile, spalte));

async function erste(client: Verbindung, sql: string, werte: unknown[]): Promise<Zeile | null> {
  return ZEILEN.parse((await client.query(sql, werte)).rows)[0] ?? null;
}

interface Stand {
  alt: Zeile;
  spur: Zeile | null;
  ersatz: Zeile | null;
}

async function liesStand(client: Verbindung, { tenantId, oldNumberId }: Anspruchseingabe): Promise<Stand> {
  const alt = await erste(client, ALT_LESEN_SQL, [tenantId, oldNumberId]);
  if (!alt) throw new Error(`ersatzAnfordern: Nummer ${oldNumberId} nicht gefunden`);
  const spur = await erste(client, SPUR_MIT_ZEILE_SQL, [tenantId, swapKey(oldNumberId)]);
  const ersatz = spur && (await erste(client, ERSATZ_LESEN_SQL, [tenantId, text(spur, "number_id")]));
  return { alt, spur, ersatz };
}

function lage({ alt, spur, ersatz }: Stand): ErsatzLage {
  return {
    altStatus: text(alt, "status"),
    spur: spur ? { attempts: Number(spur["attempts"]) } : null,
    ersatz: ersatz ? { status: text(ersatz, "status"), e164: textOderNull(ersatz, "e164") } : null,
    anspruchGilt: ersatz?.["anspruch_gilt"] === true,
  };
}

async function legeErsatzAn(client: Verbindung, { tenantId, lauf }: Anspruchseingabe, alt: Zeile) {
  const ersatzId = newId("num");
  const alteId = text(alt, "id");
  const land = kauflandFuer(textOderNull(alt, "country") ?? undefined);
  await client.query(ERSATZ_ANLEGEN_SQL, [ersatzId, tenantId, DEFAULT_PROVIDER, land]);
  await client.query(SPUR_SQL, [newId("job"), tenantId, ersatzId, swapKey(alteId), jetztDatum().toISOString()]);
  await anspruchSetzen(client, { tenantId, numberId: ersatzId, lauf });
  return { ersatzId, spur: await erste(client, SPUR_MIT_ZEILE_SQL, [tenantId, swapKey(alteId)]) };
}

async function setzeErsatzFort(client: Verbindung, { tenantId, lauf }: Anspruchseingabe, spur: Zeile) {
  const ersatzId = text(spur, "number_id");
  if (!(await client.query(ERSATZ_WIEDER_OEFFNEN_SQL, [tenantId, ersatzId])).rowCount) return null;
  await anspruchSetzen(client, { tenantId, numberId: ersatzId, lauf });
  return { ersatzId, spur: await erste(client, VERSUCH_SQL, [tenantId, text(spur, "id")]) };
}

export function macheErsatzAnfordern(schreibend: Laeufer): ErsatzAnfordern {
  async function anfordern(client: Verbindung, eingabe: Anspruchseingabe): Promise<Ersatz> {
    const { tenantId } = eingabe;
    await client.query(SPERRE_SQL, [tenantId]);
    const entscheide = async () => {
      const stand = await liesStand(client, eingabe);
      return { stand, entscheidung: ersatzEntscheidung(lage(stand)) };
    };
    const fertig = ({ stand, entscheidung }: Awaited<ReturnType<typeof entscheide>>): Ersatz | null => {
      if (!entscheidung.ok) return entscheidung;
      if (entscheidung.wert === "fertig" && stand.ersatz) return ok({ number: zeileZuNummer(stand.ersatz), purchase: false });
      return null;
    };
    const erster = await entscheide();
    const sofort = fertig(erster);
    if (sofort) return sofort;
    const { stand } = erster;
    const angelegt = stand.spur ? await setzeErsatzFort(client, eingabe, stand.spur) : await legeErsatzAn(client, eingabe, stand.alt);
    if (!angelegt) {
      const neu = fertig(await entscheide());
      if (!neu) throw new Error("ersatzAnfordern: Ersatz nicht wieder zu oeffnen");
      return neu;
    }
    const nummer = await erste(client, ALT_LESEN_SQL, [tenantId, angelegt.ersatzId]);
    if (!nummer || !angelegt.spur) throw new Error("ersatzAnfordern: Ersatz nach dem Anlegen nicht lesbar");
    return ok({ number: zeileZuNummer(nummer), purchase: true });
  }
  return {
    ersatzAnfordern: (eingabe) => inTransaktion(schreibend, eingabe.tenantId, (client) => anfordern(client, eingabe)),
  };
}
