import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MIGRATIONSORDNER = fileURLToPath(new URL("migrations", import.meta.url));

const MIGRATIONSNAME = /^(\d{4}|\d{14})_[a-z0-9_]+\.sql$/;

export interface Migration {
  name: string;
  version: number;
  read: () => string;
}

export function migrationenLesen(ordner: string): Migration[] {
  const dateien = fs.readdirSync(ordner, { withFileTypes: true })
    .filter((eintrag) => !eintrag.isDirectory() && /\.sql$/i.test(eintrag.name))
    .map((eintrag) => eintrag.name);
  const nachVersion = new Map<number, Migration>();
  for (const name of dateien) {
    const treffer = MIGRATIONSNAME.exec(name);
    if (!treffer) {
      throw new Error(`Migrationsdatei ${name} passt nicht zum Muster JJJJMMTTHHMMSS_<name>.sql oder NNNN_<name>.sql`);
    }
    const version = Number(treffer[1]);
    const vorhanden = nachVersion.get(version);
    if (vorhanden) {
      throw new Error(`Migrationen ${vorhanden.name} und ${name} haben dieselbe Nummer ${String(version)}`);
    }
    nachVersion.set(version, { name, version, read: () => fs.readFileSync(path.join(ordner, name), "utf8") });
  }
  return [...nachVersion.values()].sort((links, rechts) => links.version - rechts.version);
}
