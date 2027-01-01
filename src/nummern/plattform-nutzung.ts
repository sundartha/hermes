import { z } from "zod";

import { inEigenerTransaktion, newIdImZustand, type leseVerbindung } from "../store/eingang.js";
import { fehlerText, jetztDatum } from "../utils/eingang.ts";

const GRUND = "Abgleich über mehrere Kunden";
const FEHLER = "[pg] plattform-nummern fehlgeschlagen:";
const SPALTEN = "id, e164, purpose, provider, tenant_id, provider_number_id, bound_at, released_at, note";
const LESEN_SQL = `SELECT ${SPALTEN} FROM platform_number_use WHERE released_at IS NULL ORDER BY bound_at, id`;
const ANLEGEN_SQL = `INSERT INTO platform_number_use (${SPALTEN}) VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,$8) ON CONFLICT DO NOTHING`;
const ZWECK_SCHLIESSEN_SQL = `UPDATE platform_number_use SET released_at = $3 WHERE purpose = $1 AND released_at IS NULL AND e164 IS DISTINCT FROM $2`;
const EIGENE_SCHLIESSEN_SQL = `UPDATE platform_number_use SET released_at = $3 WHERE e164 = $1 AND tenant_id IS NOT DISTINCT FROM $2 AND released_at IS NULL RETURNING ${SPALTEN}`;

export interface Bindung {
  id: string;
  e164: string;
  purpose: string;
  provider: string;
  tenantId?: string | null;
  providerNumberId?: string | null;
  boundAt: string | null;
  releasedAt?: string | null | undefined;
  note?: string | null;
}

type Laeufer = typeof leseVerbindung;
type Verbindung = Parameters<Parameters<Laeufer["withClient"]>[0]>[0];

export interface Verbindungen {
  lesend: Laeufer;
  schreibend: Laeufer;
}

const ZEIT = z.union([z.date(), z.string()]);
const ZEILEN = z.array(
  z.object({
    id: z.string(),
    e164: z.string(),
    purpose: z.string(),
    provider: z.string(),
    tenant_id: z.string().nullable(),
    provider_number_id: z.string().nullable(),
    bound_at: ZEIT,
    released_at: ZEIT.nullable(),
    note: z.string().nullable(),
  }),
);
type Zeile = z.infer<typeof ZEILEN>[number];

export interface Gewuenscht {
  purpose: string;
  e164: string | null;
  provider: string;
  tenantId?: string | null;
  note?: string | null;
}

export interface PlattformNutzung {
  plattformBindungenLesen: () => Promise<Bindung[]>;
  plattformBindungenAbgleichen: (gewuenscht: Gewuenscht[]) => Promise<Bindung[]>;
  eigenePlattformBindungenSchliessen: (nummer: { e164: string | null | undefined; tenantId: string }) => Promise<Bindung[]>;
}

const alsIso = (zeit: Zeile["released_at"]): string | null => (zeit instanceof Date ? zeit.toISOString() : zeit);

function zeileZuBindung(zeile: Zeile): Bindung {
  return {
    id: zeile.id,
    e164: zeile.e164,
    purpose: zeile.purpose,
    provider: zeile.provider,
    tenantId: zeile.tenant_id,
    providerNumberId: zeile.provider_number_id,
    boundAt: alsIso(zeile.bound_at),
    releasedAt: alsIso(zeile.released_at),
    note: zeile.note,
  };
}

const bindungenAus = (zeilen: unknown[]): Bindung[] => ZEILEN.parse(zeilen).map(zeileZuBindung);
const offene = async (client: Verbindung): Promise<Bindung[]> => bindungenAus((await client.query(LESEN_SQL)).rows);

async function ausfuehren<T>(arbeit: () => Promise<T>): Promise<T> {
  try {
    return await arbeit();
  } catch (fehler) {
    console.error(FEHLER, fehlerText(fehler));
    throw fehler;
  }
}

export function machePlattformNutzung({ lesend, schreibend }: Verbindungen): PlattformNutzung {
  return {
    plattformBindungenLesen: () => ausfuehren(() => lesend.withClient(offene)),
    plattformBindungenAbgleichen: (gewuenscht) =>
      ausfuehren(() =>
        schreibend.withClient((client) =>
          inEigenerTransaktion(client, { grund: GRUND }, async () => {
            const jetzt = jetztDatum().toISOString();
            for (const { purpose, e164, provider, tenantId = null, note = null } of gewuenscht) {
              await client.query(ZWECK_SCHLIESSEN_SQL, [purpose, e164 ?? null, jetzt]);
              if (e164)
                await client.query(ANLEGEN_SQL, [newIdImZustand("pnu"), e164, purpose, provider, tenantId, null, jetzt, note]);
            }
            return offene(client);
          }),
        ),
      ),
    eigenePlattformBindungenSchliessen: ({ e164, tenantId }) =>
      e164
        ? ausfuehren(() =>
            schreibend.withClient(async (client) =>
              bindungenAus((await client.query(EIGENE_SCHLIESSEN_SQL, [e164, tenantId, jetztDatum().toISOString()])).rows),
            ),
          )
        : Promise.resolve([]),
  };
}
