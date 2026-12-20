import { HttpsError, CallableRequest } from "firebase-functions/v2/https";
import { getFirestore } from "firebase-admin/firestore";

export const USER_ROLES = [
  "admin",
  "planner",
  "qa",
  "op1",
  "op2",
  "wh",
  "viewer",
] as const;

export type UserRole = (typeof USER_ROLES)[number];

export function isUserRole(role: unknown): role is UserRole {
  return typeof role === "string" && (USER_ROLES as readonly string[]).includes(role);
}

export async function requireRole(
  request: CallableRequest<any>,
  allowedRoles: UserRole[]
) {
  const email = request.auth?.token.email?.toLowerCase();
  if (!request.auth || !email) {
    throw new HttpsError("unauthenticated", "Du måste vara inloggad.");
  }

  const snap = await getFirestore().collection("users").doc(email).get();
  const user = snap.data();

  if (!snap.exists || !user?.active) {
    throw new HttpsError(
      "permission-denied",
      `Kontot ${email} har inte behörighet till Substrum.`
    );
  }

  if (!isUserRole(user.role) || !allowedRoles.includes(user.role)) {
    throw new HttpsError(
      "permission-denied",
      `Din roll (${user.role ?? "saknas"}) har inte behörighet för denna åtgärd.`
    );
  }

  return { email, role: user.role, name: user.name ?? email };
}