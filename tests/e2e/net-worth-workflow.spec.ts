import { expect, test, type Page } from "@playwright/test";
import pg from "pg";

const { Pool } = pg;

const password = "AdaviE2E!2026";

function uniqueEmail(prefix: string) {
  const runId = process.env.E2E_RUN_ID || "local";
  return `${prefix}.${runId}.${Date.now()}.${Math.random().toString(36).slice(2)}@example.com`;
}

async function signUp(page: Page, email: string) {
  await page.goto("/signup");
  await page.getByTestId("input-email").fill(email);
  await page.getByTestId("input-password").fill(password);
  await page.getByTestId("input-confirm-password").fill(password);
  await page.getByTestId("button-signup").click();
  await page.waitForURL(/\/onboarding|\/dashboard/);
  if (page.url().includes("/onboarding")) {
    await page.getByTestId("button-onboarding-skip").click();
  }
  await page.waitForURL(/\/dashboard/);
}

async function makePaid(email: string) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required for E2E paid-user setup.");
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await pool.query(
      "UPDATE users SET subscription_status = 'active', plan_type = 'monthly' WHERE email = $1",
      [email],
    );
  } finally {
    await pool.end();
  }
}

async function getSavedNetWorthRows(email: string) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required for E2E database verification.");
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const result = await pool.query(
      `
        SELECT nwi.name, nwi.category, nwi.type, nwi.amount, nwi.institution_name
        FROM users u
        JOIN net_worth_items nwi ON nwi.user_id = u.id
        WHERE u.email = $1
        ORDER BY nwi.created_at ASC, nwi.id ASC
      `,
      [email],
    );
    return result.rows as Array<{
      name: string;
      category: string;
      type: "asset" | "liability";
      amount: number;
      institution_name: string | null;
    }>;
  } finally {
    await pool.end();
  }
}

async function uploadSampleStatement(page: Page) {
  await page.goto("/net-worth");
  await expect(page.getByText("Drop statements here or browse")).toBeVisible();
  const fileInput = page.getByTestId("input-net-worth-upload");
  await expect(fileInput).toBeAttached();
  await expect(fileInput).toBeEnabled();

  const parseResponsePromise = page.waitForResponse((response) =>
    response.url().includes("/api/net-worth/parse") &&
    response.request().method() === "POST",
  );
  await fileInput.setInputFiles({
    name: "net-worth-sample.csv",
    mimeType: "text/csv",
    buffer: Buffer.from([
      "description,account name,category,type,current value,notes",
      "RBC Chequing,RBC,Bank Accounts,asset,12500,Operating cash",
      "TD Mortgage,TD,Mortgages,liability,320000,Primary residence debt",
    ].join("\n")),
  });
  const parseResponse = await parseResponsePromise;
  const parseRequest = parseResponse.request();
  expect(parseRequest.method()).toBe("POST");
  expect(parseRequest.url()).toContain("/api/net-worth/parse");
  const parseRequestContentType = parseRequest.headers()["content-type"] ?? "";
  expect(parseRequestContentType).toMatch(/^multipart\/form-data;\s*boundary=/);
  const parseContentType = parseResponse.headers()["content-type"] ?? "";
  const parseBody = await parseResponse.text();
  if (!parseResponse.ok()) {
    throw new Error([
      "/api/net-worth/parse returned a non-OK response.",
      `HTTP status: ${parseResponse.status()} ${parseResponse.statusText()}`,
      `Response content type: ${parseContentType || "(none)"}`,
      `Page URL: ${page.url()}`,
      "Complete response body:",
      parseBody || "(empty)",
    ].join("\n"));
  }

  let parsePayload: any;
  try {
    parsePayload = JSON.parse(parseBody);
  } catch (error) {
    throw new Error([
      "/api/net-worth/parse returned OK but the body was not valid JSON.",
      `HTTP status: ${parseResponse.status()} ${parseResponse.statusText()}`,
      `Response content type: ${parseContentType || "(none)"}`,
      `Page URL: ${page.url()}`,
      "Complete response body:",
      parseBody || "(empty)",
    ].join("\n"));
  }
  console.log("[e2e] /api/net-worth/parse response", JSON.stringify({
    documents: parsePayload.documents,
    items: parsePayload.items,
    rows: parsePayload.rows,
    files: parsePayload.files,
  }));

  expect(parsePayload.documents).toEqual(expect.arrayContaining([
    expect.objectContaining({
      originalName: "net-worth-sample.csv",
      status: "ready",
      totalRows: 2,
      skippedRows: 0,
    }),
  ]));
  expect(parsePayload.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({
      description: "RBC Chequing",
      category: "Bank Accounts",
      kind: "asset",
      currentValue: 12500,
      previousValue: null,
    }),
    expect.objectContaining({
      description: "TD Mortgage",
      category: "Mortgages",
      kind: "liability",
      currentValue: 320000,
      previousValue: null,
    }),
  ]));
  expect(parsePayload.items).toEqual(expect.arrayContaining([
    expect.objectContaining({
      name: "RBC Chequing",
      category: "Bank Accounts",
      type: "asset",
      amount: 12500,
    }),
    expect.objectContaining({
      name: "TD Mortgage",
      category: "Mortgages",
      type: "liability",
      amount: 320000,
    }),
  ]));

  await expect(page.getByText("Confirm what belongs in your net worth")).toBeVisible();
  await expect(page.getByTestId("reconciliation-summary")).toBeVisible();
  await expect(page.locator('[data-testid^="input-name-"]').nth(0)).toHaveValue("RBC Chequing");
  await expect(page.locator('[data-testid^="input-name-"]').nth(1)).toHaveValue("TD Mortgage");
  await expect(page.locator('[data-testid^="select-category-"]').nth(0)).toHaveValue("Bank Accounts");
  await expect(page.locator('[data-testid^="select-category-"]').nth(1)).toHaveValue("Mortgages");

  const priorInputs = page.locator('[data-testid^="input-prior-"]');
  await expect(priorInputs.nth(0)).toHaveAttribute("placeholder", "N/A");
  await expect(priorInputs.nth(1)).toHaveAttribute("placeholder", "N/A");
  await expect(page.locator('[data-testid^="select-treatment-"]').nth(0)).toHaveValue("included");
  await expect(page.locator('[data-testid^="select-treatment-"]').nth(1)).toHaveValue("included");

  await page.getByTestId("button-column-rename").click();
  await expect(page.getByTestId("column-tool-panel")).toBeVisible();
  await expect(page.getByTestId("select-column-tool-column")).toContainText("Current value");
  await page.getByTestId("button-column-tool-close").click();
  await page.getByTestId("button-column-map").click();
  await expect(page.getByTestId("select-semantic-field")).toContainText("Prior Period Value");
  await page.getByTestId("button-column-tool-close").click();
  await page.getByTestId("button-column-merge").click();
  await expect(page.getByTestId("select-column-merge")).toContainText("Description");
  await page.getByTestId("button-column-tool-close").click();
}

