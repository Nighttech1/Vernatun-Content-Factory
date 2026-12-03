export const designFonts = ["mv-weekend", "aa-logotyper", "glanz", "noto-serif"] as const;
export const designAnimations = [
  "none", "fade", "slide", "pop", "slide-down", "slide-left", "slide-right",
  "zoom-out", "bounce", "pulse", "rotate-left", "rotate-right", "stretch", "blur", "typewriter",
] as const;
export const designRoles = ["title", "heading", "body"] as const;
export type DesignRole = typeof designRoles[number];
export type DesignAnimation = typeof designAnimations[number];
export type TextStyle = {font: typeof designFonts[number]; animation: DesignAnimation; size: number; color: string};
export type HookStyle = {intro: boolean; animation: DesignAnimation | "inherit"; duration: number};
export type CardDesign = Record<DesignRole, TextStyle> & {hook: HookStyle};
export type CardDesignPatch = Partial<Record<DesignRole, Partial<TextStyle>>> & {hook?: Partial<HookStyle>};

export const defaultCardDesign: CardDesign = {
  title: {font: "mv-weekend", animation: "none", size: 73, color: "#FFFFFF"},
  heading: {font: "aa-logotyper", animation: "none", size: 57, color: "#FFFFFF"},
  body: {font: "glanz", animation: "none", size: 46, color: "#FFFFFF"},
  hook: {intro: true, animation: "inherit", duration: 0.3},
};
