const CAMPAIGN_PREFIX = "utm_";

export function cleanAddress(address, origin) {
  if (!address) return address;
  if (!URL.canParse(address, origin)) return "";
  const url = new URL(address, origin);
  for (const name of [...url.searchParams.keys()]) {
    if (!name.startsWith(CAMPAIGN_PREFIX)) url.searchParams.delete(name);
  }
  url.hash = "";
  return address.startsWith("/") ? `${url.pathname}${url.search}` : url.href;
}

export function cleanPayload(payload, origin) {
  return { ...payload, url: cleanAddress(payload.url, origin), referrer: cleanAddress(payload.referrer, origin) };
}
