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
  categorySource: "seed" | "rule" | "fuzzy" | "manual" | null;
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
  categorySource: "seed" | "rule" | "fuzzy" | "manual" | null;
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
