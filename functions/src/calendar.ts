import { randomBytes } from "crypto";
import { onCall, onRequest } from "firebase-functions/v2/https";
import { getFirestore } from "firebase-admin/firestore";
import { requireRole } from "./auth";
import { fetchAllStaffFromFirestore as fetchAllPersonal, PersonalRow } from "./db/firestoreRepos";

const db = getFirestore();

type StationRole = "P01" | "P02" | "P03" | "P04" | "Truck" | "Blandare";
type ShiftCode = "FM" | "DAG" | "EM";
type TeamCategory = "linje" | "fast";

const STATION_ROLES: StationRole[] = ["P01", "P02", "P03", "P04", "Truck", "Blandare"];
const ROLE_ORDER: Record<StationRole, number> = {
  P01: 0,
  P02: 1,
  P03: 2,
  P04: 3,
  Truck: 4,
  Blandare: 5,
};

const SHIFT_TIMES: Record<ShiftCode, { start: string; end: string; label: string }> = {
  FM: { start: "060000", end: "143000", label: "06:00–14:30" },
  DAG: { start: "070000", end: "153000", label: "07:00–15:30" },
  EM: { start: "143000", end: "230000", label: "14:30–23:00" },
};

interface TeamMeta {
  code: string;
  name: string;
  color: string;
  category?: TeamCategory;
  roleSlots?: Partial<Record<StationRole, number[]>>;
}

interface AssignedMember {
  id: number;
  personalId: string;
  name: string;
  email: string | null;
  stationRole?: StationRole | null;
}

interface ShiftAssignment {
  date: string;
  line: string;
  shift: ShiftCode;
  teamCode: string | null;
  teamName: string;
  color: string;
  cleared?: boolean;
  members?: AssignedMember[];
  removedIds?: number[];
  addedMembers?: AssignedMember[];
  roleOverrides?: Record<string, StationRole | null>;
}

function getMondayOfIsoWeek(year: number, week: number): Date {
  const simple = new Date(Date.UTC(year, 0, 1 + (week - 1) * 7));
  const dow = simple.getUTCDay() || 7;
  if (dow <= 4) simple.setUTCDate(simple.getUTCDate() - dow + 1);
  else simple.setUTCDate(simple.getUTCDate() + 8 - dow);
  return simple;
}

function getCurrentIsoWeek(): { year: number; week: number } {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Stockholm",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const [y, m, d] = fmt.format(now).split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return { year: utc.getUTCFullYear(), week };
}

