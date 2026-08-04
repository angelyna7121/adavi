import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import express from "express";

process.env.DATABASE_URL ||= "postgresql://adavi_test:adavi_test@127.0.0.1:5432/adavi_test";
process.env.SESSION_SECRET ||= "test-session-secret";

const { registerDocumentRoutes } = await import("../server/api/documents");

test("POST /api/net-worth/parse receives multipart CSV files field", async (t) => {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  app.use((req, _res, next) => {
    (req as any).isAuthenticated = () => true;
    (req as any).user = {
      id: 1,
      subscriptionStatus: "free",
      planType: null,
    };
    next();
  });
  registerDocumentRoutes(app);

  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  const address = server.address();
  assert(address && typeof address === "object");

  const csv = [
    "description,account name,category,type,current value,notes",
    "RBC Chequing,RBC,Bank Accounts,asset,12500,Operating cash",
    "TD Mortgage,TD,Mortgages,liability,320000,Primary residence debt",
  ].join("\n");

  const form = new FormData();
  form.append("owner", "Primary Investor");
  form.append("currency", "CAD");
  form.append("files", new Blob([csv], { type: "text/csv" }), "net-worth-sample.csv");

  const response = await fetch(`http://127.0.0.1:${address.port}/api/net-worth/parse`, {
    method: "POST",
    body: form,
  });
  const body = await response.text();

  assert.equal(response.status, 200, body);
  const payload = JSON.parse(body);
  assert.equal(payload.documents[0].originalName, "net-worth-sample.csv");
  assert.equal(payload.documents[0].totalRows, 2);
  assert.equal(payload.rows.length, 2);
  assert.deepEqual(payload.rows.map((row: any) => row.description), ["RBC Chequing", "TD Mortgage"]);
  assert.deepEqual(payload.rows.map((row: any) => row.currentValue), [12500, 320000]);
});
