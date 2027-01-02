import { z } from "zod";
import { inEigenerTransaktion, type Laeufer, type Verbindung } from "../store/eingang.ts";
import { MS_PER_DAY, MS_PER_MINUTE } from "../utils/eingang.ts";
import { ERKLAERUNG } from "./widerruf-eingaben.ts";
import type { Erklaerung, Widerruf } from "./widerruf-erklaerung.ts";

const GRUND = "Widerruf ohne Kunden, Sperre je Adresse";
const WIDERRUFE_JE_ADRESSE_UND_TAG = 5;
const RESERVIERUNG_MINUTEN = 10;
const RESERVIERUNG_MS = RESERVIERUNG_MINUTEN * MS_PER_MINUTE;
const NACHSENDEN_TAGE = 14;
const NACHSENDEN_MS = NACHSENDEN_TAGE * MS_PER_DAY;

const KENNUNG = {
  id: z.coerce.string(),
  rueckgaengig_schluessel: z.string().nullable().transform((schluessel) => schluessel ?? ""),
};
const ANGELEGTE = z.array(z.object(KENNUNG));
const GEZAEHLT = z.array(z.object({ anzahl: z.number() }));
const MANDANTEN = z.array(z.object({ tenant_id: z.string() }));
const ZEILEN = z.array(
  z.object({
    ...KENNUNG,
    eingegangen_at: z.date(),
    name: z.string(),
    vertrag: z.string(),
    email: z.string(),
    sprache: ERKLAERUNG.shape.sprache,
    bestaetigt_at: z.date().nullable(),
    gemeldet_at: z.date().nullable(),
    rueckgaengig_at: z.date().nullable(),
  }),
);

export type Runner = Laeufer;
type Zeile = z.infer<typeof ZEILEN>[number];

const ADRESSE_SPERREN_SQL = "SELECT pg_advisory_xact_lock(hashtext('widerruf:' || lower($1::text)))";
const ZAEHLEN_SQL =
  "SELECT count(*)::int AS anzahl FROM widerruf WHERE lower(email) = lower($1) AND eingegangen_at > $2";
const ANLEGEN_SQL = `INSERT INTO widerruf (eingegangen_at, name, vertrag, email, sprache, zustellung_ab)
  VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, rueckgaengig_schluessel`;
const BESTAETIGT_SQL = "UPDATE widerruf SET bestaetigt_at = $2 WHERE id = $1";
const GEMELDET_SQL = "UPDATE widerruf SET gemeldet_at = $2 WHERE id = $1";
const MANDANTEN_SQL = "SELECT DISTINCT tenant_id FROM account WHERE email = lower($1) LIMIT 2";
const LESEN_SQL = "SELECT * FROM widerruf WHERE id = $1";
const RUECKGAENGIG_SQL = `UPDATE widerruf SET rueckgaengig_at = $2, zustellung_ab = $3
  WHERE id = $1 AND rueckgaengig_at IS NULL RETURNING id`;
const RUECKGAENGIG_GEMELDET_SQL = "UPDATE widerruf SET rueckgaengig_gemeldet_at = $2 WHERE id = $1";
const RESERVIEREN_SQL = `UPDATE widerruf SET zustellung_ab = $3,
    rueckgaengig_schluessel = COALESCE(rueckgaengig_schluessel, gen_random_uuid())
  WHERE id = (
    SELECT id FROM widerruf
    WHERE CASE WHEN rueckgaengig_at IS NULL THEN bestaetigt_at IS NULL OR gemeldet_at IS NULL
        ELSE rueckgaengig_gemeldet_at IS NULL END
      AND zustellung_ab <= $1 AND COALESCE(rueckgaengig_at, eingegangen_at) > $2
    ORDER BY zustellung_ab FOR UPDATE SKIP LOCKED LIMIT 1
  ) RETURNING *`;
const LOESCHEN_SQL = `DELETE FROM widerruf
  WHERE eingegangen_at < date_trunc('year', $1::timestamptz, 'Europe/Berlin') - interval '6 years'`;

export interface OffenerWiderruf {
  widerruf: Widerruf;
  bestaetigt: boolean;
  gemeldet: boolean;
  rueckgaengig: boolean;
}

export interface GespeicherterWiderruf {
  widerruf: Widerruf;
  rueckgaengig: boolean;
}

