const CAMPAIGN_PREFIX = "utm_";
const ADDRESS_MAX = 1800;

export function cleanAddress(address) {
  if (!URL.canParse(address)) return "";
  const url = new URL(address);
  for (const name of [...url.searchParams.keys()]) {
    if (!name.startsWith(CAMPAIGN_PREFIX)) url.searchParams.delete(name);
  }
  url.hash = "";
  return url.href.slice(0, ADDRESS_MAX);
}

export const mayCount = (consent) => consent?.statistics === true;

export function visitQuery({ code, page, now }) {
  const query = new URLSearchParams([["nc", now], ["code", code], ["url", cleanAddress(page.address)], ["t", page.title]]);
  const referrer = cleanAddress(page.referrer);
  if (referrer) query.set("ref", referrer);
  return `${query}`;
}

export function clickBody({ code, page, name, details }) {
  return JSON.stringify({
    identification_code: code,
    event_name: name,
    event_duration: 0,
    event_meta: details,
    url: cleanAddress(page.address),
    title: page.title,
    referrer: cleanAddress(page.referrer),
  });
}
