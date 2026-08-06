/**
 * PDF text extraction + financial-item parser
 *
 * Uses pdfjs-dist in workerless Node mode to pull embedded text from a PDF buffer.
 * If the PDF is image-only (scanned) we attempt OCR via ocrParser.
 * If OCR also yields no text, the result explains the limitation to the user.
 *
 * Parsing strategy:
 *  1. Split extracted text into lines.
 *  2. Track current section context (Assets / Liabilities / Unknown) via
 *     header-line detection.
 *  3. For each non-header line that contains a currency amount, extract a
 *     label + amount and produce a ParsedItem.
 *  4. Skip subtotals / grand totals / net-worth summary lines.
 *  5. All items are flagged needsReview=true — PDF layout varies widely.
 */

import type { ParsedItem, ParseResult } from "./csvParser.js";
import { classifyLabel, inferCategoryExported as inferCategory } from "./csvParser.js";
import { ocrScannedPdfBuffer } from "./ocrParser.js";

type PdfJsModule = {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument: (options: Record<string, unknown>) => {
    promise: Promise<{
      numPages: number;
      getPage: (pageNumber: number) => Promise<{
        getTextContent: (options?: Record<string, unknown>) => Promise<{ items: Array<{ str?: string; transform?: number[]; width?: number }> }>;
        cleanup: () => void;
      }>;
      destroy: () => Promise<void>;
    }>;
  };
};

let pdfJsPromise: Promise<PdfJsModule> | null = null;
const importPdfJs = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<PdfJsModule>;

class NodeDOMMatrix {
  a = 1;
  b = 0;
  c = 0;
  d = 1;
  e = 0;
  f = 0;

  constructor(init?: number[]) {
    if (Array.isArray(init)) {
      [this.a, this.b, this.c, this.d, this.e, this.f] = [
        Number(init[0] ?? 1),
        Number(init[1] ?? 0),
        Number(init[2] ?? 0),
        Number(init[3] ?? 1),
        Number(init[4] ?? 0),
        Number(init[5] ?? 0),
      ];
    }
  }

  multiplySelf() { return this; }
  preMultiplySelf() { return this; }
  translate() { return this; }
  scale() { return this; }
  invertSelf() { return this; }
}

class NodeImageData {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  colorSpace = "srgb";

  constructor(dataOrWidth: Uint8ClampedArray | number, widthOrHeight: number, height?: number) {
    if (typeof dataOrWidth === "number") {
      this.width = dataOrWidth;
      this.height = widthOrHeight;
      this.data = new Uint8ClampedArray(this.width * this.height * 4);
    } else {
      this.data = dataOrWidth;
      this.width = widthOrHeight;
      this.height = height ?? 0;
    }
  }
}

class NodePath2D {
  addPath() {}
  arc() {}
  arcTo() {}
  ellipse() {}
  moveTo() {}
  lineTo() {}
  bezierCurveTo() {}
  quadraticCurveTo() {}
  rect() {}
  roundRect() {}
  closePath() {}
}

function installPdfJsNodeGlobals() {
  const globalScope = globalThis as any;
  globalScope.DOMMatrix ??= NodeDOMMatrix;
  globalScope.ImageData ??= NodeImageData;
  globalScope.Path2D ??= NodePath2D;
}

type PdfTextItem = { str?: string; transform?: number[]; width?: number };

function reconstructPageText(items: PdfTextItem[]): string {
  const positioned = items
    .map((item, index) => ({
      text: (item.str ?? "").trim(),
      x: Number(item.transform?.[4] ?? index),
      y: Number(item.transform?.[5] ?? 0),
      width: Number(item.width ?? 0),
      index,
    }))
    .filter(item => item.text.length > 0);

  if (positioned.length === 0) return "";

  const sorted = positioned.sort((a, b) => {
    const yDelta = b.y - a.y;
    if (Math.abs(yDelta) > 2) return yDelta;
    return a.x - b.x || a.index - b.index;
  });

  const rows: Array<{ y: number; items: typeof positioned }> = [];
  for (const item of sorted) {
    const row = rows.find(candidate => Math.abs(candidate.y - item.y) <= 2.5);
    if (row) {
      row.items.push(item);
      row.y = (row.y + item.y) / 2;
    } else {
      rows.push({ y: item.y, items: [item] });
    }
  }

  return rows
    .sort((a, b) => b.y - a.y)
    .map(row => {
      const parts = row.items.sort((a, b) => a.x - b.x || a.index - b.index);
      let previousRight = 0;
      return parts.map((part, partIndex) => {
        const gap = partIndex === 0 ? 0 : part.x - previousRight;
        previousRight = Math.max(previousRight, part.x + part.width);
        const spacer = gap > 18 ? "  " : " ";
        return `${partIndex === 0 ? "" : spacer}${part.text}`;
      }).join("").replace(/\s+/g, " ").trim();
    })
    .filter(Boolean)
    .join("\n");
}