export interface WiderrufAblage {
  anlegen: (erklaerung: Erklaerung, jetzt: Date) => Promise<Widerruf | null>;
  alsBestaetigtMerken: (id: string, jetzt: Date) => Promise<void>;
  alsGemeldetMerken: (id: string, jetzt: Date) => Promise<void>;
  mandantZuEmail: (email: string) => Promise<string | null>;
  lesen: (id: string) => Promise<GespeicherterWiderruf | null>;
  alsRueckgaengigMerken: (id: string, jetzt: Date) => Promise<boolean>;
  alsRueckgaengigGemeldetMerken: (id: string, jetzt: Date) => Promise<void>;
  naechsteOffene: (laufBeginn: Date, jetzt: Date) => Promise<OffenerWiderruf | null>;
  abgelaufeneLoeschen: (jetzt: Date) => Promise<void>;
}

async function legeAnWennFrei(client: Verbindung, erklaerung: Erklaerung, jetzt: Date): Promise<Widerruf | null> {
  const { name, vertrag, email, sprache } = erklaerung;
  await client.query(ADRESSE_SPERREN_SQL, [email]);
  const gezaehlt = await client.query(ZAEHLEN_SQL, [email, new Date(jetzt.getTime() - MS_PER_DAY)]);
  if (Number(GEZAEHLT.parse(gezaehlt.rows)[0]?.anzahl) >= WIDERRUFE_JE_ADRESSE_UND_TAG) return null;
  const zustellungAb = new Date(jetzt.getTime() + RESERVIERUNG_MS);
  const angelegt = await client.query(ANLEGEN_SQL, [jetzt, name, vertrag, email, sprache, zustellungAb]);
  const [zeile] = ANGELEGTE.parse(angelegt.rows);
  if (!zeile) throw new Error("Widerruf nicht angelegt");
  return { ...erklaerung, id: zeile.id, eingegangenAt: jetzt, rueckgaengigSchluessel: zeile.rueckgaengig_schluessel };
}

function alsWiderruf(zeile: Zeile): Widerruf {
  const { id, eingegangen_at, name, vertrag, email, sprache, rueckgaengig_schluessel } = zeile;
  const kennung = { id, rueckgaengigSchluessel: rueckgaengig_schluessel };
  return { ...kennung, eingegangenAt: eingegangen_at, name, vertrag, email, sprache };
}

function alsOffenerWiderruf(zeile: Zeile): OffenerWiderruf {
  const { bestaetigt_at, gemeldet_at, rueckgaengig_at } = zeile;
  const stand = { bestaetigt: bestaetigt_at !== null, gemeldet: gemeldet_at !== null };
  return { widerruf: alsWiderruf(zeile), ...stand, rueckgaengig: rueckgaengig_at !== null };
}

export function makeWiderrufAblage(runner: Runner): WiderrufAblage {
  return {
    anlegen: (erklaerung, jetzt) =>
      runner.withClient((client) =>
        inEigenerTransaktion(client, { grund: GRUND }, () => legeAnWennFrei(client, erklaerung, jetzt)),
      ),
    async alsBestaetigtMerken(id, jetzt) {
      await runner.withClient((client) => client.query(BESTAETIGT_SQL, [id, jetzt]));
    },
    async alsGemeldetMerken(id, jetzt) {
      await runner.withClient((client) => client.query(GEMELDET_SQL, [id, jetzt]));
    },
    async mandantZuEmail(email) {
      const { rows } = await runner.withClient((client) => client.query(MANDANTEN_SQL, [email]));
      const [erster, zweiter] = MANDANTEN.parse(rows);
      return erster && !zweiter ? erster.tenant_id : null;
    },
    async lesen(id) {
      const { rows } = await runner.withClient((client) => client.query(LESEN_SQL, [id]));
      const [zeile] = ZEILEN.parse(rows);
      return zeile ? { widerruf: alsWiderruf(zeile), rueckgaengig: zeile.rueckgaengig_at !== null } : null;
    },
    async alsRueckgaengigMerken(id, jetzt) {
      const werte = [id, jetzt, new Date(jetzt.getTime() + RESERVIERUNG_MS)];
      const { rows } = await runner.withClient((client) => client.query(RUECKGAENGIG_SQL, werte));
      return rows.length > 0;
    },
    async alsRueckgaengigGemeldetMerken(id, jetzt) {
      await runner.withClient((client) => client.query(RUECKGAENGIG_GEMELDET_SQL, [id, jetzt]));
    },
    async naechsteOffene(laufBeginn, jetzt) {
      const werte = [laufBeginn, new Date(laufBeginn.getTime() - NACHSENDEN_MS), new Date(jetzt.getTime() + RESERVIERUNG_MS)];
      const { rows } = await runner.withClient((client) => client.query(RESERVIEREN_SQL, werte));
      const [zeile] = ZEILEN.parse(rows);
      return zeile ? alsOffenerWiderruf(zeile) : null;
    },
    async abgelaufeneLoeschen(jetzt) {
      await runner.withClient((client) => client.query(LOESCHEN_SQL, [jetzt]));
    },
  };
}
