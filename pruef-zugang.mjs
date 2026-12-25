const roh = process.env.STAGING_METRIK_TOKEN ?? "";
const adresse = (process.env.STAGING_METRIK_URL ?? "").trim();
const t = roh.trim();
const soll = "https://redfudge2809.grafana.net/api/datasources/proxy/uid/grafanacloud-prom";
const arten = { steuerzeichen: /[\x00-\x1f\x7f]/, leerzeichenInnen: / /, nichtAscii: /[^\x00-\x7f]/ };
console.log("adresse wie erwartet:", adresse === soll);
console.log("schluessel laenge:", t.length, "beginnt mit glsa_:", t.startsWith("glsa_"), "form gueltig:", /^glsa_[A-Za-z0-9]{32}_[a-f0-9]{8}$/.test(t));
for (const [n, m] of Object.entries(arten)) console.log(n + ":", m.test(t));
async function probe(name, kopf) {
  const t0 = Date.now();
  try {
    const r = await fetch(`${soll}/api/v1/query?query=vector(1)`, { headers: kopf(), redirect: "error", signal: AbortSignal.timeout(10_000) });
    console.log(name, "status", r.status, Date.now() - t0, "ms");
  } catch (e) {
    // nie e.message ausgeben: sie kann den Kopfwert enthalten
    console.log(name, "fehler", e.name, e.cause?.name ?? "-", e.cause?.code ?? "-", Date.now() - t0, "ms");
  }
}
await probe("ohne schluessel", () => ({}));
await probe("mit schluessel", () => ({ authorization: `Bearer ${t}` }));
