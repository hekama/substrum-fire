import { onCall, HttpsError } from "firebase-functions/v2/https";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { requireRole } from "./auth";
import { fetchAllStaffFromFirestore } from "./db/firestoreRepos";
import { closeActiveStopIfAny } from "./stops";
import { exportShiftSummaryInternal } from "./driveExport";

const db = getFirestore();

export interface ShiftBemanning {
  p01: string;
  p02: string;
  p03: string;
  p04: string;
  mixer: string;
  warehouse: string;
  absent?: string;
}

export interface ShiftChecklist {
  cipCheck: string;
  desFiller: string;
  fillLevel: string;
  dateMarker: string;
  rinserType: string;
  refractometer: string;
}

export interface ShiftAvvikelse {
  id: string;
  bancoArt: string;
  fault: string;
  amount: number | null;
  signedBy: string;
  signatureImage?: string;
  image?: string;
  createdAt?: string;
}

function getSwedishDateAndWeek() {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Stockholm",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const p = Object.fromEntries(fmt.formatToParts(now).map((x) => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;

  const utc = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  const weekKey = `${utc.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;

  return { date, weekKey, yy: p.year.slice(-2), mm: p.month, dd: p.day };
}

/** Skapar ett kompakt Shift_Ref som ryms i varchar(20), t.ex. "261217-B02-FM" */
function buildShiftRef(line: string, shift: string): string {
  const { yy, mm, dd } = getSwedishDateAndWeek();
  const cleanLine = line.replace(/\s+/g, "").slice(0, 5);
  const cleanShift = shift.replace(/\s+/g, "").slice(0, 6);
  return `${yy}${mm}${dd}-${cleanLine}-${cleanShift}`.slice(0, 20);
}

const VALID_LINES = ["B01", "B02", "P01"] as const;
const VALID_SHIFTS = ["FM", "DAG", "EM"] as const;

interface PlannedScheduleDetail {
  line: string;
  shift: string;
  teamCode: string | null;
  teamName: string;
  teamColor: string;
  hasSchedule: boolean;
  bemanning: ShiftBemanning;
  p01Emails: string[];
  memberEmails: string[];
}

function getCurrentShiftByHour(): "FM" | "DAG" | "EM" {
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Stockholm",
    hour: "2-digit",
    hour12: false,
  });
  const hour = Number(fmt.format(new Date()));
  if (hour >= 4 && hour < 7) return "FM";
  if (hour >= 7 && hour < 12) return "DAG";
  if (hour >= 12 && hour < 23) return "EM";
  return "FM";
}

function buildScheduleDetailFromCache(params: {
  date: string;
  line: string;
  shift: string;
  assignments: Record<string, any>;
  teamsMap: Map<string, Record<string, any>>;
  staff: Array<{ ID: number; Name: string; Email: string | null; ShiftTeam: string | null }>;
}): PlannedScheduleDetail {
  const { date, line, shift, assignments, teamsMap, staff } = params;
  const empty: PlannedScheduleDetail = {
    line,
    shift,
    teamCode: null,
    teamName: "",
    teamColor: "",
    hasSchedule: false,
    bemanning: {
      p01: "",
      p02: "",
      p03: "",
      p04: "",
      mixer: "",
      warehouse: "",
    },
    p01Emails: [],
    memberEmails: [],
  };

  const cell = assignments[`${date}_${line}_${shift}`];
  if (!cell || cell.cleared) return empty;

  const teamCode: string | null = cell.teamCode ?? null;
  const teamMeta = teamCode ? teamsMap.get(teamCode) : undefined;
  const roleMap: Record<string, string[]> = {
    P01: [],
    P02: [],
    P03: [],
    P04: [],
    Blandare: [],
    Truck: [],
  };
  const p01Emails = new Set<string>();
  const memberEmails = new Set<string>();

  const registerEmail = (rawEmail: unknown, role: string | null) => {
    if (typeof rawEmail !== "string") return;
    const clean = rawEmail.trim().toLowerCase();
    if (!clean) return;
    memberEmails.add(clean);
    if (role === "P01") p01Emails.add(clean);
  };

  if (teamCode) {
    const roleSlots = (teamMeta?.roleSlots ?? {}) as Record<string, number[]>;
    const removedIds = new Set<number>(cell.removedIds ?? []);
    const roleOverrides = (cell.roleOverrides ?? {}) as Record<string, string | null>;
    const teamStaff = staff.filter((s) => s.ShiftTeam === teamCode);
    const baseIds = new Set(teamStaff.map((s) => s.ID));
    const staffById = new Map(staff.map((s) => [s.ID, s]));

    for (const person of teamStaff) {
      if (removedIds.has(person.ID)) continue;
      let role: string | null = null;
      for (const [rKey, ids] of Object.entries(roleSlots)) {
        if (Array.isArray(ids) && ids.includes(person.ID)) {
          role = rKey;
          break;
        }
      }
      const ovKey = String(person.ID);
      if (Object.prototype.hasOwnProperty.call(roleOverrides, ovKey)) {
        role = roleOverrides[ovKey];
      }
      if (role && roleMap[role]) {
        roleMap[role].push(person.Name);
      }
      registerEmail(person.Email, role);
    }

    for (const extra of (cell.addedMembers ?? []) as Array<any>) {
      if (baseIds.has(extra.id)) continue;
      const r: string | null = extra.stationRole ?? null;
      if (r && roleMap[r]) {
        roleMap[r].push(extra.name);
      }
      const livePerson = staffById.get(Number(extra.id));
      registerEmail(livePerson?.Email ?? extra.email, r);
    }
  } else if (Array.isArray(cell.members)) {
    for (const m of cell.members) {
      const r: string | null = m.stationRole ?? null;
      if (r && roleMap[r]) {
        roleMap[r].push(m.name);
      }
      registerEmail(m.email, r);
    }
  }

  return {
    line,
    shift,
    teamCode,
    teamName: String(cell.teamName || teamMeta?.name || teamCode || ""),
    teamColor: String(cell.color || teamMeta?.color || "#2563eb"),
    hasSchedule: true,
    bemanning: {
      p01: roleMap.P01.join(", "),
      p02: roleMap.P02.join(", "),
      p03: roleMap.P03.join(", "),
      p04: roleMap.P04.join(", "),
      mixer: roleMap.Blandare.join(", "),
      warehouse: roleMap.Truck.join(", "),
    },
    p01Emails: [...p01Emails],
    memberEmails: [...memberEmails],
  };
}

/** Hämtar dagens planerade bemanning från staff_schedule + teams + Personal */
async function resolvePlannedBemanning(
  date: string,
  weekKey: string,
  line: string,
  shift: string
): Promise<ShiftBemanning & { teamCode: string | null; teamName: string; teamColor: string }> {
  try {
    const [schedSnap, teamsSnap, staff] = await Promise.all([
      db.collection("staff_schedule").doc(weekKey).get(),
      db.collection("teams").get(),
      fetchAllStaffFromFirestore(),
    ]);
    const assignments = (schedSnap.data()?.assignments ?? {}) as Record<string, any>;
    const teamsMap = new Map<string, Record<string, any>>();
    teamsSnap.forEach((docSnap) => teamsMap.set(docSnap.id, docSnap.data()));

    const detail = buildScheduleDetailFromCache({
      date,
      line,
      shift,
      assignments,
      teamsMap,
      staff,
    });
    return {
      ...detail.bemanning,
      teamCode: detail.teamCode,
      teamName: detail.teamName,
      teamColor: detail.teamColor,
    };
  } catch (err) {
    console.warn("Kunde inte förifylla bemanning från staff_schedule:", err);
    return {
      p01: "",
      p02: "",
      p03: "",
      p04: "",
      mixer: "",
      warehouse: "",
      teamCode: null,
      teamName: "",
      teamColor: "",
    };
  }
}

/**
 * Hämtar dagens bemanning, linje & skift direkt från Personalplaneringen (`staff_schedule`).
 * Matchar inloggad användares e-post mot dagens schemalagda P01 (Tappförare) i första hand,
 * och i andra hand mot övriga roller på dagens pass.
 */
export const getShiftSetupData = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner", "op1", "op2"]);

  const { line, shift } = (request.data ?? {}) as { line?: string; shift?: string };
  const { date, weekKey } = getSwedishDateAndWeek();
  const userEmailLower = user.email.trim().toLowerCase();
  const preferredShift = getCurrentShiftByHour();

  const [schedSnap, teamsSnap, staff] = await Promise.all([
    db.collection("staff_schedule").doc(weekKey).get(),
    db.collection("teams").get(),
    fetchAllStaffFromFirestore(),
  ]);

  const assignments = (schedSnap.data()?.assignments ?? {}) as Record<string, any>;
  const teamsMap = new Map<string, Record<string, any>>();
  teamsSnap.forEach((docSnap) => teamsMap.set(docSnap.id, docSnap.data()));

  const todayAssignments: PlannedScheduleDetail[] = [];
  for (const ln of VALID_LINES) {
    for (const sh of VALID_SHIFTS) {
      const detail = buildScheduleDetailFromCache({
        date,
        line: ln,
        shift: sh,
        assignments,
        teamsMap,
        staff,
      });
      if (detail.hasSchedule) {
        todayAssignments.push(detail);
      }
    }
  }

  // Matcha inloggad användare: P01 (Tappförare) prioriteras före övriga roller, och aktuellt skift prioriteras
  const pickBest = (list: PlannedScheduleDetail[]) => {
    if (list.length === 0) return null;
    return list.find((a) => a.shift === preferredShift) ?? list[0];
  };

  const p01Matches = todayAssignments.filter((a) => a.p01Emails.includes(userEmailLower));
  const memberMatches = todayAssignments.filter((a) => a.memberEmails.includes(userEmailLower));
  const matchedAssignment = pickBest(p01Matches) ?? pickBest(memberMatches);
  const matchedRole: "P01" | "MEMBER" | null = p01Matches.length > 0
    ? "P01"
    : memberMatches.length > 0
      ? "MEMBER"
      : null;

  const effectiveLine =
    line && (VALID_LINES as readonly string[]).includes(line)
      ? line
      : matchedAssignment?.line ?? "B01";
  const effectiveShift =
    shift && (VALID_SHIFTS as readonly string[]).includes(shift)
      ? shift
      : matchedAssignment?.shift ?? preferredShift;

  const selectedDetail = buildScheduleDetailFromCache({
    date,
    line: effectiveLine,
    shift: effectiveShift,
    assignments,
    teamsMap,
    staff,
  });

  return {
    ok: true,
    date,
    weekKey,
    line: effectiveLine,
    shift: effectiveShift,
    hasSchedule: selectedDetail.hasSchedule,
    teamCode: selectedDetail.teamCode,
    teamName: selectedDetail.teamName,
    teamColor: selectedDetail.teamColor,
    bemanning: selectedDetail.bemanning,
    plannedBemanning: selectedDetail.bemanning,
    userAssignment: matchedAssignment
      ? {
          line: matchedAssignment.line,
          shift: matchedAssignment.shift,
          teamCode: matchedAssignment.teamCode,
          teamName: matchedAssignment.teamName,
          teamColor: matchedAssignment.teamColor,
          matchedRole,
        }
      : null,
    todayAssignments: todayAssignments.map((a) => ({
      line: a.line,
      shift: a.shift,
      teamCode: a.teamCode,
      teamName: a.teamName,
      teamColor: a.teamColor,
      p01: a.bemanning.p01,
      isUserP01: a.p01Emails.includes(userEmailLower),
      isUserMember: a.memberEmails.includes(userEmailLower),
    })),
    staff: staff.map((s) => ({
      id: s.ID,
      personalId: s.PersonalID,
      name: s.Name,
      email: s.Email ?? "",
      shiftTeam: s.ShiftTeam ?? "",
    })),
  };
});

/** Startar ett nytt skift och låser linjen i Firestore */
export const startShift = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner", "op1", "op2"]);

  const {
    line,
    shift,
    forceTakeover = false,
    bemanning: customBemanning,
    checklist: customChecklist,
  } = request.data as {
    line?: string;
    shift?: string;
    forceTakeover?: boolean;
    bemanning?: Partial<ShiftBemanning>;
    checklist?: Partial<ShiftChecklist>;
  };

  if (!line || !shift) {
    throw new HttpsError("invalid-argument", "Både 'line' och 'shift' krävs.");
  }

  const operatorUid = request.auth!.uid;
  const operatorEmail = user.email;
  const lineRef = db.collection("lines").doc(line);
  const newShiftRef = db.collection("shifts").doc();
  const { date, weekKey } = getSwedishDateAndWeek();
  const shiftCode = buildShiftRef(line, shift);
  const planned = await resolvePlannedBemanning(date, weekKey, line, shift);
  const isPrivileged = user.role === "admin" || user.role === "planner";

  // P01 (Tappförare) styrs från Personalplaneringen när den är satt (endast admin/planner kan skriva över)
  const resolvedP01 =
    !isPrivileged && planned.p01
      ? planned.p01
      : customBemanning?.p01 ?? (planned.p01 || user.name || "");

  const plannedBemanning: ShiftBemanning = {
    p01: planned.p01,
    p02: planned.p02,
    p03: planned.p03,
    p04: planned.p04,
    mixer: planned.mixer,
    warehouse: planned.warehouse,
  };

  const finalBemanning: ShiftBemanning = customBemanning
    ? {
        p01: resolvedP01,
        p02: customBemanning.p02 ?? planned.p02,
        p03: customBemanning.p03 ?? planned.p03,
        p04: customBemanning.p04 ?? planned.p04,
        mixer: customBemanning.mixer ?? planned.mixer,
        warehouse: customBemanning.warehouse ?? planned.warehouse,
        absent: customBemanning.absent ?? "",
      }
    : { ...plannedBemanning, p01: resolvedP01, absent: "" };
  const finalChecklist: ShiftChecklist = {
    cipCheck: customChecklist?.cipCheck ?? "",
    desFiller: customChecklist?.desFiller ?? "",
    fillLevel: customChecklist?.fillLevel ?? "",
    dateMarker: customChecklist?.dateMarker ?? "",
    rinserType: customChecklist?.rinserType ?? "",
    refractometer: customChecklist?.refractometer ?? "",
  };

  const result = await db.runTransaction(async (tx) => {
    const lineSnap = await tx.get(lineRef);
    const lineData = lineSnap.data();

    if (lineData?.activeShiftId) {
      if (!forceTakeover) {
        throw new HttpsError(
          "failed-precondition",
          `Linje ${line} har redan ett aktivt skift (${lineData.activeShiftRef}) som ägs av ${lineData.lockedByEmail}.`
        );
      }

      // Stäng föregående skift vid övertagande
      const prevShiftRef = db.collection("shifts").doc(lineData.activeShiftId);
      tx.update(prevShiftRef, {
        status: "CLOSED",
        endedAt: FieldValue.serverTimestamp(),
        endedByEmail: operatorEmail,
        closedReason: "force_takeover",
      });
    }

    // Skapa nytt skiftdokument (inkl. förifylld bemanning & checklista för Tappningsrapport + mobilvy)
    tx.set(newShiftRef, {
      shiftId: newShiftRef.id,
      shiftRef: shiftCode,
      date,
      line,
      shift,
      status: "ACTIVE",
      operatorUid,
      operatorEmail,
      teamCode: planned.teamCode,
      teamName: planned.teamName,
      plannedBemanning,
      bemanning: finalBemanning,
      checklist: finalChecklist,
      brixCalibration: {
        status: finalChecklist.refractometer === "OK" ? "OK" : "OK",
        signature: "",
        signatureImage: "",
      },
      avvikelser: [],
      syncedToSql: false,
      startedAt: FieldValue.serverTimestamp(),
      endedAt: null,
    });

    // Uppdatera skrivlåset på linjen
    tx.set(
      lineRef,
      {
        line,
        activeShiftId: newShiftRef.id,
        activeShiftRef: shiftCode,
        activeShiftName: shift,
        lockedByUid: operatorUid,
        lockedByEmail: operatorEmail,
        activeBatchId: lineData?.activeBatchId ?? null,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    return {
      shiftId: newShiftRef.id,
      shiftRef: shiftCode,
      line,
      shift,
      date,
      bemanning: finalBemanning,
      operatorEmail,
    };
  });

  return { ok: true, ...result };
});

/** Uppdaterar fält direkt på skiftets Tappningsrapport (bemanning, brix-kalibrering, avvikelser) */
export const updateShiftReport = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner", "op1", "op2"]);

  const data = (request.data ?? {}) as {
    shiftId?: string;
    date?: string;
    bemanning?: Partial<ShiftBemanning>;
    checklist?: Partial<ShiftChecklist>;
    brixCalibration?: { status?: string; signature?: string; signatureImage?: string };
    avvikelser?: ShiftAvvikelse[];
    comment?: string | null;
  };

  if (!data.shiftId) {
    throw new HttpsError("invalid-argument", "'shiftId' krävs.");
  }

  const shiftRef = db.collection("shifts").doc(data.shiftId);
  const snap = await shiftRef.get();
  const existing = snap.data();

  if (!snap.exists || !existing) {
    throw new HttpsError("not-found", `Hittade inget skift med ID '${data.shiftId}'.`);
  }

  const patch: Record<string, any> = {
    updatedBy: user.email,
    updatedAt: FieldValue.serverTimestamp(),
  };

  if (data.date !== undefined) patch.date = data.date;
  if (data.bemanning !== undefined) {
    patch.bemanning = { ...(existing.bemanning ?? {}), ...data.bemanning };
  }
  if (data.checklist !== undefined) {
    patch.checklist = { ...(existing.checklist ?? {}), ...data.checklist };
  }
  if (data.brixCalibration !== undefined) {
    patch.brixCalibration = { ...(existing.brixCalibration ?? {}), ...data.brixCalibration };
  }
  if (data.avvikelser !== undefined) {
    patch.avvikelser = data.avvikelser;
  }
  if (data.comment !== undefined) {
    patch.comment = data.comment;
  }

  await shiftRef.update(patch);
  return { ok: true };
});

/** Avslutar det aktiva skiftet och släpper skrivlåset på linjen */
export const endShift = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner", "op1", "op2"]);

  const { line, comment = null } = request.data as {
    line?: string;
    comment?: string | null;
  };

  if (!line) {
    throw new HttpsError("invalid-argument", "'line' krävs.");
  }

  // Stäng ev. aktivt stopp innan skiftet avslutas
  await closeActiveStopIfAny(line);

  const operatorEmail = user.email;
  const lineRef = db.collection("lines").doc(line);

  const closedShiftId = await db.runTransaction(async (tx) => {
    const lineSnap = await tx.get(lineRef);
    const lineData = lineSnap.data();

    if (!lineData?.activeShiftId) {
      throw new HttpsError(
        "failed-precondition",
        `Det finns inget aktivt skift på linje ${line}.`
      );
    }

    const shiftRef = db.collection("shifts").doc(lineData.activeShiftId);
    tx.update(shiftRef, {
      status: "CLOSED",
      endedAt: FieldValue.serverTimestamp(),
      endedByEmail: operatorEmail,
      comment,
    });

    tx.update(lineRef, {
      activeShiftId: null,
      activeShiftRef: null,
      activeShiftName: null,
      lockedByUid: null,
      lockedByEmail: null,
      updatedAt: FieldValue.serverTimestamp(),
    });

    return lineData.activeShiftId as string;
  });

  // Räkna skiftets sparade stopp i Firestore (inga MySQL-anrop kvar)
  let flushedStops = 0;
  try {
    const stopsSnap = await db.collection("shifts").doc(closedShiftId).collection("stops").get();
    flushedStops = stopsSnap.size;
  } catch (err) {
    console.warn("Kunde inte räkna skiftstopp vid endShift:", err);
  }

  // Generera NotebookLM-sammanfattning för skiftet (Cloud Storage + ev. Google Drive SubstrumNotes)
  try {
    await exportShiftSummaryInternal(closedShiftId, operatorEmail);
  } catch (err) {
    console.warn("NotebookLM skift-export misslyckades:", err);
  }

  return { ok: true, closedShiftId, line, flushedStops };
});