function getPdfJs(): Promise<PdfJsModule> {
  installPdfJsNodeGlobals();
  pdfJsPromise ??= importPdfJs("pdfjs-dist/legacy/build/pdf.mjs").then((mod) => {
    mod.GlobalWorkerOptions.workerSrc = "";
    return mod;
  });
  return pdfJsPromise;
}

async function extractPdfTextWithPdfJs(buf: Buffer): Promise<{ text: string; pageCount: number }> {
  const pdfjs = await getPdfJs();
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf),
    disableWorker: true,
    useWorkerFetch: false,
    isEvalSupported: false,
    useSystemFonts: true,
  });
  const doc = await task.promise;
  try {
    const pageTexts: string[] = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent({ disableCombineTextItems: false });
      pageTexts.push(reconstructPageText(content.items));
      page.cleanup();
    }
    return { text: pageTexts.join("\n"), pageCount: doc.numPages };
  } finally {
    await doc.destroy();
  }
}

// ── Constants ─────────────────────────────────────────────────────────────────

const AMOUNT_RE =
  /(?<!\d)(?:\([\s]*\$?[\s]*([\d,]+(?:\.\d{1,2})?)\s*\)|-?\$?\s*([\d,]+(?:\.\d{1,2})?))\s*(?:CAD|USD)?(?!\d)/;

const ASSET_SECTION_RE =
  /\b(assets?|holdings?|investments?|real estate|cash|net worth statement|total assets?)\b/i;

const LIABILITY_SECTION_RE =
  /\b(liabilit(?:y|ies)|debts?|loans? (?:outstanding|owing|balance)|mortgages?)\b/i;

const SKIP_LINE_RE =
  /\b(total|subtotal|grand total|net worth|balance|summary|page \d|as at|as of|prepared|report date|statement date)\b/i;

const MIN_LINE_LENGTH = 5;
const MIN_AMOUNT = 1;

type SectionContext = "asset" | "liability" | "unknown";
type SectionLabel = "Real Estate" | "Investments" | "Mortgages" | "Other";

// ── Internal helpers ──────────────────────────────────────────────────────────

function tempId(): string {
  return Math.random().toString(36).slice(2, 10);
}

function cleanLine(raw: string): string {
  return raw.replace(/[\t\f\r]+/g, " ").replace(/\s{2,}/g, " ").trim();
}

function extractLabel(line: string, match: RegExpExecArray): string {
  const before = line.slice(0, match.index).trim();
  return before.replace(/[.\-_:]+$/, "").trim();
}

