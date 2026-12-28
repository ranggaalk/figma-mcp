// Colours for make_palette. The maths lives in the ui-design skill, whose script also
// runs on its own, so that both give the same colours.

type Roles = Record<string, string>;

export interface Theme {
  light: Roles;
  dark: Roles;
  /** How many pairs of roles were measured. */
  checked: number;
  /** Pairs with less contrast than they need. */
  weak: string[];
  notes: string[];
}

export interface PaletteModule {
  makeRamp(hex: string): { step: string; hex: string; onWhite: number; onBlack: number }[];
  makeTheme(main: string, accent?: string): Theme;
  themeCss(theme: Theme): string;
  themeTokens(theme: Theme): { collections: unknown[] };
  checkPair(text: string, background: string): { text: string; background: string; ratio: number; enoughFor: string; nearestThatPasses?: string };
}

const SCRIPT = new URL("../skills/ui-design/scripts/palette.mjs", import.meta.url).href;

export const loadPalette = (): Promise<PaletteModule> => import(SCRIPT);
