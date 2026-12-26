//! CLI for exporting a Sinosphere Sans SQLite snapshot to CC0 ZSTD Parquet tables
//! ready for Hugging Face Datasets.

use anyhow::Result;
use clap::Parser;
use sinosphere_hf_export::export::{export_sqlite_to_parquet, ExportConfig};
use std::path::PathBuf;
use std::time::Instant;

#[derive(Debug, Parser)]
#[command(
    name = "sinosphere-hf-export",
    version,
    about = "Export Sinosphere Sans D1 SQLite dump to privacy-preserving CC0 ZSTD Parquet tables"
)]
struct Cli {
    /// Path to local SQLite database file (imported from `wrangler d1 export` or local D1 state).
    #[arg(short, long)]
    input: PathBuf,

    /// Output directory for `drawings-00000-of-NNNNN.parquet`, `glyphs.parquet`, and `stats.json`.
    #[arg(short, long)]
    output: PathBuf,

    /// Optional hex salt (>=16 hex chars) for deterministic SHA-256 writer_hash anonymization.
    /// If omitted, generates a cryptographically random 32-byte ephemeral salt.
    #[arg(long)]
    salt: Option<String>,

    /// Maximum drawing rows per output Parquet shard.
    #[arg(long, default_value_t = 250_000)]
    shard_rows: usize,

    /// Arrow RecordBatch / Parquet row-group flush size.
    #[arg(long, default_value_t = 32_768)]
    batch_rows: usize,

    /// ZSTD compression level (1..=22).
    #[arg(long, default_value_t = 3)]
    zstd_level: i32,

    /// Include rows whose decoded strokes array is empty (skipped by default).
    #[arg(long, default_value_t = false)]
    include_empty: bool,
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    let started = Instant::now();
    let cfg = ExportConfig {
        input_db: cli.input,
        output_dir: cli.output.clone(),
        salt_hex: cli.salt,
        shard_rows: cli.shard_rows,
        batch_rows: cli.batch_rows,
        zstd_level: cli.zstd_level,
        include_empty: cli.include_empty,
    };

    let stats = export_sqlite_to_parquet(&cfg)?;
    let elapsed = started.elapsed();

    println!(
        "Exported {} drawings ({} S2 binary, {} legacy JSON, {} K1 kinematics) across {} shard(s), \
         {} unique glyphs ({} glyphs table rows), {} anonymized writers in {:.2}s -> {}",
        stats.total_drawings,
        stats.verified_s2_decode_count,
        stats.legacy_json_decode_count,
        stats.kinematics_k1_decode_count,
        stats.drawings_shard_count,
        stats.unique_glyphs_in_drawings,
        stats.total_glyphs_table_rows,
        stats.unique_writers,
        elapsed.as_secs_f64(),
        cli.output.display()
    );
    Ok(())
}
