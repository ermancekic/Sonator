import type { ReactNode } from 'react';

// 24×24, drawn with strokes in currentColor. Unknown names fall back to `rect`.
const paths: Record<string, ReactNode> = {
  // General
  rect: <rect x="4" y="5" width="16" height="14" rx="1"/>,
  plus: <path d="M12 5v14M5 12h14"/>,
  close: <path d="m6 6 12 12M6 18 18 6"/>,
  check: <path d="m5 12 4 4L19 6"/>,
  more: <><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>,
  search: <><circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/></>,
  settings: <><circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M4.9 4.9 7 7m10 10 2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/></>,
  keyboard: <><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h1m4 0h1m4 0h1M6 12h1m4 0h1m4 0h1M7 16h10"/></>,
  server: <>
    <rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/>
    <path d="M7 6.5h.01M7 17.5h.01M11 6.5h6M11 17.5h6"/>
  </>,
  folder: <path d="M2 6h8l2 3h10v12H2Z"/>,
  tag: <><path d="M3 12V4h8l10 10-8 8Z"/><circle cx="7.5" cy="8.5" r="1.5"/></>,
  history: <><path d="M3 11a9 9 0 1 1 3 8M3 3v8h8"/><path d="M12 7v6l4 2"/></>,
  message: <><path d="M4 4h16v12H10l-6 4Z"/><path d="M8 8.5h8M8 12h5"/></>,
  crosshair: <><circle cx="12" cy="12" r="7"/><path d="M12 2v5m0 10v5M2 12h5m10 0h5"/></>,
  'thumb-up': <><path d="M7 10v11H3V10Z"/><path d="m7 10 4-7c1.4 0 2.5 1.1 2.5 2.5V9h5.2a2 2 0 0 1 2 2.4l-1.4 7.4a2.6 2.6 0 0 1-2.5 2.2H7"/></>,
  'thumb-down': <><path d="M7 14V3H3v11Z"/><path d="m7 14 4 7c1.4 0 2.5-1.1 2.5-2.5V15h5.2a2 2 0 0 0 2-2.4l-1.4-7.4A2.6 2.6 0 0 0 16.8 3H7"/></>,
  // Arrows
  arrow: <path d="m7 14 5-5 5 5"/>,
  selector: <path d="m8 9 4-4 4 4M8 15l4 4 4-4"/>,
  'chevron-left': <path d="m15 5-7 7 7 7"/>,
  'chevron-right': <path d="m9 5 7 7-7 7"/>,
  'chevron-up': <path d="m5 15 7-7 7 7"/>,
  'chevron-down': <path d="m5 9 7 7 7-7"/>,
  // Files
  download: <path d="M12 3v12m-5-5 5 5 5-5M4 15v6h16v-6"/>,
  upload: <path d="M12 15V3m-5 5 5-5 5 5M4 14v7h16v-7"/>,
  import: <path d="M12 15V3m-5 5 5-5 5 5M4 14v7h16v-7"/>,
  export: <><path d="M12 15V3m-5 5 5-5 5 5"/><path d="M8 11H4v10h16V11h-4"/></>,
  // Editing
  undo: <path d="M8 4 3 9l5 5M3 9h11a7 7 0 0 1 0 14"/>,
  redo: <path d="m16 4 5 5-5 5m5-5H10a7 7 0 0 0 0 14"/>,
  copy: <><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V3H3v13h5"/></>,
  paste: <><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2h6v2M9 11h6M9 15h4"/></>,
  duplicate: <><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M15 12v6m-3-3h6M6 15H3V3h12v3"/></>,
  trash: <path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>,
  pencil: <><path d="m4 16-1 5 5-1L20 8l-4-4Z"/><path d="m14 6 4 4"/></>,
  eraser: <><path d="m4 13 9-9 7 7-9 9H7l-4-4Z"/><path d="m8 9 7 7M11 20h10"/></>,
  select: <rect x="4" y="4" width="16" height="16" strokeDasharray="3 3"/>,
  scissors: <><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M8.5 8 20 19M8.5 16 20 5"/></>,
  move: <path d="M12 2v20M2 12h20m-13-7 3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3m14-6 3 3-3 3"/>,
  // View
  eye: <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></>,
  hidden: <path d="m3 3 18 18M9 5c7-2 13 7 13 7l-3 4M15 19C8 21 2 12 2 12l3-4"/>,
  lock: <><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4"/></>,
  unlock: <><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 7-3"/></>,
  grid: <><rect x="3" y="3" width="18" height="18" rx="1"/><path d="M9 3v18m6-18v18M3 9h18M3 15h18"/></>,
  fit: <><path d="M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5"/><rect x="8" y="8" width="8" height="8" rx="1"/></>,
  'zoom-in': <><circle cx="10" cy="10" r="6"/><path d="m15 15 6 6M10 7.5v5M7.5 10h5"/></>,
  'zoom-out': <><circle cx="10" cy="10" r="6"/><path d="m15 15 6 6M7.5 10h5"/></>,
  layers: <path d="m12 2 10 6-10 6L2 8Zm-9 11 9 6 9-6M3 18l9 5 9-5"/>,
  // Transport
  play: <path d="m8 4 12 8-12 8Z"/>,
  stop: <rect x="5" y="5" width="14" height="14" rx="1"/>,
  pause: <path d="M8 5v14M16 5v14"/>,
  loop: <path d="m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3"/>,
  metronome: <><path d="M9 3h6l5 18H4Z"/><path d="M12 17 17.5 6M6.5 14h11"/></>,
  // Sound
  wave: <path d="M2 12c1.7-6 3.3-6 5 0s3.3 6 5 0 3.3-6 5 0 3.3 6 5 0"/>,
  note: <><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></>,
  drum: <>
    <ellipse cx="12" cy="10" rx="9" ry="3.5"/>
    <path d="M3 10v7c0 1.9 4 3.5 9 3.5s9-1.6 9-3.5v-7"/>
    <path d="m2 2 7 4.5M22 2l-7 4.5"/>
  </>,
  piano: <>
    <rect x="2" y="5" width="20" height="14" rx="2"/>
    <path d="M7 13v6M12 13v6M17 13v6"/>
    <path d="M6 5v8h2V5M11 5v8h2V5M16 5v8h2V5"/>
  </>,
  sliders: <><path d="M5 3v6m0 4v8M12 3v10m0 4v4M19 3v3m0 4v11"/><path d="M3 11h4M10 15h4M17 8h4"/></>,
  speaker: <><path d="M4 9h4l5-4v14l-5-4H4Z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></>,
  'speaker-off': <><path d="M4 9h4l5-4v14l-5-4H4Z"/><path d="m17 9.5 5 5m0-5-5 5"/></>,
  headphones: <>
    <path d="M4.5 14v-2a7.5 7.5 0 0 1 15 0v2"/>
    <rect x="2.5" y="14" width="4.5" height="7" rx="1.5"/><rect x="17" y="14" width="4.5" height="7" rx="1.5"/>
  </>,
  // Generators
  sparkles: <><path d="m12 2 3 7 7 3-7 3-3 7-3-7-7-3 7-3Z"/><path d="M21 2v4m-2-2h4"/></>,
  dice: <>
    <rect x="4" y="4" width="16" height="16" rx="3"/>
    <path d="M8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01"/>
  </>,
  mutate: <>
    <path d="M3 7h3c5 0 7 10 12 10h3m-3-3 3 3-3 3"/>
    <path d="M3 17h3c1.5 0 2.7-.9 3.8-2.2M14.2 9.2C15.3 7.9 16.5 7 18 7h3m-3-3 3 3-3 3"/>
  </>,
};

export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >{paths[name] ?? paths.rect}</svg>;
}

type IconButtonProps = { icon: string; label: string; active?: boolean; children?: ReactNode }
  & React.ButtonHTMLAttributes<HTMLButtonElement>;

export function IconButton({ icon, label, active, children, className = '', ...props }: IconButtonProps) {
  return <button
    className={`icon-button${active ? ' active' : ''} ${className}`}
    aria-label={label}
    aria-pressed={active}
    title={label}
    {...props}
  ><Icon name={icon}/>{children}</button>;
}

/** Every icon name, e.g. for a picker or a test. */
export const ICON_NAMES = Object.keys(paths);
