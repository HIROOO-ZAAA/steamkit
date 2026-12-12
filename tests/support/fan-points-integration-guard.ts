const APPROVED_TEST_PROJECT_REF = "blbfeqwyuceutqpdlfqs";
const FORBIDDEN_PRODUCTION_PROJECT_REF = "gjnzkcnwbbbjzmwpvhsw";
const APPROVED_TEST_HOST = `${APPROVED_TEST_PROJECT_REF}.supabase.co`;
const FORBIDDEN_PRODUCTION_HOST = `${FORBIDDEN_PRODUCTION_PROJECT_REF}.supabase.co`;
const REQUIRED_TEST_ENV = "fan-points-isolated";

export interface FanPointsIntegrationConfig {
  url: string;
  serviceKey: string;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || value !== value.trim()) {
    throw new Error(`${name} must be set without surrounding whitespace`);
  }
  return value;
}

function validateTestUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("STREAMKIT_TEST_SUPABASE_URL must be a valid URL");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("STREAMKIT_TEST_SUPABASE_URL must use HTTPS");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("STREAMKIT_TEST_SUPABASE_URL must not contain credentials");
  }
  if (parsed.hostname === FORBIDDEN_PRODUCTION_HOST) {
    throw new Error("STREAMKIT_TEST_SUPABASE_URL must not target the production project");
  }

  const authority = value.slice(value.indexOf("://") + 3).split(/[/?#]/, 1)[0];
  if (authority !== APPROVED_TEST_HOST) {
    if (authority.toLowerCase() === FORBIDDEN_PRODUCTION_HOST) {
      throw new Error("STREAMKIT_TEST_SUPABASE_URL must not target the production project");
    }
    throw new Error("STREAMKIT_TEST_SUPABASE_URL must target the approved isolated test project");
  }
  if (parsed.port !== "") {
    throw new Error("STREAMKIT_TEST_SUPABASE_URL must not contain a port");
  }
  if (parsed.hostname !== APPROVED_TEST_HOST) {
    throw new Error("STREAMKIT_TEST_SUPABASE_URL must target the approved isolated test project");
  }
  if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
    throw new Error("STREAMKIT_TEST_SUPABASE_URL must not contain a path, query string, or fragment");
  }

  return parsed.href;
}

export function getFanPointsIntegrationConfig(): FanPointsIntegrationConfig {
  const flag = requireEnv("RUN_FAN_POINTS_INTEGRATION");
  if (flag !== "1") {
    throw new Error("RUN_FAN_POINTS_INTEGRATION must be exactly 1");
  }

  const testEnv = requireEnv("STREAMKIT_TEST_ENV");
  if (testEnv !== REQUIRED_TEST_ENV) {
    throw new Error(`STREAMKIT_TEST_ENV must be ${REQUIRED_TEST_ENV}`);
  }

  const projectRef = requireEnv("STREAMKIT_TEST_SUPABASE_PROJECT_REF");
  if (projectRef.toLowerCase() === FORBIDDEN_PRODUCTION_PROJECT_REF) {
    throw new Error("STREAMKIT_TEST_SUPABASE_PROJECT_REF must not identify the production project");
  }
  if (projectRef !== APPROVED_TEST_PROJECT_REF) {
    throw new Error("STREAMKIT_TEST_SUPABASE_PROJECT_REF must identify the approved isolated test project");
  }

  const url = validateTestUrl(requireEnv("STREAMKIT_TEST_SUPABASE_URL"));
  const serviceKey = requireEnv("STREAMKIT_TEST_SUPABASE_SERVICE_ROLE_KEY");

  return { url, serviceKey };
}
