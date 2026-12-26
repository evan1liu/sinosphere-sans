//! Sinosphere Sans V9 Point-by-Point Stroke Averaging & Stroke Order Engine.

pub mod align;
pub mod batch;
mod batch_group;
pub mod cursive;
mod cursive_split;
pub mod dtw;
pub mod groups;
pub mod live;
pub mod medoid;
mod medoid_select;
pub mod models;
pub mod order;
pub mod types;

pub use align::{aligned_pair_metrics, line_up_with_order, point_gap, point_gap_reversed};
pub use batch::{recompute_glyph_from_drawings, GlyphMetaInput, RecomputeOptions};
pub use cursive::{align_cross_stroke_drawing_to_canonical, prepare_cross_targets};
pub use dtw::{hungarian_match, warp};
pub use groups::{
    add_partial_to_group, add_to_group, dominant_group_key, extract_mean_strokes, fade_groups,
    group_support, mean_of_group, merge_near_groups, simplify_sum_to_strokes,
};
pub use live::{apply_drawing_to_glyph, ApplyDrawingOptions, ApplyDrawingResult, ApplyDrawingSummary};
pub use models::*;
pub use order::{advance_order_state, order_key_from_array, parse_order_key};
pub use types::*;
