export const DEFAULT_FEATURE_MAP = "docs/feature-map.md";
export const DEFAULT_EVIDENCE_DIR = ".guardrails/evidence";
export const TICKET_ID_RE = /\b[A-Z][A-Z0-9]{1,20}-\d+\b/;

export function resolveVerifyHarness(cfg = {}) {
  const verify = cfg?.verify && typeof cfg.verify === "object" ? cfg.verify : {};
  const doctorCmd =
    typeof verify.doctorCmd === "string" && verify.doctorCmd.trim() ? verify.doctorCmd.trim() : null;
  const explicitFeatures =
    typeof verify.features === "string" && verify.features.trim() ? verify.features.trim() : null;
  const features = explicitFeatures ?? (doctorCmd ? null : DEFAULT_FEATURE_MAP);
  const evidenceDir =
    typeof verify.evidenceDir === "string" && verify.evidenceDir.trim()
      ? verify.evidenceDir.trim()
      : DEFAULT_EVIDENCE_DIR;
  return {
    doctorCmd,
    custom: Boolean(doctorCmd),
    features,
    explicitFeatures: Boolean(explicitFeatures),
    evidenceDir,
    screenshotHint: doctorCmd ?? "node scripts/verify.mjs --screenshot",
    doctorHint: doctorCmd ?? "node scripts/verify.mjs --doctor",
  };
}

export function hasSuppressionProvenance(text, allowTicketId = false) {
  if (/https:\/\//.test(String(text ?? ""))) return true;
  return Boolean(allowTicketId) && TICKET_ID_RE.test(String(text ?? ""));
}

export function layoutGlobs(entries = []) {
  return [...new Set(
    (Array.isArray(entries) ? entries : [])
      .map((raw) => String(raw ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, ""))
      .filter(Boolean)
      .map((clean) => (/\.[A-Za-z0-9]+$/.test(clean) ? clean : `${clean}/**`)),
  )];
}

export function isYamlFeaturesPath(rel) {
  return /\.ya?ml$/i.test(String(rel ?? ""));
}
