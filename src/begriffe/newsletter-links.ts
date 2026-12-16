export function newsletterConfirmUrl(
  publicUrl: string,
  confirmToken: string,
  sprache: string,
): string {
  return `${publicUrl}/newsletter/confirm?token=${confirmToken}&sprache=${sprache}`;
}

export function newsletterUnsubscribeUrl(publicUrl: string, unsubToken: string): string {
  return `${publicUrl}/newsletter/unsubscribe?token=${unsubToken}`;
}
