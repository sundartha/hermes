import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const UMGEBUNGEN = ["produktion", "staging", "lokal"] as const;
export type StartUmgebung = (typeof UMGEBUNGEN)[number];

const EintragSchema = z.object({
  name: z.string().min(1),
  pflicht: z.array(z.enum(UMGEBUNGEN)),
  zweck: z.string().trim().min(1),
});
const ListeSchema = z.array(EintragSchema);

const LISTE_PFAD = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "pflicht-einstellungen.json",
);

function ladeListe(): z.infer<typeof ListeSchema> {
  let inhalt: unknown;
  try {
    inhalt = JSON.parse(readFileSync(LISTE_PFAD, "utf8"));
  } catch {
    throw new Error("pflicht-einstellungen.json fehlt oder ist kein gueltiges JSON");
  }
  const geprueft = ListeSchema.safeParse(inhalt);
  if (!geprueft.success) throw new Error("pflicht-einstellungen.json hat nicht die erwartete Form");
  return geprueft.data;
}

export function startUmgebung({
  istProduktion,
  istStaging,
}: {
  istProduktion: boolean;
  istStaging: boolean;
}): StartUmgebung {
  if (!istProduktion) return "lokal";
  return istStaging ? "staging" : "produktion";
}

export function fehlendePflichtEinstellungen(
  umgebungName: StartUmgebung,
  umgebung: Record<string, string | undefined>,
): string[] {
  const fuerUmgebung = ladeListe().filter((eintrag) => eintrag.pflicht.includes(umgebungName));
  const fehlend = fuerUmgebung.filter((eintrag) => (umgebung[eintrag.name] ?? "").trim() === "");
  return fehlend.map((eintrag) => eintrag.name);
}
