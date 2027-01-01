import { z } from "zod";

import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit, kundeFestlegen } from "../db/im-mandanten-arbeit.ts";
import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import { jeKundeMitFaelligem, wirfGesammelt } from "./kunde-mit-faelligem.ts";
import type { Runner } from "./schreibvorgaenge.ts";

const KLEINSTER_ABSTAND = "5 minutes";
const GROESSTER_ABSTAND = "1 hour";
const ALARM_NACH = "60 minutes";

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
  tenantId: string;
  aboKennung: string;
  planSlug: string | null;
  daten: Record<string, unknown>;
  jetzt: Date;
}

export interface KundenmailVerwurf {
  thema: string;
  tenantId: string;
  aboKennung: string;
  jetzt: Date;
}

type Anhang = z.infer<typeof ANHANG>;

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

const ANHANG = z.object({ name: z.string(), inhalt: z.string() });
const OFFENE = z.array(
  z.object({
    id: z.string(),
    anlass: z.string(),
    tenant_id: z.string(),
    abo_kennung: z.string(),
    sprache: z.enum(["de", "en"]),
    plan_slug: z.string().nullable(),
    vertragsschluss_at: z.date(),
    daten: z.record(z.unknown()),
    empfaenger: z.string().nullable(),
    betreff: z.string().nullable(),
    text: z.string().nullable(),
    html: z.string().nullable(),
    anhang: ANHANG.nullable(),
  }),
);
const GEFUNDENE = z.array(z.object({ id: z.string(), tenant_id: z.string() }));
const ABGELEGTE = z.array(z.object({ zu_alarmieren: z.boolean() }));
const ALARMIERTE = z.array(z.object({ id: z.string(), tenant_id: z.string(), anlass: z.string() }));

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
  SET freigegeben_at = $4, plan_slug = COALESCE($5, plan_slug), daten = $6::jsonb
  WHERE tenant_id = $1 AND anlass = $2 AND abo_kennung = $3 AND freigegeben_at IS NULL`;
const VERWERFEN_SQL = `UPDATE kundenmail SET entfallen_at = $4
  WHERE tenant_id = $1 AND thema = $2 AND abo_kennung = $3 AND versendet_at IS NULL AND entfallen_at IS NULL
    AND split_part(anlass, ':', 1) <> 'ruecknahme'`;
const ABLEGEN_SQL = `UPDATE kundenmail
  SET entfallen_at = $4, alarmiert_at = COALESCE(kundenmail.alarmiert_at, $4),
    daten = daten || jsonb_build_object('entfallen_grund', $3::text)
  FROM (
    SELECT id, alarmiert_at IS NULL AS zu_alarmieren FROM kundenmail
    WHERE tenant_id = $1 AND id = $2 AND versendet_at IS NULL AND entfallen_at IS NULL FOR UPDATE
  ) vorher
  WHERE kundenmail.id = vorher.id RETURNING vorher.zu_alarmieren`;
const ENTFALLEN_SQL = "SELECT 1 FROM kundenmail WHERE tenant_id = $1 AND id = $2 AND entfallen_at IS NOT NULL";
const IST_OFFEN = "versendet_at IS NULL AND freigegeben_at IS NOT NULL AND entfallen_at IS NULL";
const NAECHSTE_SUCHEN_SQL = `SELECT id::text, tenant_id FROM kundenmail
  WHERE ${IST_OFFEN} AND zustellung_ab <= $1 ORDER BY zustellung_ab, kundenmail.id LIMIT 1`;
const RESERVIEREN_SQL = `UPDATE kundenmail
  SET zustellung_ab = $3::timestamptz + LEAST(
    GREATEST($3::timestamptz - freigegeben_at, interval '${KLEINSTER_ABSTAND}'),
    interval '${GROESSTER_ABSTAND}'
  )
  WHERE tenant_id = $1 AND id = $2 AND ${IST_OFFEN} AND zustellung_ab <= $3
  RETURNING id::text, anlass, tenant_id, abo_kennung, sprache, plan_slug, vertragsschluss_at, daten, empfaenger, betreff, text, html, anhang`;
const FESTSCHREIBEN_SQL = `UPDATE kundenmail SET empfaenger = $3, betreff = $4, text = $5, html = $6, anhang = $7
  WHERE tenant_id = $1 AND id = $2 AND text IS NULL`;
const VERSENDET_SQL = "UPDATE kundenmail SET versendet_at = $3, anbieter_kennung = $4 WHERE tenant_id = $1 AND id = $2";

const IST_UEBERFAELLIG = `${IST_OFFEN} AND alarmiert_at IS NULL AND freigegeben_at <= $3::timestamptz - interval '${ALARM_NACH}'`;
const UEBERFAELLIGE = {
  name: "kundenmail überfällig",
  suche: `SELECT id::text, tenant_id FROM kundenmail WHERE ${IST_UEBERFAELLIG}`,
  schreiben: `UPDATE kundenmail SET alarmiert_at = $3
    WHERE tenant_id = $1 AND id = ANY($2::bigint[]) AND ${IST_UEBERFAELLIG} RETURNING id::text, tenant_id, anlass`,
};
const IST_ABGELAUFEN = "angelegt_at < date_trunc('year', $3::timestamptz, 'Europe/Berlin') - interval '6 years'";
const ABGELAUFENE = {
  name: "kundenmail aufbewahrung",
  suche: `SELECT id::text, tenant_id FROM kundenmail WHERE ${IST_ABGELAUFEN}`,
  schreiben: `DELETE FROM kundenmail WHERE tenant_id = $1 AND id = ANY($2::bigint[]) AND ${IST_ABGELAUFEN}`,
};

type Mail = Pick<OffeneKundenmail, "id" | "tenantId">;
type Ueberfaellig = Pick<OffeneKundenmail, "id" | "tenantId" | "anlass">;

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
  istEntfallen: (mail: Mail) => Promise<boolean>;
  naechsteOffene: (jetzt: Date) => Promise<OffeneKundenmail | null>;
  festschreiben: (mail: Mail, inhalt: Festgeschrieben) => Promise<void>;
  alsVersendetMerken: (mail: Mail, jetzt: Date, anbieterKennung: string | null) => Promise<void>;
  ablegen: (mail: Mail, grund: string, jetzt: Date) => Promise<{ zuAlarmieren: boolean }>;
  ueberfaelligeAlarmieren: (jetzt: Date, alarmieren: (mail: Ueberfaellig) => void) => Promise<void>;
  abgelaufeneLoeschen: (jetzt: Date) => Promise<void>;
}

function ohneNummer(anlass: string): string {
  return anlass.split(":")[0] ?? anlass;
}

function alsOffene(zeile: z.infer<typeof OFFENE>[number]): OffeneKundenmail {
  return {
    id: zeile.id,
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

export async function kundenmailEintragen(client: Verbindung, auftrag: KundenmailAuftrag): Promise<void> {
  const { anlass, tenantId, aboKennung, sprache, planSlug, vertragsschlussAt, daten, freigeben, jetzt } = auftrag;
  const { thema = anlass, stand = "" } = auftrag;
  await kundeFestlegen(client, tenantId);
  await client.query(VORMERKEN_SQL, [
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
  ]);
}

export function makeKundenmailAblage(runner: Runner<[client: Verbindung]>): KundenmailAblage {
  const laeufer = { runner, schreiber: runner };
  const beimKunden = (tenantId: string, sql: string, werte: unknown[]) =>
    runner.withClient((client) => imMandantenArbeit(client, { tenantId }, async () => (await client.query(sql, [tenantId, ...werte])).rows));
  return {
    async vormerken(auftrag) {
      await runner.withClient((client) => imMandantenArbeit(client, { tenantId: auftrag.tenantId }, () => kundenmailEintragen(client, auftrag)));
    },
    async freigeben({ anlass, tenantId, aboKennung, planSlug, daten, jetzt }) {
      await beimKunden(tenantId, FREIGEBEN_SQL, [anlass, aboKennung, jetzt, planSlug, JSON.stringify(daten)]);
    },
    async verwerfen({ thema, tenantId, aboKennung, jetzt }) {
      await beimKunden(tenantId, VERWERFEN_SQL, [thema, aboKennung, jetzt]);
    },
    async istEntfallen({ id, tenantId }) {
      return (await beimKunden(tenantId, ENTFALLEN_SQL, [id])).length > 0;
    },
    async naechsteOffene(jetzt) {
      const suchen = async () => GEFUNDENE.parse(await liesUeberAlleKunden(runner, NAECHSTE_SUCHEN_SQL, { werte: [jetzt] }))[0];
      for (let gefunden = await suchen(); gefunden; gefunden = await suchen()) {
        const [reserviert] = OFFENE.parse(await beimKunden(gefunden.tenant_id, RESERVIEREN_SQL, [gefunden.id, jetzt]));
        if (reserviert) return alsOffene(reserviert);
      }
      return null;
    },
    async festschreiben({ id, tenantId }, { empfaenger, betreff, text, html, anhang }) {
      await beimKunden(tenantId, FESTSCHREIBEN_SQL, [id, empfaenger, betreff, text, html, anhang]);
    },
    async alsVersendetMerken({ id, tenantId }, jetzt, anbieterKennung) {
      await beimKunden(tenantId, VERSENDET_SQL, [id, jetzt, anbieterKennung]);
    },
    async ablegen({ id, tenantId }, grund, jetzt) {
      const [abgelegt] = ABGELEGTE.parse(await beimKunden(tenantId, ABLEGEN_SQL, [id, grund, jetzt]));
      return { zuAlarmieren: abgelegt?.zu_alarmieren === true };
    },
    async ueberfaelligeAlarmieren(jetzt, alarmieren) {
      const { zeilen, fehler } = await jeKundeMitFaelligem(laeufer, { ...UEBERFAELLIGE, werte: [jetzt] });
      for (const { id, tenant_id: tenantId, anlass } of ALARMIERTE.parse(zeilen)) alarmieren({ id, tenantId, anlass: ohneNummer(anlass) });
      wirfGesammelt(UEBERFAELLIGE.name, fehler);
    },
    async abgelaufeneLoeschen(jetzt) {
      const { fehler } = await jeKundeMitFaelligem(laeufer, { ...ABGELAUFENE, werte: [jetzt] });
      wirfGesammelt(ABGELAUFENE.name, fehler);
    },
  };
}
