import { createRequire } from "module";

const require = createRequire(import.meta.url);

type ServerModule = {
  default: (req: any, res: any) => any;
  ready?: Promise<void>;
};

let serverPromise: Promise<ServerModule> | undefined;

const REQUIRED_SERVER_ENV = ["DATABASE_URL", "SESSION_SECRET"];

function missingRequiredEnv(): string[] {
  return REQUIRED_SERVER_ENV.filter((key) => !process.env[key]);
}

function loadServer(): Promise<ServerModule> {
  serverPromise ??= Promise.resolve().then(() => require("../dist/index.cjs") as ServerModule);
  return serverPromise;
}

function safeErrorName(err: unknown): string {
  return err instanceof Error && err.name ? err.name : "Error";
}

function safeErrorMessage(err: unknown): string | undefined {
  if (!(err instanceof Error)) return undefined;
  const message = err.message || "";
  if (!message) return undefined;
  return message
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, "postgresql://[redacted]")
    .replace(/(client_secret=)[^&\s'"]+/gi, "$1[redacted]")
    .slice(0, 240);
}

function sendStartupError(res: any, err?: unknown) {
  if (res.headersSent) return;
  res.status(500).json({
    message: "The server could not start. Check the Vercel runtime logs for the startup error.",
    code: "SERVER_STARTUP_ERROR",
    errorType: safeErrorName(err),
    errorMessage: process.env.VERCEL_ENV === "production" ? undefined : safeErrorMessage(err),
  });
}

export const config = {
  api: {
    bodyParser: false,
  },
};

export default async function handler(req: any, res: any) {
  const missingEnv = missingRequiredEnv();
  if (missingEnv.length > 0) {
    return res.status(500).json({
      message: "The server is missing required environment variables.",
      code: "SERVER_CONFIG_ERROR",
      missing: missingEnv,
    });
  }

  try {
    const server = await loadServer();
    await (server.ready ?? Promise.resolve());
    return server.default(req, res);
  } catch (err) {
    console.error("[vercel] Serverless startup failed:", err);
    sendStartupError(res, err);
  }
}
