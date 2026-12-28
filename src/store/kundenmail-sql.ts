import { MS_PER_MINUTE } from "../utils/eingang.ts";

const KLEINSTER_ABSTAND = "5 minutes";
const GROESSTER_ABSTAND = "1 hour";
const ALARM_NACH_MINUTEN = 60;
const ALARM_NACH_MS = ALARM_NACH_MINUTEN * MS_PER_MINUTE;

export interface KundenmailAuftrag {
  anlass: string;
  thema?: string;
  stand?: string;
  tenantId: string;
  aboKennung: string;
  sprache: "de" | "en";
  planSlug: string | null;
  vertragsschlussAt: Date;
  daten: Record<string, unknown>;
  freigeben: boolean;
  jetzt: Date;
}

export interface KundenmailFreigabe {
  anlass: string;
  aboKennung: string;
  planSlug: string | null;
  daten: Record<string, unknown>;
  jetzt: Date;
}

export interface KundenmailVerwurf {
  thema: string;
  aboKennung: string;
  jetzt: Date;
}

interface Anhang {
  name: string;
  inhalt: string;
}

export interface OffeneKundenmail {
  id: string;
  anlass: string;
  tenantId: string;
  aboKennung: string;
  sprache: "de" | "en";
  planSlug: string | null;
  vertragsschlussAt: Date;
  daten: Record<string, unknown>;
  empfaenger: string | null;
  betreff: string | null;
  text: string | null;
  html: string | null;
  anhang: Anhang | null;
}

interface Zeile {
  id: string | number;
  anlass: string;
  tenant_id: string;
  abo_kennung: string;
  sprache: "de" | "en";
  plan_slug: string | null;
  vertragsschluss_at: Date;
  daten: Record<string, unknown>;
  empfaenger: string | null;
  betreff: string | null;
  text: string | null;
  html: string | null;
  anhang: Anhang | null;
  grund?: string | null;
}

interface Client {
  query: (sql: string, werte: unknown[]) => Promise<{ rows: Zeile[] }>;
}

export interface KundenmailRunner {
  withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
}

const VORMERKEN_SQL = `INSERT INTO kundenmail
    (anlass, tenant_id, abo_kennung, sprache, plan_slug, vertragsschluss_at, angelegt_at, freigegeben_at, zustellung_ab, daten,
     thema, stand, folge)
  SELECT CASE WHEN bisher.n > 0 THEN $1 || ':' || bisher.n ELSE $1 END,
    $2, $3, $4, $5, $6, $7, $8, $7, $9::jsonb, $10, $11, bisher.n
  FROM (SELECT COALESCE(max(folge), -1) + 1 AS n FROM kundenmail WHERE thema = $10 AND abo_kennung = $3) bisher
  WHERE NOT EXISTS (
    SELECT 1 FROM kundenmail WHERE anlass = 'vertrag' AND abo_kennung = $3 AND freigegeben_at IS NULL
  )
  AND NOT EXISTS (
    SELECT 1 FROM (
      SELECT split_part(anlass, ':', 1) AS anlass, stand FROM kundenmail
      WHERE thema = $10 AND abo_kennung = $3 ORDER BY folge DESC LIMIT 1
    ) neueste WHERE neueste.anlass = $1 AND neueste.stand = $11
  )
  ON CONFLICT (anlass, abo_kennung) DO NOTHING`;
const FREIGEBEN_SQL = `UPDATE kundenmail
  SET freigegeben_at = $3, plan_slug = COALESCE($4, plan_slug), daten = $5::jsonb
  WHERE anlass = $1 AND abo_kennung = $2 AND freigegeben_at IS NULL`;
const VERWERFEN_SQL = `UPDATE kundenmail SET entfallen_at = $3
  WHERE thema = $1 AND abo_kennung = $2 AND versendet_at IS NULL AND entfallen_at IS NULL
    AND split_part(anlass, ':', 1) <> 'ruecknahme'`;
const ABLEGEN_SQL = `UPDATE kundenmail
  SET entfallen_at = $3, daten = daten || jsonb_build_object('entfallen_grund', $2::text)
  WHERE id = $1 AND versendet_at IS NULL AND entfallen_at IS NULL`;
const ENTFALLEN_SQL = "SELECT 1 FROM kundenmail WHERE id = $1 AND entfallen_at IS NOT NULL";
const RESERVIEREN_SQL = `UPDATE kundenmail
  SET zustellung_ab = $1::timestamptz + LEAST(
    GREATEST($1::timestamptz - freigegeben_at, interval '${KLEINSTER_ABSTAND}'),
    interval '${GROESSTER_ABSTAND}'
  )
  WHERE id = (
    SELECT id FROM kundenmail
    WHERE versendet_at IS NULL AND freigegeben_at IS NOT NULL AND entfallen_at IS NULL AND zustellung_ab <= $1
    ORDER BY zustellung_ab, id FOR UPDATE SKIP LOCKED LIMIT 1
  ) RETURNING *`;
const FESTSCHREIBEN_SQL =
  "UPDATE kundenmail SET empfaenger = $2, betreff = $3, text = $4, html = $5, anhang = $6 WHERE id = $1 AND text IS NULL";
