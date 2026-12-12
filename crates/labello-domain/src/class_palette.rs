//! Default class colours for a newly generated schema, in configuration order.
use std::{
    collections::BTreeMap,
    sync::{LazyLock, Mutex},
};

const MIN_DISTANCE: f64 = 0.080;

const PALETTE: [u32; 8] = [
    0xff9a2e, 0xff5fd2, 0xffe45c, 0x7ccbff, 0xff7a6b, 0xb49cff, 0x4fe3e0, 0xf7a8ff,
];

fn linear(rgb: u32) -> [f64; 3] {
    [16, 8, 0].map(|shift| {
        let x = ((rgb >> shift) & 255u32) as f64 / 255.;
        if x <= 0.04045 {
            x / 12.92
        } else {
            ((x + 0.055) / 1.055).powf(2.4)
        }
    })
}

fn oklab([r, g, b]: [f64; 3]) -> [f64; 3] {
    let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
    [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ]
}

fn distance(a: [f64; 3], b: [f64; 3]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

fn parse_colour(value: &str) -> Option<u32> {
    let hex = value.strip_prefix('#')?;
    (hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| u32::from_str_radix(hex, 16).ok())
        .flatten()
}

pub fn valid_colour_syntax(value: &str) -> bool {
    parse_colour(value).is_some()
}

pub struct ClassColourError<'a> {
    pub code: &'static str,
    pub other_class: Option<&'a str>,
}

pub struct ClassColourCorrection<'a> {
    pub errors: Vec<ClassColourError<'a>>,
    pub nearest: Option<String>,
}

/// Return the field violations and deterministic replacement for a class colour edit.
/// Each peer is a selected class ID and its current colour.
pub fn validate_class_colour<'a>(
    value: &str,
    peers: impl IntoIterator<Item = (&'a str, &'a str)>,
) -> Result<(), ClassColourCorrection<'a>> {
    let parsed = parse_colour(value);
    let rgb = parsed.unwrap_or(PALETTE[0]);
    let lab = oklab(linear(rgb));
    let peers = peers
        .into_iter()
        .filter_map(|(id, hex)| Some((id, oklab(linear(parse_colour(hex)?)))))
        .collect::<Vec<_>>();
    let mut errors = Vec::new();
    if parsed.is_some() {
        errors.extend(single_violations(rgb, lab).map(|code| ClassColourError {
            code,
            other_class: None,
        }));
        for (id, other) in &peers {
            if distance(lab, *other) < MIN_DISTANCE {
                errors.push(ClassColourError {
                    code: "classColor.tooSimilar",
                    other_class: Some(id),
                });
            }
        }
    } else {
        errors.push(ClassColourError {
            code: "classColor.syntax",
            other_class: None,
        });
    }
    if errors.is_empty() {
        return Ok(());
    }
    let peers = peers.iter().map(|(_, lab)| *lab).collect::<Vec<_>>();
    let nearest = nearest_colour(rgb, &peers);
    let lab = oklab(linear(nearest));
    let exhausted = peers.iter().any(|peer| distance(lab, *peer) < MIN_DISTANCE);
    if exhausted {
        errors.insert(
            0,
            ClassColourError {
                code: "classColor.paletteCapacity",
                other_class: None,
            },
        );
    }
    Err(ClassColourCorrection {
        errors,
        nearest: (!exhausted).then(|| format!("#{nearest:06x}")),
    })
}

fn nearest_colour(rgb: u32, peers: &[[f64; 3]]) -> u32 {
    let target = oklab(linear(rgb));
    COLOUR_GRID
        .iter()
        .min_by_key(|(colour, candidate)| {
            let separation = peers
                .iter()
                .map(|peer| distance(*candidate, *peer))
                .fold(f64::INFINITY, f64::min);
            candidate_rank(*colour, *candidate, target, separation)
        })
        .expect("class colour grid contains compliant candidates")
        .0
}

