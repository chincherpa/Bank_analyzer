use sha2::{Digest, Sha256};

pub fn compute_hash(
    account_number: &str,
    booking_datetime: &str,
    amount_cents: i64,
    recipient_raw: &str,
    purpose: &str,
) -> String {
    let input = format!(
        "{}|{}|{}|{}|{}",
        account_number.trim(),
        booking_datetime.trim(),
        amount_cents,
        recipient_raw.trim(),
        purpose.trim()
    );
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_inputs_produce_same_hash() {
        let a = compute_hash("1234", "2025-04-01T09:00:00", -3942, "STUTTGARTER STRASSENBAHNEN AG", "HOKEMA,FLORA");
        let b = compute_hash("1234", "2025-04-01T09:00:00", -3942, "STUTTGARTER STRASSENBAHNEN AG", "HOKEMA,FLORA");
        assert_eq!(a, b);
    }

    #[test]
    fn different_amount_produces_different_hash() {
        let a = compute_hash("1234", "2025-04-01T09:00:00", -3942, "STUTTGARTER STRASSENBAHNEN AG", "HOKEMA,FLORA");
        let b = compute_hash("1234", "2025-04-01T09:00:00", -3943, "STUTTGARTER STRASSENBAHNEN AG", "HOKEMA,FLORA");
        assert_ne!(a, b);
    }

    #[test]
    fn whitespace_around_fields_is_ignored() {
        let a = compute_hash(" 1234 ", " 2025-04-01T09:00:00 ", -3942, "  Edeka  ", " Lebensmittel ");
        let b = compute_hash("1234", "2025-04-01T09:00:00", -3942, "Edeka", "Lebensmittel");
        assert_eq!(a, b);
    }

    #[test]
    fn hash_is_64_char_hex() {
        let h = compute_hash("1234", "2025-04-01T09:00:00", -3942, "Edeka", "Lebensmittel");
        assert_eq!(h.len(), 64);
        assert!(h.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn same_day_payments_with_different_times_are_not_duplicates() {
        let a = compute_hash("1234", "2025-04-01T09:00:00", -3942, "Edeka", "Lebensmittel");
        let b = compute_hash("1234", "2025-04-01T18:00:00", -3942, "Edeka", "Lebensmittel");
        assert_ne!(a, b);
    }
}
