export type WalletColors=Readonly<{blue:string;white:string;ink:string;qrInk:string;muted:string;line:string;surface:string;danger:string;success:string;warning:string}>;

export const COLORS:WalletColors = Object.freeze({
  blue: "#002FA7", white: "#FFFFFF", ink: "#1D1E20", qrInk: "#101828", muted: "#60615F", line: "#E6E6E3",
  surface: "#F6F6F3", danger: "#A5271F", success: "#116740", warning: "#80511B",
});

export const HIGH_CONTRAST_LIGHT:WalletColors = Object.freeze({
  blue: "#002FA7", white: "#FFFFFF", ink: "#000000", qrInk: "#000000", muted: "#344054", line: "#000000",
  surface: "#FFFFFF", danger: "#8A0000", success: "#005C39", warning: "#7A2E0E",
});
