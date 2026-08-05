import { createRequire } from "module";
import path from "path";
import { parseCSVBuffer, parseXLSXBuffer, type ParsedItem } from "./csvParser";
import { parsePDFBuffer, parseFinancialText } from "./pdfParser";
import { ocrImageBuffer } from "./ocrParser";

const require = createRequire(path.join(process.cwd(), "package.json"));

export type NetWorthKind = "asset" | "liability";
export type NetWorthTreatment = "included" | "already_included" | "disclosed_only" | "review_required";

export interface ExtractedNetWorthRow {
  id: string;
  include: boolean;
  owner: string;
  category: string;
  institution: string;
  account: string;
  description: string;
  currentValue: number;
  previousValue: number | null;
  kind: NetWorthKind;
  source: string;
  currency: string;
  cadEquivalent: number | null;
  statementDate: string | null;
  treatment: NetWorthTreatment;
  confidence: number;
  warnings: string[];
}

export interface ExtractedNetWorthColumn {
  key: keyof ExtractedNetWorthRow | string;
  label: string;
  semanticField?: string;
}

export interface NetWorthFileExtraction {
  filename: string;
  fileSize: number;
  fileType: string;
  status: "success" | "failed";
  rowCount: number;
  warnings: string[];
  error?: string;
}

export interface NetWorthExtractionResult {
  rows: ExtractedNetWorthRow[];
  columns: ExtractedNetWorthColumn[];
  files: NetWorthFileExtraction[];
  warnings: string[];
  extractedTextAvailable: boolean;
}

export const EXTRACTION_FAILURE_MESSAGE =
  "We could not extract financial balances from this document. Please review the file or enter the values manually.";

const DEFAULT_COLUMNS: ExtractedNetWorthColumn[] = [
  { key: "include", label: "Include", semanticField: "Include" },
  { key: "owner", label: "Owner", semanticField: "Owner" },
  { key: "category", label: "Category", semanticField: "Category" },
  { key: "institution", label: "Institution/account", semanticField: "Institution" },
  { key: "description", label: "Description", semanticField: "Description" },
  { key: "currentValue", label: "Current value", semanticField: "Current Period Value" },
  { key: "previousValue", label: "Previous value", semanticField: "Prior Period Value" },
  { key: "kind", label: "Asset/liability", semanticField: "Source" },
  { key: "source", label: "Source", semanticField: "Source" },
  { key: "treatment", label: "Treatment", semanticField: "Treatment" },
  { key: "confidence", label: "Confidence", semanticField: "Confidence" },
];

const CATEGORY_FROM_TEXT: Array<{ category: string; words: string[] }> = [
  { category: "Bank Accounts", words: ["chequing", "checking", "savings", "cash", "deposit"] },
  { category: "Investments", words: ["investment", "portfolio", "equity", "rrsp", "tfsa", "resp", "gic", "fund"] },
  { category: "Real Estate", words: ["real estate", "property", "home", "condo", "house", "land"] },
  { category: "Vehicles", words: ["vehicle", "auto", "car", "truck"] },
  { category: "Mortgages", words: ["mortgage"] },
  { category: "Credit Cards", words: ["credit card", "visa", "mastercard", "amex"] },
  { category: "Loans & Lines of Credit", words: ["loan", "line of credit", "loc", "heloc"] },
  { category: "Taxes Owing", words: ["tax", "cra"] },
];

const LIABILITY_WORDS = ["mortgage", "loan", "credit card", "liability", "payable", "owing", "debt", "line of credit", "loc", "heloc"];

