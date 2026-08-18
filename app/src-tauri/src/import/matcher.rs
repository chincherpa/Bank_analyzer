use std::collections::HashMap;
use crate::models::CategoryRule;

#[derive(Debug, Clone, PartialEq)]
pub struct CategorizationResult {
    pub recipient_clean: Option<String>,
    pub category_0: Option<String>,
    pub category_1: Option<String>,
    pub category_2: Option<String>,
    pub is_fixed: bool,
    pub flow_type: Option<String>,
    pub source: Option<String>,
}

fn normalize(s: &str) -> String {
    s.trim().to_lowercase()
}

pub fn categorize(
    raw_recipient: &str,
    aliases: &HashMap<String, String>,
    rules: &HashMap<String, CategoryRule>,
    fuzzy_threshold: f64,
) -> CategorizationResult {
    let key = normalize(raw_recipient);

    if let Some(clean) = aliases.get(&key) {
        if let Some(r) = rules.get(clean) {
            return CategorizationResult {
                recipient_clean: Some(clean.clone()),
                category_0: Some(r.category_0.clone()),
                category_1: r.category_1.clone(),
                category_2: r.category_2.clone(),
                is_fixed: r.is_fixed,
                flow_type: r.flow_type.clone(),
                source: Some("rule".to_string()),
            };
        }
        return CategorizationResult {
            recipient_clean: Some(clean.clone()),
            category_0: None,
            category_1: None,
            category_2: None,
            is_fixed: false,
            flow_type: None,
            source: None,
        };
    }

    // Primary fuzzy tier: compare the raw recipient string against alias KEYS
    // (raw_pattern), which are themselves full raw bank strings of comparable
    // length/shape to `raw_recipient`. Comparing raw_recipient against the short
    // clean rule names (below) essentially never crosses the threshold on real
    // data because the length classes are so different.
    let mut best_alias: Option<(&String, f64)> = None;
    for pattern in aliases.keys() {
        let score = strsim::jaro_winkler(&key, &normalize(pattern));
        if score >= fuzzy_threshold && best_alias.as_ref().map_or(true, |b| score > b.1) {
            best_alias = Some((pattern, score));
        }
    }
    if let Some((pattern, _)) = best_alias {
        let clean = &aliases[pattern];
        if let Some(r) = rules.get(clean) {
            return CategorizationResult {
                recipient_clean: Some(clean.clone()),
                category_0: Some(r.category_0.clone()),
                category_1: r.category_1.clone(),
                category_2: r.category_2.clone(),
                is_fixed: r.is_fixed,
                flow_type: r.flow_type.clone(),
                source: Some("fuzzy".to_string()),
            };
        }
    }

    // Fallback fuzzy tier: some recipient_clean values may not have any alias yet
    // but do have a rule directly keyed by clean name. Kept for cases where the
    // raw recipient string happens to be close in shape to the clean name itself.
    let mut best_rule: Option<(&String, f64)> = None;
    for name in rules.keys() {
        let score = strsim::jaro_winkler(&key, &normalize(name));
        if score >= fuzzy_threshold && best_rule.as_ref().map_or(true, |b| score > b.1) {
            best_rule = Some((name, score));
        }
    }
    if let Some((name, _)) = best_rule {
        let r = &rules[name];
        return CategorizationResult {
            recipient_clean: Some(name.clone()),
            category_0: Some(r.category_0.clone()),
            category_1: r.category_1.clone(),
            category_2: r.category_2.clone(),
            is_fixed: r.is_fixed,
            flow_type: r.flow_type.clone(),
            source: Some("fuzzy".to_string()),
        };
    }

    CategorizationResult {
        recipient_clean: None,
        category_0: None,
        category_1: None,
        category_2: None,
        is_fixed: false,
        flow_type: None,
        source: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(name: &str) -> CategoryRule {
        CategoryRule {
            id: 1,
            recipient_clean: name.to_string(),
            category_0: "Lebenshaltung".to_string(),
            category_1: Some("Lebensmittel".to_string()),
            category_2: Some("Lebensmittel 2".to_string()),
            is_fixed: false,
            flow_type: Some("Offline".to_string()),
        }
    }

    #[test]
    fn exact_alias_match_resolves_to_rule() {
        let mut aliases = HashMap::new();
        aliases.insert("aldi gmbh + co. kg//stuttgart/de".to_string(), "Aldi".to_string());
        let mut rules = HashMap::new();
        rules.insert("Aldi".to_string(), rule("Aldi"));

        let result = categorize("ALDI GMBH + CO. KG//Stuttgart/DE", &aliases, &rules, 0.85);
        assert_eq!(result.recipient_clean.as_deref(), Some("Aldi"));
        assert_eq!(result.category_0.as_deref(), Some("Lebenshaltung"));
        assert_eq!(result.source.as_deref(), Some("rule"));
    }

    #[test]
    fn alias_without_rule_returns_clean_name_but_no_category() {
        let mut aliases = HashMap::new();
        aliases.insert("some raw string".to_string(), "Unregelt".to_string());
        let rules = HashMap::new();

        let result = categorize("Some Raw String", &aliases, &rules, 0.85);
        assert_eq!(result.recipient_clean.as_deref(), Some("Unregelt"));
        assert_eq!(result.category_0, None);
        assert_eq!(result.source, None);
    }

    #[test]
    fn fuzzy_match_against_known_alias_patterns() {
        // Realistic production shape: raw_recipient is a long raw bank string, and
        // it should fuzzy-match against alias KEYS (also long raw strings), not
        // against short clean rule names. The old version of this test compared
        // "Aldy" vs "Aldi" (short strings, same length class) which never exercises
        // the actual production mismatch between raw_recipient and rules.keys().
        let mut aliases = HashMap::new();
        aliases.insert("aldi gmbh + co. kg//stuttgart/de".to_string(), "Aldi".to_string());
        let mut rules = HashMap::new();
        rules.insert("Aldi".to_string(), rule("Aldi"));

        // Slightly different real-world variant of the aliased raw string (extra
        // branch suffix) — close enough to fuzzy-match the alias pattern above.
        let result = categorize("ALDI GMBH + CO. KG//Stuttgart/DE Filiale 2", &aliases, &rules, 0.85);
        assert_eq!(result.recipient_clean.as_deref(), Some("Aldi"));
        assert_eq!(result.category_0.as_deref(), Some("Lebenshaltung"));
        assert_eq!(result.source.as_deref(), Some("fuzzy"));
    }

    #[test]
    fn fuzzy_match_falls_back_to_rule_names_when_no_alias_matches() {
        // If no alias key is close enough, but a rule name is, the fallback tier
        // should still fire (kept for recipients that have a rule but no alias yet).
        let aliases = HashMap::new();
        let mut rules = HashMap::new();
        rules.insert("Aldi".to_string(), rule("Aldi"));

        let result = categorize("Aldy", &aliases, &rules, 0.85);
        assert_eq!(result.recipient_clean.as_deref(), Some("Aldi"));
        assert_eq!(result.source.as_deref(), Some("fuzzy"));
    }

    #[test]
    fn no_match_returns_all_none() {
        let aliases = HashMap::new();
        let mut rules = HashMap::new();
        rules.insert("Aldi".to_string(), rule("Aldi"));

        let result = categorize("Completely Unknown Recipient Xyz", &aliases, &rules, 0.85);
        assert_eq!(result.recipient_clean, None);
        assert_eq!(result.source, None);
    }
}
