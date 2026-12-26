import type { ReactNode, SVGProps } from 'react'

/** Simple line icons on a 16 px grid. Each one needs a label, read by screen readers and shown as a tooltip. */
const PATHS: Record<IconName, ReactNode> = {
  undo: <><path d="M5.5 4 2.5 7l3 3" /><path d="M3 7h6.5a3.5 3.5 0 0 1 0 7H7" /></>,
  redo: <><path d="M10.5 4l3 3-3 3" /><path d="M13 7H6.5a3.5 3.5 0 0 0 0 7H9" /></>,
  import: <><path d="M8 2.5v7.5" /><path d="M5 7l3 3 3-3" /><path d="M2.5 11v2.5h11V11" /></>,
  share: <><path d="M8 10V2.5" /><path d="M5 5.5 8 2.5l3 3" /><path d="M4.5 8.5h-1v5h9v-5h-1" /></>,
  append: <><path d="M2.5 3v10" /><path d="M5 8h7" /><path d="M9.5 5.5 12 8l-2.5 2.5" /></>,
  insert: <><path d="M8 2v5" /><path d="M5.5 4.5 8 7l2.5-2.5" /><rect x="2.5" y="8.5" width="11" height="5" rx="0.5" /></>,
  connect: <><rect x="2.5" y="2.5" width="11" height="4" rx="0.5" /><path d="M8 7.5v5" /><path d="M5.5 10.5 8 13l2.5-2.5" /></>,
  search: <><circle cx="7" cy="7" r="4" /><path d="m10 10 3 3" /></>,
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  chevron: <path d="M4 6l4 4 4-4" />,
  audio: <><path d="M6 12V3.5l7-1.5v8.5" /><circle cx="4.5" cy="12" r="1.5" /><circle cx="11.5" cy="11" r="1.5" /></>,
  video: <><rect x="2" y="4" width="9" height="8" rx="1" /><path d="m11 7 3-2v6l-3-2" /></>,
  image: <><rect x="2" y="3" width="12" height="10" rx="1" /><path d="m3 12 3.5-4 2.5 3 1.5-1.5 2.5 2.5" /></>,
  title: <><path d="M3 4h10" /><path d="M8 4v9" /></>,
  reset: <><path d="M3 8a5 5 0 1 0 1.5-3.5" /><path d="M3 2.5v3h3" /></>,
  check: <path d="M3 8.5l3 3 7-7" />,
  edit: <><path d="M10.5 2.5 13.500 5.5 6 13l-3.500.5.5-3.500z" /><path d="m9 4 3 3" /></>,
  trash: <><path d="M2.5 4.5h11" /><path d="M6 4.5v-2h4v2" /><path d="M4 4.5l.5 9h7l.5-9" /></>,
  backup: <><path d="M4.5 12.5a3 3 0 010-6 3.8 3.8 0 017.3-.6 3.3 3.3 0 01-.3 6.6" /><path d="M8 14V8.5m-2 2l2-2 2 2" /></>,
  folder: <><path d="M2 4.5h4l1.5 1.5H14v6.5H2z" /></>,
  'panel-left': <><rect x="2" y="2.5" width="12" height="11" rx="1" /><path d="M6 2.5v11" /></>,
  'panel-right': <><rect x="2" y="2.5" width="12" height="11" rx="1" /><path d="M10 2.5v11" /></>,
  warning: <><path d="M8 2.5 14 13H2z" /><path d="M8 6.5v3" /><path d="M8 11.2v.1" /></>,
}

export type IconName = 'undo' | 'redo' | 'import' | 'share' | 'append' | 'insert' | 'connect' | 'search' | 'close' | 'chevron'
  | 'audio' | 'video' | 'image' | 'title' | 'reset' | 'check' | 'warning' | 'folder' | 'backup' | 'edit' | 'trash' | 'panel-left' | 'panel-right'

/** With no label the icon is decoration and hidden from screen readers; the button around it needs its own label. */
export function Icon({ name, label, ...rest }: { name: IconName; label?: string } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.3}
      strokeLinecap="round" strokeLinejoin="round" role={label ? 'img' : undefined} aria-hidden={label ? undefined : true}
      aria-label={label} {...rest}>
      {label && <title>{label}</title>}
      {PATHS[name]}
    </svg>
  )
}
