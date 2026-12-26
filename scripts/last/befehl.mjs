import { spawn } from "node:child_process";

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
