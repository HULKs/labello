//! Check the original JSON numbers against the published configuration schema before
//! Serde narrows them to Rust integers or rounds them to floating point.
use super::*;
use serde_json::Value;
use std::{cmp::Ordering, sync::LazyLock};

static SCHEMA: LazyLock<Value> = LazyLock::new(|| {
    serde_json::to_value(schemars::schema_for!(Configuration)).expect("configuration schema")
});

fn has_type(schema: &Value, kind: &str) -> bool {
    schema["type"] == kind
        || schema["type"]
            .as_array()
            .is_some_and(|ts| ts.iter().any(|t| t == kind))
}

fn outside(path: &str, min: u32, max: u32) -> ApiError {
    let mut error = field(path, "outOfRange");
    error.params.insert("min".into(), min.to_string());
    error.params.insert("max".into(), max.to_string());
    ApiError::Validation(vec![error])
}

// Compare a syntactically valid JSON number to a nonnegative integer without
// overflowing an exponent, allocating its expanded value, or rounding at a bound.
fn compare(token: &str, bound: u32) -> Ordering {
    let magnitude = token.trim_start_matches('-');
    let (mantissa, power) = magnitude.split_once(['e', 'E']).unwrap_or((magnitude, "0"));
    let decimal = mantissa.find('.').unwrap_or(mantissa.len()) as i64;
    let digits = mantissa.bytes().filter(|&b| b != b'.');
    let zeros = digits.clone().take_while(|&b| b == b'0').count();
    let mut significant = digits.skip(zeros).peekable();
    if significant.peek().is_none() {
        return 0.cmp(&bound);
    }
    if token.starts_with('-') {
        return Ordering::Less;
    }
    if bound == 0 {
        return Ordering::Greater;
    }
    let exponent = power.parse::<i64>().unwrap_or_else(|_| {
        if power.starts_with('-') {
            i64::MIN
        } else {
            i64::MAX
        }
    });
    let places = (decimal - zeros as i64).saturating_add(exponent);
    let limit = bound.to_string();
    places.cmp(&(limit.len() as i64)).then_with(|| {
        for b in limit.bytes() {
            let cmp = significant.next().unwrap_or(b'0').cmp(&b);
            if cmp != Ordering::Equal {
                return cmp;
            }
        }
        significant.any(|b| b != b'0').cmp(&false)
    })
}

fn validate_number(
    token: &str,
    schema: &Value,
    path: &str,
    mapping_max: Option<u32>,
) -> ApiResult<()> {
    let string_count = path == "maxPendingOverviews";
    let quoted = string_count && token.starts_with('"');
    let decoded: String;
    let token = if quoted {
        decoded = serde_json::from_str(token)?;
        let digits = decoded.strip_prefix('-').unwrap_or(&decoded);
        if digits.is_empty()
            || !digits.bytes().all(|b| b.is_ascii_digit())
            || (digits.starts_with('0') && digits.len() > 1)
        {
            return Err(invalid(path, "invalidValue"));
        }
        decoded.as_str()
    } else {
        token
    };
    if !matches!(token.as_bytes().first(), Some(b'-' | b'0'..=b'9')) {
        return Err(invalid(path, "invalidValue"));
    }
    let (min, max) = if string_count {
        (1, 100_000)
    } else {
        let bound = |key: &str| {
            schema[key]
                .as_f64()
                .expect("bounded numeric configuration field") as u32
        };
        (
            bound("minimum"),
            if path.ends_with(".modelClassId") {
                mapping_max.unwrap_or(bound("maximum"))
            } else {
                bound("maximum")
            },
        )
    };
    if compare(token, min).is_lt() || compare(token, max).is_gt() {
        return Err(outside(path, min, max));
    }
    if (string_count && !quoted) || (has_type(schema, "integer") && token.contains(['.', 'e', 'E']))
    {
        return Err(invalid(path, "invalidValue"));
    }
    Ok(())
}

fn validate<'a>(
    raw: &'a RawValue,
    schema: &Value,
    path: &str,
    mapping_max: Option<u32>,
    negative_zeros: &mut Vec<&'a str>,
) -> ApiResult<()> {
    let token = raw.get();
    if token == "null" && has_type(schema, "null") {
        return Ok(());
    }
    let string_count = path == "maxPendingOverviews";
    if string_count || has_type(schema, "number") || has_type(schema, "integer") {
        validate_number(token, schema, path, mapping_max)?;
        if token == "-0" && has_type(schema, "integer") {
            negative_zeros.push(token);
        }
    } else if token.starts_with('{')
        && let Some(properties) = schema["properties"].as_object()
    {
        let object: BTreeMap<String, &RawValue> = serde_json::from_str(token)?;
        let mapping_max = if path.ends_with(".yolo") {
            object
                .get("classCount")
                .and_then(|n| n.get().parse::<u32>().ok())
                .and_then(|n| n.checked_sub(1))
        } else {
            mapping_max
        };
        for (key, child) in properties {
            if let Some(value) = object.get(key) {
                let path = if path.is_empty() {
                    key.clone()
                } else {
                    format!("{path}.{key}")
                };
                validate(value, child, &path, mapping_max, negative_zeros)?;
            }
        }
    } else if token.starts_with('[')
        && let Some(items) = schema.get("items")
    {
        for (i, value) in serde_json::from_str::<Vec<&RawValue>>(token)?
            .into_iter()
            .enumerate()
        {
            validate(
                value,
                items,
                &format!("{path}[{i}]"),
                mapping_max,
                negative_zeros,
            )?;
        }
    }
    Ok(())
}

