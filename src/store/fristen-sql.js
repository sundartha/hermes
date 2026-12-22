const FEHLER = "[fristen] faellige Fristen lesen fehlgeschlagen:";
const NUR_OHNE_LEBENDEN_BESITZER = Object.freeze(new Set(["abfrage", "uebergabe"]));
const ARTEN = Object.freeze(["hoechstdauer", "geld", "abfrage", "uebergabe"]);
const ANRUF_SPERREN_SQL = `WITH anruf AS (
  SELECT id, tenant_id, instanz FROM call WHERE tenant_id = $1 AND id = $2 AND status = 'active' FOR UPDATE)`;
const SETZEN_HOECHSTDAUER_SQL =
  "UPDATE call SET max_duration_s = COALESCE($3::int, max_duration_s) WHERE tenant_id = $1 AND id = $2 AND status = 'active' RETURNING id, tenant_id, instanz";
const EINTRAGEN_HOECHSTDAUER_SQL = `INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, instanz)
  VALUES ($1, 'hoechstdauer', $2, $3::timestamptz, $4)
  ON CONFLICT (call_id, art) DO UPDATE SET faellig_um = EXCLUDED.faellig_um, tenant_id = EXCLUDED.tenant_id, instanz = EXCLUDED.instanz`;
const setzenSql = (art, bei) => `${ANRUF_SPERREN_SQL}
INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, instanz)
SELECT id, '${art}', tenant_id, $3::timestamptz, instanz FROM anruf
ON CONFLICT (call_id, art) DO UPDATE SET ${bei}, tenant_id = EXCLUDED.tenant_id, instanz = EXCLUDED.instanz`;
const SETZEN_GELD_SQL = setzenSql("geld", "faellig_um = EXCLUDED.faellig_um, versuche = 0, lease_bis = NULL");
const SETZEN_ABFRAGE_SQL = setzenSql("abfrage", "faellig_um = EXCLUDED.faellig_um, versuche = 0");
const SETZEN_UEBERGABE_SQL = setzenSql("uebergabe", "faellig_um = LEAST(anruf_frist.faellig_um, EXCLUDED.faellig_um), versuche = 0");
const LOESCHEN_UEBERGABE_SQL = `${ANRUF_SPERREN_SQL}
DELETE FROM anruf_frist f USING anruf WHERE f.call_id = anruf.id AND f.tenant_id = anruf.tenant_id AND f.art = 'uebergabe'`;
const FEHLERSERIE_SQL =
  "UPDATE call SET permanent_fehler_serie = CASE WHEN $3::boolean THEN permanent_fehler_serie + 1 ELSE 0 END WHERE tenant_id = $1 AND id = $2 AND status = 'active' AND ($3::boolean OR permanent_fehler_serie <> 0) RETURNING permanent_fehler_serie";
export const MANDANTEN_SQL = "SELECT id FROM tenant ORDER BY id";
const KONTEXT_SQL = "SELECT set_config('app.current_tenant', $1, true)";

const holenSql = (mitFremden) => `WITH kandidaten AS (
  SELECT call_id, art, row_number() OVER (PARTITION BY tenant_id, art ORDER BY faellig_um, call_id) AS platz
  FROM anruf_frist
  WHERE art = ANY($1::text[]) AND faellig_um <= now() AND (lease_bis IS NULL OR lease_bis <= now())${
    mitFremden ? " AND NOT COALESCE(instanz = ANY($4::text[]), false)" : ""
  }),
gesperrt AS (
  SELECT f.call_id, f.art FROM anruf_frist f JOIN kandidaten k USING (call_id, art)
  WHERE k.platz <= $2 FOR UPDATE OF f SKIP LOCKED)
UPDATE anruf_frist f
SET lease_bis = now() + $3::double precision * interval '1 millisecond', versuche = f.versuche + 1
FROM gesperrt g
WHERE f.call_id = g.call_id AND f.art = g.art AND f.faellig_um <= now() AND (f.lease_bis IS NULL OR f.lease_bis <= now())
RETURNING f.call_id, f.tenant_id, f.art, f.faellig_um, f.versuche::int AS versuche`;

async function fremdeLebende(besitzLage) {
  const { eigene, lebende } = await besitzLage();
  return (lebende ?? []).filter((kennung) => kennung !== eigene);
}

function pruefeArt(art) {
  if (!ARTEN.includes(art)) throw new Error(`unbekannte Frist: ${art}`);
}

const treffer = ({ callId, tenantId, faelligUm, versuche }) => ({
  callId,
  tenantId,
  faelligAt: new Date(faelligUm).toISOString(),
  versuche,
});

export async function imMandantenArbeit(client, tenantId, arbeit) {
  await client.query("BEGIN");
  try {
    await client.query(KONTEXT_SQL, [tenantId]);
    const ergebnis = await arbeit();
    await client.query("COMMIT");
    return ergebnis;
  } catch (fehler) {
    await client.query("ROLLBACK");
    throw fehler;
  }
}

export const imMandanten = (client, tenantId, anweisung) =>
  imMandantenArbeit(client, tenantId, async () => (await client.query(...anweisung)).rows);

const alsTreffer = (zeile) =>
  treffer({ callId: zeile.call_id, tenantId: zeile.tenant_id, faelligUm: zeile.faelligUm ?? zeile.faellig_um, versuche: zeile.versuche });

export function macheFristenSql({ runner, einreihen, besitzLage }) {
  return {
    setzeHoechstdauer: ({ callId, tenantId, faelligAt, maxDurationS = null }) =>
      einreihen((client) =>
        imMandantenArbeit(client, tenantId, async () => {
          const { rows } = await client.query(SETZEN_HOECHSTDAUER_SQL, [tenantId, callId, maxDurationS]);
          if (rows[0]) await client.query(EINTRAGEN_HOECHSTDAUER_SQL, [rows[0].id, rows[0].tenant_id, faelligAt, rows[0].instanz]);
        }),
      ),
    setzeGeld: ({ callId, tenantId, faelligAt }) =>
      einreihen((client) => imMandanten(client, tenantId, [SETZEN_GELD_SQL, [tenantId, callId, faelligAt]])),
    setzeAbfrage: ({ callId, tenantId, faelligAt }) =>
      einreihen((client) => imMandanten(client, tenantId, [SETZEN_ABFRAGE_SQL, [tenantId, callId, faelligAt]])),
    fortschreibeFehlerserie: async ({ callId, tenantId, permanent }) => {
      const zeilen = await einreihen((client) => imMandanten(client, tenantId, [FEHLERSERIE_SQL, [tenantId, callId, permanent]]));
      return zeilen[0]?.permanent_fehler_serie;
    },
    setzeUebergabe: ({ callId, tenantId, faelligAt }) =>
      einreihen((client) =>
        imMandanten(
          client,
          tenantId,
          faelligAt == null ? [LOESCHEN_UEBERGABE_SQL, [tenantId, callId]] : [SETZEN_UEBERGABE_SQL, [tenantId, callId, faelligAt]],
        ),
      ),
    faellige: async ({ art, limitJeMandant, leaseMs }) => {
      pruefeArt(art);
      const mitFremden = NUR_OHNE_LEBENDEN_BESITZER.has(art);
      const parameter = [[art], limitJeMandant, leaseMs, ...(mitFremden ? [await fremdeLebende(besitzLage)] : [])];
      try {
        const { rows } = await runner.withClient((client) => client.query(holenSql(mitFremden), parameter));
        return rows.map(alsTreffer);
      } catch (fehler) {
        console.error(FEHLER, fehler.message);
        throw fehler;
      }
    },
  };
}
