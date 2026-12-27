import {
  EINSTELLUNGEN_NACHLADEN_FRIST_MS,
  sanitizeProfile,
  TENANT_STATUS,
} from "../begriffe/eingang.ts";
import { einstellungenUpsert, innerhalbFrist, rowToSettings } from "./einstellungen-sql.js";
import { einstellungenPatch } from "./zustand/einstellungen.ts";
import { defaultSettings } from "./leerzustaende.js";
import { applyOwnerIdentity, normalizePrivateNumber, type Mandant } from "./zustand/mandant.ts";

const ERSTER_WERT_PLATZHALTER = 2;
const LESEFEHLER = "[pg] kunde lesen fehlgeschlagen:";
const FRIST_ABGELAUFEN = "Frist abgelaufen";

const LAND_SPERREN_SQL = "SELECT country FROM tenant WHERE id = $1 FOR UPDATE";
const NUMMER_SETZEN_SQL = "UPDATE tenant SET private_number = $2 WHERE id = $1 RETURNING id";
const NUMMER_LOESCHEN_SQL = `UPDATE tenant SET private_number = NULL, handy_fenster_bis = NULL, handy_anrufer = NULL
  WHERE id = $1 AND (private_number IS NOT NULL OR handy_fenster_bis IS NOT NULL OR handy_anrufer IS NOT NULL) RETURNING id`;
const HANDY_FENSTER_OEFFNEN_SQL = `UPDATE tenant SET handy_fenster_bis = now() + interval '10 minutes', handy_anrufer = NULL
  WHERE id = $1`;
const HANDY_ANRUFER_MERKEN_SQL = `UPDATE tenant SET handy_anrufer = $2
  WHERE id = $1 AND handy_fenster_bis > now()
    AND (handy_anrufer IS NULL OR handy_anrufer IN ('', $2))
  RETURNING id`;
const HANDY_BESTAETIGEN_SQL = `UPDATE tenant SET private_number = handy_anrufer, handy_fenster_bis = NULL, handy_anrufer = NULL
  WHERE id = $1 AND handy_fenster_bis > now() AND handy_anrufer = $2 AND handy_anrufer <> ''
  RETURNING id`;
const HANDY_FENSTER_SPALTEN = ["handy_fenster_bis", "handy_anrufer"].map(
  (spalte) => `CASE WHEN t.handy_fenster_bis > now() THEN t.${spalte} END AS ${spalte}`,
);
const NAME_SETZEN_SQL = `UPDATE tenant SET owner_name = $2, first_name = COALESCE($3, first_name)
  WHERE id = $1 AND COALESCE(owner_name, '') = '' RETURNING owner_name, first_name`;

const EINSTELLUNGEN_SPERREN_SQL = "SELECT * FROM settings WHERE tenant_id = $1 FOR UPDATE";
const PROFIL_AENDERN_SQL = `INSERT INTO profile (tenant_id, data) VALUES ($1, $2)
  ON CONFLICT (tenant_id) DO UPDATE SET data = profile.data || EXCLUDED.data RETURNING data`;
const PROFIL_LOESCHEN_SQL = "DELETE FROM profile WHERE tenant_id = $1 RETURNING tenant_id";

const ONBOARDING_SQL = `UPDATE tenant SET
  owner_name = CASE WHEN COALESCE(owner_name, '') = '' THEN $2 ELSE owner_name END,
  first_name = CASE WHEN COALESCE(owner_name, '') = '' THEN $3 ELSE first_name END,
  private_number = COALESCE(private_number, $4)`;
const ONBOARDING_ERSTER_STANDORT = 5;

type Zeile = Record<string, unknown>;
export type Kunde = Record<string, unknown>;

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Runner {
  withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
}

export interface KundenKontext {
  tenantId: string;
  ownerName: string;
  firstName: string;
  settings: unknown;
}

export class PruefFehler extends Error {
  readonly pruefung = true;
}

const text = (wert: unknown): string | null => (typeof wert === "string" ? wert : null);
const objekt = (wert: unknown): object | null => (typeof wert === "object" ? wert : null);
const alsZeile = (wert: unknown): Zeile | undefined =>
  typeof wert === "object" && wert !== null ? Object.fromEntries(Object.entries(wert)) : undefined;
const fehlertext = (fehler: unknown): string => (fehler instanceof Error ? fehler.message : "unbekannter Fehler");

interface HandyFenster {
  bis: string;
  stand: "wartet" | "unterdrueckt" | "gesehen";
  nummer: string | null;
}

