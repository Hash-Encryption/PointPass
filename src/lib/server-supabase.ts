import { createClient } from "@supabase/supabase-js";
// @ts-expect-error Cloudflare supplies this runtime module to Pages Functions.
import { env as cfEnv } from "cloudflare:workers";

type RuntimeEnv = Record<string, string | undefined>;

function readRuntimeEnv(key: string, overrideEnv?: RuntimeEnv): string | undefined {
  const fromOverride = overrideEnv?.[key];
  if (typeof fromOverride === "string" && fromOverride.length > 0) {
    return fromOverride;
  }
  const fromCf = (cfEnv as RuntimeEnv | undefined)?.[key];
  if (typeof fromCf === "string" && fromCf.length > 0) {
    return fromCf;
  }
  const fromProcess = process.env[key];
  if (typeof fromProcess === "string" && fromProcess.length > 0) {
    return fromProcess;
  }
  return undefined;
}

export function getFoodusPartnerSecret(overrideEnv?: RuntimeEnv): string | undefined {
  return readRuntimeEnv("FOODUS_PARTNER_SECRET", overrideEnv);
}

function getSupabaseEnv(overrideEnv?: RuntimeEnv) {
  const url =
    readRuntimeEnv("SUPABASE_URL", overrideEnv) ??
    readRuntimeEnv("VITE_SUPABASE_URL", overrideEnv);
  const anonKey =
    readRuntimeEnv("SUPABASE_ANON_KEY", overrideEnv) ??
    readRuntimeEnv("VITE_SUPABASE_ANON_KEY", overrideEnv);
  const serviceKey =
    readRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", overrideEnv) ??
    readRuntimeEnv("VITE_SUPABASE_SERVICE_ROLE_KEY", overrideEnv);
  return { url, anonKey, serviceKey };
}

export function hasServiceRoleKey(overrideEnv?: RuntimeEnv): boolean {
  const { url, anonKey, serviceKey } = getSupabaseEnv(overrideEnv);
  return Boolean(url && serviceKey && serviceKey.trim().length > 0 && serviceKey !== anonKey);
}

export function createUserSupabaseClient(accessToken: string, overrideEnv?: RuntimeEnv) {
  const { url, anonKey } = getSupabaseEnv(overrideEnv);

  if (!url || !anonKey) {
    throw new Error("Server Supabase configuration is incomplete");
  }

  return createClient(url, anonKey, {
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });
}

export function createServerSupabaseClient(accessToken?: string, overrideEnv?: RuntimeEnv) {
  if (accessToken) {
    return createUserSupabaseClient(accessToken, overrideEnv);
  }

  const { url, anonKey } = getSupabaseEnv(overrideEnv);

  if (!url || !anonKey) {
    throw new Error("Server Supabase configuration is incomplete");
  }

  return createClient(url, anonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });
}

export function createAdminSupabaseClient(overrideEnv?: RuntimeEnv) {
  if (!hasServiceRoleKey(overrideEnv)) {
    return null;
  }

  const { url, serviceKey } = getSupabaseEnv(overrideEnv);

  return createClient(url!, serviceKey!, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });
}