function parsePdfAmount(raw: string): number {
  if (!raw && raw !== "0") return NaN;
  let value = String(raw).trim();
  const negative = /^\s*\(/.test(value) || /^\s*-/.test(value);
  value = value
    .replace(/[()]/g, "")
    .replace(/\b(CAD|USD|US)\b/gi, "")
    .replace(/[$,\s]/g, "")
    .replace(/^-/, "");
  if (!/^\d+(?:\.\d+)?$/.test(value)) return NaN;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return NaN;
  return Math.round((negative ? -parsed : parsed) * 100) / 100;
}

function matchToAmount(match: RegExpExecArray): number {
  if (match[1]) return parsePdfAmount(match[1]);
  return parsePdfAmount(match[2] ?? "");
}

function inferSectionLabel(line: string, fallback: SectionLabel): SectionLabel {
  if (/\breal estate\b/i.test(line)) return "Real Estate";
  if (/\binvestments?\b/i.test(line)) return "Investments";
  if (/\bmortgages?\b/i.test(line)) return "Mortgages";
  return fallback;
}

function amountFromToken(token: string): number | null {
  const cleaned = token.replace(/\$/g, "").trim();
  if (!cleaned || cleaned === "-") return null;
  const value = parsePdfAmount(cleaned);
  return Number.isFinite(value) ? Math.abs(value) : null;
}

function extractMoneyTokens(text: string): number[] {
  const amounts: number[] = [];
  for (const match of text.matchAll(/(?:\(\s*\$?\s*[\d,]+(?:\.\d{1,2})?\s*\)|\$?\s*[\d,]+(?:\.\d{1,2})?|-)/g)) {
    const following = text.slice((match.index ?? 0) + match[0].length);
    if (/^\s*%/.test(following)) continue;
    const amount = amountFromToken(match[0]);
    if (amount !== null) amounts.push(amount);
  }
  return amounts;
}

function parseStatementRow(line: string, context: SectionContext, sectionLabel: SectionLabel): ParsedItem | null {
  const firstCurrency = line.indexOf("$");
  const percentMatch = line.match(/\d+(?:\.\d+)?%/);
  const firstFormattedAmount = line.search(/\b\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?\b/);
  const labelEndIndex = [firstCurrency, percentMatch?.index ?? -1]
    .concat(firstCurrency < 0 && !percentMatch ? [firstFormattedAmount] : [])
    .filter(index => index >= 0)
    .sort((a, b) => a - b)[0];

  if (labelEndIndex === undefined || labelEndIndex <= 0) return null;

  const label = line.slice(0, labelEndIndex).trim().replace(/[\-_:($\s]+$/, "").trim();
  if (!label || SKIP_LINE_RE.test(label)) return null;

  const valueStartIndex = firstCurrency >= 0
    ? firstCurrency
    : percentMatch?.index !== undefined
      ? percentMatch.index + percentMatch[0].length
      : labelEndIndex;
  const values = extractMoneyTokens(line.slice(valueStartIndex));
  if (values.length === 0) return null;

  const currentValue = values.length > 1 ? values[values.length - 1] : values[0];
  const priorValue = values.length > 1 ? values[0] : undefined;
  const fairMarketValue = values.length >= 5 ? values[1] : undefined;
  const propertyMortgage = values.length >= 5 ? values[2] : undefined;
  const netValue = values.length >= 5 ? values[3] : undefined;
  if (Math.abs(currentValue) < MIN_AMOUNT && (priorValue === undefined || Math.abs(priorValue) < MIN_AMOUNT)) return null;

  const type: "asset" | "liability" = context === "liability" ? "liability" : "asset";
  const category = ACCOUNT_LABEL_RE.test(label)
    ? accountCategory(label, sectionLabel)
    : sectionLabel === "Mortgages"
      ? "Mortgages"
      : sectionLabel === "Other"
        ? inferCategory(label)
        : sectionLabel;

  return {
    tempId: tempId(),
    name: label,
    category,
    type,
    amount: currentValue,
    priorValue,
    changeAmount: priorValue === undefined ? undefined : currentValue - priorValue,
    percentInterest: percentMatch?.[0],
    fairMarketValue,
    propertyMortgage,
    netValue,
    notes: "",
    needsReview: true,
    reviewReason: "Extracted from PDF statement table - verify column mapping and values",
    confidenceScore: ACCOUNT_LABEL_RE.test(label) ? accountConfidence(label) : 0.78,
    sourceTextSnippet: line.slice(0, 180),
  };
}

const ACCOUNT_LABEL_RE =
  /\b(?:(?:CAD|USD|US|U\.S\.)\s+(?:margin|cash|rrif|rrsp|spousal\s+rrsp|tfsa|resp|fhsa|lira|rif|investment|portfolio|brokerage)|(?:margin|cash|rrif|rrsp|spousal\s+rrsp|tfsa|resp|fhsa|lira|rif|investment|portfolio|brokerage)\s+(?:CAD|USD|US|U\.S\.))\b/i;

const NATIONAL_BANK_ACCOUNT_LABEL_RE =
  /\b(?:(?:CAD|USD|US|U\.S\.)\s+(?:margin|cash|rrif|rrsp|spousal\s+rrsp|tfsa|resp|fhsa|lira|rif)(?:\s*\(\s*CAD\s+equivalent\s*\))?|(?:margin|cash|rrif|rrsp|spousal\s+rrsp|tfsa|resp|fhsa|lira|rif)\s+(?:account\s+)?(?:CAD|USD|US|U\.S\.))\b(?:\s+account)?/gi;

function normalizeNationalBankText(rawText: string): string {
  return rawText
    .replace(/\u00a0/g, " ")
    .replace(/\bU\s*[.\-]?\s*S\s*[.\-]?\b/gi, "USD")
    .replace(/\bU\s*S\s*D\b/gi, "USD")
    .replace(/\bC\s*A\s*D\b/gi, "CAD")
    .replace(/\bCAD(?=(?:Margin|Cash|RRIF|RRSP|TFSA|RESP|FHSA|LIRA|RIF)\b)/gi, "CAD ")
    .replace(/\bUSD(?=(?:Margin|Cash|RRIF|RRSP|TFSA|RESP|FHSA|LIRA|RIF)\b)/gi, "USD ")
    .replace(/([A-Za-z)])(?=\$?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?\b)/g, "$1 ")
    .replace(/([A-Za-z)])(?=\$?\d{4,}\.\d{1,2}\b)/g, "$1 ")
    .replace(/([A-Za-z)])(?=\$?\d{1,3}(?:\s+\d{3})+(?:[.,]\d{1,2})?\b)/g, "$1 ")
    .replace(/(\d)(?=(?:CAD|USD)\b)/gi, "$1 ")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function cleanAccountLabel(label: string): string {
  const cleaned = cleanLine(label)
    .replace(/\bU\.S\.\b/gi, "USD")
    .replace(/\bUS\s+/gi, "USD ")
    .replace(/\s+account\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();

  return cleaned
    .replace(/\bcad\b/gi, "CAD")
    .replace(/\busd\b/gi, "USD")
    .replace(/\brrif\b/gi, "RRIF")
    .replace(/\brrsp\b/gi, "RRSP")
    .replace(/\btfsa\b/gi, "TFSA")
    .replace(/\bresp\b/gi, "RESP")
    .replace(/\bfhsa\b/gi, "FHSA")
    .replace(/\blira\b/gi, "LIRA")
    .replace(/\brif\b/gi, "RIF")
    .replace(/\bmargin\b/gi, "Margin")
    .replace(/\bcash\b/gi, "Cash")
    .replace(/\(\s*CAD\s+equivalent\s*\)/gi, "(CAD equivalent)");
}

function extractBalanceAmounts(text: string): number[] {
  const amounts: number[] = [];
  for (const match of text.matchAll(/(?:\(\s*\$?\s*(?:\d{1,3}(?:[,\s]\d{3})+|\d+)(?:[.,]\d{1,2})?\s*\)|\$?\s*(?:\d{1,3}(?:[,\s]\d{3})+|\d+)(?:[.,]\d{1,2})?|-)/g)) {
    const raw = match[0].trim();
    if (raw === "-") continue;
    if (!/[,$()\s]|\.\d{1,2}\b|,\d{1,2}\b/.test(raw)) continue;
    const normalized = normalizeOcrAmount(raw);
    const amount = amountFromToken(normalized);
    if (amount !== null && Math.abs(amount) >= MIN_AMOUNT) amounts.push(amount);
  }
  return amounts;
}

function normalizeOcrAmount(raw: string): string {
  const negative = /^\s*\(/.test(raw);
  let value = raw
    .replace(/[()$]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (/\d\s+\d{3}(?:\s+\d{3})*(?:[.,]\d{1,2})?$/.test(value)) {
    value = value.replace(/\s+/g, ",").replace(/,(\d{1,2})$/, ".$1");
  } else if (/^\d{1,3}(?:\s+\d{3})+\s+\d{2}$/.test(value)) {
    const parts = value.split(/\s+/);
    const cents = parts.pop();
    value = `${parts.join(",")}.${cents}`;
  } else {
    value = value.replace(/\s+/g, "");
  }

  if (/^\d+,\d{2}$/.test(value)) value = value.replace(",", ".");
  return negative ? `(${value})` : value;
}

function parsedItemFromNationalBankAccount(label: string, amount: number, segment: string, context: SectionContext, sectionLabel: SectionLabel): ParsedItem {
  const name = cleanAccountLabel(label);
  const type: "asset" | "liability" = context === "liability" ? "liability" : "asset";
  return {
    tempId: tempId(),
    name,
    category: accountCategory(name, sectionLabel),
    type,
    amount,
    priorValue: undefined,
    changeAmount: undefined,
    notes: "",
    needsReview: false,
    reviewReason: "Extracted from National Bank account summary.",
    confidenceScore: accountConfidence(name),
    sourceTextSnippet: `${name} ${segment}`.slice(0, 180),
  };
}

function parseNationalBankAccountSummary(rawText: string, context: SectionContext, sectionLabel: SectionLabel): ParsedItem[] {
  const text = normalizeNationalBankText(rawText);
  const labelMatches = Array.from(text.matchAll(NATIONAL_BANK_ACCOUNT_LABEL_RE))
    .map((match) => ({
      raw: match[0],
      index: match.index ?? -1,
    }))
    .filter((match) => match.index >= 0);

  if (labelMatches.length === 0) return [];

  const items: ParsedItem[] = [];
  const seen = new Set<string>();

  for (let index = 0; index < labelMatches.length; index += 1) {
    const match = labelMatches[index];
    let rawLabel = match.raw;
    const nextMatch = labelMatches[index + 1];
    let segmentStart = match.index + rawLabel.length;
    const trailingCadEquivalent = text.slice(segmentStart).match(/^\s*\(\s*CAD\s+equivalent\s*\)/i);
    if (trailingCadEquivalent) {
      rawLabel = `${rawLabel}${trailingCadEquivalent[0]}`;
      segmentStart += trailingCadEquivalent[0].length;
    }
    const label = cleanAccountLabel(rawLabel);
    const segmentEnd = nextMatch?.index ?? Math.min(text.length, segmentStart + 260);
    const segment = text.slice(segmentStart, segmentEnd);
    const values = extractBalanceAmounts(segment);
    if (values.length === 0) continue;

    const amount = values[values.length - 1];
    const key = `${label.toLowerCase()}::${amount}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(parsedItemFromNationalBankAccount(label, amount, segment, context, sectionLabel));
  }

  return items;
}

function countAccountLabels(text: string): number {
  return Array.from(normalizeNationalBankText(text).matchAll(NATIONAL_BANK_ACCOUNT_LABEL_RE)).length;
}

function mergeParsedItems(primary: ParsedItem[], secondary: ParsedItem[]): ParsedItem[] {
  const merged: ParsedItem[] = [];
  const seen = new Set<string>();
  for (const item of [...primary, ...secondary]) {
    const key = `${item.name.trim().toLowerCase()}::${Number(item.amount).toFixed(2)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged;
}

function hasMoney(line: string): boolean {
  return extractMoneyTokens(line).length > 0;
}

function looksLikeAmountOnlyLine(line: string): boolean {
  if (!hasMoney(line)) return false;
  const withoutMoney = line
    .replace(/(?:\(\s*\$?\s*[\d,]+(?:\.\d{1,2})?\s*\)|\$?\s*[\d,]+(?:\.\d{1,2})?|-)/g, "")
    .replace(/\b(CAD|USD|US)\b/gi, "")
    .replace(/[,$().\s]/g, "");
  return withoutMoney.length === 0;
}

function looksLikeAccountLabel(line: string): boolean {
  if (hasMoney(line) || SKIP_LINE_RE.test(line)) return false;
  if (/^(account|market value|book value|current period|previous period|currency|description)\b/i.test(line)) return false;
  return ACCOUNT_LABEL_RE.test(line);
}

function accountCategory(label: string, fallback: SectionLabel): string {
  if (/\b(rrif|rrsp|spousal rrsp|tfsa|resp|fhsa|lira|rif)\b/i.test(label)) {
    return "Registered investments";
  }
  if (/\bmargin|cash|non-registered|brokerage|portfolio\b/i.test(label)) {
    return "Non-registered investments";
  }
  return fallback === "Other" ? inferCategory(label) : fallback;
}

function accountConfidence(label: string): number {
  if (/\b(?:usd|u\.s\.)\s+margin\b/i.test(label)) return 0.97;
  if (ACCOUNT_LABEL_RE.test(label)) return 0.99;
  return 0.8;
}

function parsedItemFromSplitAccount(label: string, amountLine: string, context: SectionContext, sectionLabel: SectionLabel): ParsedItem | null {
  const values = extractMoneyTokens(amountLine);
  if (values.length === 0) return null;
  const currentValue = values[values.length - 1];
  const priorValue = values.length > 1 ? values[0] : undefined;
  if (Math.abs(currentValue) < MIN_AMOUNT && (priorValue === undefined || Math.abs(priorValue) < MIN_AMOUNT)) return null;

  const type: "asset" | "liability" = context === "liability" ? "liability" : "asset";
  const name = label.replace(/\s+/g, " ").trim();
  return {
    tempId: tempId(),
    name,
    category: accountCategory(name, sectionLabel),
    type,
    amount: currentValue,
    priorValue,
    changeAmount: priorValue === undefined ? undefined : currentValue - priorValue,
    notes: "",
    needsReview: false,
    reviewReason: "Extracted from National Bank-style statement table.",
    confidenceScore: accountConfidence(name),
    sourceTextSnippet: `${name} ${amountLine}`.slice(0, 180),
  };
}

// ── Shared text → financial items parser ──────────────────────────────────────

export interface TextParseResult {
  items: ParsedItem[];
  totalRows: number;
  skippedRows: number;
  warnings: string[];
}

/**
 * Parse a multi-line text string extracted from a PDF or OCR pass into
 * a list of ParsedItems.  Used by both the PDF text path and the OCR path.
 */
export function parseFinancialText(rawText: string): TextParseResult {
  const items: ParsedItem[] = [];
  const nationalBankItems = parseNationalBankAccountSummary(rawText, "asset", "Investments");
  let totalRows = 0;
  let skippedRows = 0;
  const warnings: string[] = [];
  let context: SectionContext = "unknown";
  let sectionLabel: SectionLabel = "Other";
  let pendingAccountLabel: string | null = null;

  for (const rawLine of rawText.split(/\n/)) {
    const line = cleanLine(rawLine);
    if (line.length < MIN_LINE_LENGTH) continue;
    totalRows++;

    // Section header detection — no amount on the same line
    if (ASSET_SECTION_RE.test(line) && !AMOUNT_RE.test(line)) {
      context = /liabilit/i.test(line) ? "liability" : "asset";
      sectionLabel = inferSectionLabel(line, sectionLabel);
      pendingAccountLabel = null;
      skippedRows++;
      continue;
    }
    if (LIABILITY_SECTION_RE.test(line) && !AMOUNT_RE.test(line)) {
      context = "liability";
      sectionLabel = inferSectionLabel(line, sectionLabel);
      pendingAccountLabel = null;
      skippedRows++;
      continue;
    }

    // Skip total / summary rows
    if (SKIP_LINE_RE.test(line)) { pendingAccountLabel = null; skippedRows++; continue; }

    if (pendingAccountLabel && looksLikeAmountOnlyLine(line)) {
      const splitItem = parsedItemFromSplitAccount(pendingAccountLabel, line, context, sectionLabel);
      pendingAccountLabel = null;
      if (splitItem) {
        items.push(splitItem);
        continue;
      }
    }

    const statementRow = parseStatementRow(line, context, sectionLabel);
    if (statementRow) {
      pendingAccountLabel = null;
      const lineHasMultipleAccountLabels = countAccountLabels(line) > 1;
      if (!lineHasMultipleAccountLabels) items.push(statementRow);
      continue;
    }

    if (looksLikeAccountLabel(line)) {
      pendingAccountLabel = line;
      skippedRows++;
      continue;
    }

    const match = AMOUNT_RE.exec(line);
    if (!match) { skippedRows++; continue; }

    const amount = matchToAmount(match);
    if (isNaN(amount) || Math.abs(amount) < MIN_AMOUNT) { skippedRows++; continue; }

    const label = extractLabel(line, match);
    if (!label) { skippedRows++; continue; }

    const isNegative = amount < 0;
    const type: "asset" | "liability" =
      context !== "unknown" ? context
      : isNegative           ? "liability"
      :                        classifyLabel(label);

    const category = inferCategory(
      label + " " + (context === "liability" ? "liability loan" : "")
    );

    const absAmount = Math.abs(amount);
    const amountReview = absAmount === 0
      ? "Amount is zero — enter the correct value"
      : absAmount > 5_000_000
        ? "Unusually large amount — double-check"
        : "Extracted from PDF — verify amount and type";

    // PDF extraction is always approximate — set a moderate confidence
    const confidenceScore = absAmount === 0 ? 0.3
      : absAmount > 5_000_000               ? 0.5
      : context !== "unknown"               ? 0.75
      :                                       0.65;

    items.push({
      tempId: tempId(),
      name: label,
      category,
      type,
      amount: absAmount,
      notes: "",
      needsReview: true,
      reviewReason: amountReview,
      confidenceScore,
      sourceTextSnippet: line.slice(0, 120),
    });
  }

  const mergedItems = mergeParsedItems(nationalBankItems, items);

  if (mergedItems.length === 0) {
    warnings.push(
      "No financial line items were detected. " +
      "The format may not be supported — you can add items manually below."
    );
  } else {
    warnings.push(
      `${mergedItems.length} item${mergedItems.length === 1 ? "" : "s"} extracted. ` +
      "Please review each amount and type carefully before importing."
    );
  }

  return { items: mergedItems, totalRows, skippedRows, warnings };
}

// ── Raw text extraction (for AI pipeline) ─────────────────────────────────────

/**
 * Extract the raw text content of a PDF (embedded text first, OCR fallback)
 * without running the financial parser. Returns an empty string when no text
 * can be retrieved. Used by the AI extraction pipeline.
 */
export async function extractPdfText(buf: Buffer): Promise<string> {
  try {
    const result = await extractPdfTextWithPdfJs(buf);
    const text = (result.text ?? "").replace(/\s+/g, " ").trim();
    if (text.length >= 20) return text;
    // Scanned PDF — fall through to OCR
    const ocrText = await ocrScannedPdfBuffer(buf, result.pageCount ?? 1);
    return ocrText.replace(/\s+/g, " ").trim();
  } catch {
    return "";
  }
}

// ── Main export ───────────────────────────────────────────────────────────────

export interface PdfParseResult extends Omit<ParseResult, "columns" | "headers"> {
  pageCount: number;
  /** True when the PDF had no embedded text AND OCR also found nothing. */
  imageOnly: boolean;
  /** Set when items came from OCR rather than embedded text. */
  ocrUsed?: boolean;
}

export async function parsePDFBuffer(buf: Buffer): Promise<PdfParseResult> {
  const warnings: string[] = [];
  let pageCount = 1;

  // ── 1. Try embedded text extraction ─────────────────────────────────────
  let rawText = "";
  let extractionFailed = false;

  try {
    const result = await extractPdfTextWithPdfJs(buf);
    rawText = result.text ?? "";
    pageCount = result.pageCount ?? 1;
  } catch (err: any) {
    extractionFailed = true;
    warnings.push(`PDF text extraction error: ${err?.message ?? "unknown error"}`);
  }

  const strippedText = rawText.replace(/\s+/g, " ").trim();
  const hasEmbeddedText = !extractionFailed && strippedText.length >= 20;

  // ── 2. If no embedded text → try OCR ─────────────────────────────────────
  if (!hasEmbeddedText) {
    try {
      const ocrText = await ocrScannedPdfBuffer(buf, pageCount);
      const ocrStripped = ocrText.replace(/\s+/g, " ").trim();

      if (ocrStripped.length >= 20) {
        const parsed = parseFinancialText(ocrText);
        return {
          pageCount,
          imageOnly: false,
          ocrUsed: true,
          items: parsed.items,
          warnings: [
            "This PDF was scanned — text was recognized via OCR. " +
            "OCR accuracy depends on scan quality; please review all values carefully.",
            ...parsed.warnings,
          ],
          totalRows: parsed.totalRows,
          skippedRows: parsed.skippedRows,
        };
      }
    } catch (ocrErr: any) {
      warnings.push(`OCR failed: ${ocrErr?.message ?? "unknown error"}`);
    }

    // Both text extraction and OCR yielded nothing
    return {
      pageCount,
      imageOnly: true,
      items: [],
      warnings: [
        ...warnings,
        "This PDF appears to be a low-quality scan or image-only file — " +
        "neither text extraction nor OCR found readable content. " +
        "Try a CSV or XLSX export from your financial institution instead.",
      ],
      totalRows: 0,
      skippedRows: 0,
    };
  }

  // ── 3. Parse embedded text ────────────────────────────────────────────────
  const parsed = parseFinancialText(rawText);
  return {
    pageCount,
    imageOnly: false,
    items: parsed.items,
    warnings: parsed.warnings,
    totalRows: parsed.totalRows,
    skippedRows: parsed.skippedRows,
  };
}
