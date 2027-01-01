const FRIST_MS = 10_000;

export async function mitFrist(anfrage) {
  let uhr = null;
  const frist = new Promise((laeuftAb) => {
    uhr = setTimeout(laeuftAb, FRIST_MS, "keineAntwort");
  });
  try {
    return await Promise.race([anfrage, frist]);
  } finally {
    clearTimeout(uhr);
  }
}
