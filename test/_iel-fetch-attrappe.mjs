const HTTP_NOT_FOUND = 404;

globalThis.fetch = async (adresse, optionen = {}) => {
  const koerper = JSON.stringify({ detail: `im Test nicht erreichbar: ${optionen.method ?? "GET"} ${adresse}` });
  return { ok: false, status: HTTP_NOT_FOUND, json: async () => JSON.parse(koerper), text: async () => koerper };
};
