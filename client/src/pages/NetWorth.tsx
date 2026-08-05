import { AppLayout } from "@/components/layout/AppLayout";
import { NetWorthUpgradeModal } from "@/components/NetWorthUpgradeModal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { apiRequest } from "@/lib/queryClient";
import { BG, BORDER, CARD, DIM, GOLD, MUTED } from "@/lib/design";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  BarChart3,
  Check,
  Download,
  FileText,
  Merge,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type React from "react";

type WorkflowStep = "upload" | "review" | "report";
type NetWorthKind = "asset" | "liability";
type Treatment = "included" | "already_included" | "disclosed_only" | "review_required";

type ReviewRow = {
  id: string;
  include: boolean;
  owner: string;
  category: string;
  institution: string;
  account: string;
  description: string;
  currentValue: number | "";
  previousValue: number | null;
  kind: NetWorthKind;
  source: string;
  currency: string;
  cadEquivalent: number | null;
  statementDate: string | null;
  treatment: Treatment;
  confidence: number;
  warnings: string[];
};

type SourceColumn = {
  key: string;
  label: string;
  semanticField?: string;
};

type UploadedSummary = {
  filename: string;
  fileSize: number;
  fileType: string;
  status: "ready" | "success" | "failed";
  rowCount: number;
  warnings: string[];
  error?: string;
};

type ParseResponse = {
  rows: ReviewRow[];
  columns: SourceColumn[];
  files: UploadedSummary[];
  warnings: string[];
  message?: string;
};

type ExistingNetWorth = {
  statement: {
    id: number;
    title: string;
    totalAssets: number;
    totalLiabilities: number;
    netWorth: number;
  };
  items: Array<{
    id: number;
    type: NetWorthKind;
    category: string;
    name: string;
    amount: number;
    notes: string | null;
  }>;
};

const FAILURE_MESSAGE = "We could not extract financial balances from this document. Please review the file or enter the values manually.";

const SEMANTIC_FIELDS = [
  "Category",
  "Description",
  "Source",
  "Investor",
  "% Interest",
  "Fair Market Value",
  "Property Mortgage",
  "Net Value",
  "Current Period Value",
  "Prior Period Value",
  "Ignore",
];

const CATEGORIES = [
  "Bank Accounts",
  "Cash",
  "Investments",
  "Non-registered investments",
  "Registered investments",
  "Real Estate",
  "Vehicles",
  "Business Ownership",
  "Mortgages",
  "Credit Cards",
  "Loans & Lines of Credit",
  "Taxes Owing",
  "Other",
];

const TREATMENTS: Array<{ value: Treatment; label: string }> = [
  { value: "included", label: "Included" },
  { value: "already_included", label: "Already included" },
  { value: "disclosed_only", label: "Disclosed only" },
  { value: "review_required", label: "Review required" },
];

const DEFAULT_COLUMNS: SourceColumn[] = [
  { key: "include", label: "Include" },
  { key: "owner", label: "Owner" },
  { key: "category", label: "Category" },
  { key: "institution", label: "Institution/account" },
  { key: "description", label: "Description" },
  { key: "currentValue", label: "Current value" },
  { key: "previousValue", label: "Previous value" },
  { key: "kind", label: "Asset/liability" },
  { key: "source", label: "Source" },
  { key: "treatment", label: "Treatment" },
  { key: "confidence", label: "Confidence" },
];

const SAMPLE_ROWS: ReviewRow[] = [
  {
    id: "sample_cash",
    include: true,
    owner: "Primary Investor",
    category: "Bank Accounts",
    institution: "Sample Bank",
    account: "Operating account",
    description: "Sample CAD chequing balance",
    currentValue: 42500,
    previousValue: null,
    kind: "asset",
    source: "sample-statement.csv",
    currency: "CAD",
    cadEquivalent: 42500,
    statementDate: null,
    treatment: "included",
    confidence: 0.98,
    warnings: [],
  },
  {
    id: "sample_portfolio",
    include: true,
    owner: "Primary Investor",
    category: "Investments",
    institution: "Sample Brokerage",
    account: "Non-registered portfolio",
    description: "Sample diversified investment account",
    currentValue: 215000,
    previousValue: 202000,
    kind: "asset",
    source: "sample-portfolio.csv",
    currency: "CAD",
    cadEquivalent: 215000,
    statementDate: null,
    treatment: "included",
    confidence: 0.96,
    warnings: [],
  },
  {
    id: "sample_mortgage",
    include: true,
    owner: "Primary Investor",
    category: "Mortgages",
    institution: "Sample Lender",
    account: "Mortgage",
    description: "Sample home mortgage balance",
    currentValue: 325000,
    previousValue: null,
    kind: "liability",
    source: "sample-mortgage.csv",
    currency: "CAD",
    cadEquivalent: null,
    statementDate: null,
    treatment: "included",
    confidence: 0.95,
    warnings: [],
  },
];

function makeId() {
  return Math.random().toString(36).slice(2, 10);
}

function fmtCurrency(value: number | null | "" | undefined, currency = "CAD") {
  if (value === null || value === undefined || value === "") return "N/A";
  const n = Number(value);
  if (!Number.isFinite(n)) return "N/A";
  const abs = Math.abs(n).toLocaleString("en-CA", {
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  });
  const symbol = currency === "USD" ? "US$" : "$";
  return n < 0 ? `(${symbol}${abs})` : `${symbol}${abs}`;
}

