import { randomUUID } from "node:crypto";

const LESEN = "lesen";
const LESEREGEL = "stoerung_lesen_";
const SONST_ALLES_ERLAUBT = "stoerung_sonst_alles_erlaubt";
const ART = Object.freeze({ [LESEN]: "Lesen von", INSERT: "INSERT in", UPDATE: "UPDATE auf", DELETE: "DELETE aus" });

const alsText = (wert) => `'${wert.replaceAll("'", "''")}'`;

const beschreibung = ({ tabelle, bei, wenn }) => `${ART[bei]} ${tabelle}${wenn ? ` (${wenn})` : ""}`;

function inSequenzZaehlenUndWerfen(name, { abMal, hoechstens, ...bestellung }) {
  const bis = hoechstens === undefined ? "" : ` AND zugriff < ${abMal + hoechstens}`;
  return `zugriff := nextval('${name}_zaehler');
    IF zugriff >= ${abMal}${bis} THEN
      RAISE EXCEPTION USING MESSAGE = ${alsText(`Testaufbau: ${beschreibung(bestellung)} gestört`)};
    END IF;`;
}

const zeilenregelnEin = (tabelle) => `DO $stoerung$ BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = '${tabelle}'::regclass) THEN
    CREATE POLICY ${SONST_ALLES_ERLAUBT} ON ${tabelle} USING (true);
    ALTER TABLE ${tabelle} ENABLE ROW LEVEL SECURITY;
    ALTER TABLE ${tabelle} FORCE ROW LEVEL SECURITY;
  END IF;
END $stoerung$`;

const leseregelWeg = (name, tabelle) => `DO $stoerung$ BEGIN
  DROP POLICY ${name} ON ${tabelle};
  IF EXISTS (SELECT FROM pg_policy WHERE polrelid = '${tabelle}'::regclass AND polname = '${SONST_ALLES_ERLAUBT}')
    AND NOT EXISTS (SELECT FROM pg_policy WHERE polrelid = '${tabelle}'::regclass AND starts_with(polname::text, '${LESEREGEL}')) THEN
    ALTER TABLE ${tabelle} NO FORCE ROW LEVEL SECURITY;
    ALTER TABLE ${tabelle} DISABLE ROW LEVEL SECURITY;
    DROP POLICY ${SONST_ALLES_ERLAUBT} ON ${tabelle};
  END IF;
END $stoerung$`;

const JE_ZEILE = "VOLATILE COST 10000";
const SCHON_BEIM_PLANEN = "IMMUTABLE";

function lesestoerung(name, bestellung) {
  const { tabelle, wenn } = bestellung;
  const werfen = inSequenzZaehlenUndWerfen(name, bestellung);
  return {
    einrichten: [
      `CREATE FUNCTION ${name}(${wenn ? `gelesen ${tabelle}` : ""}) RETURNS boolean LANGUAGE plpgsql
        ${wenn ? JE_ZEILE : SCHON_BEIM_PLANEN} SECURITY DEFINER AS $stoerung$ DECLARE zugriff bigint; BEGIN
        ${wenn ? `IF (${wenn}) THEN ${werfen} END IF;` : werfen}
        RETURN true; END $stoerung$`,
      zeilenregelnEin(tabelle),
      `CREATE POLICY ${name} ON ${tabelle} AS RESTRICTIVE FOR SELECT USING (${name}(${wenn ? tabelle : ""}))`,
    ],
    entfernen: leseregelWeg(name, tabelle),
  };
}

function schreibstoerung(name, bestellung) {
  const { tabelle, bei, wenn } = bestellung;
  return {
    einrichten: [
      `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $stoerung$ DECLARE zugriff bigint; BEGIN
        ${inSequenzZaehlenUndWerfen(name, bestellung)}
        RETURN ${bei === "DELETE" ? "OLD" : "NEW"}; END $stoerung$`,
      `CREATE TRIGGER ${name} BEFORE ${bei} ON ${tabelle} FOR EACH ${wenn ? `ROW WHEN (${wenn})` : "STATEMENT"} EXECUTE FUNCTION ${name}()`,
    ],
    entfernen: `DROP TRIGGER ${name} ON ${tabelle}`,
  };
}

function nieGegriffen(bestellung) {
  const ab = bestellung.abMal > 1 ? `, ab dem ${bestellung.abMal}. Mal` : "";
  const hinweis = bestellung.bei === LESEN ? ". Für Superuser gilt keine Lesestörung" : "";
  return new Error(`Die bestellte Störung griff nie: ${beschreibung(bestellung)}${ab}${hinweis}`);
}

function bestellungPruefen({ bei, wenn, abMal }) {
  if (!Object.hasOwn(ART, bei)) throw new Error(`stoereDatenbank: bei ist ${Object.keys(ART).join(", ")}, nicht ${bei}`);
  if (bei === LESEN && !wenn && abMal > 1)
    throw new Error("stoereDatenbank: Beim Lesen der ganzen Tabelle hängt die Zahl der Zugriffe an der Form der Abfrage. abMal braucht dort eine Zeilenbedingung (wenn).");
}

export async function stoereDatenbank(t, sql, { tabelle, bei, wenn, abMal = 1, hoechstens }) {
  const bestellung = { tabelle, bei, wenn, abMal, hoechstens };
  bestellungPruefen(bestellung);
  const name = `${bei === LESEN ? LESEREGEL : "stoerung_schreiben_"}${randomUUID().replaceAll("-", "")}`;
  const { einrichten, entfernen } = bei === LESEN ? lesestoerung(name, bestellung) : schreibstoerung(name, bestellung);
  let behoben = false;
  let zuletzt = 0;

  async function treffer() {
    if (behoben) return zuletzt;
    const { rows } = await sql(`SELECT CASE WHEN is_called THEN last_value ELSE 0 END::int AS zugriffe FROM ${name}_zaehler`);
    zuletzt = Math.min(Math.max(rows[0].zugriffe - abMal + 1, 0), hoechstens ?? Infinity);
    return zuletzt;
  }

  async function beheben() {
    if (behoben) return;
    await sql(entfernen);
    await treffer();
    behoben = true;
    await sql(`DROP FUNCTION ${name}`);
    await sql(`DROP SEQUENCE ${name}_zaehler`);
    if (zuletzt === 0) throw nieGegriffen(bestellung);
  }

  await sql(`CREATE SEQUENCE ${name}_zaehler`);
  for (const anweisung of einrichten) await sql(anweisung);

  t.after(async () => {
    if (behoben) return;
    await treffer().catch((fehler) => {
      throw new Error(`Am Testende ließ sich nicht mehr nachsehen, ob die Störung griff: ${beschreibung(bestellung)}. Schließt der Test die Datenbank selbst, muss er vorher beheben() aufrufen. Antwort der Datenbank: ${fehler.message}`);
    });
    await beheben();
  });
  return { treffer, beheben };
}
