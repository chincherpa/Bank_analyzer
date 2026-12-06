import { invoke } from "@tauri-apps/api/core";

export interface Transaction {
  id: number;
  accountNumber: string;
  bookingDatetime: string;
  bookingDay: string;
  valueDate: string | null;
  amountCents: number;
  bookingKey: string | null;
  bookingType: string | null;
  recipientRaw: string;
  recipientIban: string | null;
  recipientBic: string | null;
  creditorId: string | null;
  mandateRef: string | null;
  mandateDate: string | null;
  purpose: string;
  recipientClean: string | null;
  category0: string | null;
  category1: string | null;
  category2: string | null;
  isFixed: boolean;
  flowType: string | null;
  direction: "Einnahme" | "Ausgabe";
  dedupHash: string;
  categorySource: "seed" | "rule" | "match_rule" | "fuzzy" | "manual" | null;
  sourceFile: string;
  importedAt: string;
  note: string | null;
}

export interface TransactionFilter {
  fromDate?: string;
  toDate?: string;
  category0?: string;
  category1?: string;
  category2?: string;
  recipientSearch?: string;
  recipientExact?: string;
  noteSearch?: string;
  isFixed?: boolean;
  needsReview?: boolean;
  minAmountCents?: number;
  maxAmountCents?: number;
}

export interface UpdateRecipientInput {
  transactionId: number;
  recipientClean: string;
}

export interface MonthlyBucket {
  yearMonth: string;
  incomeCents: number;
  expenseCents: number;
}

export interface CategoryBucket {
  category: string;
  totalCents: number;
}

export interface RecipientBucket {
  recipient: string;
  totalCents: number;
}

export interface DashboardStats {
  totalIncomeCents: number;
  totalExpenseCents: number;
  netCents: number;
  monthly: MonthlyBucket[];
  byCategory0: CategoryBucket[];
  fixedVsVariable: { fixedCents: number; variableCents: number };
  topRecipients: RecipientBucket[];
}

export interface RecipientStats {
  totalCents: number;
  count: number;
  avgCents: number;
  firstDay: string;
  lastDay: string;
  monthly: MonthlyBucket[];
  byCategory: CategoryBucket[];
}

export const getRecipientStats = (recipientClean: string) =>
  invoke<RecipientStats>("get_recipient_stats", { recipientClean });

export interface MonthlyCategoryBucket {
  yearMonth: string;
  category0: string;
  category1: string | null;
  isFixed: boolean;
  incomeCents: number;
  expenseCents: number;
  count: number;
}

export interface CategoryRule {
  id: number;
  recipientClean: string;
  category0: string;
  category1: string | null;
  category2: string | null;
  isFixed: boolean;
  flowType: string | null;
}

export interface ImportBatch {
  id: number;
  filename: string;
  importedAt: string;
  rowCount: number;
  newCount: number;
  duplicateCount: number;
  needsReviewCount: number;
  skippedCount: number;
}

export interface ImportSummary {
  batchId: number;
  rowCount: number;
  newCount: number;
  duplicateCount: number;
  needsReviewCount: number;
  skipped: { line: number; reason: string }[];
}

export interface SeedSummary {
  aliasesLoaded: number;
  rulesLoaded: number;
  transactionsLoaded: number;
  transactionsSkipped: number;
}

export interface InitResult {
  seeded: boolean;
  transactionCount: number;
  // Only present on the run that actually seeded the database.
  seedSummary: SeedSummary | null;
}

export interface PreviewRow {
  bookingDay: string;
  amountCents: number;
  recipientRaw: string;
  recipientClean: string | null;
  category0: string | null;
  category1: string | null;
  category2: string | null;
  categorySource: "seed" | "rule" | "match_rule" | "fuzzy" | "manual" | null;
  isFixed: boolean;
  flowType: string | null;
}

export const initDb = () => invoke<InitResult>("init_db");

export const previewCsvImport = (path: string) => invoke<PreviewRow[]>("preview_csv_import", { path });

export const importCsvFile = (path: string) => invoke<ImportSummary>("import_csv_file", { path });

export const getTransactions = (filter: TransactionFilter) =>
  invoke<Transaction[]>("get_transactions", { filter });

export const updateTransactionRecipient = (input: UpdateRecipientInput) =>
  invoke<void>("update_transaction_recipient", { input });

export const upsertRecipientAlias = (recipientRaw: string, recipientClean: string) =>
  invoke<void>("upsert_recipient_alias", { input: { recipientRaw, recipientClean } });

export const updateTransactionNote = (transactionId: number, note: string | null) =>
  invoke<void>("update_transaction_note", { input: { transactionId, note } });

