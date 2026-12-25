/** One drawn set: 20 by 20, 1.6 wide strokes. Decorative, so always hidden from screen readers. */
const paths = {
  menu: "M3 5.5h14M3 10h14M3 14.5h14",
  plus: "M10 4v12M4 10h12",
  search: "M9 15A6 6 0 1 0 9 3a6 6 0 0 0 0 12ZM13.5 13.5 17 17",
  close: "M5 5l10 10M15 5 5 15",
  more: "M5 10h.01M10 10h.01M15 10h.01",
  settings: "M3 6h7M14 6h3M3 14h3M10 14h7M12 4v4M8 12v4",
  chevronDown: "M5.5 8 10 12.5 14.5 8",
  chevronLeft: "M12 5.5 7.5 10l4.5 4.5",
  chevronRight: "M8 5.5 12.5 10 8 14.5",
  up: "M10 16V4.5M5 9l5-5 5 5",
  down: "M10 4v11.5M5 11l5 5 5-5",
  stop: "M6 6h8v8H6z",
  copy: "M7 7h9v9H7zM13 7V4H4v9h3",
  check: "M4 10.5 8.2 15 16 6",
  retry: "M15.5 6.5A6.5 6.5 0 1 0 16.5 11M16 3.5v3.5h-3.5",
  edit: "M4 16l.8-3.4L13 4.4l2.6 2.6-8.2 8.2L4 16Z",
  comment: "M4 4.500h12v8.500H9.500L6 16v-3H4z",
  clip: "M14.5 9.5 9.6 14.4a3 3 0 0 1-4.3-4.2l6-6a2 2 0 0 1 2.9 2.8l-5.9 5.9a.9.9 0 0 1-1.3-1.3l4.7-4.7",
  camera: "M3 7h3.500l1.300-2h4.400l1.300 2H17v9H3zM10 14a2.700 2.700 0 1 0 0-5.400 2.700 2.700 0 0 0 0 5.400Z",
  pin: "M7 3h6l-1 6 3 3H5l3-3-1-6ZM10 12v5",
  warning: "M10 3.5 17.5 16h-15L10 3.5ZM10 8.5v3.2M10 14h.01",
  gauge: "M3.5 14a7 7 0 1 1 13 0M10 12l3-4",
  incognito: "M3 9.5h14M5.5 9.5 7 4.5h6l1.5 5M6.5 15.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM13.5 15.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM8.5 13.2h3",
  tool: "M12.5 3.5a3.8 3.8 0 0 0-3.3 5.6L4 14.3 5.7 16l5.2-5.2a3.8 3.8 0 0 0 5-4.8l-2.3 2.2-1.8-1.8L14 4a3.8 3.8 0 0 0-1.5-.5Z",
  folder: "M3 15V5.5A1.5 1.5 0 0 1 4.500 4H8l2 2h5.500A1.500 1.500 0 0 1 17 7.500V15a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z",
  memory: "M6 3.500h8a1 1 0 0 1 1 1V17l-5-3.200L5 17V4.500a1 1 0 0 1 1-1Z",
  connector: "M7 3v4M13 3v4M5 7h10v3a5 5 0 0 1-10 0V7ZM10 15v3",
  at: "M13 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm0 0v1a2 2 0 0 0 4 0v-1a7 7 0 1 0-3 5.700",
  agent: "M4 5h12v9H4zM7 8l2 2-2 2M10.500 12H13M7 17h6",
  terminal: "M3 4.500h14v11H3zM6 8l2.500 2L6 12M10 12.500h3.500",
  box: "M3.500 6.500 10 3l6.500 3.500v7L10 17l-6.500-3.500v-7ZM3.500 6.500 10 10l6.500-3.500M10 10v7",
  rewind: "M9 5 4 10l5 5M4 10h7a5 5 0 0 1 5 5",
  changes: "M6 3.500v8M3 7.500h6M12 16.500h5M8 16.500H3M16 3.500l-3 13",
  clock: "M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM10 6v4.200l2.800 1.800",
  panel: "M3 4.500h14v11H3zM11.500 4.500v11",
  skill: "M5 3.5h8.5L16 6v10.5H5a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 5 3.5ZM7 8h5.5M7 11h5.5",
  network: "M4 7h10M11 4l3 3-3 3M16 13H6M9 10l-3 3 3 3",
  offline: "M4 4l12 12M10 15h.01M7 12a4.5 4.5 0 0 1 3-1.2M4 9a9 9 0 0 1 3-1.9M10.5 6.2A9 9 0 0 1 16 9",
  out: "M8 4H4v12h4M8 10h8M13 7l3 3-3 3",
  point: "M8.500 8.500 17 11.500l-3.700 1.800L11.500 17 8.500 8.500ZM8 3v2M3 8h2M4.500 4.500l1.400 1.400M11.500 4.500l-1.400 1.400M4.500 11.500l1.400-1.400",
  bell: "M5.500 13.500V9a4.500 4.500 0 0 1 9 0v4.500l1.500 1.500H4l1.500-1.500ZM8.500 17h3",
  library: "M4 3.500h3v13H4zM7 3.500h3v13H7zM11.500 4.500l2.900-.8 3 12-2.900.8-3-12Z",
  research: "M9 17H5V3h7l3 3v2M8 7h3M8 10h1M12.5 15.500a2.700 2.700 0 1 0 0-5.400 2.700 2.700 0 0 0 0 5.400ZM14.500 14.700 17 17.200",
  globe: "M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM3 10h14M10 3c2 2 3 4.300 3 7s-1 5-3 7c-2-2-3-4.300-3-7s1-5 3-7Z",
  chip: "M6 6h8v8H6zM8 6V3M12 6V3M8 17v-3M12 17v-3M6 8H3M6 12H3M17 8h-3M17 12h-3",
  shield: "M10 3l6 2v4.500c0 3.600-2.400 6.200-6 7.500-3.600-1.300-6-3.900-6-7.500V5l6-2ZM7.500 10l1.800 1.800 3.200-3.400",
  person: "M10 9.500a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM4 16.500a6 6 0 0 1 12 0",
  people: "M7.500 9.500a2.700 2.700 0 1 0 0-5.400 2.700 2.700 0 0 0 0 5.400ZM2.500 16a5 5 0 0 1 10 0M13 4.300a2.700 2.700 0 0 1 0 5M14.500 11.700a5 5 0 0 1 3 4.300",
  lock: "M5 9h10v7.500H5zM7 9V6.500a3 3 0 0 1 6 0V9M10 12v1.500",
  disk: "M4 5.500C4 4.100 6.700 3 10 3s6 1.100 6 2.500S13.300 8 10 8 4 6.900 4 5.500ZM4 5.500v9C4 15.900 6.700 17 10 17s6-1.100 6-2.500v-9M4 10c0 1.400 2.700 2.500 6 2.500s6-1.100 6-2.500",
  server: "M3.500 4h13v5h-13zM3.500 11h13v5h-13zM6.500 6.500h.01M6.500 13.500h.01",
  list: "M7.500 5.500H17M7.500 10H17M7.500 14.500H17M3.500 5.500h.01M3.500 10h.01M3.500 14.500h.01",
  branch: "M6 7v6M6 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM6 17a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM14 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM14 8c0 3-3 3.500-6.500 4.500",
  microphone: "M10 3a2 2 0 0 0-2 2v4.500a2 2 0 0 0 4 0V5a2 2 0 0 0-2-2ZM5.500 9.500a4.500 4.500 0 0 0 9 0M10 14v3",
  talk: "M4 8.500v3M7 6v8M10 3.500v13M13 6v8M16 8.500v3",
  speaker: "M4 8v4h2.500L10.500 15.500v-11L6.500 8H4ZM13 7.500a3.500 3.500 0 0 1 0 5M15 5a7 7 0 0 1 0 10",
  pause: "M7 5v10M13 5v10",
  play: "M7 4.500 15 10l-8 5.500v-11Z",
  skipBack: "M15 5v10l-7-5 7-5ZM5 5v10",
  skipForward: "M5 5v10l7-5-7-5ZM15 5v10",
  link: "M8.5 11.5l3-3M9 6.5l1.5-1.5a3 3 0 0 1 4.3 4.3L13.5 11M11 13.5 9.5 15a3 3 0 0 1-4.3-4.3L6.5 9",
} as const;
export type IconName = keyof typeof paths;
/** Arrows that mean back, next or folded. They point the other way where writing runs from right to left. */
const turning: ReadonlySet<IconName> = new Set<IconName>(["chevronLeft", "chevronRight"]);

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg className={turning.has(name) ? "icon icon-turns" : "icon"} width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d={paths[name]} fill="none" stroke="currentColor" strokeWidth={name === "more" ? 2.6 : 1.6} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Mark({ size = 24 }: { size?: number }) {
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="7" fill="var(--accent-strong)" />
      <path d="M9 7v18M23 7v18M9 16h14" stroke="var(--accent-text)" strokeWidth="3" fill="none" strokeLinecap="round" />
      <circle cx="16" cy="16" r="3.6" fill="var(--accent-strong)" stroke="var(--accent-text)" strokeWidth="2.4" />
    </svg>
  );
}