pub(super) fn decode(raw: &RawValue) -> ApiResult<Configuration> {
    let mut negative_zeros = Vec::new();
    validate(raw, &SCHEMA, "", None, &mut negative_zeros)?;
    // serde_json represents -0 as a float. Preserve the accepted integer spelling
    // by replacing only the sign of each validated integer zero with whitespace.
    let mut input = std::borrow::Cow::Borrowed(raw.get());
    for token in negative_zeros {
        let start = raw
            .get()
            .substr_range(token)
            .expect("token borrowed from request")
            .start;
        input.to_mut().replace_range(start..start + 1, " ");
    }
    serde_path_to_error::deserialize(&mut serde_json::Deserializer::from_str(&input)).map_err(
        |error| {
            let path = error.path().to_string();
            invalid(if path == "." { "body" } else { &path }, "invalidValue")
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn schema_fields(schema: &Value, path: &str, fields: &mut BTreeSet<String>) {
        if has_type(schema, "number") || has_type(schema, "integer") {
            assert!(
                schema["minimum"].is_number() && schema["maximum"].is_number(),
                "{path} needs bounds"
            );
            fields.insert(path.to_string());
        }
        if let Some(obj) = schema.as_object() {
            for (key, child) in obj {
                match key.as_str() {
                    "properties" => {
                        for (name, property) in child.as_object().unwrap() {
                            schema_fields(property, &format!("{path}/{name}"), fields);
                        }
                    }
                    "items" => schema_fields(child, &format!("{path}/0"), fields),
                    _ => schema_fields(child, path, fields),
                }
            }
        } else if let Some(items) = schema.as_array() {
            for item in items {
                schema_fields(item, path, fields);
            }
        }
    }

    #[test]
    fn all_numeric_configuration_fields_validate_before_narrowing() {
        let mut fixture: Value = serde_json::from_str(include_str!(
            "../../../../labello-contract/fixtures/admin-configuration.json"
        ))
        .unwrap();
        let form = &mut fixture["configuration"];
        form["prelabelConfigs"] = json!([{
          "configId":"model","name":"model","model":{"modelId":"m","displayName":"M","location":"m.onnx"},
          "execution":{"mode":"server_side","command":[]},"availableToAnnotators":true,
          "outputProcessing":{"confidenceThreshold":0.5,"suppressOverlapsIou":0.5},
          "yolo":{"inputSize":32,"classCount":1,"outputName":"out","classMappings":[{"modelClassId":0,"classId":"a"}]}
        }]);
        let cases = [
            ("/preloadQueueSize", 1, 200),
            ("/switchDwell", 1, 32),
            ("/historyDepth", 0, 100),
            ("/boundingBoxVisibility/iouThreshold", 0, 1),
            (
                "/prelabelConfigs/0/outputProcessing/confidenceThreshold",
                0,
                1,
            ),
            (
                "/prelabelConfigs/0/outputProcessing/suppressOverlapsIou",
                0,
                1,
            ),
            ("/prelabelConfigs/0/yolo/inputSize", 32, 1280),
            ("/prelabelConfigs/0/yolo/classCount", 1, 1000),
            ("/prelabelConfigs/0/yolo/classMappings/0/modelClassId", 0, 0),
        ];
        let mut discovered = BTreeSet::new();
        let api = crate::handlers::openapi_document();
        let schema = &serde_json::to_value(api).unwrap()["components"]["schemas"]["Configuration"];
        schema_fields(schema, "", &mut discovered);
        assert_eq!(
            discovered,
            cases.iter().map(|(p, _, _)| p.to_string()).collect()
        );
        for (pointer, min, max) in cases.into_iter().chain([
            ("/maxPendingOverviews", 1, 100000),
            (
                "/prelabelConfigs/0/yolo/classMappings/0/modelClassId",
                0,
                999,
            ),
        ]) {
            let path = pointer[1..].replace("/0/", "[0].").replace('/', ".");
            for (literal, code) in [
                ((min - 1).to_string(), "outOfRange"),
                ((max + 1).to_string(), "outOfRange"),
                (format!("{max}.00000000000000000000000001"), "outOfRange"),
                ("-1e-10000".into(), "outOfRange"),
                ("-0".into(), if min == 0 { "" } else { "outOfRange" }),
                ("9".repeat(401), "outOfRange"),
                (format!("-{}", "9".repeat(401)), "outOfRange"),
                ("1e400".into(), "outOfRange"),
                ("-1e400".into(), "outOfRange"),
                ("\"bad\"".into(), "invalidValue"),
                (min.to_string(), ""),
                (max.to_string(), ""),
            ] {
                let token = if pointer == "/maxPendingOverviews" && code.is_empty() {
                    format!("\"{literal}\"")
                } else {
                    literal
                };
                let mut sample = form.clone();
                if max == 999 {
                    sample["prelabelConfigs"][0]["yolo"]["classCount"] = json!(1000);
                }
                *sample.pointer_mut(pointer).unwrap() = json!("TOKEN");
                let raw =
                    RawValue::from_string(sample.to_string().replace("\"TOKEN\"", &token)).unwrap();
                match decode(&raw) {
                    Ok(_) if code.is_empty() => (),
                    Err(ApiError::Validation(errors)) => {
                        assert_eq!(errors[0].path, path);
                        assert_eq!(errors[0].code, code, "{pointer} {token}");
                        if code == "outOfRange" {
                            assert_eq!(errors[0].params["min"], min.to_string());
                            assert_eq!(errors[0].params["max"], max.to_string());
                        }
                    }
                    _ => panic!("unexpected result for {pointer} {token}"),
                }
            }
        }
    }
}