function handyFensterAus(zeile: Zeile | undefined): HandyFenster | null {
  const ende = zeile?.["handy_fenster_bis"];
  if (!(ende instanceof Date)) return null;
  const bis = ende.toISOString();
  const anrufer = text(zeile?.["handy_anrufer"]);
  if (anrufer === null) return { bis, stand: "wartet", nummer: null };
  if (anrufer === "") return { bis, stand: "unterdrueckt", nummer: null };
  return { bis, stand: "gesehen", nummer: anrufer };
}

function kundeAusZeile(spalteJeFeld: Record<string, string>, zeile: Zeile | undefined): Kunde {
  const kunde: Kunde = {};
  for (const [feld, spalte] of Object.entries(spalteJeFeld)) kunde[feld] = zeile?.[spalte] ?? null;
  const hatEinstellungen = zeile?.["tenant_id"] != null;
  kunde["settings"] = hatEinstellungen ? rowToSettings(zeile) : defaultSettings();
  kunde["profile"] = objekt(zeile?.["profil"]);
  return kunde;
}

export function rueckfallVon(spalteJeFeld: Record<string, string>): Kunde {
  const kunde = kundeAusZeile(spalteJeFeld, undefined);
  const settings = {
    ...defaultSettings(),
    allowCalendar: false,
    allowBooking: false,
    allowSummaries: false,
    allowCallMemory: false,
    allowBankData: false,
    allowPersonalData: false,
    allowResearch: false,
  };
  return { ...kunde, ownerName: "", settings };
}

const ersterVorname = (name: string): string => name.trim().split(/\s+/)[0] ?? "";

export function kontextAusKunde(tenantId: string, kunde: Kunde): KundenKontext {
  const ownerName = text(kunde["ownerName"]) ?? "";
  const firstName = text(kunde["firstName"]);
  return {
    tenantId,
    ownerName,
    firstName: firstName === null || firstName === "" ? ersterVorname(ownerName) : firstName,
    settings: kunde["settings"],
  };
}

