import { randomUUID } from "node:crypto";

import { haltAnzahl, halteEreignisse, haltFreigeben, haltMelden } from "./antwort-halt.js";

const LESEN = "lesen";
const LESEREGEL = "stoerung_lesen_";
const SONST_ALLES_ERLAUBT = "stoerung_sonst_alles_erlaubt";
const ART = Object.freeze({ [LESEN]: "Lesen von", INSERT: "INSERT in", UPDATE: "UPDATE auf", DELETE: "DELETE aus" });

const alsText = (wert) => `'${wert.replaceAll("'", "''")}'`;

const beschreibung = ({ tabelle, bei, wenn }) => `${ART[bei]} ${tabelle}${wenn ? ` (${wenn})` : ""}`;

const stoerungsmeldung = (bestellung) => `Testaufbau: ${beschreibung(bestellung)} gestört`;

function inSequenzZaehlenUndWerfen(name, { abMal, hoechstens, ...bestellung }) {
  const bis = hoechstens === undefined ? "" : ` AND zugriff < ${abMal + hoechstens}`;
  return `zugriff := nextval('${name}_zaehler');
    IF zugriff >= ${abMal}${bis} THEN
      RAISE EXCEPTION USING MESSAGE = ${alsText(stoerungsmeldung(bestellung))};
    END IF;`;
}

function einmalSchreiben(name, { schreibt, ...bestellung }) {
  const ohneZeile = `Testaufbau: Das Schreiben der anderen Instanz trifft keine Zeile: ${schreibt}, ${beschreibung(bestellung)}`;
  return `zugriff := nextval('${name}_zaehler');
    IF zugriff = 1 THEN
      BEGIN
        EXECUTE ${alsText(schreibt)};
        GET DIAGNOSTICS geschrieben = ROW_COUNT;
        IF geschrieben = 0 THEN RAISE EXCEPTION USING MESSAGE = ${alsText(ohneZeile)}; END IF;
      EXCEPTION WHEN OTHERS THEN
        PERFORM setval('${name}_zaehler', 1, false);
        RAISE;
      END;
    END IF;`;
}

export const haeltZeilenGesperrt = (tabelle) => `EXISTS (SELECT FROM pg_locks WHERE pid = pg_backend_pid() AND locktype = 'relation' AND relation = '${tabelle}'::regclass AND mode = 'RowShareLock' AND granted)`;

export const liestNur = (tabelle) => `NOT EXISTS (SELECT FROM pg_locks WHERE pid = pg_backend_pid() AND locktype = 'relation' AND relation = '${tabelle}'::regclass AND mode <> 'AccessShareLock' AND granted)`;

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

function beimLesen(name, { tabelle, wenn }, eingriff) {
  return {
    einrichten: [
      `CREATE FUNCTION ${name}(${wenn ? `gelesen ${tabelle}` : ""}) RETURNS boolean LANGUAGE plpgsql
        ${wenn ? JE_ZEILE : SCHON_BEIM_PLANEN} SECURITY DEFINER AS $stoerung$ DECLARE zugriff bigint; geschrieben bigint; BEGIN
        ${wenn ? `IF (${wenn}) THEN ${eingriff} END IF;` : eingriff}
        RETURN true; END $stoerung$`,
      zeilenregelnEin(tabelle),
      `CREATE POLICY ${name} ON ${tabelle} AS RESTRICTIVE FOR SELECT USING (${name}(${wenn ? tabelle : ""}))`,
    ],
    entfernen: leseregelWeg(name, tabelle),
  };
}

function beimSchreiben(name, { tabelle, bei, wenn }, eingriff) {
  return {
    einrichten: [
      `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $stoerung$ DECLARE zugriff bigint; BEGIN
        ${eingriff}
        RETURN ${bei === "DELETE" ? "OLD" : "NEW"}; END $stoerung$`,
      `CREATE TRIGGER ${name} BEFORE ${bei} ON ${tabelle} FOR EACH ${wenn ? `ROW WHEN (${wenn})` : "STATEMENT"} EXECUTE FUNCTION ${name}()`,
    ],
    entfernen: `DROP TRIGGER ${name} ON ${tabelle}`,
  };
}

function nieGegriffen({ was, ...bestellung }) {
  const ab = bestellung.abMal > 1 ? `, ab dem ${bestellung.abMal}. Mal` : "";
  const hinweis = bestellung.bei === LESEN ? ". Für Superuser gilt keine Lesestörung" : "";
  return new Error(`${was}: ${beschreibung(bestellung)}${ab}${hinweis}`);
}

