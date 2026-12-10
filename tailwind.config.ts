import type { Config } from 'tailwindcss';

/**
 * Tangent's palette. The chrome is deliberately colourless so the cloth and the balls are the
 * only saturated things on screen:
 *
 *  - `zinc`    warm ink neutrals (slate bed, rail shadow) rather than blue-black
 *  - `emerald` the "bone" ramp: cue-ball ivory, used for the brand, active and primary states.
 *              (Kept under the emerald name so every existing accent class picks it up.)
 *  - `felt`    a real cloth green, reserved for "made it / locked on" success states
 *  - `sky`     cue chalk blue: anything about the cue ball, aim line and spin
 *  - `amber`   brass sights: object-ball paths, cautions
 *  - `rose`    oxblood: misses, scratches, destructive actions
 */
const bone = {
  50: '#fbf9f3',
  100: '#f6f1e4',
  200: '#eee6d1',
  300: '#e6dcc0',
  400: '#dccfa9',
  500: '#d0c198',
  600: '#b0a27c',
  700: '#8a7f62',
  800: '#5c5543',
  900: '#3b372c',
  950: '#23211b',
};

const ink = {
  50: '#faf9f5',
  100: '#f2f0e9',
  200: '#e2dfd6',
  300: '#cbc7bc',
  400: '#a09c91',
  500: '#77736a',
  600: '#55524a',
  700: '#3b3832',
  800: '#272520',
  900: '#181714',
  950: '#0e0d0b',
};

const chalk = {
  50: '#f1f6fa',
  100: '#dfeaf3',
  200: '#c3d8e8',
  300: '#a3c4dc',
  400: '#7eaacb',
  500: '#5c8fb8',
  600: '#47759c',
  700: '#3a5e7e',
  800: '#2c475f',
  900: '#1f3244',
  950: '#141f2b',
};

const felt = {
  50: '#eef8f0',
  100: '#d6efdc',
  200: '#b0dfbc',
  300: '#84ca97',
  400: '#5bb274',
  500: '#3d9658',
  600: '#2e7a46',
  700: '#266139',
  800: '#204d30',
  900: '#1a3f28',
  950: '#0d2316',
};

const brass = {
  50: '#fbf6e9',
  100: '#f5e9c8',
  200: '#edd795',
  300: '#e6c468',
  400: '#dfb347',
  500: '#cf9a2e',
  600: '#b07a24',
  700: '#8b5c20',
  800: '#714a21',
  900: '#5f3e20',
  950: '#36200f',
};

const oxblood = {
  50: '#fdf2f1',
  100: '#fbe2e0',
  200: '#f7c9c6',
  300: '#f0a49f',
  400: '#e5736c',
  500: '#d64f47',
  600: '#bb372f',
  700: '#9c2b25',
  800: '#812722',
  900: '#6b2522',
  950: '#3a100e',
};

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Barlow', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
        display: ['"Barlow Condensed"', 'Barlow', 'Segoe UI', 'Roboto', 'sans-serif'],
      },
      colors: {
        zinc: ink,
        emerald: bone,
        felt,
        sky: chalk,
        cyan: chalk,
        teal: chalk,
        indigo: chalk,
        violet: chalk,
        fuchsia: chalk,
        amber: brass,
        yellow: brass,
        rose: oxblood,
        red: oxblood,
      },
      // Squarer corners: tool panels, not chat bubbles
      borderRadius: {
        lg: '0.375rem',
        xl: '0.5rem',
        '2xl': '0.625rem',
        '3xl': '0.875rem',
      },
    },
  },
  plugins: [],
} satisfies Config;
