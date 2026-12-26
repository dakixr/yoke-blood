export const COLOR_THEMES = Object.freeze([
  { value: "byoke", label: "byoke", detail: "Original", variants: { dark: "Carbon", light: "Paper" } },
  { value: "github", label: "GitHub", detail: "Neutral grays · blue", variants: { dark: "Dark", light: "Light" } },
  { value: "nord", label: "Nord", detail: "Arctic blues · frost", variants: { dark: "Polar Night", light: "Snow Storm" } },
  { value: "dracula", label: "Dracula", detail: "Purple · pink", variants: { dark: "Dracula", light: "Alucard" } },
  { value: "tokyo-night", label: "Tokyo Night", detail: "Indigo · blue", variants: { dark: "Night", light: "Day" } },
  { value: "catppuccin", label: "Catppuccin", detail: "Soft pastels · mauve", variants: { dark: "Mocha", light: "Latte" } },
]);

export function appearanceMode(preferences, systemDark) {
  return preferences.theme === "system" ? (systemDark ? "dark" : "light") : preferences.theme;
}
