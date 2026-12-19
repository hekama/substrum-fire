import { html, nothing } from "lit";

const LID_ICON_ENDPOINT = "https://europe-west1-substrum-fire.cloudfunctions.net/lidIcon";

export function normalizeLidKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^images-lid-icons\//i, "")
    .replace(/\.(png|jpe?g|webp|gif|svg)$/i, "")
    .replace(/[\/\\]+/g, " ")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function getLidIconUrl(
  lid: string | null | undefined,
  lidIcons: Record<string, string>
): string {
  if (!lid) return "";
  const storagePath = lidIcons[normalizeLidKey(lid)];
  if (!storagePath) return "";
  return `${LID_ICON_ENDPOINT}?path=${encodeURIComponent(storagePath)}`;
}

export function renderLidAvatar(
  lid: string | null | undefined,
  lidIcons: Record<string, string>,
  size = 24,
  highlight = false
) {
  const url = getLidIconUrl(lid, lidIcons);
  if (!url) return nothing;
  const border = highlight ? "2px solid #d97706" : "1.5px solid #cbd5e1";
  return html`
    <img
      src=${url}
      alt=${lid || ""}
      title=${lid || ""}
      loading="lazy"
      style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;border:${border};background:#fff;flex-shrink:0;box-shadow:0 1px 2px rgba(15,23,42,0.14);vertical-align:middle;"
      @error=${(e: Event) => {
        (e.currentTarget as HTMLImageElement).style.display = "none";
      }}
    />
  `;
}
