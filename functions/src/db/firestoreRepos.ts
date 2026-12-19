import { getFirestore } from "firebase-admin/firestore";

const db = getFirestore();

export const ARTICLES_COLLECTION = "articles";
export const STAFF_COLLECTION = "staff";
export const MACHINES_COLLECTION = "machines";
export const ORDERS_COLLECTION = "orders";

export interface PersonalRow {
  ID: number;
  PersonalID: string;
  Name: string;
  Phone: string | null;
  Email: string | null;
  Admin: number;
  ShiftTeam: string | null;
}

export interface LineMachineRow {
  MaskinID: string;
  Line: string;
  Name: string;
}

function toNumOrNull(val: unknown): number | null {
  if (val == null || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function toOptStr(val: unknown): string | null {
  if (val == null) return null;
  const s = String(val).trim();
  return s === "" ? null : s;
}

/** Hämtar fryst kopia av recept & BOM från Firestore `articles/{bancoArt}` */
export async function fetchArticleSnapshotFromFirestore(
  bancoArt: string
): Promise<Record<string, any> | null> {
  const safeId = String(bancoArt).trim().replace(/\//g, "_");
  if (!safeId || safeId === "." || safeId === "..") return null;

  const snap = await db.collection(ARTICLES_COLLECTION).doc(safeId).get();
  if (!snap.exists) return null;
  const d = snap.data() ?? {};

  return {
    created_at: d.createdAt ?? d.created_at ?? null,
    Banco_Art: toOptStr(d.bancoArt ?? d.Banco_Art) ?? safeId,
    Customer_Art: toOptStr(d.customerArt ?? d.Customer_Art),
    Name: toOptStr(d.name ?? d.Name) ?? safeId,
    Name_Print: toOptStr(d.namePrint ?? d.Name_Print),
    GTIN: toOptStr(d.gtin ?? d.GTIN),
    BB: toNumOrNull(d.bb ?? d.BB),
    Batch: toOptStr(d.batch ?? d.Batch),
    GTIN_DFP: toOptStr(d.gtinDfp ?? d.GTIN_DFP),
    Brand: toOptStr(d.brand ?? d.Brand),
    DFP_Tray: toOptStr(d.dfpTray ?? d.DFP_Tray),
    Lid: toOptStr(d.lid ?? d.Lid),
    Can: toOptStr(d.can ?? d.Can),
    co2_Nominal: toNumOrNull(d.co2Nominal ?? d.co2_Nominal),
    Brix_Nominal: toNumOrNull(d.brixNominal ?? d.Brix_Nominal),
    co2_Setting_L1: toNumOrNull(d.co2SettingL1 ?? d.co2_Setting_L1),
    Mixer_Setting_L1: toNumOrNull(d.mixerSettingL1 ?? d.Mixer_Setting_L1),
    GTIN_Pallet: toOptStr(d.gtinPallet ?? d.GTIN_Pallet),
    co2_Setting_L2: toNumOrNull(d.co2SettingL2 ?? d.co2_Setting_L2),
    Mixer_Setting_L2: toNumOrNull(d.mixerSettingL2 ?? d.Mixer_Setting_L2),
    Mixer_Water_Setting_L2: toNumOrNull(d.mixerWaterSettingL2 ?? d.Mixer_Water_Setting_L2),
    Product_Size: toNumOrNull(d.productSize ?? d.Product_Size),
    Pasteur_Temp: toOptStr(d.pasteurTemp ?? d.Pasteur_Temp),
    Pallet_Type: toOptStr(d.palletType ?? d.Pallet_Type),
    DFP_Size: toNumOrNull(d.dfpSize ?? d.DFP_Size),
    DFPs_Per_Pallet: toNumOrNull(d.dfpsPerPallet ?? d.DFPs_Per_Pallet),
    Recepie_file: toOptStr(d.recipeFile ?? d.Recepie_file),
    Has_Can_Label: d.hasCanLabel === true || d.hasCanLabel === 1 || d.Has_Can_Label === 1 ? 1 : 0,
    Can_Label_Name: toOptStr(d.canLabelName ?? d.Can_Label_Name),
    Product_Type: toOptStr(d.productType ?? d.Product_Type),
  };
}

/** Hämtar maskiner för vald produktionslinje från Firestore `machines` */
export async function fetchLineMachinesFromFirestore(line: string): Promise<LineMachineRow[]> {
  const snap = await db.collection(MACHINES_COLLECTION).where("line", "==", line).get();
  const rows: LineMachineRow[] = snap.docs.map((docSnap) => {
    const d = docSnap.data();
    return {
      MaskinID: String(d.maskinId ?? d.MaskinID ?? docSnap.id),
      Line: String(d.line ?? d.Line ?? line),
      Name: String(d.name ?? d.Name ?? docSnap.id),
    };
  });
  rows.sort((a, b) => a.MaskinID.localeCompare(b.MaskinID, "sv"));
  return rows;
}

/** Hämtar hela personalstyrkan från Firestore `staff` */
export async function fetchAllStaffFromFirestore(): Promise<PersonalRow[]> {
  const snap = await db.collection(STAFF_COLLECTION).get();
  const rows: PersonalRow[] = [];

  for (const docSnap of snap.docs) {
    const d = docSnap.data();
    if (d.active === false) continue;
    const rawId = d.id ?? d.ID ?? docSnap.id;
    const numId = Number(rawId);
    rows.push({
      ID: Number.isFinite(numId) ? numId : 0,
      PersonalID: String(d.personalId ?? d.PersonalID ?? rawId),
      Name: String(d.name ?? d.Name ?? ""),
      Phone: toOptStr(d.phone ?? d.Phone),
      Email: toOptStr(d.email ?? d.Email),
      Admin: d.admin === true || d.admin === 1 || d.Admin === 1 ? 1 : 0,
      ShiftTeam: toOptStr(d.shiftTeam ?? d.ShiftTeam),
    });
  }

  rows.sort((a, b) => a.Name.localeCompare(b.Name, "sv"));
  return rows;
}

/** Uppdaterar en anställds fasta skiftlag i Firestore `staff` */
export async function updateStaffTeamInFirestore(
  id: number,
  shiftTeam: string | null
): Promise<void> {
  await db
    .collection(STAFF_COLLECTION)
    .doc(String(id))
    .set(
      {
        id,
        shiftTeam: shiftTeam ? shiftTeam.trim() : null,
      },
      { merge: true }
    );
}
