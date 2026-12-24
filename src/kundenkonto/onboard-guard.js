export async function checkSubAlreadyMerged({ sub, tenantId, mandantZuAnmeldung }) {
  if (!sub) return null;
  const canonical = await mandantZuAnmeldung(sub);
  if (canonical && canonical !== tenantId) {
    return { status: 409, error: "sub_already_merged" };
  }
  return null;
}
