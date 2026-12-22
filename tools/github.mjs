import { env } from "node:process";

export const APPROVERS = ["Antonio20045", "jonas986"];
export const AUTOMATION_LOGIN = "github-actions[bot]";
const API = "https://api.github.com";
const PER_PAGE = 100;
const NAECHSTE_SEITE = /<([^>]+)>;\s*rel="next"/;

async function anfrage(adresse) {
  const antwort = await fetch(adresse, {
    headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github+json" },
  });
  if (!antwort.ok) throw new Error(`GitHub ${adresse}: HTTP ${antwort.status}`);
  return { daten: await antwort.json(), weiter: NAECHSTE_SEITE.exec(antwort.headers.get("link") ?? "")?.[1] };
}

export async function api(pfad) {
  return (await anfrage(`${API}/repos/${env.GITHUB_REPOSITORY}${pfad}`)).daten;
}

export async function apiSenden(pfad, methode, koerper) {
  const adresse = `${API}/repos/${env.GITHUB_REPOSITORY}${pfad}`;
  const antwort = await fetch(adresse, {
    method: methode,
    headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github+json", "content-type": "application/json" },
    body: JSON.stringify(koerper),
  });
  if (!antwort.ok) throw new Error(`GitHub ${adresse}: HTTP ${antwort.status}`);
  return antwort.json();
}

export async function jobLog(jobId) {
  const adresse = `${API}/repos/${env.GITHUB_REPOSITORY}/actions/jobs/${jobId}/logs`;
  const antwort = await fetch(adresse, {
    headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github+json" },
  });
  if (!antwort.ok) throw new Error(`GitHub ${adresse}: HTTP ${antwort.status}`);
  return antwort.text();
}

export async function alleSeiten(pfad) {
  const trenner = pfad.includes("?") ? "&" : "?";
  const alle = [];
  let adresse = `${API}/repos/${env.GITHUB_REPOSITORY}${pfad}${trenner}per_page=${PER_PAGE}`;
  while (adresse !== undefined) {
    const { daten, weiter } = await anfrage(adresse);
    alle.push(...daten);
    adresse = weiter;
  }
  return alle;
}
