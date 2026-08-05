import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveGoogleCallbackURL } from "../server/auth/googleCallback";

function mockRequest(host: string, proto = "https") {
  return {
    protocol: proto,
    get(header: string) {
      const key = header.toLowerCase();
      if (key === "host" || key === "x-forwarded-host") return host;
      if (key === "x-forwarded-proto") return proto;
      return undefined;
    },
  };
}

describe("Google OAuth callback URL resolution", () => {
  it("preserves the explicit production callback URL for adavi.ai", () => {
    const callback = resolveGoogleCallbackURL({
      googleCallbackUrl: "https://adavi.ai/api/auth/google/callback",
      publicAppUrl: "https://adavi.ai",
      isProd: true,
      env: { NODE_ENV: "production", VERCEL_ENV: "production" } as NodeJS.ProcessEnv,
    }, mockRequest("adavi.ai"));

    assert.equal(callback, "https://adavi.ai/api/auth/google/callback");
  });

  it("uses the current Vercel preview host even when production URLs are configured", () => {
    const previewHost = "adavi-git-codex-rebuild-net-worth-from-poc-v2-angelyna7121s-projects.vercel.app";
    const callback = resolveGoogleCallbackURL({
      googleCallbackUrl: "https://adavi.ai/api/auth/google/callback",
      publicAppUrl: "https://adavi.ai",
      isProd: true,
      env: { NODE_ENV: "production", VERCEL_ENV: "preview", VERCEL: "1" } as NodeJS.ProcessEnv,
    }, mockRequest(previewHost));

    assert.equal(callback, `https://${previewHost}/api/auth/google/callback`);
  });

  it("uses VERCEL_URL as a preview fallback when no request host is available", () => {
    const previewHost = "adavi-pr-21-angelyna7121s-projects.vercel.app";
    const callback = resolveGoogleCallbackURL({
      publicAppUrl: "https://adavi.ai",
      isProd: true,
      env: { NODE_ENV: "production", VERCEL_ENV: "preview", VERCEL_URL: previewHost } as NodeJS.ProcessEnv,
    });

    assert.equal(callback, `https://${previewHost}/api/auth/google/callback`);
  });

  it("uses the active preview deployment host for Google redirects", () => {
    const previewHost = "adavi-mujmslnvc-angelyna7121s-projects.vercel.app";
    const callback = resolveGoogleCallbackURL({
      googleCallbackUrl: "https://adavi.ai/api/auth/google/callback",
      publicAppUrl: "https://adavi.ai",
      isProd: true,
      env: { NODE_ENV: "production", VERCEL_ENV: "preview", VERCEL: "1" } as NodeJS.ProcessEnv,
    }, mockRequest(previewHost));

    assert.equal(callback, `https://${previewHost}/api/auth/google/callback`);
  });
});
