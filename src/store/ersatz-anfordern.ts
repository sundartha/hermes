import { NUMBER_STATUS } from "../begriffe/nummern.ts";
import { DEFAULT_PROVIDER, NUMBER_SWAP_JOB } from "../begriffe/nummern-vergabe.ts";
import { kauflandFuer } from "../begriffe/rufnummern.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";
import { ok, type Ergebnis } from "../utils/ergebnis.ts";
import { AUFTRAG_SPALTEN, alsAuftrag } from "./offene-auftraege-sql.js";
import { NICHT_ZAEHLEND, PLATTFORM_LEBENDE_SQL, PLATTFORM_SPERRE_SQL, SPERRE_SQL, SPUR_SQL } from "./nummern-sql.js";
import { anspruchSetzen, inTransaktion, type Client, type Runner } from "./nummernkauf-anspruch-sql.ts";
import { ersatzEntscheidung, swapKey, type ErsatzLage } from "./zustand/nummern.ts";
import { newId } from "./zustand/grundlagen.js";

const ALT_LESEN_SQL = `SELECT * FROM number WHERE tenant_id = $1 AND id = $2`;
const SPUR_MIT_ZEILE_SQL = `SELECT ${AUFTRAG_SPALTEN} FROM provisioning_job
  WHERE tenant_id = $1 AND kind = '${NUMBER_SWAP_JOB}' AND idempotency_key = $2`;
const ERSATZ_LESEN_SQL = `SELECT *, coalesce(kauf_anspruch_bis > now(), false) AS anspruch_gilt FROM number WHERE tenant_id = $1 AND id = $2`;
const ERSATZ_ANLEGEN_SQL = `INSERT INTO number (id, tenant_id, provider, status, country) VALUES ($1, $2, $3, '${NUMBER_STATUS.PROVISIONING}', $4)`;
const ERSATZ_WIEDER_OEFFNEN_SQL = `UPDATE number SET status = '${NUMBER_STATUS.PROVISIONING}' WHERE tenant_id = $1 AND id = $2 AND status IN ('${NUMBER_STATUS.FAILED}', '${NUMBER_STATUS.PROVISIONING}')`;
const VERSUCH_SQL = `UPDATE provisioning_job SET attempts = attempts + 1 WHERE tenant_id = $1 AND id = $2 RETURNING ${AUFTRAG_SPALTEN}`;
const OHNE_ERSATZ = "";

type Zeile = Record<string, unknown>;

interface Anspruchseingabe {
  tenantId: string;
  oldNumberId: string;
  maxNumbers: number;
  lauf: string;
}

export interface Ersatz<N> {
  ergebnis: Ergebnis<{ number: N; purchase: boolean }>;
  auftrag?: ReturnType<typeof alsAuftrag> | undefined;
}

export interface ErsatzAnfordern<N> {
  ersatzAnfordern: (eingabe: Anspruchseingabe) => Promise<Ersatz<N>>;
}

function text(zeile: Zeile, spalte: string): string {
  const wert = zeile[spalte];
  if (typeof wert !== "string") throw new Error(`ersatzAnfordern: Spalte ${spalte} ist kein Text`);
  return wert;
}

const textOderNull = (zeile: Zeile, spalte: string): string | null => (zeile[spalte] == null ? null : text(zeile, spalte));

async function zeilen(client: Client, sql: string, werte: unknown[]): Promise<Zeile[]> {
  return (await client.query(sql, werte)).rows;
}

async function erste(client: Client, sql: string, werte: unknown[]): Promise<Zeile | null> {
  return (await zeilen(client, sql, werte))[0] ?? null;
}

async function lebendOhne(client: Client, numberId: string): Promise<number> {
  return Number((await erste(client, PLATTFORM_LEBENDE_SQL, [numberId, NICHT_ZAEHLEND]))?.["anzahl"]);
}

interface Stand {
  alt: Zeile;
  spur: Zeile | null;
  ersatz: Zeile | null;
}