const VERSENDET_SQL = "UPDATE kundenmail SET versendet_at = $2, anbieter_kennung = $3 WHERE id = $1";
const ALARMIEREN_SQL = `UPDATE kundenmail SET alarmiert_at = $1
  WHERE id IN (
    SELECT id FROM kundenmail
    WHERE versendet_at IS NULL AND alarmiert_at IS NULL AND freigegeben_at IS NOT NULL
      AND ((entfallen_at IS NULL AND freigegeben_at <= $2) OR daten ? 'entfallen_grund')
    FOR UPDATE SKIP LOCKED
  ) RETURNING id, tenant_id, anlass, daten->>'entfallen_grund' AS grund`;
const LOESCHEN_SQL = `DELETE FROM kundenmail
  WHERE angelegt_at < date_trunc('year', $1::timestamptz, 'Europe/Berlin') - interval '6 years'`;

export interface Festgeschrieben {
  empfaenger: string;
  betreff: string;
  text: string;
  html: string | null;
  anhang: Anhang | null;
}

export interface KundenmailAblage {
  vormerken: (auftrag: KundenmailAuftrag) => Promise<void>;
  freigeben: (freigabe: KundenmailFreigabe) => Promise<void>;
  verwerfen: (verwurf: KundenmailVerwurf) => Promise<void>;
  istEntfallen: (id: string) => Promise<boolean>;
  naechsteOffene: (jetzt: Date) => Promise<OffeneKundenmail | null>;
  festschreiben: (id: string, inhalt: Festgeschrieben) => Promise<void>;
  alsVersendetMerken: (id: string, jetzt: Date, anbieterKennung: string | null) => Promise<void>;
  ablegen: (id: string, grund: string, jetzt: Date) => Promise<void>;
  gescheiterteAlarmieren: (jetzt: Date) => Promise<{ id: string; tenantId: string; anlass: string; grund: string | null }[]>;
  abgelaufeneLoeschen: (jetzt: Date) => Promise<void>;
}

function ohneNummer(anlass: string): string {
  return anlass.split(":")[0] ?? anlass;
}

function alsOffene(zeile: Zeile): OffeneKundenmail {
  return {
    id: String(zeile.id),
    anlass: ohneNummer(zeile.anlass),
    tenantId: zeile.tenant_id,
    aboKennung: zeile.abo_kennung,
    sprache: zeile.sprache,
    planSlug: zeile.plan_slug,
    vertragsschlussAt: zeile.vertragsschluss_at,
    daten: zeile.daten,
    empfaenger: zeile.empfaenger,
    betreff: zeile.betreff,
    text: zeile.text,
    html: zeile.html,
    anhang: zeile.anhang,
  };
}

export function makeKundenmailAblage(runner: KundenmailRunner): KundenmailAblage {
  return {
    async vormerken(auftrag) {
      const { anlass, tenantId, aboKennung, sprache, planSlug, vertragsschlussAt, daten, freigeben, jetzt } = auftrag;
      const { thema = anlass, stand = "" } = auftrag;
      const werte = [
        anlass,
        tenantId,
        aboKennung,
        sprache,
        planSlug,
        vertragsschlussAt,
        jetzt,
        freigeben ? jetzt : null,
        JSON.stringify(daten),
        thema,
        stand,
      ];
      await runner.withClient((client) => client.query(VORMERKEN_SQL, werte));
    },
    async freigeben({ anlass, aboKennung, planSlug, daten, jetzt }) {
      await runner.withClient((client) => client.query(FREIGEBEN_SQL, [anlass, aboKennung, jetzt, planSlug, JSON.stringify(daten)]));
    },
    async verwerfen({ thema, aboKennung, jetzt }) {
      await runner.withClient((client) => client.query(VERWERFEN_SQL, [thema, aboKennung, jetzt]));
    },
    async istEntfallen(id) {
      const { rows } = await runner.withClient((client) => client.query(ENTFALLEN_SQL, [id]));
      return rows.length > 0;
    },
    async naechsteOffene(jetzt) {
      const { rows } = await runner.withClient((client) => client.query(RESERVIEREN_SQL, [jetzt]));
      return rows[0] ? alsOffene(rows[0]) : null;
    },
    async festschreiben(id, { empfaenger, betreff, text, html, anhang }) {
      await runner.withClient((client) => client.query(FESTSCHREIBEN_SQL, [id, empfaenger, betreff, text, html, anhang]));
    },
    async alsVersendetMerken(id, jetzt, anbieterKennung) {
      await runner.withClient((client) => client.query(VERSENDET_SQL, [id, jetzt, anbieterKennung]));
    },
    async ablegen(id, grund, jetzt) {
      await runner.withClient((client) => client.query(ABLEGEN_SQL, [id, grund, jetzt]));
    },
    async gescheiterteAlarmieren(jetzt) {
      const vor = new Date(jetzt.getTime() - ALARM_NACH_MS);
      const { rows } = await runner.withClient((client) => client.query(ALARMIEREN_SQL, [jetzt, vor]));
      return rows.map(({ id, tenant_id: tenantId, anlass, grund }) => ({
        id: String(id),
        tenantId,
        anlass: ohneNummer(anlass),
        grund: grund ?? null,
      }));
    },
    async abgelaufeneLoeschen(jetzt) {
      await runner.withClient((client) => client.query(LOESCHEN_SQL, [jetzt]));
    },
  };
}
