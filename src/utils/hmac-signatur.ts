import crypto from "node:crypto";
import { safeEqual } from "./util.ts";

function werteAusKopf(kopf: string, name: string): string[] {
  const praefix = `${name}=`;
  return kopf
    .split(",")
    .filter((teil) => teil.startsWith(praefix))
    .map((teil) => teil.slice(praefix.length));
}

export function hmacSignaturGueltig({
  rohtext,
  kopf,
  geheimnis,
  schema,
  toleranzS,
  jetztS,
}: {
  rohtext: Buffer | null | undefined;
  kopf: unknown;
  geheimnis: string | null | undefined;
  schema: "v0" | "v1";
  toleranzS: number;
  jetztS: number;
}): boolean {
  if (!geheimnis || !rohtext || typeof kopf !== "string") return false;
  const zeitstempel = werteAusKopf(kopf, "t").at(-1);
  if (!zeitstempel) return false;
  const alterS = Math.abs(jetztS - Number(zeitstempel));
  if (Number.isNaN(alterS) || alterS > toleranzS) return false;
  const signiert = Buffer.concat([Buffer.from(`${zeitstempel}.`), rohtext]);
  const erwartet = crypto.createHmac("sha256", geheimnis).update(signiert).digest("hex");
  return werteAusKopf(kopf, schema).some((signatur) => safeEqual(signatur, erwartet));
}