async function liesStand(client: Client, { tenantId, oldNumberId }: Anspruchseingabe): Promise<Stand> {
  const alt = await erste(client, ALT_LESEN_SQL, [tenantId, oldNumberId]);
  if (!alt) throw new Error(`ersatzAnfordern: Nummer ${oldNumberId} nicht gefunden`);
  const spur = await erste(client, SPUR_MIT_ZEILE_SQL, [tenantId, swapKey(oldNumberId)]);
  const ersatz = spur && (await erste(client, ERSATZ_LESEN_SQL, [tenantId, text(spur, "number_id")]));
  return { alt, spur, ersatz };
}

function lage({ alt, spur, ersatz }: Stand, maxNumbers: number, lebendOhneErsatz: number): ErsatzLage {
  return {
    altStatus: text(alt, "status"),
    spur: spur ? { attempts: Number(spur["attempts"]) } : null,
    ersatz: ersatz ? { status: text(ersatz, "status"), e164: textOderNull(ersatz, "e164") } : null,
    anspruchGilt: ersatz?.["anspruch_gilt"] === true,
    lebendOhneErsatz,
    maxNumbers,
  };
}

async function legeErsatzAn(client: Client, { tenantId, lauf }: Anspruchseingabe, alt: Zeile) {
  const ersatzId = newId("num");
  const alteId = text(alt, "id");
  const land = kauflandFuer(textOderNull(alt, "country") ?? undefined);
  await client.query(ERSATZ_ANLEGEN_SQL, [ersatzId, tenantId, DEFAULT_PROVIDER, land]);
  await client.query(SPUR_SQL, [newId("job"), tenantId, ersatzId, swapKey(alteId), jetztDatum().toISOString()]);
  await anspruchSetzen(client, { tenantId, numberId: ersatzId, lauf });
  return { ersatzId, spur: await erste(client, SPUR_MIT_ZEILE_SQL, [tenantId, swapKey(alteId)]) };
}

async function setzeErsatzFort(client: Client, { tenantId, lauf }: Anspruchseingabe, spur: Zeile) {
  const ersatzId = text(spur, "number_id");
  if (!(await client.query(ERSATZ_WIEDER_OEFFNEN_SQL, [tenantId, ersatzId])).rowCount) return null;
  await anspruchSetzen(client, { tenantId, numberId: ersatzId, lauf });
  return { ersatzId, spur: await erste(client, VERSUCH_SQL, [tenantId, text(spur, "id")]) };
}

async function sperren(client: Client, tenantId: string): Promise<void> {
  await client.query(SPERRE_SQL, [tenantId]);
  await client.query(PLATTFORM_SPERRE_SQL);
}

export function macheErsatzAnfordern<N>(runner: Runner, zeileZuNummer: (zeile: Zeile) => N): ErsatzAnfordern<N> {
  async function anfordern(client: Client, eingabe: Anspruchseingabe): Promise<Ersatz<N>> {
    const { tenantId, maxNumbers } = eingabe;
    await sperren(client, tenantId);
    const entscheide = async () => {
      const stand = await liesStand(client, eingabe);
      const lebend = await lebendOhne(client, stand.ersatz ? text(stand.ersatz, "id") : OHNE_ERSATZ);
      return { stand, entscheidung: ersatzEntscheidung(lage(stand, maxNumbers, lebend)) };
    };
    const fertig = ({ stand, entscheidung }: Awaited<ReturnType<typeof entscheide>>): Ersatz<N> | null => {
      if (!entscheidung.ok) return { ergebnis: entscheidung };
      if (entscheidung.wert === "fertig" && stand.ersatz) return { ergebnis: ok({ number: zeileZuNummer(stand.ersatz), purchase: false }) };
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
    return { ergebnis: ok({ number: zeileZuNummer(nummer), purchase: true }), auftrag: alsAuftrag(angelegt.spur) };
  }
  return {
    ersatzAnfordern: (eingabe) => inTransaktion(runner, eingabe.tenantId, (client) => anfordern(client, eingabe)),
  };
}
