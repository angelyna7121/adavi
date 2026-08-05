import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { parseFinancialText } from "../server/services/pdfParser";
import { parseMoney, validateNetWorthRows, type ExtractedNetWorthRow } from "../server/services/netWorthExtraction";

const syntheticStatementText = `
ASSETS
Cash Operating Account      $12,450.25
Investment Portfolio        $82,100
LIABILITIES
Operating Line of Credit    ($4,200)
TOTAL ASSETS                $94,550.25
NET WORTH                   $90,350.25
`;

function row(overrides: Partial<ExtractedNetWorthRow>): ExtractedNetWorthRow {
  return {
    id: "test-row",
    include: true,
    owner: "Synthetic Owner",
    category: "Bank Accounts",
    institution: "",
    account: "",
    description: "Cash Operating Account",
    currentValue: 12450.25,
    previousValue: null,
    kind: "asset",
    source: "synthetic.csv",
    currency: "CAD",
    cadEquivalent: 12450.25,
    statementDate: null,
    treatment: "included",
    confidence: 0.9,
    warnings: [],
    ...overrides,
  };
}

assert.equal(parseMoney("$12,450.25"), 12450.25);
assert.equal(parseMoney("N/A"), null);
assert.equal(parseMoney("-"), null);
assert.equal(parseMoney("($4,200)"), -4200);

const parsed = parseFinancialText(syntheticStatementText);
assert.equal(parsed.items.length, 3);
assert.ok(parsed.items.some((item) => item.name === "Cash Operating Account" && item.amount === 12450.25));
assert.ok(parsed.items.some((item) => item.name === "Operating Line of Credit" && item.type === "liability"));
assert.ok(!parsed.items.some((item) => item.name.toLowerCase().includes("total")));

const validRows = validateNetWorthRows([
  row({ id: "valid-null-previous", previousValue: null }),
  row({ id: "blank-description", description: "", account: "", institution: "", currentValue: 100 }),
  row({ id: "missing-current", currentValue: Number.NaN }),
]);
assert.deepEqual(validRows.map((validRow) => validRow.id), ["valid-null-previous"]);
assert.equal(validRows[0].previousValue, null);

const packageJson = readFileSync("package.json", "utf8");
assert.match(packageJson, /"packageManager": "pnpm@9\.15\.9"/);
assert.doesNotMatch(packageJson, /"pdf-parse"/);
assert.match(packageJson, /"pdfjs-dist": "5\.4\.296"/);
assert.ok(existsSync("pnpm-lock.yaml"));
assert.equal(existsSync("package-lock.json"), false);

console.log("Net Worth extraction regression tests passed.");
