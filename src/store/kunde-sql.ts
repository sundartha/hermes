import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import {
  EINSTELLUNGEN_NACHLADEN_FRIST_MS,
  ownerIdentity,
  resolveProfileFrom,
  sanitizeProfile,
  type AboLesung,
  type GespeicherterKunde,
  type Kundeneinstellungen,
  type Kundenkontext,
  type Standort,
} from "../begriffe/eingang.ts";
import { innerhalbFrist } from "../utils/eingang.ts";
import { einstellungenUpsert, rowToSettings } from "./einstellungen-sql.js";
import { einstellungenPatch } from "./zustand/einstellungen.ts";
import { defaultSettings } from "./leerzustaende.js";
import { ABO_SPALTEN, aboLesungAus } from "./mandant-sql.ts";
import { STAMMDATEN_SPALTEN, standortAus, zeitzoneAus } from "./zustand/mandant.ts";

const ERSTER_WERT_PLATZHALTER = 2;
const LESEFEHLER = "[pg] kunde lesen fehlgeschlagen:";
const FRIST_ABGELAUFEN = "Frist abgelaufen";

const HANDY_FENSTER_SPALTEN = ["handy_fenster_bis", "handy_anrufer"].map(
  (spalte) => `CASE WHEN t.handy_fenster_bis > now() THEN t.${spalte} END AS ${spalte}`,
);
const KONTEN_SPALTE = `(SELECT COALESCE(json_agg(json_build_object('sub', a.sub, 'email', a.email) ORDER BY a.created_at DESC, a.sub ASC), '[]')
    FROM account a WHERE a.tenant_id = i.id) AS konten`;
const VORHANDEN_SQL = "SELECT 1 FROM tenant WHERE id = $1";
const NAME_SETZEN_SQL = `UPDATE tenant SET owner_name = $2, first_name = COALESCE($3, first_name)
  WHERE id = $1 AND COALESCE(owner_name, '') = '' RETURNING owner_name, first_name`;

const EINSTELLUNGEN_SPERREN_SQL = "SELECT * FROM settings WHERE tenant_id = $1 FOR UPDATE";
const PROFIL_AENDERN_SQL = `INSERT INTO profile (tenant_id, data) VALUES ($1, $2)
  ON CONFLICT (tenant_id) DO UPDATE SET data = profile.data || EXCLUDED.data RETURNING data`;
const PROFIL_LOESCHEN_SQL = "DELETE FROM profile WHERE tenant_id = $1 RETURNING tenant_id";

type Zeile = Record<string, unknown>;
type Stammdaten = Pick<GespeicherterKunde, "ownerName" | "firstName" | "privateNumber" | keyof Standort>;
type Identitaet = Pick<GespeicherterKunde, "ownerName" | "firstName">;

interface GelesenerKunde extends Stammdaten {
  settings: Kundeneinstellungen;
  profile: NonNullable<Parameters<typeof resolveProfileFrom>[1]> | null;
}

