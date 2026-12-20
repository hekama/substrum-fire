import { onCall, HttpsError } from "firebase-functions/v2/https";
import { requireRole } from "./auth";
import {
  fetchAllStaffFromFirestore,
  updateStaffTeamInFirestore,
} from "./db/firestoreRepos";

/** Hämtar hela personalstyrkan från Firestore `staff` (för lagbyggare, kalender & schemavy) */
export const getStaffList = onCall(async (request) => {
  await requireRole(request, ["admin", "planner", "qa", "op1", "op2", "wh", "viewer"]);
  const staff = await fetchAllStaffFromFirestore();
  return { staff };
});

/** Flyttar en anställd till ett skiftlag (eller null = ingen fast grupp) i Firestore `staff` */
export const assignStaffTeam = onCall(async (request) => {
  await requireRole(request, ["admin", "planner"]);
  const { id, shiftTeam } = request.data as { id?: number; shiftTeam?: string | null };

  if (typeof id !== "number") {
    throw new HttpsError("invalid-argument", "Ogiltigt Personal-ID.");
  }
  if (shiftTeam && shiftTeam.length > 40) {
    throw new HttpsError("invalid-argument", "ShiftTeam får max vara 40 tecken.");
  }

  await updateStaffTeamInFirestore(id, shiftTeam ? shiftTeam.trim() : null);
  return { ok: true };
});