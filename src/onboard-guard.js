export function checkSubAlreadyMerged({ sub, tenantId, resolveTenant }) {
  if (!sub) return null;
  const canonical = resolveTenant(sub);
  if (canonical && canonical !== tenantId) {
    return { status: 409, error: "sub_already_merged" };
  }
  return null;
}
