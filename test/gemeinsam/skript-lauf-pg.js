import { BASE_ENV, ROOT } from "../helpers.js";
import { kindUmgebung } from "./kind-umgebung.mjs";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { skriptLauf } from "./skript-lauf.js";

export async function skriptLaufGegenTestdatenbank(db, [skript, ...args], zusatz = {}) {
  const env = kindUmgebung({ ...BASE_ENV, ...pgSpeicherUmgebung(await db.adresse()), ...zusatz });
  return skriptLauf(`Skript ${skript}`, [process.execPath, skript, ...args], { cwd: ROOT, env });
}