/// Validate added and edited colours against the complete proposed palette.
/// Legacy colours remain readable until the offline upgrade.
pub fn validate_colour_update<'a>(
    classes: &'a [crate::LabelClass],
    previous: &[crate::LabelClass],
    migrated: bool,
) -> Result<(), (usize, ClassColourCorrection<'a>)> {
    let previous: BTreeMap<_, _> = previous.iter().map(|c| (&c.class_id, &c.color)).collect();
    for (i, class) in classes.iter().enumerate() {
        let unchanged = previous
            .get(&class.class_id)
            .is_some_and(|old| old.eq_ignore_ascii_case(&class.color));
        if unchanged {
            if migrated {
                validate_class_colour(&class.color, []).map_err(|e| (i, e))?;
            }
        } else {
            let peers = classes
                .iter()
                .enumerate()
                .filter(|(j, _)| *j != i)
                .map(|(_, peer)| (peer.class_id.as_str(), peer.color.as_str()));
            validate_class_colour(&class.color, peers).map_err(|e| (i, e))?;
        }
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColourReplacement {
    pub class_id: crate::ClassId,
    pub original: String,
    pub replacement: String,
    pub reason: String,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteCapacity {
    pub class_id: crate::ClassId,
    pub other_class_id: crate::ClassId,
    /// Round-trip decimal OKLab distance to the closest assigned class.
    pub distance: String,
}

#[derive(Default, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColourMigration {
    pub changes: Vec<ColourReplacement>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub palette_capacity: Vec<PaletteCapacity>,
}

/// Reserve compliant colours first so a replacement cannot displace a later class.
pub fn migrate_colours(classes: &mut [crate::LabelClass]) -> ColourMigration {
    let mut assigned = Vec::new();
    let mut assigned_indices = Vec::new();
    let mut pending = Vec::new();
    for (index, class) in classes.iter().enumerate() {
        let rgb = parse_colour(&class.color);
        let reason = match rgb {
            None => "classColor.syntax",
            Some(rgb) => {
                let lab = oklab(linear(rgb));
                if let Some(code) = single_violations(rgb, lab).next() {
                    code
                } else if assigned
                    .iter()
                    .any(|peer| distance(lab, *peer) < MIN_DISTANCE)
                {
                    "classColor.tooSimilar"
                } else {
                    assigned_indices.push(index);
                    assigned.push(lab);
                    continue;
                }
            }
        };
        pending.push((index, rgb, reason));
    }
    let mut migration = ColourMigration::default();
    for (index, rgb, reason) in pending {
        let source = rgb.unwrap_or_else(|| next_default(&assigned));
        let rgb = nearest_colour(source, &assigned);
        let lab = oklab(linear(rgb));
        if let Some((distance, peer)) = assigned
            .iter()
            .zip(&assigned_indices)
            .map(|(peer, index)| (distance(lab, *peer), *index))
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .filter(|(distance, _)| *distance < MIN_DISTANCE)
        {
            migration.palette_capacity.push(PaletteCapacity {
                class_id: classes[index].class_id.clone(),
                other_class_id: classes[peer].class_id.clone(),
                distance: distance.to_string(),
            });
        }
        assigned.push(lab);
        assigned_indices.push(index);
        let replacement = format!("#{rgb:06x}");
        let class = &mut classes[index];
        if !replacement.eq_ignore_ascii_case(&class.color) {
            migration.changes.push(ColourReplacement {
                class_id: class.class_id.clone(),
                original: std::mem::replace(&mut class.color, replacement.clone()),
                replacement,
                reason: reason.into(),
            });
        }
    }
    migration
}

fn next_default(assigned: &[[f64; 3]]) -> u32 {
    PALETTE
        .into_iter()
        .find(|c| {
            assigned
                .iter()
                .all(|peer| distance(oklab(linear(*c)), *peer) >= MIN_DISTANCE)
        })
        .unwrap_or_else(|| nearest_colour(PALETTE[assigned.len() % PALETTE.len()], assigned))
}

pub fn next_class_colour(classes: &[crate::LabelClass]) -> String {
    let assigned = classes
        .iter()
        .filter_map(|c| parse_colour(&c.color))
        .map(|c| oklab(linear(c)))
        .collect::<Vec<_>>();
    format!("#{colour:06x}", colour = next_default(&assigned))
}

fn single_violations(rgb: u32, [l, a, ch]: [f64; 3]) -> impl Iterator<Item = &'static str> {
    let [r, g, b] = linear(rgb);
    let chroma = a.hypot(ch);
    [
        (
            0.2126 * r + 0.7152 * g + 0.0722 * b < 0.30,
            "classColor.haloContrast",
        ),
        (chroma < 0.100, "classColor.lowChroma"),
        (l > 0.950, "classColor.tooLight"),
        (
            chroma >= 0.100 && (115.0..175.0).contains(&ch.atan2(a).to_degrees().rem_euclid(360.)),
            "classColor.grassHue",
        ),
    ]
    .into_iter()
    .filter_map(|(violates, code)| violates.then_some(code))
}

fn candidate_rank(
    colour: u32,
    lab: [f64; 3],
    target: [f64; 3],
    separation: f64,
) -> (bool, i64, u64, u32) {
    let fallback = separation < MIN_DISTANCE;
    (
        fallback,
        if fallback {
            -(separation * 1e9).round() as i64
        } else {
            0
        },
        (distance(lab, target) * 1e9).round() as u64,
        colour,
    )
}

fn rgb(l: f64, a: f64, b: f64) -> Option<u32> {
    let x = (l + 0.3963377774 * a + 0.2158037573 * b).powi(3);
    let y = (l - 0.1055613458 * a - 0.0638541728 * b).powi(3);
    let z = (l - 0.0894841775 * a - 1.291485548 * b).powi(3);
    let channels = [
        4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z,
        -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z,
        -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z,
    ];
    channels.into_iter().try_fold(0, |rgb, c| {
        if !(-1e-9..=1. + 1e-9).contains(&c) {
            return None;
        }
        let c = c.clamp(0., 1.);
        let srgb = if c <= 0.0031308 {
            12.92 * c
        } else {
            1.055 * c.powf(1. / 2.4) - 0.055
        };
        Some(rgb << 8 | (srgb * 255.).round() as u32)
    })
}

static COLOUR_GRID: LazyLock<Vec<(u32, [f64; 3])>> = LazyLock::new(|| {
    let mut grid = BTreeMap::new();
    for light in 66..=95 {
        for chroma in 10..=32 {
            for hue in 0..360 {
                let h = f64::from(hue).to_radians();
                let c = f64::from(chroma) / 100.;
                if let Some(colour) = rgb(f64::from(light) / 100., c * h.cos(), c * h.sin()) {
                    grid.entry(colour).or_insert_with(|| oklab(linear(colour)));
                }
            }
        }
    }
    grid.into_iter()
        .filter(|(colour, lab)| single_violations(*colour, *lab).next().is_none())
        .collect()
});

struct Candidate {
    colour: u32,
    lab: [f64; 3],
    separation: f64,
}
struct Defaults {
    assigned: Vec<u32>,
    candidates: Vec<Candidate>,
}
impl Defaults {
    fn new() -> Self {
        let candidates = COLOUR_GRID
            .iter()
            .map(|&(colour, lab)| {
                let separation = PALETTE
                    .iter()
                    .map(|p| distance(lab, oklab(linear(*p))))
                    .fold(f64::INFINITY, f64::min);
                Candidate {
                    colour,
                    lab,
                    separation,
                }
            })
            .collect();
        Self {
            assigned: PALETTE.to_vec(),
            candidates,
        }
    }
    fn extend(&mut self) {
        let target = oklab(linear(PALETTE[self.assigned.len() % 8]));
        let candidate = self
            .candidates
            .iter()
            .min_by_key(|c| candidate_rank(c.colour, c.lab, target, c.separation))
            .expect("class colour grid contains compliant candidates");
        self.assigned.push(candidate.colour);
        let chosen = candidate.lab;
        for c in &mut self.candidates {
            c.separation = c.separation.min(distance(c.lab, chosen))
        }
    }
}

pub fn default_class_colour(index: usize) -> String {
    static DEFAULTS: LazyLock<Mutex<Defaults>> = LazyLock::new(|| Mutex::new(Defaults::new()));
    let colour = if let Some(colour) = PALETTE.get(index) {
        *colour
    } else {
        let mut defaults = DEFAULTS.lock().expect("class colour cache");
        while defaults.assigned.len() <= index {
            defaults.extend()
        }
        defaults.assigned[index]
    };
    format!("#{colour:06x}")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn edited_colours_follow_reference_vectors() {
        for (value, codes, nearest) in [
            ("#ff+a2e", &["classColor.syntax"][..], "#fc9934"),
            ("#ff９a2e", &["classColor.syntax"][..], "#fc9934"),
            ("#34d399", &["classColor.grassHue"][..], "#1cd1b1"),
            (
                "#ffffff",
                &["classColor.lowChroma", "classColor.tooLight"][..],
                "#faf2a2",
            ),
            (
                "#000000",
                &["classColor.haloContrast", "classColor.lowChroma"][..],
                "#31a3b1",
            ),
            ("#ff0000", &["classColor.haloContrast"][..], "#fa6540"),
            ("#0000ff", &["classColor.haloContrast"][..], "#2598fe"),
            (
                "#2e6f2c",
                &["classColor.haloContrast", "classColor.grassHue"][..],
                "#40a690",
            ),
            ("#22c55e", &["classColor.grassHue"][..], "#0dcaa9"),
            ("#ffff00", &["classColor.tooLight"][..], "#fff61b"),
            (
                "#123456",
                &["classColor.haloContrast", "classColor.lowChroma"][..],
                "#35a2b7",
            ),
            (
                "#654321",
                &["classColor.haloContrast", "classColor.lowChroma"][..],
                "#ae9247",
            ),
            (
                "#c0ffee",
                &["classColor.lowChroma", "classColor.tooLight"][..],
                "#9cfee4",
            ),
        ] {
            let correction = validate_class_colour(value, []).err().unwrap();
            assert_eq!(correction.nearest.as_deref(), Some(nearest), "{value}");
            assert_eq!(
                correction.errors.iter().map(|e| e.code).collect::<Vec<_>>(),
                codes,
                "{value}"
            );
        }
        let close = validate_class_colour("#FF9A2F", [("ball", "#ff9a2e")])
            .err()
            .unwrap();
        assert_eq!(close.errors[0].other_class, Some("ball"));
        assert!(validate_class_colour("#FF9A2E", [("robot", "#ff5fd2")]).is_ok());
    }
    #[test]
    fn keep_pass_precedes_replacements_and_edits_only_check_changed_pairs() {
        let mut classes = ["#ffffff", "#FF9A2E", "#ff9a2f", "oops"]
            .into_iter()
            .enumerate()
            .map(|(i, c)| crate::LabelClass {
                class_id: format!("c{i}").into(),
                color: c.into(),
                name: format!("Class {i}"),
                description: None,
            })
            .collect::<Vec<_>>();
        assert!(validate_colour_update(&classes, &classes, false).is_ok());
        assert!(validate_colour_update(&classes, &classes, true).is_err());
        let close = classes[1..3].to_vec();
        assert!(validate_colour_update(&close, &close, true).is_ok());
        let (index, correction) = validate_colour_update(&close, &close[..1], true)
            .err()
            .unwrap();
        assert_eq!(index, 1);
        assert_eq!(correction.errors[0].other_class, Some("c1"));
        let changes = migrate_colours(&mut classes).changes;
        assert_eq!(
            changes
                .iter()
                .map(|c| (
                    c.class_id.as_str(),
                    c.original.as_str(),
                    c.replacement.as_str(),
                    c.reason.as_str()
                ))
                .collect::<Vec<_>>(),
            [
                ("c0", "#ffffff", "#faf2a2", "classColor.lowChroma"),
                ("c2", "#ff9a2f", "#e2916d", "classColor.tooSimilar"),
                ("c3", "oops", "#fe5fd6", "classColor.syntax"),
            ]
        );
        assert_eq!(classes[1].color, "#FF9A2E");
        assert!(migrate_colours(&mut classes).changes.is_empty());
    }
    #[test]
    fn reference_thresholds_and_tie_order() {
        // Adjacent sides of each threshold sampled with the Python reference.
        for (code, failing, passing) in [
            ("classColor.haloContrast", "#67a52f", "#a97dfa"),
            ("classColor.lowChroma", "#623970", "#85efe5"),
            ("classColor.tooLight", "#e4f0fd", "#f1f69f"),
            ("classColor.grassHue", "#cfdf27", "#88930a"),
            ("classColor.grassHue", "#31a48b", "#25e1bd"),
            ("classColor.tooSimilar", "#d7ac14", "#fabd67"),
        ] {
            for (value, expected) in [(failing, true), (passing, false)] {
                let correction = validate_class_colour(value, [("peer", "#ff9a2e")]).err();
                assert_eq!(
                    correction.is_some_and(|c| c.errors.iter().any(|e| e.code == code)),
                    expected,
                    "{value} {code}"
                );
            }
        }
        let target = [0.; 3];
        let rank = |colour, distance| candidate_rank(colour, [distance, 0., 0.], target, 0.080);
        assert!(rank(1, 0.1000000004) < rank(2, 0.1000000001));
    }
    #[test]
    fn reference_grid_and_default_capacity() {
        let mut defaults = Defaults::new();
        assert_eq!(defaults.candidates.len(), 27839);
        while defaults.assigned.len() < 28 {
            defaults.extend()
        }
        assert!(
            defaults
                .candidates
                .iter()
                .all(|c| c.separation < MIN_DISTANCE)
        );
        for (index, colour) in defaults.assigned.iter().enumerate() {
            assert!(
                defaults.assigned[..index].iter().all(|other| distance(
                    oklab(linear(*colour)),
                    oklab(linear(*other))
                ) >= MIN_DISTANCE)
            );
        }
    }
}
