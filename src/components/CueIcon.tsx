import type { SVGProps } from 'react';

/**
 * Unmistakable billiards cue-and-ball mark for Shoot mode:
 * a tapered cue shaft with ferrule and tip lined up on a glossy cue ball with a subtle strike point.
 */
export default function CueIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {/* Cue ball (top-right) with subtle inner contact dot */}
      <circle cx="17" cy="7" r="4.6" strokeWidth={2} />
      <circle cx="16.2" cy="7.8" r="1.05" fill="currentColor" stroke="none" />
      {/* Tapered cue stick approaching the cue ball from bottom-left */}
      <path
        d="M2.6 19.6 L4.4 21.4 L12.3 12.6 L11.4 11.7 Z"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth={0.8}
      />
      {/* Distinct cue ferrule + tip line */}
      <path d="M12.2 11.8 L13.4 10.6" strokeWidth={2.2} />
    </svg>
  );
}