interface KundeMitAbo extends GelesenerKunde {
  aboLesung: AboLesung;
  handyFenster: HandyFenster | null;
  konten: unknown;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Runner {
  withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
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

function kundeAusZeile(zeile: Zeile | undefined): GelesenerKunde {
  const lies = (feld: keyof Stammdaten): string | null => text(zeile?.[STAMMDATEN_SPALTEN[feld]]);
  const hatEinstellungen = zeile?.["tenant_id"] != null;
  return {
    ownerName: lies("ownerName"),
    firstName: lies("firstName"),
    privateNumber: lies("privateNumber"),
    ...standortAus(lies),
    settings: hatEinstellungen ? rowToSettings(zeile) : defaultSettings(),
    profile: objekt(zeile?.["profil"]),
  };
}

function rueckfall(): GelesenerKunde {
  const kunde = kundeAusZeile(undefined);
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

function kontextAusKunde(tenantId: string, kunde: Identitaet & Pick<GelesenerKunde, "settings">): Kundenkontext {
  const ownerName = kunde.ownerName ?? "";
  const firstName = kunde.firstName ?? "";
  return {
    tenantId,
    ownerName,
    firstName: firstName === "" ? ersterVorname(ownerName) : firstName,
    settings: kunde.settings,
  };
}

const nichtGefunden = (name: string, tenantId: string): Error =>
  new Error(`${name}: Tenant ${tenantId} nicht gefunden`);

interface Optionen {
  runner: Runner;
  fristMs: number;
}

interface KundeLeser {
  kunde: (tenantId: string) => Promise<GelesenerKunde>;
  kundeMitAbo: (tenantId: string) => Promise<KundeMitAbo>;
  kundeOderRueckfall: (tenantId: string) => Promise<GelesenerKunde>;
  tenantContext: (tenantId: string) => Promise<Kundenkontext & Pick<GelesenerKunde, "profile">>;
  tenantPrivateNumber: (tenantId: string) => Promise<string | null>;
  resolveProfile: (tenantId: string) => Promise<ReturnType<typeof resolveProfileFrom>>;
  ensureTenant: (tenantId: string) => Promise<boolean>;
}

type Schreiben = <T>(tenantId: string, arbeit: (client: Client) => Promise<T>) => Promise<T>;

const tenantSpalten = (spalten: readonly string[]): string[] => spalten.map((spalte) => `t.${spalte}`);
const kundeSql = (spalten: readonly string[]): string => `SELECT ${spalten.join(", ")}, s.*, p.data AS profil
    FROM tenant t
    RIGHT JOIN (SELECT $1::text AS id) i ON t.id = i.id
    LEFT JOIN settings s ON s.tenant_id = i.id
    LEFT JOIN profile p ON p.tenant_id = i.id`;
const LESEN_SQL = kundeSql(tenantSpalten(Object.values(STAMMDATEN_SPALTEN)));
const MIT_ABO_LESEN_SQL = kundeSql([
  ...tenantSpalten([...Object.values(STAMMDATEN_SPALTEN), ...ABO_SPALTEN]),
  ...HANDY_FENSTER_SPALTEN,
  KONTEN_SPALTE,
]);

function macheLeser({ runner, fristMs }: Optionen): KundeLeser {
  async function zeileLesen(tenantId: string, sql: string): Promise<Zeile | undefined> {
    const gelesen = runner.withClient((client) =>
      imMandantenArbeit(client, { tenantId }, async () => (await client.query(sql, [tenantId])).rows[0]),
    );
    const zeile: unknown = await innerhalbFrist(gelesen, fristMs, () => {
      console.error(LESEFEHLER, FRIST_ABGELAUFEN);
    });
    if (zeile === false) throw Object.assign(new Error(FRIST_ABGELAUFEN), { frist: true });
    return alsZeile(zeile);
  }

  const kunde = async (tenantId: string): Promise<GelesenerKunde> => kundeAusZeile(await zeileLesen(tenantId, LESEN_SQL));

  async function kundeMitAbo(tenantId: string): Promise<KundeMitAbo> {
    const zeile = await zeileLesen(tenantId, MIT_ABO_LESEN_SQL);
    return {
      ...kundeAusZeile(zeile),
      aboLesung: aboLesungAus(zeile),
      handyFenster: handyFensterAus(zeile),
      konten: zeile?.["konten"],
    };
  }

  async function kundeOderRueckfall(tenantId: string): Promise<GelesenerKunde> {
    try {
      return await kunde(tenantId);
    } catch (err) {
      console.error(LESEFEHLER, fehlertext(err));
      return rueckfall();
    }
  }

  return {
    kunde,
    kundeMitAbo,
    kundeOderRueckfall,
    async tenantContext(tenantId) {
      const gelesen = await kundeOderRueckfall(tenantId);
      return { ...kontextAusKunde(tenantId, gelesen), ...zeitzoneAus(gelesen), profile: gelesen.profile };
    },
    tenantPrivateNumber: async (tenantId) => (await kundeOderRueckfall(tenantId)).privateNumber,
    resolveProfile: async (tenantId) => resolveProfileFrom(tenantId, (await kundeOderRueckfall(tenantId)).profile),
    async ensureTenant(tenantId) {
      try {
        return (await runner.withClient((client) => client.query(VORHANDEN_SQL, [tenantId]))).rows.length > 0;
      } catch (err) {
        console.error("[pg] ensureTenant fehlgeschlagen:", fehlertext(err));
        return false;
      }
    },
  };
}

function macheSchreiber(schreiben: Schreiben): {
  setTenantGeo: (tenantId: string, patch: Zeile) => Promise<Zeile>;
  identitaetSetzenFallsLeer: (tenantId: string, identitaet?: Zeile) => Promise<Identitaet | null>;
} {
  function setTenantGeo(tenantId: string, patch: Zeile): Promise<Zeile> {
    const felder = Object.values(standortAus((feld) => feld)).filter((feld) => patch[feld] !== undefined);
    if (felder.length === 0) return Promise.resolve({});
    const setzen = felder.map((feld, index) => `${STAMMDATEN_SPALTEN[feld]} = $${String(index + ERSTER_WERT_PLATZHALTER)}`);
    return schreiben(tenantId, async (client) => {
      const { rows } = await client.query(`UPDATE tenant SET ${setzen.join(", ")} WHERE id = $1 RETURNING id`, [
        tenantId,
        ...felder.map((feld) => patch[feld]),
      ]);
      if (rows.length === 0) throw nichtGefunden("setTenantGeo", tenantId);
      return Object.fromEntries(felder.map((feld) => [feld, patch[feld]]));
    });
  }

  function identitaetSetzenFallsLeer(tenantId: string, { firstName, lastName }: Zeile = {}): Promise<Identitaet | null> {
    const neu = ownerIdentity(firstName, lastName);
    if (neu.ownerName === null) return Promise.resolve(null);
    return schreiben(tenantId, async (client) => {
      const { rows } = await client.query(NAME_SETZEN_SQL, [tenantId, neu.ownerName, neu.firstName]);
      const zeile = rows[0];
      if (zeile === undefined) return null;
      return { ownerName: text(zeile["owner_name"]), firstName: text(zeile["first_name"]) };
    });
  }

  return {
    setTenantGeo,
    identitaetSetzenFallsLeer,
  };
}

function macheEinstellungsSchreiber(schreiben: Schreiben): {
  updateSettings: (tenantId: string, patch: Zeile | null | undefined) => Promise<{ settings: Kundeneinstellungen; changed: string[] }>;
  setProfile: (tenantId: string, patch: Zeile) => Promise<{ profile: Zeile; changed: string[] }>;
  deleteProfile: (tenantId: string) => Promise<boolean>;
} {
  function updateSettings(tenantId: string, patch: Zeile | null | undefined) {
    return schreiben(tenantId, async (client) => {
      const { rows } = await client.query(EINSTELLUNGEN_SPERREN_SQL, [tenantId]);
      const zeile = rows[0];
      const aktuell: Kundeneinstellungen = zeile === undefined ? defaultSettings() : rowToSettings(zeile);
      const { settings, changed } = einstellungenPatch(aktuell, patch);
      if (changed.length === 0) return { settings: aktuell, changed };
      const gespeichert: unknown = await einstellungenUpsert(client, tenantId, { settings, schluessel: changed });
      return { settings: rowToSettings(gespeichert), changed };
    });
  }

  function setProfile(tenantId: string, patch: Zeile) {
    const sauber = alsZeile(sanitizeProfile(patch)) ?? {};
    return schreiben(tenantId, async (client) => {
      const { rows } = await client.query(PROFIL_AENDERN_SQL, [tenantId, JSON.stringify(sauber)]);
      return { profile: alsZeile(rows[0]?.["data"]) ?? {}, changed: Object.keys(sauber) };
    });
  }

  async function deleteProfile(tenantId: string): Promise<boolean> {
    const { rows } = await schreiben(tenantId, (client) => client.query(PROFIL_LOESCHEN_SQL, [tenantId]));
    return rows.length > 0;
  }

  return { updateSettings, setProfile, deleteProfile };
}

export function macheKundeSql({
  runner,
  schreiber = runner,
  fristMs = EINSTELLUNGEN_NACHLADEN_FRIST_MS,
}: {
  runner: Runner;
  schreiber?: Runner;
  fristMs?: number | undefined;
}): KundeLeser & ReturnType<typeof macheSchreiber> & ReturnType<typeof macheEinstellungsSchreiber> {
  const schreiben: Schreiben = (tenantId, arbeit) =>
    schreiber.withClient((client) => imMandantenArbeit(client, { tenantId }, arbeit));
  return { ...macheLeser({ runner, fristMs }), ...macheEinstellungsSchreiber(schreiben), ...macheSchreiber(schreiben) };
}
