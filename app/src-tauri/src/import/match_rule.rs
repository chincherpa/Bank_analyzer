//! Evaluates `MatchRule`s against the raw fields of one booking.

use crate::models::MatchRule;

/// The booking fields a rule can look at. Borrowed so import rows and stored
/// transactions can both be matched without copying.
#[derive(Debug, Clone, Copy)]
pub struct TxFields<'a> {
    pub recipient_raw: &'a str,
    pub purpose: &'a str,
    pub iban: Option<&'a str>,
    pub booking_type: Option<&'a str>,
    pub amount_cents: i64,
}

fn contains_ci(haystack: &str, needle: &str) -> bool {
    haystack.to_lowercase().contains(&needle.trim().to_lowercase())
}

fn equals_ci(value: Option<&str>, expected: &str) -> bool {
    value.map_or(false, |v| v.trim().eq_ignore_ascii_case(expected.trim()))
}

fn set(cond: &Option<String>) -> Option<&str> {
    cond.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

impl MatchRule {
    /// True when every set condition holds. A rule with no condition at all
    /// never matches — it would otherwise swallow every booking.
    pub fn matches(&self, tx: &TxFields) -> bool {
        let mut any_condition = false;
        if let Some(needle) = set(&self.recipient_contains) {
            any_condition = true;
            if !contains_ci(tx.recipient_raw, needle) {
                return false;
            }
        }
        if let Some(needle) = set(&self.purpose_contains) {
            any_condition = true;
            if !contains_ci(tx.purpose, needle) {
                return false;
            }
        }
        if let Some(expected) = set(&self.iban_equals) {
            any_condition = true;
            if !equals_ci(tx.iban, expected) {
                return false;
            }
        }
        if let Some(expected) = set(&self.booking_type_equals) {
            any_condition = true;
            if !equals_ci(tx.booking_type, expected) {
                return false;
            }
        }
        if let Some(min) = self.amount_min_cents {
            any_condition = true;
            if tx.amount_cents < min {
                return false;
            }
        }
        if let Some(max) = self.amount_max_cents {
            any_condition = true;
            if tx.amount_cents > max {
                return false;
            }
        }
        any_condition
    }
}

/// First active rule in slice order that matches — callers pass rules sorted
/// by priority.
pub fn first_match<'a>(rules: &'a [MatchRule], tx: &TxFields) -> Option<&'a MatchRule> {
    rules.iter().find(|r| r.active && r.matches(tx))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule() -> MatchRule {
        MatchRule {
            id: 1,
            name: "Rewe Karte".into(),
            priority: 100,
            active: true,
            recipient_clean: "Rewe".into(),
            recipient_contains: None,
            purpose_contains: None,
            iban_equals: None,
            booking_type_equals: None,
            amount_min_cents: None,
            amount_max_cents: None,
        }
    }

    fn card_payment<'a>(purpose: &'a str, amount_cents: i64) -> TxFields<'a> {
        TxFields {
            recipient_raw: "Kartenzahlung/-en",
            purpose,
            iban: Some("DE12345"),
            booking_type: Some("Kartenzahlung"),
            amount_cents,
        }
    }

    #[test]
    fn contains_conditions_are_case_insensitive_and_anded() {
        let mut r = rule();
        r.recipient_contains = Some("kartenzahlung".into());
        r.purpose_contains = Some("rewe".into());
        assert!(r.matches(&card_payment("EC 123 REWE SAGT DANKE", -1234)));
        assert!(!r.matches(&card_payment("EC 123 SHELL", -1234)));
    }

    #[test]
    fn equals_conditions_trim_and_ignore_case() {
        let mut r = rule();
        r.iban_equals = Some(" de12345 ".into());
        r.booking_type_equals = Some("KARTENZAHLUNG".into());
        assert!(r.matches(&card_payment("x", -1)));
        let mut other = card_payment("x", -1);
        other.iban = None;
        assert!(!r.matches(&other));
    }

    #[test]
    fn amount_range_is_inclusive() {
        let mut r = rule();
        r.amount_min_cents = Some(-2000);
        r.amount_max_cents = Some(-1000);
        assert!(r.matches(&card_payment("x", -1000)));
        assert!(r.matches(&card_payment("x", -2000)));
        assert!(!r.matches(&card_payment("x", -999)));
        assert!(!r.matches(&card_payment("x", -2001)));
    }

    #[test]
    fn rule_without_conditions_never_matches() {
        assert!(!rule().matches(&card_payment("anything", -1)));
    }

    #[test]
    fn first_match_respects_order_and_skips_inactive() {
        let mut broad = rule();
        broad.id = 1;
        broad.recipient_contains = Some("kartenzahlung".into());
        broad.recipient_clean = "Karte allgemein".into();
        let mut specific = rule();
        specific.id = 2;
        specific.purpose_contains = Some("rewe".into());
        let mut inactive = rule();
        inactive.id = 3;
        inactive.active = false;
        inactive.purpose_contains = Some("rewe".into());
        inactive.recipient_clean = "Ignored".into();

        let tx = card_payment("REWE", -5);
        let ordered = [inactive.clone(), specific.clone(), broad.clone()];
        assert_eq!(first_match(&ordered, &tx).unwrap().id, 2);
        let reversed = [broad, specific];
        assert_eq!(first_match(&reversed, &tx).unwrap().id, 1);
        assert!(first_match(&[inactive], &tx).is_none());
    }
}
