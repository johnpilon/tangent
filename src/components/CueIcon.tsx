import type { SVGProps } from 'react';

/** A cue lined up on a ball: the app's own mark for "shoot", drawn to sit beside lucide icons */
export default function CueIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <circle cx="17.5" cy="6.5" r="3.5" />
      <path d="M12.6 11.4 3 21" />
      <path d="M5.4 21.6 2.4 18.6" />
    </svg>
  );
}
