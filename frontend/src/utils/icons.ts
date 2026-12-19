import { html, svg, TemplateResult } from "lit";
import {
  IconDefinition,
  faArrowDown,
  faArrowLeft,
  faArrowRight,
  faArrowUp,
  faArrowsRotate,
  faBarcode,
  faBars,
  faBell,
  faBellSlash,
  faBolt,
  faBookOpen,
  faBoxArchive,
  faBoxOpen,
  faCalendarDays,
  faCamera,
  faChartLine,
  faCheck,
  faCheckDouble,
  faChevronDown,
  faChevronUp,
  faCircle,
  faCircleCheck,
  faCircleInfo,
  faCircleStop,
  faCircleXmark,
  faClipboardCheck,
  faClipboardList,
  faClock,
  faClockRotateLeft,
  faComment,
  faCopy,
  faDesktop,
  faDownload,
  faEye,
  faFileLines,
  faFilePdf,
  faFlagCheckered,
  faFlask,
  faFloppyDisk,
  faGear,
  faGears,
  faGrip,
  faHandHolding,
  faImage,
  faIndustry,
  faLock,
  faMagnifyingGlass,
  faMicrophone,
  faMobileScreenButton,
  faMoon,
  faPenToSquare,
  faPlay,
  faPlus,
  faPrint,
  faRightFromBracket,
  faRotateLeft,
  faSignature,
  faSliders,
  faStar,
  faStop,
  faStopwatch,
  faSun,
  faTable,
  faTag,
  faThumbtack,
  faTrash,
  faTriangleExclamation,
  faUpRightFromSquare,
  faUserCheck,
  faUsers,
  faVolumeHigh,
  faVolumeXmark,
  faWandMagicSparkles,
  faXmark,
} from "@fortawesome/free-solid-svg-icons";

export const FA_ICONS = {
  arrowDown: faArrowDown,
  arrowLeft: faArrowLeft,
  arrowRight: faArrowRight,
  arrowUp: faArrowUp,
  arrowsRotate: faArrowsRotate,
  barcode: faBarcode,
  bars: faBars,
  bell: faBell,
  bellSlash: faBellSlash,
  bolt: faBolt,
  bookOpen: faBookOpen,
  boxArchive: faBoxArchive,
  boxOpen: faBoxOpen,
  calendarDays: faCalendarDays,
  camera: faCamera,
  chartLine: faChartLine,
  check: faCheck,
  checkDouble: faCheckDouble,
  chevronDown: faChevronDown,
  chevronUp: faChevronUp,
  circle: faCircle,
  circleCheck: faCircleCheck,
  circleInfo: faCircleInfo,
  circleStop: faCircleStop,
  circleXmark: faCircleXmark,
  clipboardCheck: faClipboardCheck,
  clipboardList: faClipboardList,
  clock: faClock,
  clockRotateLeft: faClockRotateLeft,
  comment: faComment,
  copy: faCopy,
  desktop: faDesktop,
  download: faDownload,
  eye: faEye,
  fileLines: faFileLines,
  filePdf: faFilePdf,
  flagCheckered: faFlagCheckered,
  flask: faFlask,
  floppyDisk: faFloppyDisk,
  gear: faGear,
  gears: faGears,
  grip: faGrip,
  handHolding: faHandHolding,
  image: faImage,
  industry: faIndustry,
  lock: faLock,
  magnifyingGlass: faMagnifyingGlass,
  microphone: faMicrophone,
  mobile: faMobileScreenButton,
  moon: faMoon,
  penToSquare: faPenToSquare,
  play: faPlay,
  plus: faPlus,
  print: faPrint,
  rightFromBracket: faRightFromBracket,
  rotateLeft: faRotateLeft,
  signature: faSignature,
  sliders: faSliders,
  sparkles: faWandMagicSparkles,
  star: faStar,
  stop: faStop,
  stopwatch: faStopwatch,
  sun: faSun,
  tag: faTag,
  table: faTable,
  thumbtack: faThumbtack,
  trash: faTrash,
  upRightFromSquare: faUpRightFromSquare,
  userCheck: faUserCheck,
  warning: faTriangleExclamation,
  users: faUsers,
  volumeHigh: faVolumeHigh,
  volumeXmark: faVolumeXmark,
  xmark: faXmark,
} as const satisfies Record<string, IconDefinition>;

export type FaIconName = keyof typeof FA_ICONS;

export function faIcon(
  name: FaIconName,
  opts?: { color?: string; size?: string; marginRight?: string }
): TemplateResult {
  const def = FA_ICONS[name];
  const [w, h, , , pathData] = def.icon;
  const paths = Array.isArray(pathData) ? pathData : [pathData];
  const styleParts = [
    "display:inline-block",
    `width:${opts?.size ?? "1em"}`,
    `height:${opts?.size ?? "1em"}`,
    "vertical-align:-0.14em",
    "flex-shrink:0",
  ];
  if (opts?.color) styleParts.push(`color:${opts.color}`);
  if (opts?.marginRight) styleParts.push(`margin-right:${opts.marginRight}`);

  return html`<svg
    aria-hidden="true"
    focusable="false"
    viewBox="0 0 ${w} ${h}"
    style=${styleParts.join(";")}
  >
    ${paths.map((d) => svg`<path fill="currentColor" d=${d}></path>`)}
  </svg>`;
}

export function faIconHtml(name: FaIconName, color?: string): string {
  const def = FA_ICONS[name];
  const [w, h, , , pathData] = def.icon;
  const paths = (Array.isArray(pathData) ? pathData : [pathData])
    .map((d) => `<path fill="currentColor" d="${d}"></path>`)
    .join("");
  const colorStyle = color ? `color:${color};` : "";
  return `<svg aria-hidden="true" focusable="false" viewBox="0 0 ${w} ${h}" style="display:inline-block;width:1em;height:1em;vertical-align:-0.14em;flex-shrink:0;${colorStyle}">${paths}</svg>`;
}
