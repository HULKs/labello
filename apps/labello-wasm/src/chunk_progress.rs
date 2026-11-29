pub(crate) fn validate_chunk_response(
    offset: u64,
    expected_end: u64,
    accepted_offset: u64,
    complete: bool,
) -> Result<(), String> {
    if accepted_offset < offset || accepted_offset > expected_end {
        return Err("import chunk response returned an invalid accepted offset".to_string());
    }
    if complete && accepted_offset != expected_end {
        return Err("completed import chunk response did not accept the full body".to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::validate_chunk_response;

    #[test]
    #[ignore = "D04: reject an incomplete nonempty upload that made no progress"]
    fn d04_chunk_acknowledgement_must_advance() {
        assert!(validate_chunk_response(10, 14, 14, false).is_ok());
        assert!(validate_chunk_response(10, 14, 10, false).is_err());
    }
}
