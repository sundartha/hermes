import crypto from "node:crypto";

import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import request from "../gemeinsam/testserver-anfrage.mjs";

const MS_PER_S = 1000;

export async function signiertSenden({ basis, pfad, geheimnis, jetztMs }, ereignis) {
  const rumpf = JSON.stringify(ereignis);
  const serverzeit = jetztMs ?? Date.parse((await request("GET", `${basis}/`)).headers.date);
  const zeit = Math.floor(serverzeit / MS_PER_S);
  const mac = crypto.createHmac("sha256", geheimnis).update(`${zeit}.${rumpf}`).digest("hex");
  const ziel = new URL(`${basis}${pfad}`);
  const kopf = { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(rumpf), "Stripe-Signature": `t=${zeit},v1=${mac}` };
  return new Promise((fertig, scheitern) => {
    const anfrage = anfrageMitFrist({ hostname: ziel.hostname, port: ziel.port, path: ziel.pathname, method: "POST", headers: kopf }, (antwort) => {
      antwort.resume();
      antwort.on("end", () => fertig({ status: antwort.statusCode }));
    });
    anfrage.on("error", scheitern);
    anfrage.end(rumpf);
  });
}
