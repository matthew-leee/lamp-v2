export type LogoSlotMode = "dual" | "day-only" | "night-only" | "wordmark";

export function resolveLogoSlotMode(
  dayUrl: string | null | undefined,
  nightUrl: string | null | undefined,
): LogoSlotMode {
  const day = (dayUrl ?? "").trim();
  const night = (nightUrl ?? "").trim();
  if (day !== "" && night !== "") return "dual";
  if (day !== "") return "day-only";
  if (night !== "") return "night-only";
  return "wordmark";
}
