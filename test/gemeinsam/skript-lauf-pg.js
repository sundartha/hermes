import { BASE_ENV, ROOT } from "../helpers.js";
import { kindUmgebung } from "./kind-umgebung.mjs";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { skriptLauf } from "./skript-lauf.js";
import { datenbankAdresse, pgliteSocketServerMitVerbindungen } from "../pglite-helfer.js";

const VERBINDUNGEN = 4;

export async function skriptLaufGegenPglite(db, [skript, ...args], zusatz = {}) {
  const { adresse, schliessen } = await datenbankAdresse(db, () => pgliteSocketServerMitVerbindungen(db, VERBINDUNGEN));
  try {
    const env = kindUmgebung({ ...BASE_ENV, ...pgSpeicherUmgebung(adresse), ...zusatz });
    return await skriptLauf(`Skript ${skript}`, [process.execPath, skript, ...args], { cwd: ROOT, env });
  } finally {
    await schliessen();
  }
}