export const getDashboardStats = (filter: { fromDate?: string; toDate?: string }) =>
  invoke<DashboardStats>("get_dashboard_stats", { filter });

export const getMonthlyCategoryTotals = (filter: { fromDate?: string; toDate?: string }) =>
  invoke<MonthlyCategoryBucket[]>("get_monthly_category_totals", { filter });

export const getCategoryRules = () => invoke<CategoryRule[]>("get_category_rules");

export const upsertCategoryRule = (rule: CategoryRule) =>
  invoke<void>("upsert_category_rule", { rule });

export const deleteCategoryRule = (id: number) =>
  invoke<void>("delete_category_rule", { id });

export const getRecipientTransactionCounts = () =>
  invoke<Record<string, number>>("get_recipient_transaction_counts");

export const listImportBatches = () => invoke<ImportBatch[]>("list_import_batches");

export interface DuplicateCriteria {
  matchDatetime: boolean;
  matchAmount: boolean;
  matchPurpose: boolean;
}

export interface DuplicateGroup {
  transactions: Transaction[];
}

export const findDuplicateGroups = (criteria: DuplicateCriteria) =>
  invoke<DuplicateGroup[]>("find_duplicate_groups", { criteria });

export const deleteTransaction = (id: number) => invoke<void>("delete_transaction", { id });

export interface MatchRule {
  id: number;
  name: string;
  priority: number;
  active: boolean;
  recipientClean: string;
  recipientContains: string | null;
  purposeContains: string | null;
  ibanEquals: string | null;
  bookingTypeEquals: string | null;
  amountMinCents: number | null;
  amountMaxCents: number | null;
}

export interface MatchPreview {
  affectedCount: number;
  manualCount: number;
  sample: Transaction[];
}

export const listMatchRules = () => invoke<MatchRule[]>("list_match_rules");

/** Returns the rule id (new or existing). */
export const upsertMatchRule = (rule: MatchRule) => invoke<number>("upsert_match_rule", { rule });

export const deleteMatchRule = (id: number) => invoke<void>("delete_match_rule", { id });

export const previewMatchRule = (rule: MatchRule) => invoke<MatchPreview>("preview_match_rule", { rule });

/** Returns the number of transactions changed. */
export const applyMatchRule = (id: number, overrideManual: boolean) =>
  invoke<number>("apply_match_rule", { input: { id, overrideManual } });

/** Sets recipient_clean on the given transactions and marks them manual. */
export const bulkSetRecipient = (transactionIds: number[], recipientClean: string) =>
  invoke<number>("bulk_set_recipient", { input: { transactionIds, recipientClean } });

/**
 * A monthly spending target for a category. `category1 = null` means the
 * budget applies to the whole `category0` (all its sub-categories); a set
 * `category1` narrows it to that exact pair.
 */
export interface Budget {
  id: number;
  category0: string;
  category1: string | null;
  monthlyCents: number;
  active: boolean;
}

export const getBudgets = () => invoke<Budget[]>("get_budgets");

/** Returns the budget id (new or existing). */
export const upsertBudget = (budget: Budget) => invoke<number>("upsert_budget", { budget });

export const deleteBudget = (id: number) => invoke<void>("delete_budget", { id });

/** A known account balance on a given day — the reference point `lib/balance.ts`'s
 * `reconstruct` walks forward/backward from using each day's net transaction total. */
export interface BalanceAnchor {
  day: string;
  cents: number;
}

export const getBalanceAnchor = () => invoke<BalanceAnchor | null>("get_balance_anchor");

export const setBalanceAnchor = (anchor: BalanceAnchor) => invoke<void>("set_balance_anchor", { anchor });

export interface DailyTotal {
  day: string;
  netCents: number;
  /** Sum of positive bookings that day. */
  incomeCents: number;
  /** Sum of negative bookings that day, as a positive number. */
  expenseCents: number;
}

export const getDailyTotals = (filter: { fromDate?: string; toDate?: string }) =>
  invoke<DailyTotal[]>("get_daily_totals", { filter });

/** Recipient (clean, else raw) → first booking day over the whole history. */
export const getRecipientFirstSeen = () => invoke<Record<string, string>>("get_recipient_first_seen");

export const getReviewCount = () => invoke<number>("get_review_count");

export interface BackupInfo {
  path: string;
  /** UTC, "YYYY-MM-DD HH:MM:SS". */
  createdAt: string;
  bytes: number;
  kind: "manual" | "pre-import" | "pre-migration";
}

export const createBackup = () => invoke<string>("create_backup");

export const listBackups = () => invoke<BackupInfo[]>("list_backups");
