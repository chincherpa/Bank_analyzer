use sha2::{Digest, Sha256};

pub fn compute_hash(booking_day: &str, amount_cents: i64, recipient_raw: &str, purpose: &str) -> String {
    let input = format!(
        "{}|{}|{}|{}",
        booking_day.trim(),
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
        let a = compute_hash("2025-04-01", -3942, "STUTTGARTER STRASSENBAHNEN AG", "HOKEMA,FLORA");
        let b = compute_hash("2025-04-01", -3942, "STUTTGARTER STRASSENBAHNEN AG", "HOKEMA,FLORA");
        assert_eq!(a, b);
    }

    #[test]
    fn different_amount_produces_different_hash() {
        let a = compute_hash("2025-04-01", -3942, "STUTTGARTER STRASSENBAHNEN AG", "HOKEMA,FLORA");
        let b = compute_hash("2025-04-01", -3943, "STUTTGARTER STRASSENBAHNEN AG", "HOKEMA,FLORA");
        assert_ne!(a, b);
    }

    #[test]
    fn whitespace_around_fields_is_ignored() {
        let a = compute_hash("2025-04-01", -3942, "  Edeka  ", " Lebensmittel ");
        let b = compute_hash("2025-04-01", -3942, "Edeka", "Lebensmittel");
        assert_eq!(a, b);
    }

    #[test]
    fn hash_is_64_char_hex() {
        let h = compute_hash("2025-04-01", -3942, "Edeka", "Lebensmittel");
        assert_eq!(h.len(), 64);
        assert!(h.chars().all(|c| c.is_ascii_hexdigit()));
    }
}