export async function inTransaktion<T>(client: Client, tenantId: string, arbeit: () => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  try {
    await client.query(`SELECT set_config('app.current_tenant', $1, true)`, [tenantId]);
    const ergebnis = await arbeit();
    await client.query("COMMIT");
    return ergebnis;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

const nichtGefunden = (name: string, tenantId: string): Error =>
  new Error(`${name}: Tenant ${tenantId} nicht gefunden`);

function geprueft<T>(pruefung: () => T): T {
  try {
    return pruefung();
  } catch (err) {
    throw new PruefFehler(fehlertext(err));
  }
}

type AboLesungAus = (tenantId: string, zeile: Zeile | undefined) => unknown;

interface Optionen {
  runner: Runner;
  spalteJeFeld: Record<string, string>;
  aboSpalten: readonly string[];
  aboLesungAus: AboLesungAus;
  fristMs: number;
  protokoll: Pick<Console, "error">;
}

type Schreiben = <T>(tenantId: string, arbeit: (client: Client) => Promise<T>) => Promise<T>;

function macheLeser({ runner, spalteJeFeld, aboSpalten, aboLesungAus, fristMs, protokoll }: Optionen): {
  lesen: (tenantId: string) => Promise<Kunde>;
  lesenMitAbo: (tenantId: string) => Promise<Kunde>;
  lesenOderRueckfall: (tenantId: string) => Promise<Kunde>;
} {
  const tenantSpalten = (spalten: readonly string[]): string[] => spalten.map((spalte) => `t.${spalte}`);
  const stammdatenSpalten = tenantSpalten(Object.values(spalteJeFeld));
  const kundeSql = (spalten: readonly string[]): string => `SELECT ${spalten.join(", ")}, s.*, p.data AS profil
    FROM tenant t
    RIGHT JOIN (SELECT $1::text AS id) i ON t.id = i.id
    LEFT JOIN settings s ON s.tenant_id = i.id
    LEFT JOIN profile p ON p.tenant_id = i.id`;
  const ohneAboSql = kundeSql(stammdatenSpalten);
  const mitAboSql = kundeSql([...stammdatenSpalten, ...tenantSpalten(aboSpalten), ...HANDY_FENSTER_SPALTEN]);

  async function zeileLesen(tenantId: string, sql: string): Promise<Zeile | undefined> {
    const gelesen = runner.withClient((client) =>
      inTransaktion(client, tenantId, async () => (await client.query(sql, [tenantId])).rows[0]),
    );
    const zeile: unknown = await innerhalbFrist(gelesen, fristMs, () => {
      protokoll.error(LESEFEHLER, FRIST_ABGELAUFEN);
    });
    if (zeile === false) throw new Error(FRIST_ABGELAUFEN);
    return alsZeile(zeile);
  }

  async function lesen(tenantId: string): Promise<Kunde> {
    return kundeAusZeile(spalteJeFeld, await zeileLesen(tenantId, ohneAboSql));
  }

  async function lesenMitAbo(tenantId: string): Promise<Kunde> {
    const zeile = await zeileLesen(tenantId, mitAboSql);
    return {
      ...kundeAusZeile(spalteJeFeld, zeile),
      aboLesung: aboLesungAus(tenantId, zeile),
      handyFenster: handyFensterAus(zeile),
    };
  }

  async function lesenOderRueckfall(tenantId: string): Promise<Kunde> {
    try {
      return await lesen(tenantId);
    } catch (err) {
      protokoll.error(LESEFEHLER, fehlertext(err));
      return rueckfallVon(spalteJeFeld);
    }
  }

  return { lesen, lesenMitAbo, lesenOderRueckfall };
}

export async function onboardingSchreiben(
  client: Client,
  { spalteJeFeld, tenantId, werte }: { spalteJeFeld: Record<string, string>; tenantId: string; werte: Zeile },
): Promise<void> {
  const { firstName, lastName, privateNumber, ...standort } = werte;
  const neu: Mandant = { id: tenantId, status: TENANT_STATUS.ACTIVE };
  applyOwnerIdentity(neu, firstName, lastName);
  const felder = Object.keys(standort).filter((feld) => spalteJeFeld[feld] !== undefined);
  const setzen = felder.map(
    (feld, index) => `, ${spalteJeFeld[feld] ?? ""} = $${String(index + ONBOARDING_ERSTER_STANDORT)}`,
  );
  const sql = `${ONBOARDING_SQL}${setzen.join("")} WHERE id = $1`;
  const parameter = [tenantId, neu.ownerName ?? null, neu.firstName ?? null, privateNumber, ...felder.map((feld) => standort[feld])];
  await client.query(sql, parameter);
}

function macheSchreiber(schreiben: Schreiben, loeschen: Runner["withClient"], spalteJeFeld: Record<string, string>): {
  privateNummerSetzen: (tenantId: string, roh: unknown) => Promise<string | null>;
  stammdatenSetzen: (tenantId: string, patch: Zeile) => Promise<Zeile>;
  identitaetSetzenFallsLeer: (tenantId: string, identitaet?: Zeile) => Promise<Zeile | null>;
  privateNummerLoeschen: (tenantId: string) => Promise<number>;
} {
  function privateNummerSetzen(tenantId: string, roh: unknown): Promise<string | null> {
    return schreiben(tenantId, async (client) => {
      const { rows } = await client.query(LAND_SPERREN_SQL, [tenantId]);
      if (rows.length === 0) throw nichtGefunden("setPrivateNumber", tenantId);
      const nummer = geprueft(() => normalizePrivateNumber(roh, text(rows[0]?.["country"])));
      await client.query(NUMMER_SETZEN_SQL, [tenantId, nummer]);
      return nummer;
    });
  }

  function stammdatenSetzen(tenantId: string, patch: Zeile): Promise<Zeile> {
    const felder = Object.keys(patch).filter((feld) => spalteJeFeld[feld] !== undefined && patch[feld] !== undefined);
    if (felder.length === 0) return Promise.resolve({});
    const setzen = felder.map((feld, index) => `${spalteJeFeld[feld] ?? ""} = $${String(index + ERSTER_WERT_PLATZHALTER)}`);
    return schreiben(tenantId, async (client) => {
      const { rows } = await client.query(`UPDATE tenant SET ${setzen.join(", ")} WHERE id = $1 RETURNING id`, [
        tenantId,
        ...felder.map((feld) => patch[feld]),
      ]);
      if (rows.length === 0) throw nichtGefunden("setTenantGeo", tenantId);
      return Object.fromEntries(felder.map((feld) => [feld, patch[feld]]));
    });
  }

  function identitaetSetzenFallsLeer(tenantId: string, { firstName, lastName }: Zeile = {}): Promise<Zeile | null> {
    const neu: Mandant = { id: tenantId, status: TENANT_STATUS.ACTIVE };
    applyOwnerIdentity(neu, firstName, lastName);
    const ownerName = neu.ownerName ?? null;
    if (ownerName === null || ownerName === "") return Promise.resolve(null);
    return schreiben(tenantId, async (client) => {
      const { rows } = await client.query(NAME_SETZEN_SQL, [tenantId, ownerName, neu.firstName ?? null]);
      const zeile = rows[0];
      if (zeile === undefined) return null;
      return { ownerName: text(zeile["owner_name"]), firstName: text(zeile["first_name"]) };
    });
  }

  async function privateNummerLoeschen(tenantId: string): Promise<number> {
    const { rows } = await loeschen((client) => client.query(NUMMER_LOESCHEN_SQL, [tenantId]));
    return rows.length;
  }

  return {
    privateNummerSetzen,
    stammdatenSetzen,
    identitaetSetzenFallsLeer,
    privateNummerLoeschen,
  };
}

function macheEinstellungsSchreiber(schreiben: Schreiben): {
  einstellungenAendern: (tenantId: string, patch: Zeile | null | undefined) => Promise<{ settings: Zeile; changed: string[] }>;
  profilAendern: (tenantId: string, patch: Zeile) => Promise<{ profile: Zeile; changed: string[] }>;
  profilLoeschen: (tenantId: string) => Promise<boolean>;
} {
  function einstellungenAendern(tenantId: string, patch: Zeile | null | undefined) {
    return schreiben(tenantId, async (client) => {
      const { rows } = await client.query(EINSTELLUNGEN_SPERREN_SQL, [tenantId]);
      const zeile = rows[0];
      const aktuell: Zeile = zeile === undefined ? defaultSettings() : rowToSettings(zeile);
      const { settings, changed } = einstellungenPatch(aktuell, patch);
      if (changed.length === 0) return { settings: aktuell, changed };
      const gespeichert: unknown = await einstellungenUpsert(client, tenantId, { settings, schluessel: changed });
      return { settings: rowToSettings(alsZeile(gespeichert)), changed };
    });
  }

  function profilAendern(tenantId: string, patch: Zeile) {
    const sauber = alsZeile(sanitizeProfile(patch)) ?? {};
    return schreiben(tenantId, async (client) => {
      const { rows } = await client.query(PROFIL_AENDERN_SQL, [tenantId, JSON.stringify(sauber)]);
      return { profile: alsZeile(rows[0]?.["data"]) ?? {}, changed: Object.keys(sauber) };
    });
  }

  async function profilLoeschen(tenantId: string): Promise<boolean> {
    const { rows } = await schreiben(tenantId, (client) => client.query(PROFIL_LOESCHEN_SQL, [tenantId]));
    return rows.length > 0;
  }

  return { einstellungenAendern, profilAendern, profilLoeschen };
}

function macheHandyVerbinden(schreiben: Schreiben): {
  handyFensterOeffnen: (tenantId: string) => Promise<void>;
  handyAnruferMerken: (tenantId: string, anrufer: string) => Promise<boolean>;
  handyBestaetigen: (tenantId: string, nummer: unknown) => Promise<boolean>;
} {
  async function handyFensterOeffnen(tenantId: string): Promise<void> {
    await schreiben(tenantId, (client) => client.query(HANDY_FENSTER_OEFFNEN_SQL, [tenantId]));
  }

  async function handyAnruferMerken(tenantId: string, anrufer: string): Promise<boolean> {
    const { rows } = await schreiben(tenantId, (client) => client.query(HANDY_ANRUFER_MERKEN_SQL, [tenantId, anrufer]));
    return rows.length > 0;
  }

  async function handyBestaetigen(tenantId: string, nummer: unknown): Promise<boolean> {
    const { rows } = await schreiben(tenantId, (client) => client.query(HANDY_BESTAETIGEN_SQL, [tenantId, text(nummer)]));
    return rows.length > 0;
  }

  return { handyFensterOeffnen, handyAnruferMerken, handyBestaetigen };
}

export function macheKundeSql({
  runner,
  schreiber = runner,
  spalteJeFeld,
  aboSpalten,
  aboLesungAus,
  fristMs = EINSTELLUNGEN_NACHLADEN_FRIST_MS,
  protokoll = console,
}: {
  runner: Runner;
  schreiber?: Runner;
  spalteJeFeld: Record<string, string>;
  aboSpalten: readonly string[];
  aboLesungAus: AboLesungAus;
  fristMs?: number;
  protokoll?: Pick<Console, "error">;
}): ReturnType<typeof macheLeser> &
  ReturnType<typeof macheSchreiber> &
  ReturnType<typeof macheEinstellungsSchreiber> &
  ReturnType<typeof macheHandyVerbinden> {
  const schreiben: Schreiben = (tenantId, arbeit) =>
    schreiber.withClient((client) => inTransaktion(client, tenantId, () => arbeit(client)));
  return {
    ...macheLeser({ runner, spalteJeFeld, aboSpalten, aboLesungAus, fristMs, protokoll }),
    ...macheEinstellungsSchreiber(schreiben),
    ...macheHandyVerbinden(schreiben),
    ...macheSchreiber(schreiben, (arbeit) => schreiber.withClient(arbeit), spalteJeFeld),
  };
}