function bestellungPruefen({ bei, wenn, abMal }) {
  if (!Object.hasOwn(ART, bei)) throw new Error(`Störung der Datenbank: bei ist ${Object.keys(ART).join(", ")}, nicht ${bei}`);
  if (bei === LESEN && !wenn && abMal > 1)
    throw new Error("stoereDatenbank: Beim Lesen der ganzen Tabelle hängt die Zahl der Zugriffe an der Form der Abfrage. abMal braucht dort eine Zeilenbedingung (wenn), die genau eine Zeile trifft.");
}

const neuerName = (bei) => `${bei === LESEN ? LESEREGEL : "stoerung_schreiben_"}${randomUUID().replaceAll("-", "")}`;

function mitZaehler(sql, name, { abMal, hoechstens }) {
  return {
    anlegen: () => sql(`CREATE SEQUENCE ${name}_zaehler`),
    async nachsehen() {
      const { rows } = await sql(`SELECT CASE WHEN is_called THEN last_value ELSE 0 END::int AS zugriffe FROM ${name}_zaehler`);
      return Math.min(Math.max(rows[0].zugriffe - abMal + 1, 0), hoechstens ?? Infinity);
    },
    loslassen: async () => undefined,
    abbauen: () => sql(`DROP SEQUENCE ${name}_zaehler`),
  };
}

const mitHalt = (halt, name) => ({
  anlegen: async () => undefined,
  nachsehen: () => halt.anzahl(name),
  loslassen: () => halt.freigeben(name),
  abbauen: async () => undefined,
});

async function bestellen(t, sql, { name, bestellung, eingriff, zaehlwerk }) {
  const { einrichten, entfernen } = (bestellung.bei === LESEN ? beimLesen : beimSchreiben)(name, bestellung, eingriff);
  let behoben = false;
  let zuletzt = 0;

  async function treffer() {
    if (!behoben) zuletzt = await zaehlwerk.nachsehen();
    return zuletzt;
  }

  async function beheben() {
    if (behoben) return;
    await zaehlwerk.loslassen();
    await sql(entfernen);
    await treffer();
    behoben = true;
    await sql(`DROP FUNCTION ${name}`);
    await zaehlwerk.abbauen();
    if (zuletzt === 0) throw nieGegriffen(bestellung);
  }

  await zaehlwerk.anlegen();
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

export async function stoereDatenbank(t, sql, { tabelle, bei, wenn, abMal = 1, hoechstens }) {
  const bestellung = { was: "Die bestellte Störung griff nie", tabelle, bei, wenn, abMal, hoechstens };
  bestellungPruefen(bestellung);
  const name = neuerName(bei);
  const stoerung = await bestellen(t, sql, { name, bestellung, eingriff: inSequenzZaehlenUndWerfen(name, bestellung), zaehlwerk: mitZaehler(sql, name, bestellung) });
  return { ...stoerung, meldung: stoerungsmeldung(bestellung) };
}

export async function andereInstanzSchreibtZuerst(t, sql, { tabelle, wenn, schreibt }) {
  if (!wenn || !schreibt) throw new Error("andereInstanzSchreibtZuerst braucht die gelesene Zeile (wenn) und das SQL der anderen Instanz (schreibt)");
  const bestellung = { was: "Die andere Instanz hat nie geschrieben", tabelle, bei: LESEN, wenn, schreibt, abMal: 1, hoechstens: 1 };
  const name = neuerName(LESEN);
  return bestellen(t, sql, { name, bestellung, eingriff: einmalSchreiben(name, bestellung), zaehlwerk: mitZaehler(sql, name, bestellung) });
}

export const hermesImSelbenProzess = (sql) => ({
  sql,
  halt: { anzahl: async (name) => haltAnzahl(name), freigeben: async (name) => haltFreigeben(name) },
  async warteBis(t, bedingung) {
    const { warteBis } = await import("../pg-helpers.js");
    return warteBis(t, { quellen: [halteEreignisse] }, bedingung);
  },
});

export async function halteDatenbankAn(t, { sql, halt, warteBis }, { tabelle, bei, wenn }) {
  const bestellung = { was: "Der bestellte Haltepunkt wurde nie erreicht", tabelle, bei, wenn };
  bestellungPruefen(bestellung);
  const name = neuerName(bei);
  const { treffer, beheben } = await bestellen(t, sql, { name, bestellung, eingriff: haltMelden(name), zaehlwerk: mitHalt(halt, name) });
  return {
    halte: treffer,
    beheben,
    erreicht: (test) => warteBis(test, async () => (await halt.anzahl(name)) > 0),
    freigeben: () => halt.freigeben(name),
  };
}
