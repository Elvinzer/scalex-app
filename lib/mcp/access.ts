import { getAccountContext, type AccountContext } from "@/lib/team/context";
import type { PermissionKey } from "@/lib/team/permissions";

export function hasMcpPermission(context: AccountContext, permission: PermissionKey) {
  return context.isOwner || context.permissions.has(permission);
}

export async function getMcpBusinessContext(userId: string, businessId: string) {
  const context = await getAccountContext(userId, { businessId });
  if (!context) return null;
  const canRead = hasMcpPermission(context, "dashboard")
    || hasMcpPermission(context, "diagnostic")
    || (context.crmEnabled && hasMcpPermission(context, "crm:view"));
  return canRead ? context : null;
}
