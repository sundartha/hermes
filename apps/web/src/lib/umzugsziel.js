export function umzugsziel(adresse, { website, gateway }) {
  const { origin, pathname, search, hash } = new URL(adresse);
  return origin === website && website !== gateway ? `${gateway}${pathname}${search}${hash}` : null;
}
