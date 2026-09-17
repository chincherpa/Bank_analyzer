use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transaction {
    pub id: i64,
    pub account_number: String,
    pub booking_datetime: String,
    pub booking_day: String,
    pub value_date: Option<String>,
    pub amount_cents: i64,
    pub booking_key: Option<String>,
    pub booking_type: Option<String>,
    pub recipient_raw: String,
    pub recipient_iban: Option<String>,
    pub recipient_bic: Option<String>,
    pub creditor_id: Option<String>,
    pub mandate_ref: Option<String>,
    pub mandate_date: Option<String>,
    pub purpose: String,
    pub recipient_clean: Option<String>,
    pub category_0: Option<String>,
    pub category_1: Option<String>,
    pub category_2: Option<String>,
    pub is_fixed: bool,
    pub flow_type: Option<String>,
    pub direction: String,
    pub dedup_hash: String,
    pub category_source: Option<String>,
    pub source_file: String,
    pub imported_at: String,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryRule {
    pub id: i64,
    pub recipient_clean: String,
    pub category_0: String,
    pub category_1: Option<String>,
    pub category_2: Option<String>,
    pub is_fixed: bool,
    pub flow_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportBatch {
    pub id: i64,
    pub filename: String,
    pub imported_at: String,
    pub row_count: i64,
    pub new_count: i64,
    pub duplicate_count: i64,
    pub needs_review_count: i64,
    pub skipped_count: i64,
}

/// A rule that assigns `recipient_clean` from raw booking fields. All set
/// conditions must hold (AND); an unset condition is ignored.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MatchRule {
    pub id: i64,
    pub name: String,
    pub priority: i64,
    pub active: bool,
    pub recipient_clean: String,
    pub recipient_contains: Option<String>,
    pub purpose_contains: Option<String>,
    pub iban_equals: Option<String>,
    pub booking_type_equals: Option<String>,
    pub amount_min_cents: Option<i64>,
    pub amount_max_cents: Option<i64>,
}

/// A monthly spending target for a category. `category_1 = None` means the
/// budget applies to the whole `category_0` (all its sub-categories); a set
/// `category_1` narrows it to that exact pair.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Budget {
    pub id: i64,
    pub category_0: String,
    pub category_1: Option<String>,
    pub monthly_cents: i64,
    pub active: bool,
}
