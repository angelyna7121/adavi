import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SignupGateModal } from "@/components/SignupGateModal";
import { NetWorthUpgradeModal } from "@/components/NetWorthUpgradeModal";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { BG, CARD, CARD2, GOLD, GOLD_BORDER, BORDER, MUTED, DIM } from "@/lib/design";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle, ArrowDownCircle, ArrowRight, ArrowUpCircle, Check, ChevronLeft,
  Crown, Download, FileText, Lock, Plus, RefreshCw, Save, ShieldCheck, Trash2, Upload,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Link } from "wouter";

type ItemType = "asset" | "liability";
type Step = "upload" | "review" | "builder";
type Treatment = "Included" | "Already included" | "Disclosed only" | "Review required";
type ColumnTool = "rename" | "delete" | "merge" | "map" | null;

type StatementLineItem = {
  id: string;
  documentId?: number | null;
  sourceType: "parsed" | "manual";
  investorName: string;
  familyName: string;
  institutionName: string;
  type: ItemType;
  category: string;
  subcategory: string;
  name: string;
  amount: string;
  priorValue: string;
  changeAmount: string;
  reportingPeriod: string;
  confidenceScore: number;
  verified: boolean;
  sourceTextSnippet: string;
  notes: string;
  needsReview: boolean;
  source?: string;
  included: boolean;
  treatment: Treatment;
  warning: string;
  previousAvailable: boolean;
};

type ParsedDocument = {
  documentId?: number | null;
  originalName: string;
  status: "reading" | "ready" | "needs-review" | "unsupported" | "unreadable" | "error";
  error?: string;
  warnings?: string[];
  saved?: boolean;
  fileSize?: number;
};

const GREEN = "#4ADE80";
const RED = "#F87171";
const ACCEPTED = ".pdf,.jpg,.jpeg,.png,.csv,.xlsx";
const MAX_SIZE = 10 * 1024 * 1024;
const DEFAULT_PERIOD = new Date().toISOString().slice(0, 7);

const CATEGORIES = [
  "Cash", "Bank Accounts", "Non-registered investments", "Margin accounts",
  "Registered Accounts", "RRSP", "Spousal RRSP", "RRIF", "TFSA", "GIC and term deposits",
  "Investments", "Pension & Retirement", "Real Estate", "Mortgage investments",
  "Loans receivable", "Business interests", "Other assets", "Vehicles", "Receivables",
  "Credit Cards", "Mortgages", "Loans & Lines of Credit", "Loans and other liabilities",
  "Student Loans", "Taxes Owing", "Other",
];

const SUBCATEGORIES = [
  "Chequing", "Savings", "TFSA", "RRSP", "FHSA", "RESP", "Brokerage", "Primary Residence",
  "Rental Property", "Mortgage", "Line of Credit", "Credit Card", "Private Loan", "Other",
];

const REVIEW_COLUMNS = [
  "Include",
  "Owner",
  "Category",
  "Institution / Account",
  "Description",
  "Current Period Value",
  "Prior Period Value",
  "Asset / Liability",
  "Source",
  "Treatment",
  "Confidence",
  "Warning / Status",
];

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

function makeId() {
  return Math.random().toString(36).slice(2, 10);
}

function fmt(n: number) {
  return "$" + Math.round(n).toLocaleString("en-CA", { maximumFractionDigits: 0 });
}

