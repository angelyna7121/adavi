import type { Request } from "express";

export const GOOGLE_CALLBACK_PATH = "/api/auth/google/callback";

type CallbackConfig = {
  googleCallbackUrl?: string;
  publicAppUrl?: string;
  replitDomains?: string;
  isProd?: boolean;
  env?: NodeJS.ProcessEnv;
};

type HeaderRequest = Pick<Request, "get" | "protocol">;

function trimTrailingSlash(value: string): string {
  return value.replace(/\/$/, "");
}

function asHttpsOrigin(host: string): string {
  const normalized = host.trim().replace(/^https?:\/\//i, "").split(",")[0].trim();
  return normalized ? `https://${normalized}` : "";
}

function requestHost(req?: HeaderRequest): string | undefined {
  const host = req?.get("x-forwarded-host") || req?.get("host");
  return host?.split(",")[0]?.trim();
}

function requestOrigin(req: HeaderRequest | undefined, env: NodeJS.ProcessEnv, isProd: boolean): string | undefined {
  const host = requestHost(req);
  if (!host) return undefined;
  const forwardedProto = req?.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const protocol = forwardedProto || (isProd || env.VERCEL ? "https" : req?.protocol || "http");
  return `${protocol}://${host}`;
}

function isPreviewHost(host?: string): boolean {
  if (!host) return false;
  const normalized = host.toLowerCase();
  return normalized.endsWith(".vercel.app") && normalized !== "adavi.ai" && normalized !== "www.adavi.ai";
}

function isPreviewRequest(req: HeaderRequest | undefined, env: NodeJS.ProcessEnv): boolean {
  return env.VERCEL_ENV === "preview" || isPreviewHost(requestHost(req)) || isPreviewHost(env.VERCEL_URL);
}

export function resolveGoogleCallbackURL(config: CallbackConfig = {}, req?: HeaderRequest): string {
  const env = config.env ?? process.env;
  const isProd = config.isProd ?? env.NODE_ENV === "production";
  const origin = requestOrigin(req, env, isProd);

  if (isPreviewRequest(req, env)) {
    if (origin) return `${trimTrailingSlash(origin)}${GOOGLE_CALLBACK_PATH}`;
    if (env.VERCEL_URL) return `${asHttpsOrigin(env.VERCEL_URL)}${GOOGLE_CALLBACK_PATH}`;
  }

  if (config.googleCallbackUrl) return config.googleCallbackUrl;
  if (config.publicAppUrl) return `${trimTrailingSlash(config.publicAppUrl)}${GOOGLE_CALLBACK_PATH}`;
  if (origin) return `${trimTrailingSlash(origin)}${GOOGLE_CALLBACK_PATH}`;

  const domain = config.replitDomains?.split(",")[0]?.trim();
  if (domain) return `${asHttpsOrigin(domain)}${GOOGLE_CALLBACK_PATH}`;

  return GOOGLE_CALLBACK_PATH;
}
