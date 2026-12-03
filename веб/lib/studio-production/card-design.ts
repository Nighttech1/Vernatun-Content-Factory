export const designFonts = ["mv-weekend", "aa-logotyper", "glanz", "noto-serif"] as const;
export const designAnimations = ["none", "fade", "slide", "pop"] as const;
export const designRoles = ["title", "heading", "body"] as const;
export type DesignRole = typeof designRoles[number];
export type TextStyle = {font: typeof designFonts[number]; animation: typeof designAnimations[number]};
export type CardDesign = Record<DesignRole, TextStyle>;
export type DesignGuide = {id:string; name:string; markdown:string};

export const defaultCardDesign: CardDesign = {
  title:{font:"mv-weekend",animation:"none"},
  heading:{font:"aa-logotyper",animation:"none"},
  body:{font:"glanz",animation:"none"},
};
