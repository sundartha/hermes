import { z } from "zod";

import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import type { Leser } from "../db/ueber-alle-kunden.ts";
import { ANRUF_BEGINN_FRIST_MS } from "../begriffe/eingang.ts";
import { angehalteneZeit, fehlerText } from "../utils/eingang.ts";
import { imMandanten } from "./im-mandanten.ts";
import { beanspruecheJeKunde } from "./kunde-mit-faelligem.ts";

export interface Laeufer {
  withClient: <T>(arbeit: (client: Leser<{ tenant_id: string }>) => Promise<T>) => Promise<T>;
}

interface Abfrage {
  versatzMs?: number;
  ohneArt?: string;
  reihenfolge?: string;
}

interface Abholung {
  arten: readonly string[];
  limitJeMandant: number;
  leaseMs: number;
  jetzt: string | null;
  fremde?: string[] | undefined;
  abfrage?: Abfrage | undefined;
}

export interface FaelligeFrist {
  callId: string;
  tenantId: string;
  faelligAt: string;
  versuche: number;
}

export interface Fristanfrage {
  art: string;
  limitJeMandant: number;
  leaseMs: number;
}

interface Frist<Zeitpunkt = string> {
  callId: string;
  tenantId: string;
  faelligAt: Zeitpunkt;
}

type BesitzLage = () => Promise<{ eigene: string; lebende: string[] | null }>;

export interface FristenSpeicher {
  setzeHoechstdauer: (frist: Frist & { maxDurationS?: number | null | undefined }) => Promise<void>;
  setzeGeld: (frist: Frist) => Promise<unknown>;
  setzeAbfrage: (frist: Frist) => Promise<unknown>;
  setzeUebergabe: (frist: Frist<string | null | undefined>) => Promise<unknown>;
  faellige: (anfrage: Fristanfrage) => Promise<FaelligeFrist[]>;
}

const ANRUFZEILEN = z.array(z.object({ id: z.string(), tenant_id: z.string(), instanz: z.string().nullable() }));
const GEFUNDENE = z.array(z.object({ call_id: z.string(), art: z.string() }));
const BEANSPRUCHTE = z.array(
  z.object({ call_id: z.string(), art: z.string(), tenant_id: z.string(), faellig_um: z.coerce.date(), versuche: z.number() }),
);

const FEHLER = "[fristen] faellige Fristen lesen fehlgeschlagen:";
const NUR_OHNE_LEBENDEN_BESITZER = Object.freeze(new Set<string>(["abfrage", "uebergabe"]));
const FOLGT_DER_ANWENDUNGSUHR = Object.freeze(new Set<string>(["abfrage", "beginn"]));
const ARTEN: readonly string[] = Object.freeze(["hoechstdauer", "geld", "abfrage", "uebergabe", "beginn"]);
const BEGINN_REIHENFOLGE = "versuche, faellig_um, call_id";
const ANRUF_SPERREN_SQL = `WITH anruf AS (
  SELECT id, tenant_id, instanz FROM call WHERE tenant_id = $1 AND id = $2 AND status = 'active' FOR UPDATE)`;
const SETZEN_HOECHSTDAUER_SQL =
  "UPDATE call SET max_duration_s = COALESCE($3::int, max_duration_s) WHERE tenant_id = $1 AND id = $2 AND status = 'active' RETURNING id, tenant_id, instanz";
const EINTRAGEN_HOECHSTDAUER_SQL = `INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, instanz)
  VALUES ($1, 'hoechstdauer', $2, $3::timestamptz, $4)
  ON CONFLICT (call_id, art) DO UPDATE SET faellig_um = EXCLUDED.faellig_um, tenant_id = EXCLUDED.tenant_id, instanz = EXCLUDED.instanz`;
const setzenSql = (art: string, bei: string) => `${ANRUF_SPERREN_SQL}
INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, instanz)
SELECT id, '${art}', tenant_id, $3::timestamptz, instanz FROM anruf
ON CONFLICT (call_id, art) DO UPDATE SET ${bei}, tenant_id = EXCLUDED.tenant_id, instanz = EXCLUDED.instanz`;
const SETZEN_GELD_SQL = setzenSql("geld", "faellig_um = EXCLUDED.faellig_um, versuche = 0, lease_bis = NULL");
const SETZEN_ABFRAGE_SQL = setzenSql("abfrage", "faellig_um = EXCLUDED.faellig_um, versuche = 0, lease_bis = NULL");
const SETZEN_UEBERGABE_SQL = setzenSql("uebergabe", "faellig_um = LEAST(anruf_frist.faellig_um, EXCLUDED.faellig_um), versuche = 0");
const LOESCHEN_UEBERGABE_SQL = `${ANRUF_SPERREN_SQL}
DELETE FROM anruf_frist f USING anruf WHERE f.call_id = anruf.id AND f.tenant_id = anruf.tenant_id AND f.art = 'uebergabe'`;

const GRUND = "Beansprucht faellige Fristen mehrerer Kunden in einem Zug";
const ohneArtSql = (art: string) =>
  ` AND NOT EXISTS (SELECT 1 FROM anruf_frist o WHERE o.call_id = anruf_frist.call_id AND o.art = '${art}')`;
const faelligSql = ({ jetzt, fremde }: { jetzt: string; fremde: string }, { versatzMs = 0, ohneArt }: Abfrage) =>
  `faellig_um <= ${jetzt} - ${String(versatzMs)} * interval '1 millisecond' AND (lease_bis IS NULL OR lease_bis <= ${jetzt})
    AND NOT COALESCE(instanz = ANY(${fremde}::text[]), false)${ohneArt ? ohneArtSql(ohneArt) : ""}`;
