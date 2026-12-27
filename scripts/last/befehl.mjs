import { spawn } from "node:child_process";
import { env } from "node:process";

const ZUGAENGE = new Set(["STAGING_DATENBANK_URL", "STAGING_STATUS_TOKEN", "RENDER_API_KEY", "GH_TOKEN", "GITHUB_TOKEN"]);

export function umgebungOhneZugaenge() {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !ZUGAENGE.has(name)));
}

export function fuehreBefehlAus(programm, argumente, { stdio = ["ignore", "pipe", "pipe"], ...optionen } = {}) {
  return new Promise((fertig, fehler) => {
    const kind = spawn(programm, argumente, { ...optionen, stdio });
    const ausgabe = { stdout: "", stderr: "" };
    let grund;
    for (const strom of Object.keys(ausgabe)) {
      kind[strom]?.setEncoding("utf8").on("data", (teil) => {
        ausgabe[strom] += teil;
      });
    }
    kind.once("error", (ausloeser) => {
      grund = ausloeser;
    });
    kind.once("close", (code) => {
      if (code === 0 && grund === undefined) fertig(ausgabe);
      else fehler(new Error(`${programm} ${argumente[0]}: ${ausgabe.stderr.trim() || grund?.code || `endete mit ${code}`}`, { cause: grund }));
    });
  });
}
