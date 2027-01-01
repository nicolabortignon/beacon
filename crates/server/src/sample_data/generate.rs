//! Generating a sample organisation: pure and deterministic, from a seed and the time of the run.

/// The seed every run uses, so runs are reproducible.
pub const SEED: u64 = 0x0BEA_C0DE_5A3F_1E01;

/// A generated organisation, ready to be written.
#[derive(Debug, Clone, Default)]
pub struct SampleOrg {}

/// Generates an organisation of `people` sample people.
pub fn generate(_people: u32, _seed: u64) -> SampleOrg {
    SampleOrg {}
}