const jetztSql = (parameter: string) => `COALESCE(${parameter}::timestamptz, now())`;
const suchenSql = (abfrage: Abfrage) => `SELECT call_id, art, tenant_id FROM (
  SELECT call_id, art, tenant_id, row_number() OVER (PARTITION BY tenant_id, art ORDER BY ${abfrage.reihenfolge ?? "faellig_um, call_id"}) AS platz
  FROM anruf_frist WHERE art = ANY($1::text[]) AND ${faelligSql({ jetzt: jetztSql("$3"), fremde: "$4" }, abfrage)}) kandidaten
WHERE platz <= $2`;
const beanspruchenSql = (abfrage: Abfrage) => `WITH gesperrt AS (
  SELECT call_id, art FROM anruf_frist
  WHERE tenant_id = $1 AND (call_id, art) IN (SELECT * FROM unnest($2::text[], $3::text[])) AND ${faelligSql({ jetzt: jetztSql("$5"), fremde: "$6" }, abfrage)}
  FOR UPDATE SKIP LOCKED)
UPDATE anruf_frist f SET lease_bis = ${jetztSql("$5")} + $4::double precision * interval '1 millisecond', versuche = f.versuche + 1
FROM gesperrt g WHERE f.call_id = g.call_id AND f.art = g.art
RETURNING f.call_id, f.art, f.tenant_id, f.faellig_um, f.versuche::int AS versuche`;

export async function holeFaellige(
  runner: Laeufer,
  { arten, limitJeMandant, leaseMs, jetzt, fremde = [], abfrage = {} }: Abholung,
): Promise<(FaelligeFrist & { art: string })[]> {
  const zeilen = await beanspruecheJeKunde({ runner, schreiber: runner }, {
    grund: GRUND,
    suche: suchenSql(abfrage),
    werte: [arten, limitJeMandant, jetzt, fremde],
    beanspruchen: (client, { tenantId, zeilen: eigene }) => {
      const gefunden = GEFUNDENE.parse(eigene);
      return client.query(beanspruchenSql(abfrage), [tenantId, gefunden.map((zeile) => zeile.call_id), gefunden.map((zeile) => zeile.art), leaseMs, jetzt, fremde]);
    },
  });
  return BEANSPRUCHTE.parse(zeilen).map((zeile) => ({
    art: zeile.art,
    callId: zeile.call_id,
    tenantId: zeile.tenant_id,
    faelligAt: zeile.faellig_um.toISOString(),
    versuche: zeile.versuche,
  }));
}

async function fremdeLebende(besitzLage: BesitzLage): Promise<string[]> {
  const { eigene, lebende } = await besitzLage();
  return (lebende ?? []).filter((kennung) => kennung !== eigene);
}

function pruefeArt(art: string): void {
  if (!ARTEN.includes(art)) throw new Error(`unbekannte Frist: ${art}`);
}

export function macheFristenSql({ runner, besitzLage }: { runner: Laeufer; besitzLage: BesitzLage }): FristenSpeicher {
  return {
    setzeHoechstdauer: ({ callId, tenantId, faelligAt, maxDurationS = null }) =>
      runner.withClient((client) =>
        imMandantenArbeit(client, { tenantId }, async () => {
          const [anruf] = ANRUFZEILEN.parse((await client.query(SETZEN_HOECHSTDAUER_SQL, [tenantId, callId, maxDurationS])).rows);
          if (anruf) await client.query(EINTRAGEN_HOECHSTDAUER_SQL, [anruf.id, anruf.tenant_id, faelligAt, anruf.instanz]);
        }),
      ),
    setzeGeld: ({ callId, tenantId, faelligAt }) =>
      runner.withClient((client) => imMandanten(client, tenantId, [SETZEN_GELD_SQL, [tenantId, callId, faelligAt]])),
    setzeAbfrage: ({ callId, tenantId, faelligAt }) =>
      runner.withClient((client) => imMandanten(client, tenantId, [SETZEN_ABFRAGE_SQL, [tenantId, callId, faelligAt]])),
    setzeUebergabe: ({ callId, tenantId, faelligAt }) =>
      runner.withClient((client) =>
        imMandanten(
          client,
          tenantId,
          faelligAt == null ? [LOESCHEN_UEBERGABE_SQL, [tenantId, callId]] : [SETZEN_UEBERGABE_SQL, [tenantId, callId, faelligAt]],
        ),
      ),
    faellige: async ({ art, limitJeMandant, leaseMs }) => {
      pruefeArt(art);
      const beginn = art === "beginn" ? { versatzMs: ANRUF_BEGINN_FRIST_MS, ohneArt: "hoechstdauer", reihenfolge: BEGINN_REIHENFOLGE } : undefined;
      const fremde = NUR_OHNE_LEBENDEN_BESITZER.has(art) ? await fremdeLebende(besitzLage) : undefined;
      const jetzt = FOLGT_DER_ANWENDUNGSUHR.has(art) ? angehalteneZeit() : null;
      try {
        const gefunden = await holeFaellige(runner, { arten: [art], limitJeMandant, leaseMs, fremde, abfrage: beginn, jetzt });
        return gefunden.map(({ callId, tenantId, faelligAt, versuche }) => ({ callId, tenantId, faelligAt, versuche }));
      } catch (fehler) {
        console.error(FEHLER, fehlerText(fehler));
        throw fehler;
      }
    },
  };
}