function makeId(prefix = "nw") {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export function parseMoney(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  let raw = String(value).trim();
  if (!raw) return null;
  if (/^(n\/a|na|null|nil|--?)$/i.test(raw)) return null;

  const negative = /^\(.*\)$/.test(raw) || /^-/.test(raw);
  raw = raw
    .replace(/[()]/g, "")
    .replace(/\b(CAD|USD|EUR|GBP)\b/gi, "")
    .replace(/[$,\s]/g, "");

  if (!/^\d+(\.\d+)?$/.test(raw)) return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return null;
  return Math.round((negative ? -parsed : parsed) * 100) / 100;
}

function inferCategory(text: string) {
  const lowered = text.toLowerCase();
  return CATEGORY_FROM_TEXT.find(({ words }) => words.some((word) => lowered.includes(word)))?.category ?? "Other";
}

function inferKind(text: string, amount: number): NetWorthKind {
  const lowered = text.toLowerCase();
  if (LIABILITY_WORDS.some((word) => lowered.includes(word))) return "liability";
  if (amount < 0) return "liability";
  return "asset";
}

function validExtractedRow(row: ExtractedNetWorthRow): boolean {
  const hasLabel = !!(row.description.trim() || row.account.trim());
  return hasLabel && Number.isFinite(row.currentValue);
}

function normalizeParsedItem(item: ParsedItem, source: string, currency: string, owner: string): ExtractedNetWorthRow | null {
  const currentValue = Number(item.amount);
  const description = String(item.name ?? "").trim();
  if (!description || !Number.isFinite(currentValue)) return null;
  const kind = item.type === "liability" ? "liability" : "asset";
  const previousValue = typeof item.priorValue === "number" && Number.isFinite(item.priorValue)
    ? Math.abs(item.priorValue)
    : null;
  return {
    id: item.tempId || makeId(),
    include: true,
    owner,
    category: item.category || inferCategory(description),
    institution: "",
    account: description,
    description,
    currentValue: Math.abs(currentValue),
    previousValue,
    kind,
    source,
    currency,
    cadEquivalent: currency === "CAD" ? Math.abs(currentValue) : null,
    statementDate: null,
    treatment: item.needsReview ? "review_required" : "included",
    confidence: item.confidenceScore ?? 0.7,
    warnings: [item.reviewReason].filter(Boolean) as string[],
  };
}

function splitTableLine(line: string): string[] {
  const trimmed = line.replace(/\t/g, "  ").trim();
  if (!trimmed) return [];
  const spaced = trimmed.split(/\s{2,}/).map((part) => part.trim()).filter(Boolean);
  if (spaced.length > 1) return spaced;
  return [trimmed];
}

function parseTextRows(text: string, source: string, currency: string, owner: string): ExtractedNetWorthRow[] {
  const rows: ExtractedNetWorthRow[] = [];
  let category = "Other";
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

  for (const line of lines) {
    const upper = line.toUpperCase();
    if (/^(ASSETS?|LIABILITIES|INVESTMENTS|REAL ESTATE|MORTGAGES|CASH|LOANS?|CREDIT CARDS?|NET WORTH)\b/.test(upper) && !/\d/.test(line)) {
      category = upper.includes("MORTGAGE") || upper.includes("LIABILIT") || upper.includes("LOAN") ? "Mortgages" : inferCategory(line);
      continue;
    }
    if (/^(TOTAL|SUBTOTAL|NET WORTH)\b/i.test(line)) continue;

    const parts = splitTableLine(line);
    const moneyCells = parts.map((part, index) => ({ index, value: parseMoney(part), raw: part })).filter((part) => part.value !== null);
    if (!moneyCells.length) continue;

    const current = moneyCells[moneyCells.length - 1];
    const previous = moneyCells.length > 1 ? moneyCells[moneyCells.length - 2] : null;
    const firstMoneyIndex = moneyCells[0].index;
    const description = parts.slice(0, firstMoneyIndex).join(" ").replace(/\s+/g, " ").trim();
    if (!description) continue;

    const amount = current.value as number;
    const row: ExtractedNetWorthRow = {
      id: makeId(),
      include: true,
      owner,
      category: category === "Other" ? inferCategory(description) : category,
      institution: "",
      account: "",
      description,
      currentValue: Math.abs(amount),
      previousValue: previous?.value === undefined ? null : Math.abs(previous.value as number),
      kind: inferKind(`${category} ${description}`, amount),
      source,
      currency,
      cadEquivalent: currency === "CAD" ? Math.abs(amount) : null,
      statementDate: null,
      treatment: "review_required",
      confidence: 0.58,
      warnings: ["Extracted from unstructured text. Review before saving."],
    };
    if (validExtractedRow(row)) rows.push(row);
  }
  return rows;
}

async function extractSpreadsheetText(buffer: Buffer): Promise<string> {
  const XLSX = require("xlsx") as typeof import("xlsx");
  const wb = XLSX.read(buffer, { type: "buffer", cellDates: false });
  return wb.SheetNames.map((name) => XLSX.utils.sheet_to_csv(wb.Sheets[name])).join("\n");
}

export async function parseNetWorthFile(file: Express.Multer.File, metadata?: { owner?: string; currency?: string }): Promise<NetWorthExtractionResult> {
  const fileType = (file.originalname.split(".").pop() || file.mimetype || "").toLowerCase();
  const currency = metadata?.currency || "CAD";
  const owner = metadata?.owner || "Primary Investor";
  const warnings: string[] = [];
  let rows: ExtractedNetWorthRow[] = [];
  let extractedTextAvailable = false;

  try {
    if (fileType === "csv") {
      const parsed = parseCSVBuffer(file.buffer);
      rows = parsed.items.map((item) => normalizeParsedItem(item, file.originalname, currency, owner)).filter(Boolean) as ExtractedNetWorthRow[];
      warnings.push(...parsed.warnings);
      extractedTextAvailable = file.buffer.toString("utf-8").trim().length > 0;
    } else if (fileType === "xlsx" || fileType === "xls") {
      const parsed = parseXLSXBuffer(file.buffer);
      rows = parsed.items.map((item) => normalizeParsedItem(item, file.originalname, currency, owner)).filter(Boolean) as ExtractedNetWorthRow[];
      warnings.push(...parsed.warnings);
      extractedTextAvailable = (await extractSpreadsheetText(file.buffer)).trim().length > 0;
    } else if (fileType === "pdf") {
      const parsed = await parsePDFBuffer(file.buffer);
      rows = parsed.items.map((item) => normalizeParsedItem(item, file.originalname, currency, owner)).filter(Boolean) as ExtractedNetWorthRow[];
      warnings.push(...parsed.warnings);
      extractedTextAvailable = !parsed.imageOnly;
    } else if (fileType === "png" || fileType === "jpg" || fileType === "jpeg") {
      const text = await ocrImageBuffer(file.buffer);
      extractedTextAvailable = text.trim().length > 0;
      const parsed = parseFinancialText(text);
      rows = parsed.items.map((item) => normalizeParsedItem(item, file.originalname, currency, owner)).filter(Boolean) as ExtractedNetWorthRow[];
      warnings.push(...parsed.warnings);
      if (rows.length === 0) {
        rows = parseTextRows(text, file.originalname, currency, owner);
      }
    } else {
      throw new Error("Unsupported file type.");
    }
  } catch (error) {
    return {
      rows: [],
      columns: DEFAULT_COLUMNS,
      warnings: [EXTRACTION_FAILURE_MESSAGE],
      extractedTextAvailable,
      files: [{
        filename: file.originalname,
        fileSize: file.size,
        fileType,
        status: "failed",
        rowCount: 0,
        warnings,
        error: error instanceof Error ? error.message : EXTRACTION_FAILURE_MESSAGE,
      }],
    };
  }

  rows = rows.filter(validExtractedRow);
  const success = rows.length > 0;
  return {
    rows,
    columns: DEFAULT_COLUMNS,
    warnings: success ? warnings : [EXTRACTION_FAILURE_MESSAGE, ...warnings],
    extractedTextAvailable,
    files: [{
      filename: file.originalname,
      fileSize: file.size,
      fileType,
      status: success ? "success" : "failed",
      rowCount: rows.length,
      warnings,
      error: success ? undefined : EXTRACTION_FAILURE_MESSAGE,
    }],
  };
}

export function validateNetWorthRows(rows: ExtractedNetWorthRow[]): ExtractedNetWorthRow[] {
  return rows.filter(validExtractedRow);
}
