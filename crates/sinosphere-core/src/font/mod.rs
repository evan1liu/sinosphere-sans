//! Pure Rust TrueType (.ttf) Stroke Outline Expansion & SFNT Font Builder.

pub mod builder;
pub mod cjk_compat;
pub mod crc32;
pub mod glyph_box;
pub mod metrics;
pub mod outline;
pub mod sfnt;
pub mod sfnt_tables;
pub mod stroke_path;

pub use builder::{
    build_true_type_font, build_true_type_font_from_bin, encode_streaming_glyph,
    encode_streaming_glyph_with_box, FontBuildOptions, FontGlyphEntry, FontKerningPair,
    StreamingGlyphResult,
};
pub use crc32::{crc32_bytes, crc32_combine, crc32_update};
pub use glyph_box::{
    blend_em_box, em_box_optical_stroke_scale, get_ref_em_box, project_strokes_to_em_box,
    resolve_glyph_em_box, EmBox,
};
pub use metrics::{apply_optical_metrics, default_advance_width, expand_glyph_strokes, record_unicode_range};
pub use outline::{expand_strokes_to_contours, smooth_stroke_points, DEFAULT_HALF_WIDTH, FONT_ASCENDER, FONT_DESCENDER, FONT_UNITS_PER_EM};
pub use sfnt::{calc_table_checksum, pack_sfnt};
pub use stroke_path::{adaptive_stroke_width, is_periodic_smooth, is_smooth_turn};