function fmtCurrency(n: number, currency: string) {
  return new Intl.NumberFormat("en-CA", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(Math.round(n));
}

function fmtComparable(value: string | number | undefined, available: boolean, currency: string) {
  if (!available || value === "" || value === undefined || value === null) return "N/A";
  return fmtCurrency(money(value), currency);
}

function pctChange(current: number, previous: number, previousAvailable = true) {
  if (!previousAvailable || previous === 0) return "N/A";
  const pct = ((current - previous) / Math.abs(previous)) * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
}

function fmtSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function money(v: string | number | undefined) {
  const n = Math.round(Number(String(v || 0).replace(/,/g, "")));
  return Number.isFinite(n) ? n : 0;
}

function paid(user: any) {
  return user?.subscriptionStatus === "active" && (user?.planType === "monthly" || user?.planType === "annual");
}

function blankItem(type: ItemType = "asset"): StatementLineItem {
  return {
    id: makeId(),
    sourceType: "manual",
    investorName: "Primary Investor",
    familyName: "",
    institutionName: "",
    type,
    category: "Other",
    subcategory: "",
    name: "",
    amount: "",
    priorValue: "",
    changeAmount: "0",
    reportingPeriod: DEFAULT_PERIOD,
    confidenceScore: 100,
    verified: false,
    sourceTextSnippet: "",
    notes: "",
    needsReview: false,
    included: true,
    treatment: "Included",
    warning: "",
    previousAvailable: false,
  };
}

function normalizeParsedItem(raw: any): StatementLineItem {
  const amount = money(raw.amount);
  const hasPrior = raw.priorValue !== undefined && raw.priorValue !== null && String(raw.priorValue).trim() !== "";
  const priorValue = hasPrior ? money(raw.priorValue) : 0;
  const warning = raw.notes || raw.reviewReason || (!hasPrior ? "Previous-period value unavailable" : "");
  return {
    id: raw.tempId || makeId(),
    documentId: raw.documentId ?? null,
    sourceType: "parsed",
    investorName: raw.investorName || "Primary Investor",
    familyName: raw.familyName || "",
    institutionName: raw.institutionName || "",
    type: raw.type === "liability" ? "liability" : "asset",
    category: raw.category || "Other",
    subcategory: raw.subcategory || "",
    name: raw.name || "Review item",
    amount: String(amount || ""),
    priorValue: String(priorValue || ""),
    changeAmount: String(money(raw.changeAmount || amount - priorValue)),
    reportingPeriod: raw.reportingPeriod || DEFAULT_PERIOD,
    confidenceScore: Math.max(0, Math.min(100, Number(raw.confidenceScore ?? 60))),
    verified: !!raw.verified,
    sourceTextSnippet: raw.sourceTextSnippet || "",
    notes: raw.notes || raw.reviewReason || "",
    needsReview: !!raw.needsReview || Number(raw.confidenceScore ?? 0) < 70 || !hasPrior,
    source: raw.source,
    included: true,
    treatment: !hasPrior || raw.needsReview ? "Review required" : "Included",
    warning,
    previousAvailable: hasPrior,
  };
}

function normalizeMoneyInput(value: string) {
  return value.replace(/[^\d.,-]/g, "").replace(/,/g, "");
}

function groupItems(items: StatementLineItem[]) {
  const grouped = new Map<string, Map<ItemType, Map<string, Map<string, StatementLineItem[]>>>>();
  for (const item of items) {
    const investor = item.investorName || "Primary Investor";
    const category = item.category || "Other";
    const subcategory = item.subcategory || "Other";
    if (!grouped.has(investor)) grouped.set(investor, new Map());
    const byType = grouped.get(investor)!;
    if (!byType.has(item.type)) byType.set(item.type, new Map());
    const byCategory = byType.get(item.type)!;
    if (!byCategory.has(category)) byCategory.set(category, new Map());
    const bySub = byCategory.get(category)!;
    if (!bySub.has(subcategory)) bySub.set(subcategory, []);
    bySub.get(subcategory)!.push(item);
  }
  return grouped;
}

function RowEditor({
  item, onChange, onDelete,
}: {
  item: StatementLineItem;
  onChange: (id: string, field: keyof StatementLineItem, value: string | boolean) => void;
  onDelete: (id: string) => void;
}) {
  const lowConfidence = item.confidenceScore < 70 || item.needsReview;
  const invalid = item.name.trim().length === 0 || money(item.amount) < 0;

  return (
    <div
      className="min-w-[1640px] grid grid-cols-[70px_130px_155px_190px_190px_135px_145px_135px_150px_150px_105px_190px_44px] gap-2 items-center px-3 py-2 border-b"
      style={{ borderColor: BORDER, background: lowConfidence ? "rgba(251,191,36,0.07)" : "transparent" }}
    >
      <button
        onClick={() => onChange(item.id, "included", !item.included)}
        className="h-8 rounded-md border text-xs font-bold"
        style={{
          borderColor: item.included ? "rgba(74,222,128,0.35)" : BORDER,
          background: item.included ? "rgba(74,222,128,0.12)" : "rgba(255,255,255,0.04)",
          color: item.included ? GREEN : MUTED,
        }}
        data-testid={`button-include-${item.id}`}
      >
        {item.included ? "In" : "Out"}
      </button>
      <Input value={item.investorName} onChange={e => onChange(item.id, "investorName", e.target.value)} className="h-8 bg-white/5 border-white/10 text-white" data-testid={`input-investor-${item.id}`} />
      <select value={item.category} onChange={e => onChange(item.id, "category", e.target.value)} className="h-8 rounded-md border px-2 text-sm text-white" style={{ background: CARD2, borderColor: BORDER }} data-testid={`select-category-${item.id}`}>
        {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
      </select>
      <Input value={item.institutionName} onChange={e => onChange(item.id, "institutionName", e.target.value)} className="h-8 bg-white/5 border-white/10 text-white" placeholder="Institution / account" data-testid={`input-institution-${item.id}`} />
      <Input value={item.name} onChange={e => onChange(item.id, "name", e.target.value)} className={`h-8 bg-white/5 text-white ${invalid ? "border-red-400/50" : "border-white/10"}`} data-testid={`input-name-${item.id}`} />
      <Input inputMode="decimal" value={item.amount} onChange={e => onChange(item.id, "amount", normalizeMoneyInput(e.target.value))} className="h-8 bg-white/5 border-white/10 text-white text-right" data-testid={`input-current-${item.id}`} />
      <Input inputMode="decimal" value={item.previousAvailable ? item.priorValue : ""} placeholder="N/A" onChange={e => { onChange(item.id, "priorValue", normalizeMoneyInput(e.target.value)); onChange(item.id, "previousAvailable", e.target.value.trim().length > 0); }} className="h-8 bg-white/5 border-white/10 text-white text-right" data-testid={`input-prior-${item.id}`} />
      <select value={item.type} onChange={e => onChange(item.id, "type", e.target.value)} className="h-8 rounded-md border px-2 text-sm text-white" style={{ background: CARD2, borderColor: BORDER }} data-testid={`select-type-${item.id}`}>
        <option value="asset">Asset</option>
        <option value="liability">Liability</option>
      </select>
      <Input value={item.source || ""} disabled className="h-8 bg-white/5 border-white/10 text-white/70" data-testid={`input-source-${item.id}`} />
      <select value={item.treatment} onChange={e => onChange(item.id, "treatment", e.target.value)} className="h-8 rounded-md border px-2 text-sm text-white" style={{ background: CARD2, borderColor: BORDER }} data-testid={`select-treatment-${item.id}`}>
        <option value="Included">Included</option>
        <option value="Already included">Already included</option>
        <option value="Disclosed only">Disclosed only</option>
        <option value="Review required">Review required</option>
      </select>
      <button
        onClick={() => onChange(item.id, "verified", !item.verified)}
        className="h-8 rounded-md border text-xs font-bold"
        style={{
          borderColor: item.verified ? "rgba(74,222,128,0.35)" : BORDER,
          background: item.verified ? "rgba(74,222,128,0.12)" : "rgba(255,255,255,0.04)",
          color: item.verified ? GREEN : MUTED,
        }}
        data-testid={`button-verify-${item.id}`}
      >
        {item.verified ? "Verified" : `${item.confidenceScore}%`}
      </button>
      <p className="text-xs truncate" title={item.warning || item.notes || item.sourceTextSnippet} style={{ color: item.warning ? RED : MUTED }} data-testid={`text-warning-${item.id}`}>
        {item.warning || item.notes || (item.needsReview ? "Review required" : "OK")}
      </p>
      <button onClick={() => onDelete(item.id)} className="text-red-300/60 hover:text-red-300" data-testid={`button-delete-${item.id}`}>
        <Trash2 className="w-4 h-4" />
      </button>
    </div>
  );
}

export default function NetWorth() {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>("upload");
  const [dragging, setDragging] = useState(false);
  const [showSignupGate, setShowSignupGate] = useState(false);
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);
  const [documents, setDocuments] = useState<ParsedDocument[]>([]);
  const [reviewItems, setReviewItems] = useState<StatementLineItem[]>([]);
  const [allItems, setAllItems] = useState<StatementLineItem[]>([]);
  const [familyName, setFamilyName] = useState("");
  const [reportingPeriod, setReportingPeriod] = useState(DEFAULT_PERIOD);
  const [previousPeriod, setPreviousPeriod] = useState("");
  const [currency, setCurrency] = useState("CAD");
  const [selectedInvestor, setSelectedInvestor] = useState("combined");
  const [columnTool, setColumnTool] = useState<ColumnTool>(null);
  const [selectedColumn, setSelectedColumn] = useState(REVIEW_COLUMNS[4]);
  const [columnRename, setColumnRename] = useState("");
  const [mergeColumns, setMergeColumns] = useState<string[]>([]);
  const [semanticField, setSemanticField] = useState("Current Period Value");
  const [reviewColumns, setReviewColumns] = useState(REVIEW_COLUMNS);
  const [parsing, setParsing] = useState(false);
  const isPro = paid(user);

  const visibleItems = selectedInvestor === "combined"
    ? allItems
    : allItems.filter(i => (i.investorName || "Primary Investor") === selectedInvestor);
  const consolidatedItems = visibleItems.filter(i => i.included && i.treatment === "Included");
  const investors = Array.from(new Set(allItems.map(i => i.investorName || "Primary Investor")));
  const assets = consolidatedItems.filter(i => i.type === "asset");
  const liabilities = consolidatedItems.filter(i => i.type === "liability");
  const totalAssets = assets.reduce((sum, item) => sum + money(item.amount), 0);
  const totalLiabilities = liabilities.reduce((sum, item) => sum + money(item.amount), 0);
  const priorAssets = assets.reduce((sum, item) => sum + (item.previousAvailable ? money(item.priorValue) : 0), 0);
  const priorLiabilities = liabilities.reduce((sum, item) => sum + (item.previousAvailable ? money(item.priorValue) : 0), 0);
  const priorNetWorth = priorAssets - priorLiabilities;
  const netWorth = totalAssets - totalLiabilities;
  const netWorthChange = netWorth - priorNetWorth;
  const rowsRequiringReview = reviewItems.filter(item => item.needsReview || item.treatment === "Review required").length;
  const possibleDuplicates = reviewItems.filter(item => /duplicate|already included/i.test(`${item.warning} ${item.notes} ${item.sourceTextSnippet}`)).length;
  const grouped = useMemo(() => groupItems(consolidatedItems), [consolidatedItems]);

  function updateReviewItem(id: string, field: keyof StatementLineItem, value: string | boolean) {
    setReviewItems(prev => prev.map(item => {
      if (item.id !== id) return item;
      const next = { ...item, [field]: value } as StatementLineItem;
      if (field === "amount" || field === "priorValue") next.changeAmount = String(money(next.amount) - money(next.priorValue));
      return next;
    }));
  }

  function closeColumnTool() {
    setColumnTool(null);
    setColumnRename("");
    setMergeColumns([]);
  }

  function applyColumnTool() {
    if (columnTool === "rename" && columnRename.trim()) {
      setReviewColumns(prev => prev.map(column => column === selectedColumn ? columnRename.trim() : column));
      setSelectedColumn(columnRename.trim());
      toast({ title: "Column renamed", description: `${selectedColumn} is now ${columnRename.trim()}.` });
    } else if (columnTool === "delete") {
      setReviewColumns(prev => prev.filter(column => column !== selectedColumn));
      toast({ title: "Column hidden", description: `${selectedColumn} was removed from the review view.` });
    } else if (columnTool === "merge" && mergeColumns.length > 1) {
      toast({ title: "Columns merged", description: `${mergeColumns.join(" + ")} will be reviewed as one source field.` });
    } else if (columnTool === "map") {
      toast({ title: "Column mapped", description: `${selectedColumn} maps to ${semanticField}.` });
    }
    closeColumnTool();
  }

  function sampleItems(): StatementLineItem[] {
    return [
      {
        ...blankItem("asset"),
        id: makeId(),
        investorName: "Cindy",
        institutionName: "National Bank - CAD Margin",
        category: "Non-registered investments",
        name: "CAD Margin account",
        amount: "186400",
        priorValue: "176250",
        changeAmount: "10150",
        previousAvailable: true,
        confidenceScore: 92,
        verified: true,
        source: "synthetic-national-bank-format-a.pdf",
      },
      {
        ...blankItem("asset"),
        id: makeId(),
        investorName: "Cindy",
        institutionName: "National Bank - USD Margin",
        category: "Margin accounts",
        name: "USD Margin account - CAD equivalent",
        amount: "128900",
        priorValue: "119500",
        changeAmount: "9400",
        previousAvailable: true,
        confidenceScore: 88,
        verified: true,
        source: "synthetic-national-bank-format-a.pdf",
        notes: "USD balance retained as support; CAD-equivalent value used.",
      },
      {
        ...blankItem("asset"),
        id: makeId(),
        investorName: "Jay",
        institutionName: "National Bank - CAD RRIF",
        category: "RRIF",
        name: "CAD RRIF",
        amount: "242000",
        priorValue: "",
        changeAmount: "242000",
        previousAvailable: false,
        treatment: "Review required",
        confidenceScore: 84,
        source: "synthetic-national-bank-format-b.pdf",
        warning: "Previous-period value unavailable",
        needsReview: true,
      },
      {
        ...blankItem("liability"),
        id: makeId(),
        investorName: "Family",
        institutionName: "TD",
        category: "Mortgages",
        name: "Primary residence mortgage",
        amount: "320000",
        priorValue: "330000",
        changeAmount: "-10000",
        previousAvailable: true,
        confidenceScore: 90,
        verified: true,
        source: "sample-mortgage.csv",
      },
    ];
  }

  function useSampleStatements() {
    const rows = sampleItems();
    setDocuments([
      { originalName: "synthetic-national-bank-format-a.pdf", status: "ready", fileSize: 284000, warnings: ["Sample statement loaded by user request."] },
      { originalName: "synthetic-national-bank-format-b.pdf", status: "needs-review", fileSize: 251000, warnings: ["Missing previous-period values are shown as N/A."] },
    ]);
    setReviewItems(rows);
    setStep("review");
    toast({ title: "Sample statements loaded", description: "Demo rows were loaded because you selected Use Sample Statements." });
  }

  function updateItem(id: string, field: keyof StatementLineItem, value: string | boolean) {
    setAllItems(prev => prev.map(item => {
      if (item.id !== id) return item;
      const next = { ...item, [field]: value } as StatementLineItem;
      if (field === "amount" || field === "priorValue") next.changeAmount = String(money(next.amount) - money(next.priorValue));
      return next;
    }));
  }

  async function handleFiles(fileList: FileList | null) {
    if (!fileList) return;
    if (!user) { setShowSignupGate(true); return; }
    const files = Array.from(fileList);
    const empty = files.find(file => file.size === 0);
    const invalid = files.find(file => file.size > MAX_SIZE || !ACCEPTED.split(",").some(ext => file.name.toLowerCase().endsWith(ext)));
    if (empty || invalid) {
      const doc = empty || invalid!;
      setDocuments(files.map(file => ({
        originalName: file.name,
        status: file === empty ? "unreadable" : file === invalid ? "unsupported" : "ready",
        fileSize: file.size,
        error: file === empty ? "File is empty or unreadable." : file === invalid ? "Unsupported type or file is larger than 10 MB." : undefined,
      })));
      toast({ title: empty ? "Unreadable file" : "Unsupported file", description: "Upload non-empty PDF, JPG, PNG, CSV, or XLSX files up to 10 MB.", variant: "destructive" });
      return;
    }

    const form = new FormData();
    files.forEach(file => form.append("files", file));
    setParsing(true);
    setDocuments(files.map(file => ({ originalName: file.name, status: "reading", fileSize: file.size, warnings: [`${fmtSize(file.size)} reading...`] })));

    try {
      const res = await fetch("/api/net-worth/parse", { method: "POST", body: form, credentials: "include" });
      if (!res.ok) {
        const error = await res.json().catch(() => ({ message: "Parsing failed." }));
        throw new Error(error.message || "Parsing failed.");
      }
      const payload = await res.json();
      setDocuments((payload.documents || []).map((doc: ParsedDocument) => ({
        ...doc,
        fileSize: files.find(file => file.name === doc.originalName)?.size,
      })));
      const parsed = (payload.items || []).map(normalizeParsedItem);
      setReviewItems(parsed);
      if (parsed.length === 0) {
        toast({
          title: "No financial balances found",
          description: "We could not extract financial balances from this document. Please review the file or enter the values manually.",
          variant: "destructive",
        });
        return;
      }
      setStep("review");
      toast({
        title: "Document parsed",
        description: `${parsed.length} line item${parsed.length === 1 ? "" : "s"} ready for review.`,
      });
    } catch (err: any) {
      toast({ title: "Could not parse upload", description: err.message, variant: "destructive" });
      setDocuments(files.map(file => ({ originalName: file.name, status: "error", error: err.message })));
    } finally {
      setParsing(false);
    }
  }

  function confirmReview() {
    const valid = reviewItems.filter(item => item.name.trim() && (!item.included || money(item.amount) >= 0));
    const counted = valid.filter(item => item.included && item.treatment === "Included");
    if (counted.length === 0) {
      toast({ title: "Add at least one included row", description: "Rows marked Already included or Disclosed only are kept for support but not consolidated.", variant: "destructive" });
      return;
    }
    setAllItems(prev => [...prev, ...valid]);
    setReviewItems([]);
    setDocuments([]);
    setStep("builder");
  }

  function addManualItem(type: ItemType = "asset") {
    const item = { ...blankItem(type), familyName, reportingPeriod };
    if (step === "review") setReviewItems(prev => [...prev, item]);
    else {
      setAllItems(prev => [...prev, item]);
      setStep("builder");
    }
  }

  const saveStatement = useMutation({
    mutationFn: async () => {
      const payload = {
        title: `Statement of Net Worth - ${reportingPeriod}`,
        familyName,
        reportingPeriod,
        totalAssets: Math.round(totalAssets),
        totalLiabilities: Math.round(totalLiabilities),
        items: allItems.filter(item => item.included && item.treatment === "Included").map(item => ({
          documentId: item.documentId ?? null,
          sourceType: item.sourceType,
          investorName: item.investorName,
          familyName: item.familyName || familyName,
          institutionName: item.institutionName,
          type: item.type,
          category: item.category || "Other",
          subcategory: item.subcategory,
          name: item.name,
          amount: money(item.amount),
          priorValue: money(item.priorValue),
          changeAmount: money(item.changeAmount),
          reportingPeriod: item.reportingPeriod || reportingPeriod,
          confidenceScore: item.confidenceScore,
          verified: item.verified,
          sourceTextSnippet: item.sourceTextSnippet,
          notes: item.notes,
        })),
      };
      return apiRequest("POST", "/api/net-worth/save", payload);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/net-worth"] });
      qc.invalidateQueries({ queryKey: ["/api/reports"] });
      toast({ title: "Statement saved" });
    },
    onError: (err: any) => toast({ title: "Could not save", description: err.message, variant: "destructive" }),
  });

  async function handleSave() {
    if (!user) { setShowSignupGate(true); return; }
    if (!isPro) { setShowUpgradeModal(true); return; }
    saveStatement.mutate();
  }

  async function handleExport() {
    if (!user) { setShowSignupGate(true); return; }
    try {
      await apiRequest("POST", "/api/net-worth/export-check", {});
      window.print();
    } catch {
      setShowUpgradeModal(true);
    }
  }

  const assetShare = totalAssets + totalLiabilities === 0 ? 50 : (totalAssets / (totalAssets + totalLiabilities)) * 100;

  return (
    <AppLayout>
      <style>{`
        .net-worth-v2 { font-family: Aptos, Calibri, Arial, sans-serif; }
        @media print {
          nav, header, .no-print { display: none !important; }
          body { background: white !important; color: black !important; }
          .print-panel { background: white !important; color: #111827 !important; border-color: #d1d5db !important; }
          .print-text { color: #111827 !important; }
        }
      `}</style>
      <SignupGateModal open={showSignupGate} onClose={() => setShowSignupGate(false)} title="Create a Free Account to Upload" description="Sign up to upload your documents and build your net worth statement." />
      <NetWorthUpgradeModal open={showUpgradeModal} onClose={() => setShowUpgradeModal(false)} />

      <div className="net-worth-v2 container mx-auto px-4 py-10 max-w-7xl">
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border mb-4 text-xs font-semibold" style={{ background: "rgba(197,163,90,0.08)", borderColor: GOLD_BORDER, color: GOLD }}>
            Statement of Net Worth
          </div>
          <h1 className="text-3xl sm:text-5xl font-bold text-white mb-3">Create a Professional Net Worth Statement</h1>
          <p className="text-base max-w-2xl mx-auto" style={{ color: MUTED }}>Upload statements, review extracted rows, or enter numbers manually.</p>
        </div>

        <div className="grid grid-cols-3 gap-2 mb-8 no-print">
          {["Upload", "Review", "Net Worth"].map((label, idx) => {
            const active = (idx === 0 && step === "upload") || (idx === 1 && step === "review") || (idx === 2 && step === "builder");
            return (
              <div key={label} className="rounded-lg border px-3 py-2 text-center text-sm font-bold" style={{ borderColor: active ? GOLD_BORDER : BORDER, background: active ? "rgba(197,163,90,0.12)" : CARD, color: active ? GOLD : MUTED }}>
                {idx + 1}. {label}
              </div>
            );
          })}
        </div>

        {step === "upload" && (
          <div className="grid lg:grid-cols-[1.1fr_0.9fr] gap-6">
            <div
              onDragOver={e => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={e => { e.preventDefault(); setDragging(false); handleFiles(e.dataTransfer.files); }}
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[360px] rounded-2xl border-2 border-dashed flex flex-col items-center justify-center text-center cursor-pointer transition-colors"
              style={{ borderColor: dragging ? GOLD : GOLD_BORDER, background: dragging ? "rgba(197,163,90,0.10)" : CARD }}
            >
              <input ref={fileInputRef} type="file" className="hidden" multiple accept={ACCEPTED} onChange={e => { handleFiles(e.target.files); e.target.value = ""; }} data-testid="input-net-worth-upload" />
              <Upload className="w-12 h-12 mb-4" style={{ color: GOLD }} />
              <p className="text-xl font-bold text-white mb-2">{parsing ? "Parsing documents..." : "Drop files here or browse"}</p>
              <p className="text-sm max-w-md" style={{ color: MUTED }}>PDF, JPG, PNG, CSV, XLSX, OCR scans, and Adobe-exported statements up to 10 MB each.</p>
              {parsing && <RefreshCw className="w-6 h-6 mt-6 animate-spin" style={{ color: GOLD }} />}
            </div>

            <div className="rounded-2xl border p-6" style={{ background: CARD, borderColor: BORDER }}>
              <h2 className="text-lg font-bold text-white mb-2">Report Setup</h2>
              <p className="text-sm mb-4" style={{ color: MUTED }}>Know Your Net Worth. Build Your Financial Future.</p>
              <div className="grid gap-3 mb-4">
                <Input value={familyName} onChange={e => setFamilyName(e.target.value)} placeholder="Family or group name" className="bg-white/5 border-white/10 text-white" />
                <Input value={reportingPeriod} onChange={e => setReportingPeriod(e.target.value)} placeholder="Current-period date, e.g. 2026-07-31" className="bg-white/5 border-white/10 text-white" data-testid="input-current-period-date" />
                <Input value={previousPeriod} onChange={e => setPreviousPeriod(e.target.value)} placeholder="Previous-period date, e.g. 2026-06-30" className="bg-white/5 border-white/10 text-white" data-testid="input-previous-period-date" />
                <select value={currency} onChange={e => setCurrency(e.target.value)} className="h-10 rounded-md border px-3 text-sm text-white" style={{ background: CARD2, borderColor: BORDER }} data-testid="select-report-currency">
                  <option value="CAD">CAD</option>
                  <option value="USD">USD</option>
                </select>
              </div>
              <div className="flex flex-wrap gap-3">
                <Button onClick={() => addManualItem("asset")} className="font-bold" style={{ background: "rgba(74,222,128,0.12)", color: GREEN, border: "1px solid rgba(74,222,128,0.3)" }} data-testid="button-add-manual-asset">
                  <Plus className="w-4 h-4 mr-1.5" />Add Asset
                </Button>
                <Button onClick={() => addManualItem("liability")} className="font-bold" style={{ background: "rgba(248,113,113,0.12)", color: RED, border: "1px solid rgba(248,113,113,0.3)" }} data-testid="button-add-manual-liability">
                  <Plus className="w-4 h-4 mr-1.5" />Add Liability
                </Button>
                <Button onClick={useSampleStatements} variant="outline" className="font-bold border text-white" style={{ borderColor: GOLD_BORDER }} data-testid="button-use-sample-statements">
                  <FileText className="w-4 h-4 mr-1.5" />Use Sample Statements
                </Button>
              </div>
              <div className="rounded-xl border p-3 mt-5 flex gap-3" style={{ background: "rgba(255,255,255,0.03)", borderColor: BORDER }}>
                <ShieldCheck className="w-5 h-5 shrink-0" style={{ color: GOLD }} />
                <p className="text-xs" style={{ color: MUTED }}>
                  Your financial documents are private and are used only to prepare your net worth report. Uploaded files are processed in your private authenticated workspace and are never public URLs.
                </p>
              </div>
              {documents.length > 0 && (
                <div className="mt-6 space-y-2">
                  {documents.map(doc => (
                    <div key={doc.originalName} className="rounded-lg border p-3 text-sm" style={{ borderColor: BORDER, background: CARD2 }}>
                      <div className="flex items-center justify-between gap-3">
                        <p className="font-semibold text-white">{doc.originalName}</p>
                        <span className="text-xs uppercase font-bold" style={{ color: doc.status === "error" || doc.status === "unsupported" || doc.status === "unreadable" ? RED : doc.status === "reading" ? GOLD : GREEN }}>{doc.status}</span>
                      </div>
                      <p className="text-xs" style={{ color: MUTED }}>{doc.fileSize !== undefined ? fmtSize(doc.fileSize) : ""}</p>
                      <p style={{ color: doc.status === "error" || doc.status === "unsupported" || doc.status === "unreadable" ? RED : MUTED }}>{doc.error || doc.warnings?.[0] || doc.status}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {step === "review" && (
          <div className="rounded-2xl border overflow-hidden" style={{ background: CARD, borderColor: BORDER }}>
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-5 border-b" style={{ borderColor: BORDER }}>
              <div>
                <h2 className="text-xl font-bold text-white">Review & Reconcile Extracted Line Items</h2>
                <p className="text-sm" style={{ color: MUTED }}>Edit extracted values, resolve duplicates, choose treatments, and confirm before generating the statement.</p>
              </div>
              <Button onClick={() => addManualItem("asset")} variant="outline" className="text-white border" style={{ borderColor: GOLD_BORDER }} data-testid="button-add-review-row">
                <Plus className="w-4 h-4 mr-1.5" />Add Row
              </Button>
            </div>
            <div className="px-5 py-4 border-b" style={{ borderColor: BORDER }}>
              <div className="flex flex-wrap gap-2">
                {[
                  ["rename", "Rename Column"],
                  ["delete", "Delete Column"],
                  ["merge", "Merge Columns"],
                  ["map", "Update Selected Column"],
                ].map(([tool, label]) => (
                  <Button
                    key={tool}
                    type="button"
                    variant="outline"
                    className="border text-white"
                    style={{ borderColor: BORDER }}
                    onClick={() => setColumnTool(tool as ColumnTool)}
                    data-testid={`button-column-${tool}`}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              {columnTool && (
                <div className="mt-4 rounded-xl border p-4" style={{ background: "rgba(255,255,255,0.04)", borderColor: BORDER }} data-testid="column-tool-panel">
                  <div className="grid md:grid-cols-3 gap-3">
                    <label className="text-sm font-semibold text-white">
                      Column
                      <select value={selectedColumn} onChange={e => setSelectedColumn(e.target.value)} className="mt-2 w-full rounded-md border px-3 py-2 text-sm text-white" style={{ background: CARD2, borderColor: BORDER }} data-testid="select-column-tool-column">
                        {reviewColumns.map(column => <option key={column} value={column}>{column}</option>)}
                      </select>
                    </label>
                    {columnTool === "rename" && (
                      <label className="text-sm font-semibold text-white">
                        New name
                        <Input value={columnRename} onChange={e => setColumnRename(e.target.value)} placeholder={selectedColumn} className="mt-2 bg-white/5 border-white/10 text-white" data-testid="input-column-rename" />
                      </label>
                    )}
                    {columnTool === "merge" && (
                      <label className="text-sm font-semibold text-white">
                        Columns to merge
                        <select multiple value={mergeColumns} onChange={e => setMergeColumns(Array.from(e.target.selectedOptions).map(option => option.value))} className="mt-2 min-h-28 w-full rounded-md border px-3 py-2 text-sm text-white" style={{ background: CARD2, borderColor: BORDER }} data-testid="select-column-merge">
                          {reviewColumns.map(column => <option key={column} value={column}>{column}</option>)}
                        </select>
                      </label>
                    )}
                    {columnTool === "map" && (
                      <label className="text-sm font-semibold text-white">
                        Semantic field
                        <select value={semanticField} onChange={e => setSemanticField(e.target.value)} className="mt-2 w-full rounded-md border px-3 py-2 text-sm text-white" style={{ background: CARD2, borderColor: BORDER }} data-testid="select-semantic-field">
                          {SEMANTIC_FIELDS.map(field => <option key={field} value={field}>{field}</option>)}
                        </select>
                      </label>
                    )}
                  </div>
                  <div className="mt-4 flex gap-2">
                    <Button type="button" onClick={applyColumnTool} className="font-bold text-slate-950" style={{ background: GOLD }} data-testid="button-apply-column-tool">Apply</Button>
                    <Button type="button" variant="outline" onClick={closeColumnTool} className="border text-white" style={{ borderColor: BORDER }}>Cancel</Button>
                  </div>
                </div>
              )}
            </div>
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 p-4 border-b" style={{ borderColor: BORDER, background: "rgba(255,255,255,0.02)" }} data-testid="reconciliation-summary">
              {[
                ["Files processed", documents.length],
                ["Extracted rows", reviewItems.length],
                ["Rows requiring review", rowsRequiringReview],
                ["Possible duplicates", possibleDuplicates],
                ["Reconciled assets", fmtCurrency(reviewItems.filter(i => i.included && i.treatment === "Included" && i.type === "asset").reduce((sum, item) => sum + money(item.amount), 0), currency)],
                ["Reconciled liabilities", fmtCurrency(reviewItems.filter(i => i.included && i.treatment === "Included" && i.type === "liability").reduce((sum, item) => sum + money(item.amount), 0), currency)],
                ["Reconciled net worth", fmtCurrency(reviewItems.filter(i => i.included && i.treatment === "Included").reduce((sum, item) => sum + (item.type === "asset" ? money(item.amount) : -money(item.amount)), 0), currency)],
              ].map(([label, value]) => (
                <div key={String(label)} className="rounded-lg border p-3" style={{ borderColor: BORDER, background: CARD2 }}>
                  <p className="text-xs uppercase font-bold" style={{ color: DIM }}>{String(label)}</p>
                  <p className="text-lg font-bold text-white">{String(value)}</p>
                </div>
              ))}
            </div>
            {reviewItems.length === 0 ? (
              <div className="p-12 text-center">
                <FileText className="w-10 h-10 mx-auto mb-3" style={{ color: DIM }} />
                <p className="text-white font-semibold">No rows yet</p>
              </div>
            ) : (
              <div className="w-full max-w-full overflow-x-scroll overscroll-x-contain pb-3" tabIndex={0} aria-label="Financial rows; scroll horizontally to review every column">
                <div className="min-w-[1640px] grid grid-cols-[70px_130px_155px_190px_190px_135px_145px_135px_150px_150px_105px_190px_44px] gap-2 px-3 py-3 text-xs uppercase tracking-wider font-bold" style={{ color: DIM, background: "rgba(255,255,255,0.03)" }}>
                  <span>Include</span><span>Owner</span><span>Category</span><span>Institution / Account</span><span>Description</span><span className="text-right">Current value</span><span className="text-right">Previous value</span><span>Asset / Liability</span><span>Source filename</span><span>Treatment</span><span>Confidence</span><span>Warning / Status</span><span />
                </div>
                {reviewItems.map(item => <RowEditor key={item.id} item={item} onChange={updateReviewItem} onDelete={id => setReviewItems(prev => prev.filter(i => i.id !== id))} />)}
              </div>
            )}
            <div className="flex flex-wrap gap-3 p-5 border-t" style={{ borderColor: BORDER }}>
              <Button onClick={confirmReview} className="font-bold" style={{ background: GOLD, color: BG }} data-testid="button-generate-statement">
                <Check className="w-4 h-4 mr-1.5" />Confirm & Generate Statement
              </Button>
              <Button variant="outline" onClick={() => setStep("upload")} className="border text-white/70" style={{ borderColor: BORDER }} data-testid="button-back-upload">
                <ChevronLeft className="w-4 h-4 mr-1" />Back
              </Button>
            </div>
          </div>
        )}

        {step === "builder" && (
          <>
            <div className="grid md:grid-cols-3 gap-4 mb-6">
              {[
                { label: "Assets", current: totalAssets, previous: priorAssets, previousAvailable: assets.some(i => i.previousAvailable), color: GREEN, icon: <ArrowUpCircle className="w-5 h-5" /> },
                { label: "Net Worth", current: netWorth, previous: priorNetWorth, previousAvailable: consolidatedItems.some(i => i.previousAvailable), color: GOLD, icon: <Crown className="w-5 h-5" /> },
                { label: "Liabilities", current: totalLiabilities, previous: priorLiabilities, previousAvailable: liabilities.some(i => i.previousAvailable), color: RED, icon: <ArrowDownCircle className="w-5 h-5" /> },
              ].map(({ label, current, previous, previousAvailable, color, icon }) => (
                <div key={String(label)} className="rounded-2xl border p-5 print-panel" style={{ background: label === "Net Worth" ? "white" : CARD, borderColor: label === "Net Worth" ? GOLD : BORDER }}>
                  <div className="flex items-center gap-2 mb-3" style={{ color }}>{icon}<p className="text-xs font-bold uppercase tracking-widest">{label}</p></div>
                  <p className="text-3xl font-extrabold print-text" style={{ color: label === "Net Worth" ? BG : "white" }}>{fmtCurrency(current, currency)}</p>
                  <p className="text-xs mt-2 print-text" style={{ color: label === "Net Worth" ? "#475569" : MUTED }}>
                    Previous {fmtComparable(previous, previousAvailable, currency)} · Change {fmtCurrency(current - previous, currency)} · {pctChange(current, previous, previousAvailable)}
                  </p>
                </div>
              ))}
            </div>

            <div className="grid lg:grid-cols-[260px_1fr] gap-4 mb-6 no-print">
              <div className="rounded-xl border p-4" style={{ background: CARD, borderColor: BORDER }}>
                <label className="text-xs font-bold uppercase tracking-wider" style={{ color: DIM }}>Statement View</label>
                <select value={selectedInvestor} onChange={e => setSelectedInvestor(e.target.value)} className="w-full mt-2 h-10 rounded-lg border px-3 text-white" style={{ background: CARD2, borderColor: BORDER }} data-testid="select-statement-view">
                  <option value="combined">Combined Family</option>
                  {investors.map(name => <option key={name} value={name}>{name}</option>)}
                </select>
              </div>
              <div className="rounded-xl border p-4 grid sm:grid-cols-2 lg:grid-cols-4 gap-3" style={{ background: CARD, borderColor: BORDER }}>
                <Input value={familyName} onChange={e => setFamilyName(e.target.value)} placeholder="Family/group name" className="bg-white/5 border-white/10 text-white" data-testid="input-report-family" />
                <Input value={reportingPeriod} onChange={e => setReportingPeriod(e.target.value)} placeholder="Current period date" className="bg-white/5 border-white/10 text-white" data-testid="input-report-period" />
                <Input value={previousPeriod} onChange={e => setPreviousPeriod(e.target.value)} placeholder="Previous period date" className="bg-white/5 border-white/10 text-white" data-testid="input-report-previous-period" />
                <select value={currency} onChange={e => setCurrency(e.target.value)} className="h-10 rounded-lg border px-3 text-white" style={{ background: CARD2, borderColor: BORDER }} data-testid="select-report-builder-currency">
                  <option value="CAD">CAD</option>
                  <option value="USD">USD</option>
                </select>
              </div>
            </div>

            <div className="grid lg:grid-cols-[1fr_360px] gap-6">
              <div className="rounded-2xl border p-6 print-panel" style={{ background: "white", borderColor: "rgba(15,23,42,0.15)", color: "#0f172a" }} data-testid="net-worth-report">
                <div className="mb-6 border-b pb-4" style={{ borderColor: "#d1d5db" }}>
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <p className="text-xs uppercase tracking-widest font-bold mb-1" style={{ color: "#991b1b" }}>CONFIDENTIAL</p>
                      <h2 className="text-2xl font-bold" style={{ color: "#0f172a" }}>Consolidated Statement of Net Worth</h2>
                      <p className="text-sm" style={{ color: "#475569" }}>{familyName || "Individual / Family / Group"}</p>
                    </div>
                    <div className="text-right">
                      <p className="font-bold">adavi.ai</p>
                      <p className="text-xs" style={{ color: "#475569" }}>{currency}</p>
                    </div>
                  </div>
                  <div className="grid sm:grid-cols-3 gap-3 mt-4 text-sm">
                    <p><b>Current period:</b> {reportingPeriod || DEFAULT_PERIOD}</p>
                    <p><b>Previous period:</b> {previousPeriod || "N/A"}</p>
                    <p><b>Reporting currency:</b> {currency}</p>
                  </div>
                </div>
                {visibleItems.length === 0 ? (
                  <div className="py-12 text-center">
                    <AlertCircle className="w-10 h-10 mx-auto mb-3" style={{ color: DIM }} />
                    <p className="font-semibold text-white print-text">No statement rows yet</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {Array.from(grouped.entries()).map(([investor, byType]) => (
                      <details key={investor} open className="rounded-xl border p-3" style={{ borderColor: BORDER }}>
                        <summary className="cursor-pointer font-bold print-text" style={{ color: "#0f172a" }}>{investor}</summary>
                        {(["asset", "liability"] as ItemType[]).map(type => {
                          const byCategory = byType.get(type);
                          if (!byCategory) return null;
                          return (
                            <div key={type} className="mt-3">
                              <p className="text-xs font-bold uppercase tracking-wider mb-2" style={{ color: type === "asset" ? GREEN : RED }}>{type === "asset" ? "Assets" : "Liabilities"}</p>
                              {Array.from(byCategory.entries()).map(([category, bySub]) => (
                                <details key={category} open className="ml-2 mb-2">
                                  <summary className="cursor-pointer text-sm font-semibold print-text" style={{ color: "#0f172a" }}>{category}</summary>
                                  {Array.from(bySub.entries()).map(([sub, rows]) => (
                                    <div key={sub} className="ml-4 mt-2">
                                      <p className="text-xs font-semibold mb-1" style={{ color: DIM }}>{sub || "Other"}</p>
                                      {rows.map(row => (
                                        <div key={row.id} className="grid grid-cols-[1fr_120px_120px_120px_80px] gap-2 py-1.5 border-b text-sm" style={{ borderColor: "#e5e7eb" }}>
                                          <span className="print-text" style={{ color: "#0f172a" }}>{row.name}<span style={{ color: "#64748b" }}> {row.institutionName ? `- ${row.institutionName}` : ""}</span></span>
                                          <span className="text-right print-text">{fmtCurrency(money(row.amount), currency)}</span>
                                          <span className="text-right print-text">{fmtComparable(row.priorValue, row.previousAvailable, currency)}</span>
                                          <span className="text-right" style={{ color: money(row.changeAmount) >= 0 ? "#15803d" : "#b91c1c" }}>{fmtCurrency(money(row.changeAmount), currency)}</span>
                                          <span className="text-right" style={{ color: "#64748b" }}>{pctChange(money(row.amount), money(row.priorValue), row.previousAvailable)}</span>
                                        </div>
                                      ))}
                                    </div>
                                  ))}
                                </details>
                              ))}
                            </div>
                          );
                        })}
                      </details>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-2xl border p-5 print-panel" style={{ background: CARD, borderColor: BORDER }}>
                <h2 className="text-lg font-bold text-white mb-4 print-text">Net Worth Variance Analysis</h2>
                <div className="w-48 h-48 rounded-full mx-auto mb-5" style={{ background: `conic-gradient(${GOLD} 0 ${assetShare}%, ${RED} ${assetShare}% 100%)` }} />
                <div className="space-y-3">
                  <div className="flex justify-between text-sm"><span style={{ color: MUTED }}>Assets</span><b className="text-white print-text">{fmtCurrency(totalAssets, currency)}</b></div>
                  <div className="flex justify-between text-sm"><span style={{ color: MUTED }}>Liabilities</span><b className="text-white print-text">{fmtCurrency(totalLiabilities, currency)}</b></div>
                  <div className="flex justify-between text-sm"><span style={{ color: MUTED }}>Previous net worth</span><b className="text-white print-text">{consolidatedItems.some(i => i.previousAvailable) ? fmtCurrency(priorNetWorth, currency) : "N/A"}</b></div>
                  <div className="flex justify-between text-sm border-t pt-3" style={{ borderColor: BORDER }}><span style={{ color: MUTED }}>Net worth change</span><b style={{ color: netWorthChange >= 0 ? GREEN : RED }}>{fmtCurrency(netWorthChange, currency)}</b></div>
                  <div className="flex justify-between text-sm"><span style={{ color: MUTED }}>Change %</span><b className="text-white print-text">{pctChange(netWorth, priorNetWorth, consolidatedItems.some(i => i.previousAvailable))}</b></div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-3 mt-6 no-print">
              <Button variant="outline" onClick={() => setStep("upload")} className="border text-white/70" style={{ borderColor: BORDER }} data-testid="button-upload-more">
                <ChevronLeft className="w-4 h-4 mr-1" />Upload More
              </Button>
              <Button onClick={() => addManualItem("asset")} className="font-semibold" style={{ background: "rgba(255,255,255,0.07)", color: "white", border: `1px solid ${BORDER}` }} data-testid="button-add-manual-row">
                <Plus className="w-4 h-4 mr-1.5" />Add Manual Row
              </Button>
              <Button onClick={() => setStep("review")} variant="outline" className="border text-white/70" style={{ borderColor: BORDER }} data-testid="button-review-rows">
                <RefreshCw className="w-4 h-4 mr-1.5" />Review Rows
              </Button>
              <Button onClick={handleSave} disabled={saveStatement.isPending || allItems.length === 0} className="font-semibold" style={{ background: isPro ? "rgba(255,255,255,0.07)" : "rgba(197,163,90,0.08)", color: isPro ? "white" : GOLD, border: `1px solid ${isPro ? BORDER : GOLD_BORDER}` }} data-testid="button-save-net-worth">
                {!isPro ? <Lock className="w-4 h-4 mr-1.5" /> : <Save className="w-4 h-4 mr-1.5" />}
                {saveStatement.isPending ? "Saving..." : isPro ? "Save Statement" : "Save (Premium)"}
              </Button>
              <Button onClick={handleExport} className="font-semibold" style={{ background: isPro ? GOLD : "rgba(197,163,90,0.12)", color: isPro ? BG : GOLD }} data-testid="button-print-download">
                {!isPro ? <Lock className="w-4 h-4 mr-1.5" /> : <Download className="w-4 h-4 mr-1.5" />}Print / Download
              </Button>
            </div>

            {!isPro && (
              <div className="rounded-2xl border p-5 mt-5 no-print" style={{ background: "rgba(197,163,90,0.06)", borderColor: GOLD_BORDER }}>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <Crown className="w-6 h-6 shrink-0" style={{ color: GOLD }} />
                    <p className="text-sm text-white">Viewing is free. Upgrade to save reports, download PDFs, and print statements.</p>
                  </div>
                  <Link href="/pricing">
                    <Button size="sm" className="font-bold whitespace-nowrap" style={{ background: GOLD, color: BG }}>Upgrade</Button>
                  </Link>
                </div>
              </div>
            )}
          </>
        )}

        <p className="text-center text-xs mt-10" style={{ color: DIM }}>
          Educational estimates only. Not tax, legal, accounting, or investment advice.
        </p>
      </div>
    </AppLayout>
  );
}