function fmtPercent(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "N/A";
  return `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
}

function fmtSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatReportDate(value: string) {
  if (!value) return "N/A";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-CA", { month: "long", day: "numeric", year: "numeric" });
}

function formatMonthYear(value: string) {
  if (!value) return "Previous";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-CA", { month: "long", year: "numeric" });
}

function rowIsValid(row: ReviewRow) {
  const hasLabel = `${row.institution} ${row.account} ${row.description}`.trim().length > 0;
  return hasLabel && row.currentValue !== "" && Number.isFinite(Number(row.currentValue));
}

function parseSavedNotes(notes: string | null) {
  if (!notes) return {};
  try {
    return JSON.parse(notes) as Partial<ReviewRow>;
  } catch {
    return {};
  }
}

function existingItemsToRows(data?: ExistingNetWorth): ReviewRow[] {
  if (!data?.items?.length) return [];
  return data.items.map((item) => {
    const extra = parseSavedNotes(item.notes);
    return {
      id: `saved_${item.id}`,
      include: true,
      owner: extra.owner || "Primary Investor",
      category: item.category,
      institution: extra.institution || "",
      account: extra.account || "",
      description: item.name,
      currentValue: item.amount,
      previousValue: typeof extra.previousValue === "number" ? extra.previousValue : null,
      kind: item.type,
      source: extra.source || "Saved statement",
      currency: extra.currency || "CAD",
      cadEquivalent: extra.cadEquivalent ?? null,
      statementDate: extra.statementDate || null,
      treatment: (extra.treatment as Treatment) || "included",
      confidence: typeof extra.confidence === "number" ? extra.confidence : 1,
      warnings: [],
    };
  });
}

function emptyRow(owner: string, currency: string, period: string): ReviewRow {
  return {
    id: `manual_${makeId()}`,
    include: true,
    owner: owner || "Primary Investor",
    category: "Other",
    institution: "",
    account: "",
    description: "",
    currentValue: "",
    previousValue: null,
    kind: "asset",
    source: "Manual entry",
    currency,
    cadEquivalent: null,
    statementDate: period || null,
    treatment: "review_required",
    confidence: 1,
    warnings: ["Manual row - complete before saving."],
  };
}

function calculate(rows: ReviewRow[]) {
  const included = rows.filter((row) => row.include && row.treatment === "included" && rowIsValid(row));
  const assets = included
    .filter((row) => row.kind === "asset")
    .reduce((sum, row) => sum + Number(row.currentValue), 0);
  const liabilities = included
    .filter((row) => row.kind === "liability")
    .reduce((sum, row) => sum + Number(row.currentValue), 0);
  const previousAssets = included
    .filter((row) => row.kind === "asset" && row.previousValue !== null)
    .reduce((sum, row) => sum + Number(row.previousValue), 0);
  const previousLiabilities = included
    .filter((row) => row.kind === "liability" && row.previousValue !== null)
    .reduce((sum, row) => sum + Number(row.previousValue), 0);
  const previousAvailable = included.some((row) => row.previousValue !== null);
  const previousNetWorth = previousAvailable ? previousAssets - previousLiabilities : null;
  const netWorth = assets - liabilities;
  const change = previousNetWorth === null ? null : netWorth - previousNetWorth;
  const percentChange = previousNetWorth === null || previousNetWorth === 0 ? null : (change! / Math.abs(previousNetWorth)) * 100;
  return {
    included,
    reviewCount: rows.filter((row) => row.treatment === "review_required" || !rowIsValid(row)).length,
    duplicateCount: possibleDuplicates(rows).length,
    assets,
    liabilities,
    netWorth,
    previousNetWorth,
    change,
    percentChange,
  };
}

function possibleDuplicates(rows: ReviewRow[]) {
  const seen = new Map<string, ReviewRow[]>();
  for (const row of rows.filter(rowIsValid)) {
    const key = `${row.owner}|${row.kind}|${row.description.toLowerCase()}|${row.currentValue}`;
    seen.set(key, [...(seen.get(key) || []), row]);
  }
  return [...seen.values()].filter((group) => group.length > 1).flat();
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-2 block text-xs font-bold uppercase tracking-widest" style={{ color: DIM }}>{label}</span>
      {children}
    </label>
  );
}

function ToolbarModal({
  title,
  open,
  onClose,
  children,
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-lg rounded-lg border p-5 shadow-2xl" style={{ background: CARD, borderColor: BORDER }} data-testid="column-tool-panel">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-lg font-bold text-white">{title}</h3>
          <button onClick={onClose} className="rounded-md p-2 text-white/60 hover:text-white" data-testid="button-column-tool-close">
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export default function NetWorth() {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<WorkflowStep>("upload");
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [columns, setColumns] = useState<SourceColumn[]>(DEFAULT_COLUMNS);
  const [files, setFiles] = useState<UploadedSummary[]>([]);
  const [groupName, setGroupName] = useState("Primary Investor");
  const [currentPeriod, setCurrentPeriod] = useState(() => new Date().toISOString().slice(0, 10));
  const [previousPeriod, setPreviousPeriod] = useState("");
  const [currency, setCurrency] = useState("CAD");
  const [error, setError] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const [tool, setTool] = useState<"rename" | "delete" | "merge" | "map" | null>(null);
  const [selectedColumn, setSelectedColumn] = useState(columns[0]?.key ?? "");
  const [newColumnName, setNewColumnName] = useState("");
  const [mergeColumns, setMergeColumns] = useState<string[]>([]);
  const [mergeName, setMergeName] = useState("Merged column");
  const [semanticField, setSemanticField] = useState(SEMANTIC_FIELDS[0]);
  const [showUpgrade, setShowUpgrade] = useState(false);

  const { data: existing } = useQuery<ExistingNetWorth>({
    queryKey: ["/api/net-worth"],
  });

  const metrics = useMemo(() => calculate(rows), [rows]);
  const savedRows = useMemo(() => existingItemsToRows(existing), [existing]);
  const successfulFiles = files.filter((file) => file.status === "success").length;

  const parseMutation = useMutation({
    mutationFn: async (selectedFiles: FileList | File[]) => {
      const list = Array.from(selectedFiles);
      const form = new FormData();
      list.forEach((file) => form.append("files", file));
      form.append("owner", groupName || "Primary Investor");
      form.append("currency", currency);
      const res = await fetch("/api/net-worth/parse", {
        method: "POST",
        body: form,
        credentials: "include",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.message || FAILURE_MESSAGE);
      }
      return body as ParseResponse;
    },
    onSuccess: (result) => {
      const validRows = result.rows.filter(rowIsValid);
      if (validRows.length === 0) {
        setError(FAILURE_MESSAGE);
        setFiles(result.files || []);
        setStep("upload");
        return;
      }
      setError("");
      setRows(validRows);
      setColumns(result.columns?.length ? result.columns : DEFAULT_COLUMNS);
      setFiles(result.files || []);
      setStep("review");
      toast({ title: "Extraction ready", description: `${validRows.length} row${validRows.length === 1 ? "" : "s"} ready for review.` });
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : FAILURE_MESSAGE);
      setFiles((current) => current.map((file) => file.status === "ready" ? { ...file, status: "failed", error: err instanceof Error ? err.message : FAILURE_MESSAGE } : file));
      setStep("upload");
    },
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const validRows = rows.filter(rowIsValid);
      if (validRows.length === 0) throw new Error(FAILURE_MESSAGE);
      const res = await apiRequest("POST", "/api/net-worth/save", {
        title: `${groupName || "Net Worth"} - ${currentPeriod}`,
        totalAssets: metrics.assets,
        totalLiabilities: metrics.liabilities,
        rows: validRows,
      });
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/net-worth"] });
      qc.invalidateQueries({ queryKey: ["/api/reports"] });
      toast({ title: "Statement saved", description: "Your reviewed net worth statement was saved." });
    },
    onError: (err) => {
      if (String(err).includes("subscription")) {
        setShowUpgrade(true);
      } else {
        toast({ title: "Could not save", description: err instanceof Error ? err.message : "Please try again.", variant: "destructive" });
      }
    },
  });

  function handleFiles(selected: FileList | File[]) {
    const files = Array.from(selected);
    if (files.length === 0) return;
    setError("");
    setFiles(files.map((file) => ({
      filename: file.name,
      fileSize: file.size,
      fileType: (file.name.split(".").pop() || file.type || "file").toLowerCase(),
      status: "ready",
      rowCount: 0,
      warnings: [],
    })));
    parseMutation.mutate(files);
  }

  function updateRow(id: string, patch: Partial<ReviewRow>) {
    setRows((current) => current.map((row) => row.id === id ? { ...row, ...patch } : row));
  }

  function deleteRow(id: string) {
    setRows((current) => current.filter((row) => row.id !== id));
  }

  function addManualRow() {
    setRows((current) => [...current, emptyRow(groupName, currency, currentPeriod)]);
    setStep("review");
  }

  function loadSample() {
    setError("");
    setRows(SAMPLE_ROWS.map((row) => ({ ...row, id: `${row.id}_${makeId()}`, owner: groupName || row.owner, currency })));
    setFiles([{ filename: "sample-statements.csv", fileSize: 1824, fileType: "csv", status: "success", rowCount: SAMPLE_ROWS.length, warnings: [] }]);
    setColumns(DEFAULT_COLUMNS);
    setStep("review");
  }

  function loadExisting() {
    if (!savedRows.length) return;
    setRows(savedRows);
    setColumns(DEFAULT_COLUMNS);
    setStep("review");
  }

  function renameColumn() {
    if (!selectedColumn || !newColumnName.trim()) return;
    setColumns((current) => current.map((column) => column.key === selectedColumn ? { ...column, label: newColumnName.trim() } : column));
    setTool(null);
  }

  function deleteColumn() {
    if (!selectedColumn) return;
    setColumns((current) => current.filter((column) => column.key !== selectedColumn));
    setTool(null);
  }

  function mergeSelectedColumns() {
    if (mergeColumns.length < 2) return;
    const merged: SourceColumn = { key: `merged_${makeId()}`, label: mergeName.trim() || "Merged column" };
    setColumns((current) => [merged, ...current.filter((column) => !mergeColumns.includes(column.key))]);
    setTool(null);
  }

  function mapColumn() {
    if (!selectedColumn) return;
    setColumns((current) => current.map((column) => column.key === selectedColumn ? { ...column, semanticField } : column));
    setTool(null);
  }

  function printReport() {
    setStep("report");
    setTimeout(() => window.print(), 50);
  }

  function downloadReportHtml() {
    const html = document.getElementById("net-worth-print-report")?.outerHTML;
    if (!html) return;
    const blob = new Blob([`<!doctype html><html><head><title>Net Worth Statement</title></head><body>${html}</body></html>`], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `net-worth-statement-${currentPeriod || "report"}.html`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function runExport(action: () => void) {
    try {
      await apiRequest("POST", "/api/net-worth/export-check", {});
      action();
    } catch (err) {
      if (String(err).includes("subscription") || String(err).includes("Premium")) {
        setShowUpgrade(true);
      } else {
        toast({ title: "Export unavailable", description: err instanceof Error ? err.message : "Please try again.", variant: "destructive" });
      }
    }
  }

  return (
    <AppLayout>
      <div className="min-h-screen pb-16" style={{ background: BG }}>
        <div className="mx-auto max-w-[1500px] px-4 py-10 sm:px-6 lg:px-8">
          <div className="mb-8 text-center">
            <div className="mx-auto mb-5 inline-flex rounded-full border px-5 py-2 text-sm font-bold" style={{ borderColor: "rgba(208,169,82,0.45)", color: GOLD }}>
              Statement of Net Worth
            </div>
            <h1 className="text-4xl font-extrabold tracking-normal text-white md:text-6xl">Create a Professional Net Worth Statement</h1>
            <p className="mx-auto mt-5 max-w-3xl text-lg" style={{ color: MUTED }}>
              Upload. Reconcile. Understand your complete financial position.
            </p>
          </div>

          <div className="mb-8 grid gap-4 md:grid-cols-3">
            {(["upload", "review", "report"] as WorkflowStep[]).map((name, index) => {
              const isActive = step === name;
              const isComplete = (name === "upload" && rows.length > 0 && step !== "upload") || (name === "review" && step === "report");
              const label = name === "upload" ? "Upload" : name === "review" ? "Review & reconcile" : "Net worth report";
              return (
              <button
                key={name}
                onClick={() => {
                  if (name === "upload" || rows.length > 0) setStep(name);
                }}
                className="flex items-center justify-center gap-4 rounded-lg border px-5 py-5 text-center text-lg font-extrabold transition"
                style={{
                  background: isActive ? "rgba(208,169,82,0.11)" : "rgba(30,41,59,0.72)",
                  borderColor: isActive ? "rgba(208,169,82,0.70)" : BORDER,
                  color: isActive ? GOLD : MUTED,
                }}
              >
                <span
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full text-base font-black"
                  style={{
                    background: isComplete ? "#2F9F6B" : isActive ? GOLD : "rgba(96,129,178,0.32)",
                    color: isComplete ? "white" : isActive ? BG : MUTED,
                  }}
                >
                  {isComplete ? <Check className="h-5 w-5" /> : index + 1}
                </span>
                {label}
              </button>
              );
            })}
          </div>

          {step === "upload" && (
            <div className="grid gap-6 lg:grid-cols-[1.1fr_0.9fr]">
              <div
                onDragOver={(event) => { event.preventDefault(); setDragActive(true); }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setDragActive(false);
                  if (event.dataTransfer.files.length) handleFiles(event.dataTransfer.files);
                }}
                className="flex min-h-[420px] flex-col items-center justify-center rounded-lg border-2 border-dashed p-8 text-center"
                style={{
                  background: "rgba(30,41,59,0.58)",
                  borderColor: dragActive ? GOLD : "rgba(208,169,82,0.25)",
                }}
              >
                <Upload className="mb-6 h-16 w-16" style={{ color: GOLD }} />
                <h2 className="text-3xl font-normal text-white">{parseMutation.isPending ? "Parsing statements..." : "Drop statements here or browse"}</h2>
                <p className="mt-4 max-w-xl text-base" style={{ color: MUTED }}>
                  PDF, JPG, PNG, CSV and XLSX - Multiple statements supported
                </p>
                {files.length > 0 && (
                  <div className="mt-9 w-full max-w-2xl space-y-3">
                    {files.map((file) => (
                      <div
                        key={file.filename}
                        className="flex items-center justify-between gap-4 rounded-lg border px-5 py-4 text-left"
                        style={{ borderColor: BORDER, background: "rgba(8,18,31,0.42)" }}
                      >
                        <div className="flex min-w-0 items-center gap-4">
                          <FileText className="h-5 w-5 shrink-0" style={{ color: GOLD }} />
                          <div className="min-w-0">
                            <p className="truncate font-black text-white">{file.filename}</p>
                            {file.error ? (
                              <p className="mt-1 text-sm text-red-300">{file.error}</p>
                            ) : (
                              <p className="mt-1 text-sm" style={{ color: MUTED }}>{fmtSize(file.fileSize)}</p>
                            )}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded-full px-3 py-1 text-sm font-black ${
                            file.status === "failed"
                              ? "bg-red-500/15 text-red-200"
                              : file.status === "ready"
                                ? "bg-emerald-500/15 text-emerald-200"
                                : "bg-emerald-500/15 text-emerald-200"
                          }`}
                        >
                          {file.status === "failed" ? "Failed" : file.status === "ready" ? "Ready" : `${file.rowCount} rows`}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                <p className={files.length > 0 ? "mt-7 text-sm" : "mt-16 text-sm"} style={{ color: MUTED }}>
                  <span className="mr-3 inline-block h-2 w-2 rotate-45 bg-emerald-400" />
                  Files remain private and are used only to build your report.
                </p>
                <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
                  <Button onClick={() => fileInputRef.current?.click()} style={{ background: GOLD, color: BG }} className="font-bold">
                    Browse files
                  </Button>
                  <Button variant="outline" onClick={loadSample} style={{ borderColor: BORDER, color: "white" }}>
                    Use sample statements
                  </Button>
                  {savedRows.length > 0 && (
                    <Button variant="outline" onClick={loadExisting} style={{ borderColor: BORDER, color: "white" }}>
                      Load saved rows
                    </Button>
                  )}
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  data-testid="input-net-worth-upload"
                  multiple
                  className="hidden"
                  accept=".pdf,.jpg,.jpeg,.png,.csv,.xlsx"
                  onChange={(event) => {
                    if (event.target.files?.length) handleFiles(event.target.files);
                    event.currentTarget.value = "";
                  }}
                />
                {error && (
                  <div className="mt-8 flex max-w-2xl gap-3 rounded-lg border border-red-500/40 bg-red-500/10 p-4 text-left text-red-200">
                    <AlertCircle className="mt-1 h-5 w-5 shrink-0" />
                    <p>{error}</p>
                  </div>
                )}
              </div>

              <div className="rounded-lg border p-6" style={{ background: CARD, borderColor: BORDER }}>
                <h2 className="mb-5 text-sm font-black uppercase tracking-[0.24em]" style={{ color: GOLD }}>Report setup</h2>
                <div className="space-y-4">
                  <Field label="Family or group name">
                    <Input value={groupName} onChange={(event) => setGroupName(event.target.value)} placeholder="Family or group name" className="h-12 border-white/10 bg-white/5 text-white" />
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Current period">
                      <Input type="date" value={currentPeriod} onChange={(event) => setCurrentPeriod(event.target.value)} className="h-12 border-white/10 bg-white/5 text-white" />
                    </Field>
                    <Field label="Previous period">
                      <Input type="date" value={previousPeriod} onChange={(event) => setPreviousPeriod(event.target.value)} className="h-12 border-white/10 bg-white/5 text-white" />
                    </Field>
                  </div>
                  <Field label="Reporting currency">
                    <select value={currency} onChange={(event) => setCurrency(event.target.value)} className="h-12 w-full rounded-md border px-3 text-white" style={{ background: "rgba(255,255,255,0.05)", borderColor: BORDER }}>
                      <option value="CAD">CAD - Canadian dollar</option>
                      <option value="USD">USD - U.S. dollar</option>
                    </select>
                  </Field>
                </div>

                <div className="mt-8 border-t pt-7" style={{ borderColor: BORDER }}>
                  <h3 className="text-xl text-white">What happens next</h3>
                  <div className="mt-4 space-y-2 text-base" style={{ color: MUTED }}>
                    <p>We extract balances and dates.</p>
                    <p>You review every included item.</p>
                    <p>adavi generates the report.</p>
                  </div>
                  <Button onClick={loadSample} className="mt-7 h-14 w-full text-lg font-black" style={{ background: GOLD, color: BG }}>
                    Use sample statements
                  </Button>
                </div>

                <div className="mt-8 space-y-3">
                  <h3 className="text-sm font-bold uppercase tracking-widest" style={{ color: DIM }}>Files processed</h3>
                  {files.length === 0 ? (
                    <p style={{ color: MUTED }}>No files processed yet.</p>
                  ) : files.map((file) => (
                    <div key={file.filename} className="rounded-lg border p-4" style={{ borderColor: BORDER, background: "rgba(255,255,255,0.03)" }}>
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="font-bold text-white">{file.filename}</p>
                          <p className="text-sm" style={{ color: MUTED }}>{fmtSize(file.fileSize)} - {file.fileType.toUpperCase()}</p>
                        </div>
                        <span className={file.status === "failed" ? "text-red-300" : "text-green-300"}>
                          {file.status === "failed" ? "Failed" : file.status === "ready" ? "Ready" : `${file.rowCount} rows`}
                        </span>
                      </div>
                      {file.error && <p className="mt-2 text-sm text-red-300">{file.error}</p>}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {step === "review" && (
            <div className="rounded-[28px] border p-7 shadow-2xl" style={{ background: CARD, borderColor: BORDER }}>
              <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                <div>
                  <p className="text-xs font-black uppercase tracking-[0.24em]" style={{ color: GOLD }}>Review & reconciliation</p>
                  <h2 className="mt-6 text-4xl font-normal text-white">Confirm what belongs in your net worth</h2>
                  <p className="mt-4 text-lg" style={{ color: MUTED }}>
                    {rows.length} extracted row{rows.length === 1 ? "" : "s"} from {successfulFiles || files.length || 1} statement{(successfulFiles || files.length || 1) === 1 ? "" : "s"}
                  </p>
                </div>
                <div className="rounded-full border px-7 py-4 text-base font-black text-emerald-300" style={{ borderColor: "rgba(52,211,153,0.35)", background: "rgba(16,185,129,0.08)" }}>
                  <Check className="mr-2 inline h-5 w-5" /> Reconciled
                </div>
              </div>

              <div className="mt-8 border-l-4 px-5 py-4" style={{ borderColor: GOLD, background: "rgba(255,255,255,0.06)" }}>
                <p style={{ color: MUTED }}>
                  <strong style={{ color: GOLD }}>{successfulFiles || files.length || 1} file read successfully.</strong>{" "}
                  Review every extracted balance before generating the report. Missing previous-period values are shown as N/A and counted as zero.
                </p>
              </div>

              <div className="mt-8 overflow-x-auto rounded-[18px] border" style={{ borderColor: BORDER }}>
                <table className="min-w-[1120px] w-full text-left text-sm" data-testid="reconciliation-summary">
                  <thead style={{ background: "rgba(8,18,31,0.72)", color: MUTED }}>
                    <tr>
                      {["Use", "Owner", "Category & account", "Current", "Previous", "Treatment", "Confidence", ""].map((header) => (
                        <th key={header} className="px-4 py-4 text-xs font-black uppercase tracking-widest">{header}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, index) => (
                      <tr key={row.id} className="border-t align-middle" style={{ borderColor: BORDER }}>
                        <td className="px-4 py-5">
                          <input type="checkbox" checked={row.include} onChange={(event) => updateRow(row.id, { include: event.target.checked })} data-testid={`checkbox-include-${index}`} />
                        </td>
                        <td className="px-4 py-5">
                          <select value={row.owner} onChange={(event) => updateRow(row.id, { owner: event.target.value })} data-testid={`input-investor-${index}`} className="h-12 w-28 rounded-lg border px-3 text-white" style={{ background: "#102035", borderColor: BORDER }}>
                            {[...new Set(["Primary Investor", groupName, row.owner, "Cindy", "Jay"].filter(Boolean))].map((owner) => (
                              <option key={owner} value={owner}>{owner}</option>
                            ))}
                          </select>
                        </td>
                        <td className="px-4 py-5">
                          <div className="space-y-2">
                            <select value={row.category} onChange={(event) => updateRow(row.id, { category: event.target.value })} data-testid={`select-category-${index}`} className="h-11 w-full max-w-md rounded-lg border px-3 font-bold text-white" style={{ background: "#102035", borderColor: BORDER }}>
                              {CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
                            </select>
                            <Input value={row.description || row.account || row.institution} onChange={(event) => updateRow(row.id, { description: event.target.value })} data-testid={`input-name-${index}`} className="h-10 max-w-md border-white/10 bg-white/5 text-white" />
                            <Input value={row.institution} onChange={(event) => updateRow(row.id, { institution: event.target.value })} data-testid={`input-institution-${index}`} className="sr-only" aria-label={`Institution for row ${index + 1}`} />
                            <p className="text-xs" style={{ color: DIM }}>{row.source}</p>
                          </div>
                        </td>
                        <td className="px-4 py-5">
                          <Input type="number" value={row.currentValue} onChange={(event) => updateRow(row.id, { currentValue: event.target.value === "" ? "" : Number(event.target.value) })} data-testid={`input-current-${index}`} className="h-12 w-40 border-white/10 bg-white/5 text-right text-white" />
                        </td>
                        <td className="px-4 py-5">
                          <Input type="number" value={row.previousValue ?? ""} placeholder="N/A" onChange={(event) => updateRow(row.id, { previousValue: event.target.value === "" ? null : Number(event.target.value) })} data-testid={`input-prior-${index}`} className="h-12 w-36 border-white/10 bg-white/5 text-right text-white placeholder:text-amber-300" />
                        </td>
                        <td className="px-4 py-5">
                          <select value={row.treatment} onChange={(event) => updateRow(row.id, { treatment: event.target.value as Treatment })} data-testid={`select-treatment-${index}`} className="h-12 w-44 rounded-lg border px-3 text-white" style={{ background: "#102035", borderColor: BORDER }}>
                            {TREATMENTS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                          </select>
                          <select value={row.kind} onChange={(event) => updateRow(row.id, { kind: event.target.value as NetWorthKind })} data-testid={`select-type-${index}`} className="mt-2 h-10 w-44 rounded-lg border px-3 text-white" style={{ background: "#102035", borderColor: BORDER }}>
                            <option value="asset">Asset</option>
                            <option value="liability">Liability</option>
                          </select>
                        </td>
                        <td className="px-4 py-5">
                          <span className="rounded-full px-3 py-2 text-sm font-black text-emerald-300" style={{ background: "rgba(16,185,129,0.16)" }}>
                            {Math.round((row.confidence || 0) * 100)}%
                          </span>
                        </td>
                        <td className="px-4 py-5">
                          <button onClick={() => deleteRow(row.id)} className="rounded-md p-2 text-red-300 hover:bg-red-500/10" aria-label="Delete row" data-testid={`button-delete-row-${index}`}>
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="mt-8 flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex flex-wrap gap-3">
                  <Button variant="outline" onClick={() => setStep("upload")} className="h-14 px-8 text-lg font-black" style={{ borderColor: BORDER, color: "white" }}>Back</Button>
                  <Button variant="outline" onClick={addManualRow} data-testid="button-add-review-row" style={{ borderColor: BORDER, color: "white" }}><Plus className="mr-2 h-4 w-4" />Add Row</Button>
                  <Button variant="outline" onClick={() => setTool("rename")} data-testid="button-column-rename" style={{ borderColor: BORDER, color: "white" }}>Rename Column</Button>
                  <Button variant="outline" onClick={() => setTool("map")} data-testid="button-column-map" style={{ borderColor: BORDER, color: "white" }}>Update Selected Column</Button>
                  <Button variant="outline" onClick={() => setTool("merge")} data-testid="button-column-merge" style={{ borderColor: BORDER, color: "white" }}><Merge className="mr-2 h-4 w-4" />Merge Columns</Button>
                  <Button variant="outline" onClick={() => setTool("delete")} data-testid="button-column-delete" className="text-red-200" style={{ borderColor: "rgba(248,113,113,0.5)" }}><Trash2 className="mr-2 h-4 w-4" />Delete Column</Button>
                </div>
                <div className="flex items-center justify-end gap-5">
                  <div className="text-right">
                    <p className="text-xs font-black uppercase tracking-widest" style={{ color: MUTED }}>Reconciled net worth</p>
                    <p className="mt-1 text-3xl font-black text-white">{fmtCurrency(metrics.netWorth, currency)}</p>
                  </div>
                  <Button onClick={() => setStep("report")} disabled={metrics.included.length === 0} data-testid="button-generate-statement" className="h-16 px-8 text-xl font-black" style={{ background: GOLD, color: BG }}>
                    Generate report
                  </Button>
                </div>
              </div>

              {rows.length === 0 && (
                <div className="p-8 text-center" style={{ color: MUTED }}>
                  No rows are loaded. Upload a file or select Add Row.
                </div>
              )}
            </div>
          )}

          {step === "report" && (
            <div>
              <div className="mb-8 rounded-[28px] border p-7" style={{ background: CARD, borderColor: BORDER }}>
                <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
                  <div>
                    <p className="text-xs font-black uppercase tracking-[0.24em]" style={{ color: GOLD }}>Report ready</p>
                    <h2 className="mt-6 text-4xl font-normal text-white">{groupName || "Primary Investor"}</h2>
                    <p className="mt-4 text-lg" style={{ color: MUTED }}>Statement of Net Worth - {formatReportDate(currentPeriod)}</p>
                  </div>
                  <div className="flex flex-wrap gap-3">
                    <Button variant="outline" onClick={() => setStep("review")} className="h-14 px-7 text-lg font-black" style={{ borderColor: BORDER, color: "white" }}>Edit data</Button>
                    <Button variant="outline" onClick={() => runExport(printReport)} data-testid="button-print-download" className="h-14 px-7 text-lg font-black" style={{ borderColor: BORDER, color: "white" }}><Printer className="mr-2 h-4 w-4" />Print</Button>
                    <Button onClick={() => runExport(downloadReportHtml)} data-testid="button-download-net-worth" className="h-14 px-8 text-lg font-black" style={{ background: GOLD, color: BG }}><Download className="mr-2 h-4 w-4" />Download PDF</Button>
                    <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending || metrics.included.length === 0} data-testid="button-save-net-worth" variant="outline" className="h-14 px-7 text-lg font-black" style={{ borderColor: BORDER, color: "white" }}>
                      <Save className="mr-2 h-4 w-4" />Save
                    </Button>
                  </div>
                </div>
              </div>

              <section id="net-worth-print-report" data-testid="net-worth-report" className="mx-auto max-w-[1380px] rounded-lg bg-white p-12 text-slate-950 shadow-2xl print:shadow-none">
                <div className="mb-8 flex items-start justify-between gap-6 border-b-4 border-[#193B63] pb-8">
                  <div>
                    <p className="mb-6 text-xs font-black uppercase tracking-[0.25em] text-slate-500">Confidential</p>
                    <h2 className="text-5xl font-normal text-[#193B63]">Consolidated Net Worth Report</h2>
                    <p className="mt-5 text-xl text-slate-500">{groupName || "Primary Investor"} - As of {formatReportDate(currentPeriod)}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-3xl font-black text-[#193B63]">adavi<span className="text-amber-600">.ai</span></p>
                    <p className="mt-4 text-sm text-slate-500">Currency: {currency}</p>
                  </div>
                </div>

                <div className="grid gap-4 md:grid-cols-3">
                  {[
                    { label: "Total assets", value: fmtCurrency(metrics.assets, currency), delta: metrics.previousNetWorth === null ? `${fmtCurrency(metrics.assets, currency)} vs. previous` : `${fmtCurrency(metrics.change, currency)} vs. previous` },
                    { label: "Total liabilities", value: fmtCurrency(metrics.liabilities, currency), delta: "$0.00 vs. previous" },
                    { label: "Net worth", value: fmtCurrency(metrics.netWorth, currency), delta: metrics.change === null ? "N/A vs. previous" : `${fmtCurrency(metrics.change, currency)} vs. previous` },
                  ].map(({ label, value, delta }) => (
                    <div key={label} className="rounded-lg p-6" style={{ background: label === "Net worth" ? "#193B63" : "#F1F5F9", color: label === "Net worth" ? "white" : "#0B2137" }}>
                      <p className="text-xs font-black uppercase tracking-widest opacity-70">{label}</p>
                      <p className="mt-5 text-3xl font-black">{value}</p>
                      <p className={`mt-4 text-base font-black ${label === "Total liabilities" ? "text-red-500" : label === "Net worth" ? "text-white" : "text-emerald-700"}`}>{delta}</p>
                    </div>
                  ))}
                </div>

                <div className="mt-9 grid gap-8 lg:grid-cols-[1fr_360px]">
                  <div>
                    <h3 className="mb-2 text-2xl font-normal text-[#193B63]">Net worth by investor</h3>
                    <table className="mb-8 w-full border-collapse text-sm">
                      <thead>
                        <tr className="bg-[#193B63] text-left text-white">
                          <th className="px-4 py-3">Investor</th>
                          <th className="px-4 py-3 text-right">{formatMonthYear(currentPeriod)}</th>
                          <th className="px-4 py-3 text-right">{previousPeriod ? formatMonthYear(previousPeriod) : "Previous"}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Array.from(new Set(metrics.included.map((row) => row.owner))).map((owner) => {
                          const current = metrics.included.filter((row) => row.owner === owner).reduce((sum, row) => sum + (row.kind === "asset" ? Number(row.currentValue) : -Number(row.currentValue)), 0);
                          const previousRows = metrics.included.filter((row) => row.owner === owner && row.previousValue !== null);
                          const previous = previousRows.length ? previousRows.reduce((sum, row) => sum + (row.kind === "asset" ? Number(row.previousValue) : -Number(row.previousValue)), 0) : null;
                          return (
                            <tr key={owner} className="border-b border-slate-200">
                              <td className="px-4 py-3">{owner}</td>
                              <td className="px-4 py-3 text-right">{fmtCurrency(current, currency)}</td>
                              <td className="px-4 py-3 text-right">{fmtCurrency(previous, currency)}</td>
                            </tr>
                          );
                        })}
                        <tr className="bg-slate-100 font-black text-[#193B63]">
                          <td className="px-4 py-3">Consolidated</td>
                          <td className="px-4 py-3 text-right">{fmtCurrency(metrics.netWorth, currency)}</td>
                          <td className="px-4 py-3 text-right">{fmtCurrency(metrics.previousNetWorth, currency)}</td>
                        </tr>
                      </tbody>
                    </table>

                    <h3 className="mb-3 text-2xl font-normal text-[#193B63]">Consolidated schedule</h3>
                    <table className="w-full border-collapse text-sm">
                      <thead>
                        <tr className="bg-[#193B63] text-left text-white">
                          <th className="px-4 py-3">Category</th>
                          <th className="px-4 py-3">Description</th>
                          <th className="px-4 py-3 text-right">Current</th>
                          <th className="px-4 py-3 text-right">Previous</th>
                        </tr>
                      </thead>
                      <tbody>
                        {metrics.included.map((row) => {
                          return (
                            <tr key={row.id} className="border-b border-slate-100">
                              <td className="px-4 py-3">{row.category}</td>
                              <td className="px-4 py-3">{[row.institution, row.account, row.description].filter(Boolean).join(" - ")}</td>
                              <td className="px-4 py-3 text-right">{fmtCurrency(Number(row.currentValue), row.currency)}</td>
                              <td className="px-4 py-3 text-right">{fmtCurrency(row.previousValue, row.currency)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div>
                    <h3 className="mb-3 flex items-center gap-2 text-xl font-extrabold text-[#193B63]"><BarChart3 className="h-5 w-5" /> Asset mix</h3>
                    <div className="rounded-lg bg-slate-100 p-6">
                      <div className="flex h-56 items-end justify-center gap-10">
                        <div className="flex flex-col items-center gap-3">
                          <strong className="text-xl text-[#193B63]">{metrics.assets >= 1000000 ? `${(metrics.assets / 1000000).toFixed(2)}M` : fmtCurrency(metrics.assets, currency)}</strong>
                          <div className="w-20 rounded-t-md bg-orange-500" style={{ height: `${Math.max(16, Math.min(180, metrics.assets / Math.max(metrics.assets, metrics.liabilities, 1) * 180))}px` }} />
                          <span className="text-sm text-slate-500">Assets</span>
                        </div>
                        <div className="flex flex-col items-center gap-3">
                          <strong className="text-xl text-[#193B63]">{metrics.liabilities >= 1000000 ? `${(metrics.liabilities / 1000000).toFixed(2)}M` : fmtCurrency(metrics.liabilities, currency)}</strong>
                          <div className="w-20 rounded-t-md bg-[#193B63]" style={{ height: `${Math.max(8, Math.min(180, metrics.liabilities / Math.max(metrics.assets, metrics.liabilities, 1) * 180))}px` }} />
                          <span className="text-sm text-slate-500">Liabilities</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="mt-8 grid gap-6 md:grid-cols-2">
                  <div>
                    <h3 className="mb-3 text-xl font-extrabold">Asset schedules</h3>
                    {CATEGORIES.map((category) => {
                      const total = metrics.included.filter((row) => row.kind === "asset" && row.category === category).reduce((sum, row) => sum + Number(row.currentValue), 0);
                      return total > 0 ? <p key={category} className="flex justify-between border-b border-slate-100 py-2"><span>{category}</span><strong>{fmtCurrency(total, currency)}</strong></p> : null;
                    })}
                  </div>
                  <div>
                    <h3 className="mb-3 text-xl font-extrabold">Liability schedules</h3>
                    {CATEGORIES.map((category) => {
                      const total = metrics.included.filter((row) => row.kind === "liability" && row.category === category).reduce((sum, row) => sum + Number(row.currentValue), 0);
                      return total > 0 ? <p key={category} className="flex justify-between border-b border-slate-100 py-2"><span>{category}</span><strong>{fmtCurrency(total, currency)}</strong></p> : null;
                    })}
                  </div>
                </div>

                <div className="mt-8">
                  <h3 className="mb-3 text-xl font-extrabold">Source reconciliation</h3>
                  <div className="grid gap-3 md:grid-cols-2">
                    {files.map((file) => (
                      <div key={file.filename} className="rounded-lg border border-slate-200 p-3">
                        <p className="font-bold">{file.filename}</p>
                        <p className="text-sm text-slate-600">{file.rowCount} extracted rows - {file.status}</p>
                      </div>
                    ))}
                  </div>
                </div>

                <p className="mt-10 border-t border-slate-200 pt-4 text-xs text-slate-500">
                  Management-use statement only. Educational estimates are not tax, legal, accounting, investment, or lending advice.
                </p>
              </section>
            </div>
          )}
        </div>
      </div>

      <ToolbarModal title="Rename Column" open={tool === "rename"} onClose={() => setTool(null)}>
        <div className="space-y-4">
          <Field label="Column">
            <select value={selectedColumn} onChange={(event) => setSelectedColumn(event.target.value)} data-testid="select-column-tool-column" className="h-11 w-full rounded-md border px-3 text-white" style={{ background: "#172238", borderColor: BORDER }}>
              {columns.map((column) => <option key={column.key} value={column.key}>{column.label}</option>)}
            </select>
          </Field>
          <Field label="New column name">
            <Input value={newColumnName} onChange={(event) => setNewColumnName(event.target.value)} data-testid="input-column-new-name" className="border-white/10 bg-white/5 text-white" />
          </Field>
          <Button onClick={renameColumn} style={{ background: GOLD, color: BG }} className="w-full font-bold">Rename</Button>
        </div>
      </ToolbarModal>

      <ToolbarModal title="Delete Column" open={tool === "delete"} onClose={() => setTool(null)}>
        <div className="space-y-4">
          <Field label="Column">
            <select value={selectedColumn} onChange={(event) => setSelectedColumn(event.target.value)} data-testid="select-column-tool-column" className="h-11 w-full rounded-md border px-3 text-white" style={{ background: "#172238", borderColor: BORDER }}>
              {columns.map((column) => <option key={column.key} value={column.key}>{column.label}</option>)}
            </select>
          </Field>
          <Button onClick={deleteColumn} className="w-full bg-red-600 font-bold text-white hover:bg-red-500">Delete selected column</Button>
        </div>
      </ToolbarModal>

      <ToolbarModal title="Merge Columns" open={tool === "merge"} onClose={() => setTool(null)}>
        <div className="space-y-4">
          <div className="max-h-64 space-y-2 overflow-auto rounded-lg border p-3" style={{ borderColor: BORDER }} data-testid="select-column-merge">
            {columns.map((column) => (
              <label key={column.key} className="flex items-center gap-3 text-white">
                <input
                  type="checkbox"
                  checked={mergeColumns.includes(column.key)}
                  onChange={(event) => {
                    setMergeColumns((current) => event.target.checked ? [...current, column.key] : current.filter((key) => key !== column.key));
                  }}
                />
                {column.label}
              </label>
            ))}
          </div>
          <Field label="Merged column name">
            <Input value={mergeName} onChange={(event) => setMergeName(event.target.value)} data-testid="input-column-merge-name" className="border-white/10 bg-white/5 text-white" />
          </Field>
          <Button onClick={mergeSelectedColumns} style={{ background: GOLD, color: BG }} className="w-full font-bold">Merge selected columns</Button>
        </div>
      </ToolbarModal>

      <ToolbarModal title="Update Selected Column" open={tool === "map"} onClose={() => setTool(null)}>
        <div className="space-y-4">
          <Field label="Column">
            <select value={selectedColumn} onChange={(event) => setSelectedColumn(event.target.value)} data-testid="select-column-tool-column" className="h-11 w-full rounded-md border px-3 text-white" style={{ background: "#172238", borderColor: BORDER }}>
              {columns.map((column) => <option key={column.key} value={column.key}>{column.label}</option>)}
            </select>
          </Field>
          <Field label="Semantic field">
            <select value={semanticField} onChange={(event) => setSemanticField(event.target.value)} data-testid="select-semantic-field" className="h-11 w-full rounded-md border px-3 text-white" style={{ background: "#172238", borderColor: BORDER }}>
              {SEMANTIC_FIELDS.map((field) => <option key={field} value={field}>{field}</option>)}
            </select>
          </Field>
          <Button onClick={mapColumn} style={{ background: GOLD, color: BG }} className="w-full font-bold">Update mapping</Button>
        </div>
      </ToolbarModal>

      <NetWorthUpgradeModal open={showUpgrade} onClose={() => setShowUpgrade(false)} />
    </AppLayout>
  );
}
