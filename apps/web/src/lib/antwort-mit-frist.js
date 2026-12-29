const HTTP_OK = 200;

export async function antwortMitFrist(url, { fristMs, ...options }) {
  const abort = new AbortController();
  const deadline = setTimeout(() => abort.abort(), fristMs);
  try {
    const response = await fetch(url, { ...options, signal: abort.signal });
    const body = response.status === HTTP_OK ? await response.json() : null;
    return { status: response.status, body };
  } catch {
    return { status: null, body: null };
  } finally {
    clearTimeout(deadline);
  }
}
