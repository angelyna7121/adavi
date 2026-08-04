import { createRequire } from "module";
import type { ParsedItem, ParseResult } from "./csvParser";
import { classifyLabel, inferCategoryExported as inferCategory, parseAmount } from "./csvParser";
import { ocrScannedPdfBuffer } from "./ocrParser";

const require = createRequire(import.meta.url);
type PdfParseFunction = (data: Buffer) => Promise<{ text?: string; numpages?: number }>;
let pdfParse: PdfParseFunction | null = null;

function getPdfParse(): PdfParseFunction {
  if (!pdfParse) {
    const loaded = require("pdf-parse");
    pdfParse = (typeof loaded === "function" ? loaded : loaded.default) as PdfParseFunction;
  }
  if (typeof pdfParse !== "function") {
    throw new Error("Node-compatible pdf-parse API is unavailable.");
  }
  return pdfParse;
}

const AMOUNT_RE = /(?<!\d)(?:\(\s*\$?\s*([\d,]+(?:\.\d{1,2})?)\s*\)|(-?\$?\s*[\d,]+(?:\.\d{1,2})?))\s*(?:CAD|USD)?(?!\d)/g;
const SECTION_RE = /^(assets?|liabilities|investments?|real estate|mortgages?|loans?|cash|bank accounts?|credit cards?)$/i;
const TOTAL_RE = /^(total|subtotal|grand total|net worth)\b/i;

type SectionContext = "asset" | "liability" | "unknown";

function tempId(): string {
  return Math.random().toString(36).slice(2, 10);
}

function cleanLine(raw: string): string {
  return raw.replace(/[\t\f\r]+/g, " ").replace(/\s{2,}/g, " ").trim();
}

function amountFromMatch(match: RegExpExecArray): number {
  const raw = match[1] ? `(${match[1]})` : match[2] ?? "";
  return parseAmount(raw);
}

function labelBeforeAmount(line: string, match: RegExpExecArray): string {
  return line.slice(0, match.index).replace(/[.\-_:]+$/, "").trim();
}

function contextFromSection(line: string, current: SectionContext): SectionContext {
  if (/liabilit|mortgage|loan|credit card/i.test(line)) return "liability";
  if (/asset|investment|real estate|cash|bank/i.test(line)) return "asset";
  return current;
}

export interface TextParseResult {
  items: ParsedItem[];
  totalRows: number;
  skippedRows: number;
  warnings: string[];
}

export function parseFinancialText(rawText: string): TextParseResult {
  const items: ParsedItem[] = [];
  const warnings: string[] = [];
  let totalRows = 0;
  let skippedRows = 0;
  let context: SectionContext = "unknown";

  for (const rawLine of rawText.split(/\n/)) {
    const line = cleanLine(rawLine);
    if (line.length < 4) continue;
    totalRows++;

    if (SECTION_RE.test(line) && !/\d/.test(line)) {
      context = contextFromSection(line, context);
      skippedRows++;
      continue;
    }
    if (TOTAL_RE.test(line)) {
      skippedRows++;
      continue;
    }

    const matches = [...line.matchAll(AMOUNT_RE)] as RegExpExecArray[];
    if (!matches.length) {
      skippedRows++;
      continue;
    }

    const currentMatch = matches[matches.length - 1];
    const amount = amountFromMatch(currentMatch);
    if (!Number.isFinite(amount)) {
      skippedRows++;
      continue;
    }

    const label = labelBeforeAmount(line, matches[0]);
    if (!label) {
      skippedRows++;
      continue;
    }

    const type = context !== "unknown" ? context : classifyLabel(label);
    const absAmount = Math.abs(Math.round(amount));
    items.push({
      tempId: tempId(),
      name: label,
      category: inferCategory(`${label} ${type}`),
      type,
      amount: absAmount,
      notes: "",
      needsReview: true,
      reviewReason: "Extracted from PDF text. Review amount and classification.",
      confidenceScore: context === "unknown" ? 0.62 : 0.72,
      sourceTextSnippet: line.slice(0, 160),
    });
  }

  warnings.push(items.length > 0
    ? `${items.length} financial row${items.length === 1 ? "" : "s"} extracted. Review before saving.`
    : "No valid financial balances were detected in the PDF text.");

  return { items, totalRows, skippedRows, warnings };
}

export async function extractPdfText(buf: Buffer): Promise<string> {
  try {
    const result = await getPdfParse()(buf);
    const text = (result.text ?? "").trim();
    if (text.length >= 20) return text;
    const ocrText = await ocrScannedPdfBuffer(buf, result.numpages ?? 1).catch(() => "");
    return ocrText.trim();
  } catch {
    return "";
  }
}

export interface PdfParseResult extends Omit<ParseResult, "columns" | "headers"> {
  pageCount: number;
  imageOnly: boolean;
  ocrUsed?: boolean;
}

export async function parsePDFBuffer(buf: Buffer): Promise<PdfParseResult> {
  const warnings: string[] = [];
  let pageCount = 1;
  let text = "";

  try {
    const result = await getPdfParse()(buf);
    text = result.text ?? "";
    pageCount = result.numpages ?? 1;
  } catch (error) {
    warnings.push(`PDF text extraction error: ${error instanceof Error ? error.message : "unknown error"}`);
  }

  if (text.replace(/\s+/g, " ").trim().length < 20) {
    const ocrText = await ocrScannedPdfBuffer(buf, pageCount).catch((error) => {
      warnings.push(`OCR fallback failed: ${error instanceof Error ? error.message : "unknown error"}`);
      return "";
    });
    if (ocrText.replace(/\s+/g, " ").trim().length >= 20) {
      const parsed = parseFinancialText(ocrText);
      return {
        pageCount,
        imageOnly: false,
        ocrUsed: true,
        items: parsed.items,
        warnings: ["This scanned PDF was read with OCR. Review values carefully.", ...warnings, ...parsed.warnings],
        totalRows: parsed.totalRows,
        skippedRows: parsed.skippedRows,
      };
    }
    return {
      pageCount,
      imageOnly: true,
      items: [],
      warnings: [...warnings, "No valid financial balances were detected. OCR did not return usable text."],
      totalRows: 0,
      skippedRows: 0,
    };
  }

  const parsed = parseFinancialText(text);
  return {
    pageCount,
    imageOnly: false,
    items: parsed.items,
    warnings: [...warnings, ...parsed.warnings],
    totalRows: parsed.totalRows,
    skippedRows: parsed.skippedRows,
  };
}
