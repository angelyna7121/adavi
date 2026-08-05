import { createRequire } from "module";

const require = createRequire(import.meta.url);

type ServerModule = {
  default: (req: any, res: any) => any;
  ready?: Promise<void>;
};

let serverPromise: Promise<ServerModule> | undefined;

function loadServer(): Promise<ServerModule> {
  serverPromise ??= Promise.resolve().then(() => require("../dist/index.cjs") as ServerModule);
  return serverPromise;
}

function sendStartupError(res: any) {
  if (res.headersSent) return;
  res.status(500).json({
    message: "The server could not start. Check the Vercel runtime logs for the startup error.",
    code: "SERVER_STARTUP_ERROR",
  });
}

export const config = {
  api: {
    bodyParser: false,
  },
};

export default async function handler(req: any, res: any) {
  try {
    const server = await loadServer();
    await (server.ready ?? Promise.resolve());
    return server.default(req, res);
  } catch (err) {
    console.error("[vercel] Serverless startup failed:", err);
    sendStartupError(res);
  }
}
