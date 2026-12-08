
interface IconSvgProps {
  size?: number | undefined
  className?: string | undefined
}

/**
 * Crisp slide mark for the DSH right-sidebar tab chip and guide entry.
 */
export function SlideIcon({ size = 16, className }: IconSvgProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="2.25"
        y="4.25"
        width="19.5"
        height="13.5"
        rx="2.6"
        fill="#F7F8FA"
        stroke="#3A83EF"
        strokeWidth="1.75"
      />
      <path
        d="M4.8 14.3C7.2 11.4 9.5 10.6 12.2 12.2C14.7 13.7 16.9 12.4 19.2 9.8"
        stroke="#3A83EF"
        strokeWidth="1.85"
        strokeLinecap="round"
      />
      <circle cx="8.2" cy="8.4" r="1.35" fill="#3A83EF" />
      <path
        d="M9.5 20.25H14.5"
        stroke="#3A83EF"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function RefreshIcon({ size = 14, className }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <path
        d="M13.2 8A5.2 5.2 0 1 1 11.6 4.25M13.2 2.8v2.6h-2.6"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function ChevronLeftIcon({ size = 15 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M10 3.5L5.5 8L10 12.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function ChevronRightIcon({ size = 15 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M6 3.5L10.5 8L6 12.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function ChevronDownIcon({ size = 13 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4.25 6.25L8 10L11.75 6.25"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function DownloadIcon({ size = 13 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 2.5V10.2M8 10.2L5.2 7.4M8 10.2L10.8 7.4M3 12.8H13"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function CopyIcon({ size = 12 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function CheckIcon({ size = 12 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.5 8.5L6.5 11.5L12.5 4.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function PencilIcon({ size = 12 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M11.4 2.6a1.4 1.4 0 0 1 2 2L5.2 12.8l-2.8.8.8-2.8L11.4 2.6Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function CloseIcon({ size = 16 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4 4L12 12M12 4L4 12"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function GridIcon({ size = 12 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2.2" y="2.2" width="4.6" height="4.6" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <rect x="9.2" y="2.2" width="4.6" height="4.6" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <rect x="2.2" y="9.2" width="4.6" height="4.6" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <rect x="9.2" y="9.2" width="4.6" height="4.6" rx="1" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  )
}

export function MaximizeIcon({ size = 13 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M10 2.5h3.5V6M6 13.5H2.5V10M13.5 2.5L9.5 6.5M2.5 13.5l4-4"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function MinimizeIcon({ size = 13 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M9.5 6.5H13V3M6.5 9.5H3V13M13.5 2.5L9.5 6.5M2.5 13.5l4-4"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function ColumnsIcon({ size = 13 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="1.8" stroke="currentColor" strokeWidth="1.35" />
      <path d="M8 2.5V13.5" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  )
}

export function EyeIcon({ size = 12 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M1.8 8C3.2 5.2 5.4 3.8 8 3.8C10.6 3.8 12.8 5.2 14.2 8C12.8 10.8 10.6 12.2 8 12.2C5.4 12.2 3.2 10.8 1.8 8Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="8" r="1.9" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  )
}

export function MoveHorizontalIcon({ size = 15 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M5 5.2L2.2 8L5 10.8M11 5.2L13.8 8L11 10.8M2.6 8H13.4"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function ImageIcon({ size = 14 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="5.6" cy="6" r="1.15" fill="currentColor" />
      <path
        d="M2.5 11.4L5.9 8.2L8.6 10.7L10.8 8.7L13.6 11.4"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function CodeIcon({ size = 14 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M5.2 4.6L2.2 8L5.2 11.4M10.8 4.6L13.8 8L10.8 11.4M9.1 3.4L6.9 12.6"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function FileOutputIcon({ size = 13 }: IconSvgProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M9.5 2.2H4.2A1.4 1.4 0 0 0 2.8 3.6V12.4A1.4 1.4 0 0 0 4.2 13.8H11.4A1.4 1.4 0 0 0 12.8 12.4V5.6L9.5 2.2Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path d="M9.4 2.3V5.7H12.7" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path
        d="M6.2 9.4H11.6M9.6 7.4L11.6 9.4L9.6 11.4"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
