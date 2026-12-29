export function sitzungsSperre() {
  let frei = Promise.resolve();
  return async function ausleihen() {
    const vorgaenger = frei;
    let freigeben;
    frei = new Promise((erfuellen) => {
      freigeben = erfuellen;
    });
    await vorgaenger;
    return freigeben;
  };
}

export async function inAusleihe(ausleihen, arbeit) {
  const freigeben = await ausleihen();
  try {
    return await arbeit();
  } finally {
    freigeben();
  }
}
