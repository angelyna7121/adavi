import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parseFinancialText } from "../server/services/pdfParser.js";

for (const fixture of ["national-bank-summary-format-a.txt", "national-bank-summary-format-b.txt", "national-bank-summary-collapsed-ocr.txt", "national-bank-summary-noisy-ocr.txt"]) {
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

test("parses split-line National Bank account balances from OCR text", async () => {
  const text = await readFile(new URL("./fixtures/national-bank-summary-split-lines.txt", import.meta.url), "utf8");
  const result = parseFinancialText(text);

  assert.deepEqual(
    result.items.map((item) => ({
      name: item.name,
      category: item.category,
      amount: item.amount,
      priorValue: item.priorValue,
    })),
    [
      { name: "CAD Margin", category: "Non-registered investments", amount: 422640.73, priorValue: undefined },
      { name: "USD Margin (CAD equivalent)", category: "Non-registered investments", amount: 6188.8, priorValue: undefined },
      { name: "CAD RRIF", category: "Registered investments", amount: 1409586.93, priorValue: undefined },
    ],
  );
});

test("parses collapsed National Bank OCR account summary without blank fallback rows", async () => {
  const text = await readFile(new URL("./fixtures/national-bank-summary-collapsed-ocr.txt", import.meta.url), "utf8");
  const result = parseFinancialText(text);

  assert.deepEqual(
    result.items.map((item) => ({
      name: item.name,
      category: item.category,
      amount: item.amount,
      priorValue: item.priorValue,
    })),
    [
      { name: "CAD Margin", category: "Non-registered investments", amount: 422640.73, priorValue: undefined },
      { name: "USD Margin (CAD equivalent)", category: "Non-registered investments", amount: 6188.8, priorValue: undefined },
      { name: "CAD RRIF", category: "Registered investments", amount: 1409586.93, priorValue: undefined },
    ],
  );
});

test("honestly returns no items when financial balances are absent", () => {
  assert.deepEqual(parseFinancialText("Statement summary\nNo balances available").items, []);
});

test("does not invent unavailable previous-period values", () => {
  const [item] = parseFinancialText("CAD TFSA $31,250.00").items;
  assert.equal(item.priorValue, undefined);
});
