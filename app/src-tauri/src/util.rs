use chrono::NaiveDate;

#[derive(Debug, PartialEq)]
pub struct ParseError(pub String);

pub fn parse_german_amount(raw: &str) -> Result<i64, ParseError> {
    let cleaned = raw
        .replace('\u{20ac}', "")
        .replace('\u{a0}', "")
        .trim()
        .replace('.', "")
        .replace(',', ".");
    let value: f64 = cleaned
        .trim()
        .parse()
        .map_err(|_| ParseError(format!("invalid amount: {raw}")))?;
    Ok((value * 100.0).round() as i64)
}

pub fn parse_german_date(raw: &str) -> Result<NaiveDate, ParseError> {
    NaiveDate::parse_from_str(raw.trim(), "%d.%m.%Y")
        .map_err(|_| ParseError(format!("invalid date: {raw}")))
}

pub fn parse_german_datetime_to_iso(raw: &str) -> Result<String, ParseError> {
    let raw = raw.trim();
    if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(raw, "%d.%m.%Y %H:%M") {
        return Ok(dt.format("%Y-%m-%dT%H:%M:%S").to_string());
    }
    let date = parse_german_date(raw)?;
    Ok(date.format("%Y-%m-%dT00:00:00").to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_simple_negative_amount() {
        assert_eq!(parse_german_amount("-64,07").unwrap(), -6407);
    }

    #[test]
    fn parses_simple_positive_amount() {
        assert_eq!(parse_german_amount("59,99").unwrap(), 5999);
    }

    #[test]
    fn parses_amount_with_euro_sign_and_thousands_separator() {
        assert_eq!(parse_german_amount("-1.000,00 €").unwrap(), -100000);
    }

    #[test]
    fn parses_amount_with_leading_space_in_typ_column_style() {
        assert_eq!(parse_german_amount(" -6,00 € ").unwrap(), -600);
    }

    #[test]
    fn rejects_garbage_amount() {
        assert!(parse_german_amount("not a number").is_err());
    }

    #[test]
    fn parses_german_date() {
        let d = parse_german_date("31.03.2025").unwrap();
        assert_eq!(d, NaiveDate::from_ymd_opt(2025, 3, 31).unwrap());
    }

    #[test]
    fn parses_datetime_with_time_to_iso() {
        assert_eq!(
            parse_german_datetime_to_iso("31.03.2025 17:02").unwrap(),
            "2025-03-31T17:02:00"
        );
    }

    #[test]
    fn parses_datetime_without_time_falls_back_to_midnight() {
        assert_eq!(
            parse_german_datetime_to_iso("31.03.2025").unwrap(),
            "2025-03-31T00:00:00"
        );
    }
}