async function editReviewAndGenerate(page: Page) {
  const investorInputs = page.locator('[data-testid^="input-investor-"]');
  await expect(investorInputs.first()).toBeVisible();
  await investorInputs.nth(0).fill("Test Investor");
  await investorInputs.nth(1).fill("Family Trust");

  const priorInputs = page.locator('[data-testid^="input-prior-"]');
  await priorInputs.nth(0).fill("10000");
  await priorInputs.nth(1).fill("330000");

  const treatmentSelects = page.locator('[data-testid^="select-treatment-"]');
  await treatmentSelects.nth(0).selectOption("included");
  await treatmentSelects.nth(1).selectOption("included");

  await page.getByTestId("button-add-review-row").click();
  const nameInputs = page.locator('[data-testid^="input-name-"]');
  await nameInputs.last().fill("Manual TFSA");
  await page.locator('[data-testid^="input-investor-"]').last().fill("Test Investor");
  await page.locator('[data-testid^="select-type-"]').last().selectOption("asset");
  await page.locator('[data-testid^="select-category-"]').last().selectOption("Investments");
  await page.locator('[data-testid^="input-current-"]').last().fill("45000");
  await page.locator('[data-testid^="input-prior-"]').last().fill("42000");

  await page.getByTestId("button-generate-statement").click();
  const report = page.getByTestId("net-worth-report");
  await expect(report).toBeVisible();
  await expect(report.getByRole("heading", { name: /Consolidated Net Worth Report/ })).toBeVisible();
  await expect(page.getByText("Net worth by investor")).toBeVisible();
  await expect(page.getByText("Manual TFSA")).toBeVisible();
}

test.describe("Net Worth workflow", () => {
  test("free user signs in, uploads, parses, reviews, generates report, sees export gating, and logs out", async ({ page }) => {
    const email = uniqueEmail("free.networth");
    await signUp(page, email);

    await page.getByTestId("card-module-create-net-worth-statement").click();
    await expect(page).toHaveURL(/\/net-worth/);
    await uploadSampleStatement(page);
    await editReviewAndGenerate(page);

    await page.getByTestId("button-save-net-worth").click();
    await expect(page.getByTestId("net-worth-upgrade-modal")).toBeVisible();
    await page.getByTestId("button-upgrade-maybe-later").click();
    await expect(page.getByTestId("net-worth-upgrade-modal")).toBeHidden();

    await page.getByTestId("button-print-download").click();
    await expect(page.getByTestId("net-worth-upgrade-modal")).toBeVisible();

    await page.goto("/settings");
    await page.getByTestId("button-logout-settings").click();
    await page.waitForURL(/\/$/);
    await expect(page.getByText("Start Free").first()).toBeVisible();
  });

  test("paid user saves statement and can invoke print/download without upgrade gate", async ({ page }) => {
    const email = uniqueEmail("paid.networth");
    await signUp(page, email);
    await makePaid(email);
    await page.reload();

    await uploadSampleStatement(page);
    await editReviewAndGenerate(page);

    await page.getByTestId("button-save-net-worth").click();
    await expect(page.getByText("Statement saved", { exact: true })).toBeVisible();
    await expect.poll(async () => getSavedNetWorthRows(email)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: "RBC Chequing",
        category: "Bank Accounts",
        type: "asset",
        amount: 12500,
        institution_name: "RBC",
      }),
      expect.objectContaining({
        name: "TD Mortgage",
        category: "Mortgage Debt",
        type: "liability",
        amount: 320000,
        institution_name: "TD",
      }),
      expect.objectContaining({
        name: "Manual TFSA",
        category: "TFSA",
        type: "asset",
        amount: 45000,
      }),
    ]));

    await page.evaluate(() => {
      window.print = () => {
        window.dispatchEvent(new Event("e2e-print-called"));
      };
    });
    const printCalled = page.evaluate(() => new Promise<boolean>((resolve) => {
      window.addEventListener("e2e-print-called", () => resolve(true), { once: true });
    }));
    await page.getByTestId("button-print-download").click();
    await expect(page.getByTestId("net-worth-upgrade-modal")).toBeHidden();
    await expect(printCalled).resolves.toBe(true);

    await page.goto("/settings");
    await page.getByTestId("button-logout-settings").click();
    await page.waitForURL(/\/$/);
  });
});
