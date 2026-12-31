//! `sinosphere-core`: Pure portable Rust compute engine for Sinosphere Sans.
//!
//! Single source of truth shared between `sinosphere-wasm` (Cloudflare Workers)
//! and `sinosphere-hf-export` (Hugging Face Parquet CLI):
//! - `'S2'` Delta2 ZigZag varint stroke codec
//! - `'K1'` binary drawing kinematics metadata codec
//! - V9 continuous seam-penalized cyclic stroke averaging engine
//! - TrueType (`.ttf`) outline expansion & SFNT binary font builder
//! - Editorial 1200×630 dynamic Open Graph PNG renderer

pub mod averaging;
pub mod binary;
pub mod font;
pub mod geometry;
pub mod meta_codec;
pub mod og_png;
pub mod phrase_codec;
pub mod stroke_codec;
