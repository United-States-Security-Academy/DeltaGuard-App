/**
 * Deltacon brand palette. The same four colours are registered in
 * tailwind.config.js (`ink`, `navy`, `gold`, `white`); use the Tailwind
 * classes in components and these constants only where a raw colour value is
 * needed (navigation theme, icons, placeholders).
 */
export const brand = {
  /** Deepest navy: screen backgrounds. */
  ink: '#050E1D',
  /** Navy: cards, inputs, headers, the tab bar. */
  navy: '#10213A',
  /** Badge gold: primary actions, highlights, active states. */
  gold: '#D6B562',
  /** Text and icons on navy. */
  white: '#FFFFFF',
} as const;

/** The floating tab bar pill's own height. */
export const TAB_BAR_PILL_HEIGHT = 66;

/**
 * Space the tab bar takes above the safe area (the pill plus its margins); the
 * SOS button floats just above it.
 */
export const TAB_BAR_HEIGHT = TAB_BAR_PILL_HEIGHT + 14;

/** Muted white for secondary text and inactive icons. */
export const mutedWhite = 'rgba(255, 255, 255, 0.6)';

/** Header background: the same flat ink as the page, so they read as one surface. */
export const headerInk = brand.ink;

/**
 * Surface styles. Pages are flat ink, cards flat navy with a hairline border
 * and a soft shadow; gold is kept for actions, highlights and the tab bar.
 * Only the brand colours (plus the red/green the app already uses for SOS and status). These use React Native's CSS-style `boxShadow` /
 * `backgroundImage` (new architecture): pass them in `style`.
 *
 * The page background (`backdrop`) is painted by the navigators (Tabs
 * `sceneStyle`, Stack `contentStyle`); screens stay transparent (`fx.screen`).
 */
export const fx = {
  /** Page background: flat ink, no gradient. */
  backdrop: { backgroundColor: brand.ink },
  /** For a screen's root view: transparent, so the navigator's backdrop shows. */
  screen: { backgroundColor: 'transparent' },
  /** Card / tile: flat navy with a soft shadow. */
  glass: {
    backgroundColor: brand.navy,
    boxShadow: '0px 6px 16px rgba(0,0,0,0.35)',
  },
  /** Card that needs attention now: navy with a faint gold edge. */
  glassGlow: {
    backgroundColor: brand.navy,
    boxShadow: '0px 0px 0px 1px rgba(214,181,98,0.45), 0px 6px 16px rgba(0,0,0,0.35)',
  },
  /** Primary action: solid gold. */
  gold: {
    backgroundColor: brand.gold,
    boxShadow: '0px 4px 12px rgba(214,181,98,0.25)',
  },
  /** Focus ring for inputs. */
  focusGlow: { boxShadow: '0px 0px 0px 2px rgba(214,181,98,0.35)' },
  /** Tab bar: a floating navy pill with a hairline edge and a deep shadow. */
  tabBar: {
    backgroundColor: brand.navy,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    boxShadow: '0px 12px 28px rgba(0,0,0,0.55)',
  },
  /** The tab bar's active tab: an ink pill sunk into the bar, with a faint gold edge. */
  tabBarActive: {
    backgroundColor: brand.ink,
    borderWidth: 1,
    borderColor: 'rgba(214,181,98,0.22)',
    boxShadow: '0px 2px 8px rgba(0,0,0,0.5)',
  },
} as const;
