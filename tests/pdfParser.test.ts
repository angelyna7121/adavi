import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parseFinancialText } from "../server/services/pdfParser.js";

for (const fixture of ["national-bank-summary-format-a.txt", "national-bank-summary-format-b.txt"]) {
  test(`parses anonymized National Bank ${fixture}`, async () => {
    const text = await readFile(new URL(`./fixtures/${fixture}`, import.meta.url), "utf8");
    const result = parseFinancialText(text);
    assert.ok(result.items.length >= 2);
    for (const item of result.items) {
      assert.ok(item.name.trim(), "every extracted row has a name");
      assert.ok(Number.isFinite(item.amount), "every extracted row has an explicit current amount");
    }
  });
}

test("honestly returns no items when financial balances are absent", () => {
  assert.deepEqual(parseFinancialText("Statement summary\nNo balances available").items, []);
});

test("does not invent unavailable previous-period values", () => {
  const [item] = parseFinancialText("CAD TFSA $31,250.00").items;
  assert.equal(item.priorValue, undefined);
});