function getRollingWeeks(
  pastWeeks: number,
  futureWeeks: number
): Array<{ key: string; year: number; week: number; days: string[]; offset: number }> {
  const cur = getCurrentIsoWeek();
  const baseMon = getMondayOfIsoWeek(cur.year, cur.week);
  const result: Array<{ key: string; year: number; week: number; days: string[]; offset: number }> = [];

  for (let offset = -pastWeeks; offset <= futureWeeks; offset++) {
    const mon = new Date(baseMon);
    mon.setUTCDate(baseMon.getUTCDate() + offset * 7);
    const thu = new Date(mon);
    thu.setUTCDate(mon.getUTCDate() + 3);
    const y = thu.getUTCFullYear();
    const yearStart = new Date(Date.UTC(y, 0, 1));
    const w = Math.ceil(((thu.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
    const key = `${y}-W${String(w).padStart(2, "0")}`;
    const days: string[] = [];
    for (let i = 0; i < 7; i++) {
      const dayDate = new Date(mon);
      dayDate.setUTCDate(mon.getUTCDate() + i);
      days.push(dayDate.toISOString().slice(0, 10));
    }
    result.push({ key, year: y, week: w, days, offset });
  }
  return result;
}

function sortMembers(members: AssignedMember[]): AssignedMember[] {
  return [...members].sort((a, b) => {
    const ra = a.stationRole ? ROLE_ORDER[a.stationRole] : 99;
    const rb = b.stationRole ? ROLE_ORDER[b.stationRole] : 99;
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name, "sv");
  });
}

function getBaseTeamMembers(
  teamCode: string,
  teams: Record<string, TeamMeta>,
  staff: PersonalRow[]
): AssignedMember[] {
  const meta = teams[teamCode];
  const teamStaff = staff.filter((s) => s.ShiftTeam === teamCode);
  const staffById = new Map(teamStaff.map((s) => [s.ID, s]));
  const ordered: AssignedMember[] = [];
  const placed = new Set<number>();

  for (const role of STATION_ROLES) {
    const ids = meta?.roleSlots?.[role] ?? [];
    for (const id of ids) {
      const s = staffById.get(id);
      if (s && !placed.has(id)) {
        placed.add(id);
        ordered.push({
          id: s.ID,
          personalId: s.PersonalID,
          name: s.Name,
          email: s.Email,
          stationRole: role,
        });
      }
    }
  }

  for (const s of teamStaff) {
    if (!placed.has(s.ID)) {
      ordered.push({
        id: s.ID,
        personalId: s.PersonalID,
        name: s.Name,
        email: s.Email,
        stationRole: null,
      });
    }
  }

  return ordered;
}

function resolveEffectiveMembers(
  a: ShiftAssignment,
  teams: Record<string, TeamMeta>,
  staff: PersonalRow[]
): AssignedMember[] {
  if (!a.teamCode || staff.length === 0) {
    return sortMembers(a.members ?? []);
  }

  const removedSet = new Set(a.removedIds ?? []);
  const overrides = a.roleOverrides ?? {};
  const base = getBaseTeamMembers(a.teamCode, teams, staff);
  const baseIds = new Set(base.map((m) => m.id));
  const effective: AssignedMember[] = [];

  for (const m of base) {
    if (removedSet.has(m.id)) continue;
    const roleKey = String(m.id);
    const stationRole = Object.prototype.hasOwnProperty.call(overrides, roleKey)
      ? overrides[roleKey]
      : m.stationRole ?? null;
    effective.push({ ...m, stationRole });
  }

  for (const extra of a.addedMembers ?? []) {
    if (baseIds.has(extra.id)) continue;
    const live = staff.find((s) => s.ID === extra.id);
    effective.push({
      id: extra.id,
      personalId: live?.PersonalID ?? extra.personalId,
      name: live?.Name ?? extra.name,
      email: live?.Email ?? extra.email,
      stationRole: extra.stationRole ?? null,
    });
  }

  return sortMembers(effective);
}

function escapeIcsText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/\r\n/g, "\\n")
    .replace(/\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

/** RFC 5545 radbrytning vid max 75 oktetter */
function foldIcsLine(line: string): string {
  const bytes = Buffer.from(line, "utf8");
  if (bytes.length <= 75) return line;

  const chunks: string[] = [];
  let current = "";
  let currentBytes = 0;
  let limit = 75;

  for (const ch of line) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (currentBytes + chBytes > limit) {
      chunks.push(current);
      current = ch;
      currentBytes = chBytes;
      limit = 74; // fortsättningsrader inleds med mellanslag (1 byte)
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current) chunks.push(current);
  return chunks.join("\r\n ");
}

function formatUtcStamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function formatLineLabel(line: string, teams: Record<string, TeamMeta>): string {
  if (line.startsWith("FAST:")) {
    const code = line.slice(5);
    return teams[code]?.name ?? `Fasttjänst (${code})`;
  }
  return line;
}

function getBaseCalendarUrl(): string {
  const projectId = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || "substrum-fire";
  return `https://europe-west1-${projectId}.cloudfunctions.net/calendarIcs`;
}

/** Hämtar (eller skapar) personlig & gemensam .ics-prenumerationslänk för inloggad användare */
export const getCalendarLinks = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner", "qa", "op1", "op2", "wh", "viewer"]);

  const userRef = db.collection("users").doc(user.email);
  const sharedRef = db.collection("global").doc("calendar_config");

  const [userSnap, sharedSnap] = await Promise.all([userRef.get(), sharedRef.get()]);

  let personalToken = userSnap.data()?.calendarToken as string | undefined;
  if (!personalToken) {
    personalToken = randomBytes(24).toString("hex");
    await userRef.set({ calendarToken: personalToken }, { merge: true });
  }

  let sharedToken = sharedSnap.data()?.sharedToken as string | undefined;
  if (!sharedToken) {
    sharedToken = randomBytes(24).toString("hex");
    await sharedRef.set({ sharedToken }, { merge: true });
  }

  const baseUrl = getBaseCalendarUrl();
  const personalUrl = `${baseUrl}?token=${personalToken}`;
  const sharedUrl = `${baseUrl}?token=${sharedToken}`;

  return {
    personalUrl,
    sharedUrl,
    personalWebcalUrl: personalUrl.replace(/^https:\/\//, "webcal://"),
    sharedWebcalUrl: sharedUrl.replace(/^https:\/\//, "webcal://"),
  };
});

/** HTTP-endpoint som levererar dynamisk RFC 5545 .ics-kalender (personlig eller gemensam) */
export const calendarIcs = onRequest({ invoker: "public" }, async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.status(405).send("Method Not Allowed");
    return;
  }

  const token = typeof req.query.token === "string" ? req.query.token.trim() : "";
  if (!token || token.length < 16) {
    res.status(403).send("Ogiltig kalendertoken.");
    return;
  }

  try {
    let mode: "all" | "personal" | null = null;
    let targetEmail: string | null = null;

    const sharedSnap = await db.collection("global").doc("calendar_config").get();
    if (sharedSnap.exists && sharedSnap.data()?.sharedToken === token) {
      mode = "all";
    } else {
      const userQuery = await db
        .collection("users")
        .where("calendarToken", "==", token)
        .limit(1)
        .get();
      if (!userQuery.empty) {
        const docSnap = userQuery.docs[0];
        if (docSnap.data()?.active === true) {
          mode = "personal";
          targetEmail = docSnap.id.toLowerCase();
        }
      }
    }

    if (!mode) {
      res.status(403).send("Ogiltig eller inaktiv kalendertoken.");
      return;
    }

    const weeks = getRollingWeeks(2, 10);
    const [teamsSnap, staff, weekSnaps] = await Promise.all([
      db.collection("teams").get(),
      fetchAllPersonal(),
      Promise.all(weeks.map((w) => db.collection("staff_schedule").doc(w.key).get())),
    ]);

    const teams: Record<string, TeamMeta> = {};
    teamsSnap.forEach((d) => {
      teams[d.id] = d.data() as TeamMeta;
    });

    const fastTeams = Object.values(teams).filter((t) => t.category === "fast");
    const events: Array<{
      uid: string;
      date: string;
      shift: ShiftCode;
      summary: string;
      description: string;
      location: string;
    }> = [];

    weeks.forEach((weekInfo, idx) => {
      const snap = weekSnaps[idx];
      const savedMap = (snap.exists ? snap.data()?.assignments : {}) as Record<
        string,
        ShiftAssignment
      >;
      const hasPlannedContent = Object.values(savedMap).some((a) => !a.cleared);

      // Bygg effektiv karta för veckan (sparade pass + Fasttjänst Mån–Fre standard)
      const effectiveList: ShiftAssignment[] = [];

      for (const a of Object.values(savedMap)) {
        if (!a || a.cleared) continue;
        effectiveList.push(a);
      }

      // Lägg till Fasttjänst Mån–Fre som standard för innevarande/passerade veckor, kommande 4 veckor, eller planerade veckor
      if (weekInfo.offset <= 4 || hasPlannedContent) {
        for (const ft of fastTeams) {
          const fastLine = `FAST:${ft.code}`;
          for (let dIdx = 0; dIdx < 5; dIdx++) {
            const iso = weekInfo.days[dIdx];
            const key = `${iso}_${fastLine}_DAG`;
            if (savedMap[key]) continue; // redan hanterad (antingen sparad eller cleared)
            effectiveList.push({
              date: iso,
              line: fastLine,
              shift: "DAG",
              teamCode: ft.code,
              teamName: ft.name,
              color: ft.color,
            });
          }
        }
      }

      for (const a of effectiveList) {
        if (!SHIFT_TIMES[a.shift]) continue;
        const effectiveMembers = resolveEffectiveMembers(a, teams, staff);
        if (effectiveMembers.length === 0 && a.line.startsWith("FAST:")) continue;

        let myEntry: AssignedMember | undefined;
        if (mode === "personal" && targetEmail) {
          myEntry = effectiveMembers.find(
            (m) => m.email?.toLowerCase() === targetEmail
          );
          if (!myEntry) continue;
        }

        const isFast = a.line.startsWith("FAST:");
        const lineLabel = formatLineLabel(a.line, teams);
        const teamName = (a.teamCode && teams[a.teamCode]?.name) || a.teamName;
        const shiftInfo = SHIFT_TIMES[a.shift];

        const roleSuffix =
          mode === "personal" && !isFast && myEntry?.stationRole
            ? ` (${myEntry.stationRole})`
            : "";
        const summary = isFast
          ? `${lineLabel} ${a.shift}`
          : `${lineLabel} ${a.shift} – ${teamName}${roleSuffix}`;

        const memberLines = effectiveMembers.map((m) =>
          !isFast && m.stationRole ? `${m.stationRole}: ${m.name}` : m.name
        );
        const description = [
          `${lineLabel} · ${a.shift} (${shiftInfo.label})`,
          `${isFast ? "Grupp" : "Skiftlag"}: ${teamName}`,
          "",
          "Bemanning:",
          ...(memberLines.length > 0 ? memberLines : ["Ingen personal tilldelad"]),
        ].join("\n");

        const safeLine = a.line.replace(/[^a-zA-Z0-9_-]/g, "-");
        events.push({
          uid: `${a.date}-${safeLine}-${a.shift}@substrum.13protein.com`,
          date: a.date,
          shift: a.shift,
          summary,
          description,
          location: isFast ? lineLabel : `Linje ${lineLabel}`,
        });
      }
    });

    events.sort((a, b) => a.date.localeCompare(b.date) || a.uid.localeCompare(b.uid));

    const dtStamp = formatUtcStamp(new Date());
    const calName =
      mode === "personal" ? "Substrum – Mitt Schema" : "Substrum – Skiftschema (13Protein)";

    const lines: string[] = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//13Protein//Substrum Schema//SV",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      `X-WR-CALNAME:${escapeIcsText(calName)}`,
      "X-WR-TIMEZONE:Europe/Stockholm",
      "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
      "X-PUBLISHED-TTL:PT1H",
      "BEGIN:VTIMEZONE",
      "TZID:Europe/Stockholm",
      "X-LIC-LOCATION:Europe/Stockholm",
      "BEGIN:DAYLIGHT",
      "TZOFFSETFROM:+0100",
      "TZOFFSETTO:+0200",
      "TZNAME:CEST",
      "DTSTART:19700329T020000",
      "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
      "END:DAYLIGHT",
      "BEGIN:STANDARD",
      "TZOFFSETFROM:+0200",
      "TZOFFSETTO:+0100",
      "TZNAME:CET",
      "DTSTART:19701025T030000",
      "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
      "END:STANDARD",
      "END:VTIMEZONE",
    ];

    for (const ev of events) {
      const compactDate = ev.date.replace(/-/g, "");
      const times = SHIFT_TIMES[ev.shift];
      lines.push(
        "BEGIN:VEVENT",
        `UID:${ev.uid}`,
        `DTSTAMP:${dtStamp}`,
        `DTSTART;TZID=Europe/Stockholm:${compactDate}T${times.start}`,
        `DTEND;TZID=Europe/Stockholm:${compactDate}T${times.end}`,
        `SUMMARY:${escapeIcsText(ev.summary)}`,
        `DESCRIPTION:${escapeIcsText(ev.description)}`,
        `LOCATION:${escapeIcsText(ev.location)}`,
        "END:VEVENT"
      );
    }

    lines.push("END:VCALENDAR");

    const icsBody = lines.map(foldIcsLine).join("\r\n") + "\r\n";

    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, max-age=300");
    if (req.query.download === "1") {
      const filename = mode === "personal" ? "mitt-schema.ics" : "substrum-schema.ics";
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    }
    res.status(200).send(icsBody);
  } catch (err) {
    console.error("Fel i calendarIcs:", err);
    res.status(500).send("Kunde inte generera kalender.");
  }
});
