//! Editorial-quality 1200×630 dynamic Open Graph PNG renderer for Sinosphere Sans.
//!
//! Pure portable Rust (zero native/OS font or image deps) compiled into `sinosphere-wasm`:
//! - Analytical anti-aliased round-capped capsule union rasterizer (zero segment-join seams)
//! - Exact parity with `fit_box`, `project_strokes_to_em_box`, `smooth_stroke_points`,
//!   `adaptive_stroke_width`, `em_box_optical_stroke_scale`, and `letterThemes.ts` palettes
//! - Geometric sans-serif vector stroke font for crisp ASCII headers & URLs
//! - RFC-compliant 8-bit RGB PNG encoder using PNG Sub scanline filter + `miniz_oxide` zlib

use crate::font::{
    adaptive_stroke_width, crc32_bytes, crc32_update, em_box_optical_stroke_scale, get_ref_em_box,
    glyph_box::is_valid_em_box, project_strokes_to_em_box, smooth_stroke_points, EmBox,
};
use crate::geometry::{fit_box, Stroke};
use miniz_oxide::deflate::compress_to_vec_zlib;
use serde::Deserialize;

pub const OG_WIDTH: usize = 1200;
pub const OG_HEIGHT: usize = 630;

const LETTER_EM_MIN: f64 = 85.0;
const LETTER_EM_SPAN: f64 = 830.0;
const LETTER_EM_MAX: f64 = LETTER_EM_MIN + LETTER_EM_SPAN;
const DEFAULT_SEAL_RGB: Rgb = [184, 55, 44]; // #B8372C
const SEAL_IVORY_RGB: Rgb = [253, 251, 245]; // #FDFBF5

pub type Rgb = [u8; 3];

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OgGlyphItemInput {
    #[serde(default)]
    pub glyph_id: Option<String>,
    #[serde(default)]
    pub strokes: Vec<Stroke>,
    #[serde(default)]
    pub em_box: Option<EmBox>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RunOgPngInput {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub url_label: Option<String>,
    #[serde(default)]
    pub items: Vec<OgGlyphItemInput>,
}

fn default_token_kind() -> String {
    "glyph".to_string()
}

fn default_paper() -> String {
    "washi".to_string()
}

fn default_ink() -> String {
    "sumi".to_string()
}

fn default_dir() -> String {
    "h".to_string()
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LetterOgTokenInput {
    #[serde(default = "default_token_kind")]
    pub kind: String,
    #[serde(default)]
    pub strokes: Vec<Stroke>,
    #[serde(default)]
    pub em_box: Option<EmBox>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LetterOgPngInput {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default = "default_paper")]
    pub paper: String,
    #[serde(default = "default_ink")]
    pub ink: String,
    #[serde(default = "default_dir")]
    pub dir: String,
    #[serde(default)]
    pub seal_color: Option<String>,
    #[serde(default)]
    pub url_label: Option<String>,
    #[serde(default)]
    pub tokens: Vec<LetterOgTokenInput>,
}

impl Default for LetterOgPngInput {
    fn default() -> Self {
        Self {
            id: None,
            paper: default_paper(),
            ink: default_ink(),
            dir: default_dir(),
            seal_color: None,
            url_label: None,
            tokens: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct PaperPalette {
    outer: Rgb,
    paper: Rgb,
    border: Rgb,
    inner_frame: Rgb,
    rule: Rgb,
    margin_rule: Option<Rgb>,
    muted_text: Rgb,
    header_text: Rgb,
    dark: bool,
    is_genko: bool,
}

#[derive(Debug, Clone, Copy)]
enum InkStyle {
    Solid(Rgb),
    OrderGradient,
}

fn resolve_paper_palette(paper_id: &str) -> PaperPalette {
    match paper_id.trim().to_ascii_lowercase().as_str() {
        "lined" | "l" => PaperPalette {
            outer: [0xef, 0xea, 0xe0],
            paper: [0xff, 0xfd, 0xf9],
            border: [0xdc, 0xd2, 0xc0],
            inner_frame: [0xe9, 0xdf, 0xd0],
            rule: [0xe2, 0xd7, 0xc5],
            margin_rule: Some([0xee, 0xd0, 0xca]),
            muted_text: [0x76, 0x6e, 0x62],
            header_text: [0x47, 0x42, 0x3a],
            dark: false,
            is_genko: false,
        },
        "genko" | "g" => PaperPalette {
            outer: [0xf1, 0xeb, 0xe0],
            paper: [0xfd, 0xf8, 0xee],
            border: [0xd6, 0xa4, 0x98],
            inner_frame: [0xcf, 0x8e, 0x80],
            rule: [0xe0, 0xb0, 0xa5],
            margin_rule: None,
            muted_text: [0x8c, 0x62, 0x58],
            header_text: [0x6e, 0x3f, 0x35],
            dark: false,
            is_genko: true,
        },
        "sakura" | "s" => PaperPalette {
            outer: [0xf4, 0xea, 0xec],
            paper: [0xfd, 0xf4, 0xf5],
            border: [0xe6, 0xc9, 0xce],
            inner_frame: [0xee, 0xd7, 0xdb],
            rule: [0xe8, 0xcd, 0xd2],
            margin_rule: None,
            muted_text: [0x87, 0x67, 0x6e],
            header_text: [0x5e, 0x3d, 0x44],
            dark: false,
            is_genko: false,
        },
        "night" | "n" => PaperPalette {
            outer: [0x0e, 0x11, 0x18],
            paper: [0x18, 0x1d, 0x29],
            border: [0x2f, 0x37, 0x4b],
            inner_frame: [0x29, 0x31, 0x44],
            rule: [0x2d, 0x33, 0x42],
            margin_rule: None,
            muted_text: [0x9a, 0xa2, 0xb5],
            header_text: [0xd9, 0xd0, 0xbe],
            dark: true,
            is_genko: false,
        },
        "cream" => PaperPalette {
            outer: [0xf2, 0xec, 0xe0],
            paper: [0xfa, 0xf5, 0xe8],
            border: [0xdc, 0xd2, 0xbc],
            inner_frame: [0xe9, 0xe0, 0xcc],
            rule: [0xe5, 0xdc, 0xc9],
            margin_rule: None,
            muted_text: [0x7a, 0x71, 0x62],
            header_text: [0x4c, 0x45, 0x3b],
            dark: false,
            is_genko: false,
        },
        "jade" => PaperPalette {
            outer: [0xea, 0xf0, 0xec],
            paper: [0xf4, 0xf9, 0xf5],
            border: [0xc6, 0xd8, 0xcc],
            inner_frame: [0xd8, 0xe6, 0xdc],
            rule: [0xd2, 0xe0, 0xd7],
            margin_rule: None,
            muted_text: [0x5c, 0x74, 0x67],
            header_text: [0x35, 0x4b, 0x40],
            dark: false,
            is_genko: false,
        },
        _ => PaperPalette {
            // Default: washi
            outer: [0xf3, 0xef, 0xe6],
            paper: [0xfd, 0xfb, 0xf5],
            border: [0xde, 0xd5, 0xc3],
            inner_frame: [0xeb, 0xe3, 0xd3],
            rule: [0xe7, 0xe1, 0xd4],
            margin_rule: None,
            muted_text: [0x7a, 0x72, 0x65],
            header_text: [0x4c, 0x46, 0x3d],
            dark: false,
            is_genko: false,
        },
    }
}

fn resolve_ink_style(ink_id: &str, dark: bool) -> InkStyle {
    match ink_id.trim().to_ascii_lowercase().as_str() {
        "order" | "o" => InkStyle::OrderGradient,
        "indigo" | "b" => InkStyle::Solid(if dark { [0xb5, 0xd0, 0xef] } else { [0x1e, 0x3a, 0x5f] }),
        "sepia" | "p" => InkStyle::Solid(if dark { [0xe2, 0xc5, 0x98] } else { [0x62, 0x3c, 0x22] }),
        "cinnabar" => InkStyle::Solid(if dark { [0xf0, 0x72, 0x64] } else { [0xb8, 0x37, 0x2c] }),
        _ => InkStyle::Solid(if dark { [0xef, 0xe5, 0xd0] } else { [0x1b, 0x1a, 0x17] }),
    }
}

fn parse_hex_color(raw: &str) -> Option<Rgb> {
    let s = raw.trim().strip_prefix('#').unwrap_or(raw.trim());
    let b = s.as_bytes();
    let hex = |c: u8| -> Option<u8> {
        match c {
            b'0'..=b'9' => Some(c - b'0'),
            b'a'..=b'f' => Some(c - b'a' + 10),
            b'A'..=b'F' => Some(c - b'A' + 10),
            _ => None,
        }
    };
    if b.len() == 6 {
        let r = (hex(b[0])? << 4) | hex(b[1])?;
        let g = (hex(b[2])? << 4) | hex(b[3])?;
        let bl = (hex(b[4])? << 4) | hex(b[5])?;
        Some([r, g, bl])
    } else if b.len() == 3 {
        let r = hex(b[0])?;
        let g = hex(b[1])?;
        let bl = hex(b[2])?;
        Some([(r << 4) | r, (g << 4) | g, (bl << 4) | bl])
    } else {
        None
    }
}

#[inline]
fn lerp_rgb(a: Rgb, b: Rgb, t: f32) -> Rgb {
    let t = t.clamp(0.0, 1.0);
    [
        (a[0] as f32 + (b[0] as f32 - a[0] as f32) * t + 0.5) as u8,
        (a[1] as f32 + (b[1] as f32 - a[1] as f32) * t + 0.5) as u8,
        (a[2] as f32 + (b[2] as f32 - a[2] as f32) * t + 0.5) as u8,
    ]
}

#[inline]
fn order_step_rgb(step_idx: usize, total: usize, dark: bool, is_run: bool) -> Rgb {
    let start = if dark {
        [0xef, 0xe5, 0xd0] // #EFE5D0
    } else if is_run {
        [0x16, 0x16, 0x14] // #161614
    } else {
        [0x1b, 0x1a, 0x17] // #1B1A17
    };
    if total <= 1 {
        return start;
    }
    let end = if dark {
        [0xe3, 0x9a, 0x54] // #E39A54
    } else {
        [0xb8, 0x37, 0x2c] // #B8372C
    };
    let ratio = (step_idx as f32) / ((total - 1) as f32);
    lerp_rgb(start, end, ratio)
}

fn parse_glyph_id_cp(raw: &str) -> Option<u32> {
    let s = raw.trim();
    if let Some(hex) = s.strip_prefix("U+").or_else(|| s.strip_prefix("u+")) {
        u32::from_str_radix(hex, 16).ok()
    } else {
        s.chars().next().map(|c| c as u32)
    }
}

// ---------------------------------------------------------------------------
// Analytical Anti-Aliased 2D Canvas
// ---------------------------------------------------------------------------

struct Canvas {
    w: usize,
    h: usize,
    pixels: Vec<u8>,
    mask: Vec<u8>,
}

impl Canvas {
    fn new(w: usize, h: usize, bg: Rgb) -> Self {
        let mut pixels = vec![0u8; w * h * 3];
        for px in pixels.chunks_exact_mut(3) {
            px.copy_from_slice(&bg);
        }
        Self {
            w,
            h,
            pixels,
            mask: Vec::with_capacity(65536),
        }
    }

    #[inline]
    fn blend_px_u8(&mut self, x: usize, y: usize, color: Rgb, alpha_u8: u8) {
        if alpha_u8 == 0 {
            return;
        }
        let off = (y * self.w + x) * 3;
        if alpha_u8 == 255 {
            self.pixels[off] = color[0];
            self.pixels[off + 1] = color[1];
            self.pixels[off + 2] = color[2];
            return;
        }
        let a = alpha_u8 as u32;
        let inv = 255 - a;
        self.pixels[off] = ((color[0] as u32 * a + self.pixels[off] as u32 * inv + 127) / 255) as u8;
        self.pixels[off + 1] = ((color[1] as u32 * a + self.pixels[off + 1] as u32 * inv + 127) / 255) as u8;
        self.pixels[off + 2] = ((color[2] as u32 * a + self.pixels[off + 2] as u32 * inv + 127) / 255) as u8;
    }

    #[inline]
    fn blend_px(&mut self, x: i32, y: i32, color: Rgb, alpha: f32) {
        if x < 0 || y < 0 || x >= self.w as i32 || y >= self.h as i32 || alpha <= 0.002 {
            return;
        }
        let a = (alpha.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
        self.blend_px_u8(x as usize, y as usize, color, a);
    }

    fn fill_rect_solid(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, color: Rgb) {
        let sx = x0.max(0).min(self.w as i32) as usize;
        let ex = x1.max(0).min(self.w as i32) as usize;
        let sy = y0.max(0).min(self.h as i32) as usize;
        let ey = y1.max(0).min(self.h as i32) as usize;
        if sx >= ex || sy >= ey {
            return;
        }
        let row_bytes = (ex - sx) * 3;
        let mut template = Vec::with_capacity(row_bytes);
        for _ in 0..(ex - sx) {
            template.extend_from_slice(&color);
        }
        for y in sy..ey {
            let off = (y * self.w + sx) * 3;
            self.pixels[off..off + row_bytes].copy_from_slice(&template);
        }
    }

    fn draw_hline_aa(&mut self, x0: f32, x1: f32, y: f32, thickness: f32, color: Rgb, alpha: f32) {
        let (xa, xb) = if x0 <= x1 { (x0, x1) } else { (x1, x0) };
        let half = thickness * 0.5;
        let sy = ((y - half - 1.0).floor() as i32).max(0);
        let ey = ((y + half + 1.0).ceil() as i32).min(self.h as i32 - 1);
        let sx = ((xa - 1.0).floor() as i32).max(0);
        let ex = ((xb + 1.0).ceil() as i32).min(self.w as i32 - 1);
        if sx > ex || sy > ey {
            return;
        }
        for py in sy..=ey {
            let dy = ((py as f32 + 0.5) - y).abs();
            let cy = (half + 0.5 - dy).clamp(0.0, 1.0);
            if cy <= 0.002 {
                continue;
            }
            for px in sx..=ex {
                let pxf = px as f32 + 0.5;
                let cx = ((pxf - xa + 0.5).min(xb - pxf + 0.5)).clamp(0.0, 1.0);
                let cov = cy * cx * alpha;
                if cov > 0.002 {
                    self.blend_px(px, py, color, cov);
                }
            }
        }
    }

    fn draw_vline_aa(&mut self, x: f32, y0: f32, y1: f32, thickness: f32, color: Rgb, alpha: f32) {
        let (ya, yb) = if y0 <= y1 { (y0, y1) } else { (y1, y0) };
        let half = thickness * 0.5;
        let sx = ((x - half - 1.0).floor() as i32).max(0);
        let ex = ((x + half + 1.0).ceil() as i32).min(self.w as i32 - 1);
        let sy = ((ya - 1.0).floor() as i32).max(0);
        let ey = ((yb + 1.0).ceil() as i32).min(self.h as i32 - 1);
        if sx > ex || sy > ey {
            return;
        }
        for py in sy..=ey {
            let pyf = py as f32 + 0.5;
            let cy = ((pyf - ya + 0.5).min(yb - pyf + 0.5)).clamp(0.0, 1.0);
            if cy <= 0.002 {
                continue;
            }
            for px in sx..=ex {
                let dx = ((px as f32 + 0.5) - x).abs();
                let cx = (half + 0.5 - dx).clamp(0.0, 1.0);
                let cov = cy * cx * alpha;
                if cov > 0.002 {
                    self.blend_px(px, py, color, cov);
                }
            }
        }
    }

    fn draw_dashed_hline(
        &mut self,
        x0: f32,
        x1: f32,
        y: f32,
        dash: f32,
        gap: f32,
        thickness: f32,
        color: Rgb,
        alpha: f32,
    ) {
        let mut cur = x0;
        let step = (dash + gap).max(1.0);
        while cur < x1 {
            let end = (cur + dash).min(x1);
            self.draw_hline_aa(cur, end, y, thickness, color, alpha);
            cur += step;
        }
    }

    fn draw_dashed_vline(
        &mut self,
        x: f32,
        y0: f32,
        y1: f32,
        dash: f32,
        gap: f32,
        thickness: f32,
        color: Rgb,
        alpha: f32,
    ) {
        let mut cur = y0;
        let step = (dash + gap).max(1.0);
        while cur < y1 {
            let end = (cur + dash).min(y1);
            self.draw_vline_aa(x, cur, end, thickness, color, alpha);
            cur += step;
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_soft_shadow_rounded_rect(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        r: f32,
        dy: f32,
        feather: f32,
        color: Rgb,
        max_alpha: f32,
    ) {
        let cx = x + w * 0.5;
        let cy = y + dy + h * 0.5;
        let hw = w * 0.5;
        let hh = h * 0.5;
        let rad = r.min(hw).min(hh);
        let sx = ((x - feather).floor() as i32).max(0);
        let ex = ((x + w + feather).ceil() as i32).min(self.w as i32 - 1);
        let sy = ((y + dy - feather).floor() as i32).max(0);
        let ey = ((y + dy + h + feather).ceil() as i32).min(self.h as i32 - 1);

        // Skip interior strictly inside the opaque card that will be drawn on top.
        let skip_x0 = (x + rad + 1.0) as i32;
        let skip_x1 = (x + w - rad - 1.0) as i32;
        let skip_y0 = (y + rad + 1.0) as i32;
        let skip_y1 = (y + h - rad - 1.0) as i32;

        for py in sy..=ey {
            let qy = ((py as f32 + 0.5) - cy).abs() - (hh - rad);
            let in_skip_y = py > skip_y0 && py < skip_y1;
            let mut px = sx;
            while px <= ex {
                if in_skip_y && px == skip_x0 && skip_x0 < skip_x1 {
                    px = skip_x1;
                    continue;
                }
                let qx = ((px as f32 + 0.5) - cx).abs() - (hw - rad);
                let mx = qx.max(0.0);
                let my = qy.max(0.0);
                let sdf = (mx * mx + my * my).sqrt() + qx.max(qy).min(0.0) - rad;
                if sdf < feather {
                    let t = ((feather - sdf) / (feather + 1.5)).clamp(0.0, 1.0);
                    let a = t * t * max_alpha;
                    if a > 0.002 {
                        self.blend_px(px, py, color, a);
                    }
                }
                px += 1;
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_rounded_rect(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        r: f32,
        fill: Option<Rgb>,
        border: Option<(Rgb, f32)>,
    ) {
        if w <= 0.0 || h <= 0.0 {
            return;
        }
        let cx = x + w * 0.5;
        let cy = y + h * 0.5;
        let hw = w * 0.5;
        let hh = h * 0.5;
        let rad = r.min(hw).min(hh).max(0.0);
        let bw = border.map_or(0.0, |(_, b)| b.max(0.0));

        let sx = ((x - 1.5).floor() as i32).max(0);
        let ex = ((x + w + 1.5).ceil() as i32).min(self.w as i32 - 1);
        let sy = ((y - 1.5).floor() as i32).max(0);
        let ey = ((y + h + 1.5).ceil() as i32).min(self.h as i32 - 1);
        if sx > ex || sy > ey {
            return;
        }

        // Fast interior span bounds where SDF is purely interior (< -bw - 1.0)
        let fast_y0 = (y + rad.max(bw) + 1.5).ceil() as i32;
        let fast_y1 = (y + h - rad.max(bw) - 1.5).floor() as i32;
        let fast_x0 = (x + bw + 1.5).ceil() as i32;
        let fast_x1 = (x + w - bw - 1.5).floor() as i32;
        let can_fast_fill = fast_x0 < fast_x1 && fast_y0 < fast_y1;

        let mut fill_row: Vec<u8> = Vec::new();
        if can_fast_fill {
            if let Some(fc) = fill {
                let span = (fast_x1 - fast_x0) as usize;
                fill_row = Vec::with_capacity(span * 3);
                for _ in 0..span {
                    fill_row.extend_from_slice(&fc);
                }
            }
        }

        for py in sy..=ey {
            let qy = ((py as f32 + 0.5) - cy).abs() - (hh - rad);
            let use_fast = can_fast_fill && py >= fast_y0 && py <= fast_y1;
            let mut px = sx;
            while px <= ex {
                if use_fast && px == fast_x0 {
                    if !fill_row.is_empty() {
                        let off = (py as usize * self.w + fast_x0 as usize) * 3;
                        self.pixels[off..off + fill_row.len()].copy_from_slice(&fill_row);
                    }
                    px = fast_x1;
                    continue;
                }
                let qx = ((px as f32 + 0.5) - cx).abs() - (hw - rad);
                let mx = qx.max(0.0);
                let my = qy.max(0.0);
                let sdf = (mx * mx + my * my).sqrt() + qx.max(qy).min(0.0) - rad;

                let outer_cov = (0.5 - sdf).clamp(0.0, 1.0);
                if outer_cov > 0.002 {
                    match (fill, border) {
                        (Some(fc), Some((bc, _))) if bw > 0.0 => {
                            let inner_cov = (0.5 - (sdf + bw)).clamp(0.0, 1.0);
                            if inner_cov >= 0.998 {
                                self.blend_px_u8(px as usize, py as usize, fc, 255);
                            } else if inner_cov <= 0.002 {
                                self.blend_px(px, py, bc, outer_cov);
                            } else {
                                // Smooth transition between border color and fill color
                                let mix = inner_cov / outer_cov;
                                let blended = lerp_rgb(bc, fc, mix);
                                self.blend_px(px, py, blended, outer_cov);
                            }
                        }
                        (Some(fc), _) => {
                            self.blend_px(px, py, fc, outer_cov);
                        }
                        (None, Some((bc, _))) if bw > 0.0 => {
                            let inner_cov = (0.5 - (sdf + bw)).clamp(0.0, 1.0);
                            let ring_cov = (outer_cov - inner_cov).max(0.0);
                            if ring_cov > 0.002 {
                                self.blend_px(px, py, bc, ring_cov);
                            }
                        }
                        _ => {}
                    }
                }
                px += 1;
            }
        }
    }

    /// Analytical round-capped capsule union rasterizer using a reusable per-stroke coverage mask.
    /// Eliminates segment-join darkening seams while touching only tight segment bounding boxes.
    fn draw_polyline_stroke(&mut self, pts: &[[f32; 2]], radius: f32, color: Rgb, alpha: f32) {
        if pts.is_empty() || radius <= 0.0 || alpha <= 0.002 {
            return;
        }
        let aa_half = if radius < 1.25 { 0.56 } else { 0.52 };
        let r_outer = radius + aa_half;
        let r_outer_sq = r_outer * r_outer;
        let inv_aa = 1.0 / (2.0 * aa_half);

        let (mut min_x, mut max_x) = (f32::INFINITY, f32::NEG_INFINITY);
        let (mut min_y, mut max_y) = (f32::INFINITY, f32::NEG_INFINITY);
        for &[x, y] in pts {
            if x < min_x { min_x = x; }
            if x > max_x { max_x = x; }
            if y < min_y { min_y = y; }
            if y > max_y { max_y = y; }
        }
        let bx0 = ((min_x - r_outer - 1.0).floor() as i32).max(0);
        let bx1 = ((max_x + r_outer + 1.0).ceil() as i32).min(self.w as i32 - 1);
        let by0 = ((min_y - r_outer - 1.0).floor() as i32).max(0);
        let by1 = ((max_y + r_outer + 1.0).ceil() as i32).min(self.h as i32 - 1);
        if bx0 > bx1 || by0 > by1 {
            return;
        }

        let mw = (bx1 - bx0 + 1) as usize;
        let mh = (by1 - by0 + 1) as usize;
        let total = mw * mh;
        if self.mask.len() < total {
            self.mask.resize(total, 0);
        }
        self.mask[..total].fill(0);

        if pts.len() == 1 {
            let [ax, ay] = pts[0];
            for py in by0..=by1 {
                let dy = (py as f32 + 0.5) - ay;
                let dy2 = dy * dy;
                if dy2 >= r_outer_sq {
                    continue;
                }
                let row = (py - by0) as usize * mw;
                for px in bx0..=bx1 {
                    let dx = (px as f32 + 0.5) - ax;
                    let d2 = dx * dx + dy2;
                    if d2 < r_outer_sq {
                        let d = d2.sqrt();
                        let cov = ((r_outer - d) * inv_aa).clamp(0.0, 1.0);
                        let c8 = (cov * 255.0 + 0.5) as u8;
                        let idx = row + (px - bx0) as usize;
                        if c8 > self.mask[idx] {
                            self.mask[idx] = c8;
                        }
                    }
                }
            }
        } else {
            for seg in pts.windows(2) {
                let [ax, ay] = seg[0];
                let [bx, by] = seg[1];
                let vx = bx - ax;
                let vy = by - ay;
                let len2 = vx * vx + vy * vy;

                let sx0 = ((ax.min(bx) - r_outer - 1.0).floor() as i32).max(bx0);
                let sx1 = ((ax.max(bx) + r_outer + 1.0).ceil() as i32).min(bx1);
                let sy0 = ((ay.min(by) - r_outer - 1.0).floor() as i32).max(by0);
                let sy1 = ((ay.max(by) + r_outer + 1.0).ceil() as i32).min(by1);

                for py in sy0..=sy1 {
                    let pyf = py as f32 + 0.5;
                    let row = (py - by0) as usize * mw;
                    let wy = pyf - ay;
                    for px in sx0..=sx1 {
                        let idx = row + (px - bx0) as usize;
                        if self.mask[idx] == 255 {
                            continue;
                        }
                        let wx = (px as f32 + 0.5) - ax;
                        let t = if len2 > 1e-6 {
                            ((wx * vx + wy * vy) / len2).clamp(0.0, 1.0)
                        } else {
                            0.0
                        };
                        let dx = wx - vx * t;
                        let dy = wy - vy * t;
                        let d2 = dx * dx + dy * dy;
                        if d2 < r_outer_sq {
                            let d = d2.sqrt();
                            let cov = ((r_outer - d) * inv_aa).clamp(0.0, 1.0);
                            let c8 = (cov * 255.0 + 0.5) as u8;
                            if c8 > self.mask[idx] {
                                self.mask[idx] = c8;
                            }
                        }
                    }
                }
            }
        }

        let alpha_scale = (alpha.clamp(0.0, 1.0) * 255.0 + 0.5) as u32;
        for my in 0..mh {
            let py = by0 as usize + my;
            let row_m = my * mw;
            let row_p = py * self.w + bx0 as usize;
            for mx in 0..mw {
                let m = self.mask[row_m + mx];
                if m == 0 {
                    continue;
                }
                let a = if alpha_scale == 255 {
                    m
                } else {
                    ((m as u32 * alpha_scale + 127) / 255) as u8
                };
                if a == 0 {
                    continue;
                }
                let off = (row_p + mx) * 3;
                if a == 255 {
                    self.pixels[off] = color[0];
                    self.pixels[off + 1] = color[1];
                    self.pixels[off + 2] = color[2];
                } else {
                    let au = a as u32;
                    let inv = 255 - au;
                    self.pixels[off] = ((color[0] as u32 * au + self.pixels[off] as u32 * inv + 127) / 255) as u8;
                    self.pixels[off + 1] = ((color[1] as u32 * au + self.pixels[off + 1] as u32 * inv + 127) / 255) as u8;
                    self.pixels[off + 2] = ((color[2] as u32 * au + self.pixels[off + 2] as u32 * inv + 127) / 255) as u8;
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Carved Cinnabar Seal Stamp Emblem (書)
// ---------------------------------------------------------------------------

fn draw_seal_stamp(canvas: &mut Canvas, x: f32, y: f32, size: f32, seal_color: Rgb) {
    let radius = (size * 0.13).clamp(3.0, 6.0);
    canvas.draw_rounded_rect(x, y, size, size, radius, Some(seal_color), None);

    // Subtle inset carved ivory border
    let inset = (size * 0.115).max(3.0);
    let inner_size = size - inset * 2.0;
    let border_w = (size * 0.042).clamp(1.1, 1.9);
    canvas.draw_rounded_rect(
        x + inset,
        y + inset,
        inner_size,
        inner_size,
        (radius * 0.45).max(1.5),
        None,
        Some((SEAL_IVORY_RGB, border_w)),
    );

    // Stylized geometric seal-script 書 inside the stamp
    let pad = inset + border_w + size * 0.075;
    let span = size - pad * 2.0;
    if span <= 4.0 {
        return;
    }
    let map = |nx: f32, ny: f32| [x + pad + nx * span, y + pad + ny * span];
    let r = (size * 0.036).clamp(0.85, 1.65);

    let seal_strokes: &[&[(f32, f32)]] = &[
        // Upper 聿 cap & bars
        &[(0.20, 0.18), (0.80, 0.18), (0.80, 0.42), (0.20, 0.42)],
        &[(0.10, 0.30), (0.90, 0.30)],
        &[(0.22, 0.53), (0.78, 0.53)],
        // Central vertical spine
        &[(0.50, 0.06), (0.50, 0.53)],
        // Lower 日 frame
        &[(0.24, 0.64), (0.76, 0.64), (0.76, 0.92), (0.24, 0.92), (0.24, 0.64)],
        &[(0.24, 0.78), (0.76, 0.78)],
    ];

    for st in seal_strokes {
        let pts: Vec<[f32; 2]> = st.iter().map(|&(nx, ny)| map(nx, ny)).collect();
        canvas.draw_polyline_stroke(&pts, r, SEAL_IVORY_RGB, 0.96);
    }
}

// ---------------------------------------------------------------------------
// Clean Geometric Sans-Serif Vector Stroke Font (ASCII + Common Punctuation)
// Design coordinates: y=0 cap-top, y=3.2 x-height, y=10.0 baseline, y=12.8 descender
// ---------------------------------------------------------------------------

fn push_arc(
    pts: &mut Vec<[f32; 2]>,
    cx: f32,
    cy: f32,
    rx: f32,
    ry: f32,
    deg0: f32,
    deg1: f32,
    steps: usize,
) {
    let steps = steps.max(2);
    for i in 0..=steps {
        let deg = deg0 + (deg1 - deg0) * (i as f32 / steps as f32);
        let rad = deg.to_radians();
        pts.push([cx + rad.cos() * rx, cy + rad.sin() * ry]);
    }
}

fn arc_stroke(cx: f32, cy: f32, rx: f32, ry: f32, deg0: f32, deg1: f32, steps: usize) -> Vec<[f32; 2]> {
    let mut pts = Vec::with_capacity(steps + 1);
    push_arc(&mut pts, cx, cy, rx, ry, deg0, deg1, steps);
    pts
}

fn vector_glyph(ch: char) -> (f32, Vec<Vec<[f32; 2]>>) {
    match ch {
        ' ' => (3.4, Vec::new()),
        // --- Uppercase A-Z ---
        'A' => (6.6, vec![
            vec![[0.6, 10.0], [3.3, 0.0], [6.0, 10.0]],
            vec![[1.55, 6.8], [5.05, 6.8]],
        ]),
        'B' => {
            let mut top = vec![[0.8, 0.0], [3.5, 0.0]];
            push_arc(&mut top, 3.5, 2.4, 2.0, 2.4, -90.0, 90.0, 10);
            top.push([0.8, 4.8]);
            let mut bot = vec![[0.8, 4.8], [3.8, 4.8]];
            push_arc(&mut bot, 3.8, 7.4, 2.2, 2.6, -90.0, 90.0, 10);
            bot.push([0.8, 10.0]);
            (6.4, vec![vec![[0.8, 0.0], [0.8, 10.0]], top, bot])
        }
        'C' => (6.3, vec![arc_stroke(3.4, 5.0, 2.8, 5.0, -38.0, -322.0, 18)]),
        'D' => {
            let mut body = vec![[0.8, 0.0], [2.8, 0.0]];
            push_arc(&mut body, 2.8, 5.0, 3.2, 5.0, -90.0, 90.0, 14);
            body.push([0.8, 10.0]);
            body.push([0.8, 0.0]);
            (6.5, vec![body])
        }
        'E' => (5.6, vec![
            vec![[5.0, 0.0], [0.8, 0.0], [0.8, 10.0], [5.1, 10.0]],
            vec![[0.8, 4.9], [4.4, 4.9]],
        ]),
        'F' => (5.4, vec![
            vec![[4.9, 0.0], [0.8, 0.0], [0.8, 10.0]],
            vec![[0.8, 5.0], [4.3, 5.0]],
        ]),
        'G' => {
            let mut c = arc_stroke(3.5, 5.0, 2.9, 5.0, -36.0, -355.0, 20);
            c.push([6.4, 5.4]);
            c.push([3.7, 5.4]);
            (6.9, vec![c])
        }
        'H' => (6.4, vec![
            vec![[0.8, 0.0], [0.8, 10.0]],
            vec![[5.6, 0.0], [5.6, 10.0]],
            vec![[0.8, 4.9], [5.6, 4.9]],
        ]),
        'I' => (2.4, vec![vec![[1.2, 0.0], [1.2, 10.0]]]),
        'J' => {
            let mut s = vec![[4.8, 0.0], [4.8, 7.6]];
            push_arc(&mut s, 2.7, 7.6, 2.1, 2.4, 0.0, 165.0, 10);
            (5.6, vec![s])
        }
        'K' => (6.2, vec![
            vec![[0.8, 0.0], [0.8, 10.0]],
            vec![[5.6, 0.0], [0.8, 5.6]],
            vec![[2.6, 3.6], [5.7, 10.0]],
        ]),
        'L' => (5.3, vec![vec![[0.8, 0.0], [0.8, 10.0], [4.9, 10.0]]]),
        'M' => (8.0, vec![vec![[0.8, 10.0], [0.8, 0.0], [4.0, 7.2], [7.2, 0.0], [7.2, 10.0]]]),
        'N' => (6.6, vec![vec![[0.8, 10.0], [0.8, 0.0], [5.8, 10.0], [5.8, 0.0]]]),
        'O' => (7.0, vec![arc_stroke(3.5, 5.0, 2.9, 5.0, 0.0, 360.0, 22)]),
        'P' => {
            let mut bowl = vec![[0.8, 0.0], [3.5, 0.0]];
            push_arc(&mut bowl, 3.5, 2.7, 2.2, 2.7, -90.0, 90.0, 12);
            bowl.push([0.8, 5.4]);
            (6.2, vec![vec![[0.8, 0.0], [0.8, 10.0]], bowl])
        }
        'Q' => (7.0, vec![
            arc_stroke(3.5, 5.0, 2.9, 5.0, 0.0, 360.0, 22),
            vec![[4.2, 7.6], [6.4, 10.5]],
        ]),
        'R' => {
            let mut bowl = vec![[0.8, 0.0], [3.5, 0.0]];
            push_arc(&mut bowl, 3.5, 2.6, 2.2, 2.6, -90.0, 90.0, 12);
            bowl.push([0.8, 5.2]);
            (6.3, vec![
                vec![[0.8, 0.0], [0.8, 10.0]],
                bowl,
                vec![[3.5, 5.2], [5.7, 10.0]],
            ])
        }
        'S' => {
            let mut s = arc_stroke(3.0, 2.5, 2.3, 2.5, -24.0, -270.0, 12);
            push_arc(&mut s, 3.0, 7.5, 2.45, 2.5, -90.0, 160.0, 12);
            (6.0, vec![s])
        }
        'T' => (6.0, vec![
            vec![[0.3, 0.0], [5.7, 0.0]],
            vec![[3.0, 0.0], [3.0, 10.0]],
        ]),
        'U' => {
            let mut s = vec![[0.8, 0.0], [0.8, 6.8]];
            push_arc(&mut s, 3.3, 6.8, 2.5, 3.2, 180.0, 0.0, 12);
            s.push([5.8, 0.0]);
            (6.6, vec![s])
        }
        'V' => (6.4, vec![vec![[0.5, 0.0], [3.2, 10.0], [5.9, 0.0]]]),
        'W' => (8.8, vec![vec![[0.5, 0.0], [2.3, 10.0], [4.4, 2.5], [6.5, 10.0], [8.3, 0.0]]]),
        'X' => (6.2, vec![
            vec![[0.6, 0.0], [5.6, 10.0]],
            vec![[5.6, 0.0], [0.6, 10.0]],
        ]),
        'Y' => (6.2, vec![
            vec![[0.5, 0.0], [3.1, 5.2], [5.7, 0.0]],
            vec![[3.1, 5.2], [3.1, 10.0]],
        ]),
        'Z' => (5.9, vec![vec![[0.6, 0.0], [5.3, 0.0], [0.6, 10.0], [5.3, 10.0]]]),

        // --- Lowercase a-z ---
        'a' => (5.7, vec![
            arc_stroke(2.7, 6.6, 2.2, 3.4, 0.0, 360.0, 18),
            vec![[4.9, 3.2], [4.9, 10.0]],
        ]),
        'b' => (5.8, vec![
            vec![[0.8, 0.0], [0.8, 10.0]],
            arc_stroke(3.0, 6.6, 2.2, 3.4, 0.0, 360.0, 18),
        ]),
        'c' => (5.3, vec![arc_stroke(2.9, 6.6, 2.3, 3.4, -36.0, -324.0, 16)]),
        'd' => (5.8, vec![
            vec![[5.0, 0.0], [5.0, 10.0]],
            arc_stroke(2.8, 6.6, 2.2, 3.4, 0.0, 360.0, 18),
        ]),
        'e' => {
            let mut s = vec![[0.6, 6.4], [5.1, 6.4]];
            push_arc(&mut s, 2.85, 6.6, 2.25, 3.4, -3.0, -326.0, 18);
            (5.7, vec![s])
        }
        'f' => {
            let mut stem = arc_stroke(3.1, 1.7, 1.4, 1.7, -55.0, -180.0, 8);
            stem.push([1.7, 10.0]);
            (4.1, vec![stem, vec![[0.4, 3.6], [3.7, 3.6]]])
        }
        'g' => {
            let mut desc = vec![[4.9, 3.2], [4.9, 10.4]];
            push_arc(&mut desc, 2.75, 10.4, 2.15, 2.4, 0.0, 158.0, 10);
            (5.7, vec![arc_stroke(2.75, 6.5, 2.15, 3.3, 0.0, 360.0, 18), desc])
        }
        'h' => {
            let mut arch = vec![[0.8, 5.6]];
            push_arc(&mut arch, 2.9, 5.6, 2.1, 2.4, 180.0, 360.0, 10);
            arch.push([5.0, 10.0]);
            (5.7, vec![vec![[0.8, 0.0], [0.8, 10.0]], arch])
        }
        'i' => (2.3, vec![vec![[1.15, 3.3], [1.15, 10.0]], vec![[1.15, 0.9]]]),
        'j' => {
            let mut stem = vec![[2.1, 3.3], [2.1, 10.7]];
            push_arc(&mut stem, 0.7, 10.7, 1.4, 2.0, 0.0, 145.0, 8);
            (3.1, vec![stem, vec![[2.1, 0.9]]])
        }
        'k' => (5.3, vec![
            vec![[0.8, 0.0], [0.8, 10.0]],
            vec![[4.7, 3.2], [0.9, 7.0]],
            vec![[2.4, 5.5], [4.9, 10.0]],
        ]),
        'l' => (2.3, vec![vec![[1.15, 0.0], [1.15, 10.0]]]),
        'm' => {
            let mut a1 = vec![[0.8, 5.5]];
            push_arc(&mut a1, 2.5, 5.5, 1.7, 2.3, 180.0, 360.0, 10);
            a1.push([4.2, 10.0]);
            let mut a2 = vec![[4.2, 5.5]];
            push_arc(&mut a2, 5.9, 5.5, 1.7, 2.3, 180.0, 360.0, 10);
            a2.push([7.6, 10.0]);
            (8.3, vec![vec![[0.8, 3.2], [0.8, 10.0]], a1, a2])
        }
        'n' => {
            let mut arch = vec![[0.8, 5.6]];
            push_arc(&mut arch, 2.9, 5.6, 2.1, 2.4, 180.0, 360.0, 10);
            arch.push([5.0, 10.0]);
            (5.7, vec![vec![[0.8, 3.2], [0.8, 10.0]], arch])
        }
        'o' => (5.9, vec![arc_stroke(2.95, 6.6, 2.35, 3.4, 0.0, 360.0, 18)]),
        'p' => (5.8, vec![
            vec![[0.8, 3.2], [0.8, 12.8]],
            arc_stroke(3.0, 6.6, 2.2, 3.4, 0.0, 360.0, 18),
        ]),
        'q' => (5.8, vec![
            vec![[5.0, 3.2], [5.0, 12.8]],
            arc_stroke(2.8, 6.6, 2.2, 3.4, 0.0, 360.0, 18),
        ]),
        'r' => {
            let arch = arc_stroke(2.7, 5.6, 1.9, 2.4, 180.0, 290.0, 8);
            (4.1, vec![vec![[0.8, 3.2], [0.8, 10.0]], arch])
        }
        's' => {
            let mut s = arc_stroke(2.55, 4.9, 1.9, 1.7, -25.0, -270.0, 10);
            push_arc(&mut s, 2.55, 8.3, 2.0, 1.7, -90.0, 158.0, 10);
            (5.1, vec![s])
        }
        't' => {
            let mut stem = vec![[1.8, 0.9], [1.8, 8.4]];
            push_arc(&mut stem, 3.1, 8.4, 1.3, 1.6, 180.0, 60.0, 8);
            (4.2, vec![stem, vec![[0.4, 3.4], [3.6, 3.4]]])
        }
        'u' => {
            let mut u = vec![[0.8, 3.2], [0.8, 7.6]];
            push_arc(&mut u, 2.85, 7.6, 2.05, 2.4, 180.0, 0.0, 10);
            (5.6, vec![u, vec![[4.9, 3.2], [4.9, 10.0]]])
        }
        'v' => (5.4, vec![vec![[0.5, 3.2], [2.7, 10.0], [4.9, 3.2]]]),
        'w' => (7.8, vec![vec![[0.5, 3.2], [2.0, 10.0], [3.9, 4.4], [5.8, 10.0], [7.3, 3.2]]]),
        'x' => (5.3, vec![
            vec![[0.6, 3.2], [4.7, 10.0]],
            vec![[4.7, 3.2], [0.6, 10.0]],
        ]),
        'y' => (5.4, vec![
            vec![[0.5, 3.2], [2.7, 10.0]],
            vec![[4.9, 3.2], [1.6, 12.8]],
        ]),
        'z' => (5.1, vec![vec![[0.6, 3.2], [4.5, 3.2], [0.6, 10.0], [4.5, 10.0]]]),

        // --- Digits 0-9 ---
        '0' => (6.2, vec![arc_stroke(3.1, 5.0, 2.5, 5.0, 0.0, 360.0, 20)]),
        '1' => (4.6, vec![
            vec![[1.1, 2.2], [2.8, 0.0], [2.8, 10.0]],
            vec![[1.0, 10.0], [4.4, 10.0]],
        ]),
        '2' => {
            let mut s = arc_stroke(3.0, 2.6, 2.3, 2.6, 195.0, 395.0, 12);
            s.push([0.6, 10.0]);
            s.push([5.4, 10.0]);
            (6.0, vec![s])
        }
        '3' => {
            let mut s = arc_stroke(2.9, 2.5, 2.2, 2.5, 205.0, 450.0, 12);
            push_arc(&mut s, 3.0, 7.5, 2.4, 2.5, -90.0, 155.0, 12);
            (6.0, vec![s])
        }
        '4' => (6.2, vec![
            vec![[4.5, 10.0], [4.5, 0.0], [0.5, 6.9], [5.7, 6.9]],
        ]),
        '5' => {
            let mut s = vec![[5.1, 0.0], [1.2, 0.0], [0.9, 4.4]];
            push_arc(&mut s, 3.0, 6.9, 2.4, 3.1, -135.0, 155.0, 14);
            (6.0, vec![s])
        }
        '6' => {
            let mut s = arc_stroke(3.3, 5.0, 2.6, 5.0, -45.0, -185.0, 12);
            push_arc(&mut s, 3.1, 7.1, 2.4, 2.9, 180.0, 540.0, 16);
            (6.1, vec![s])
        }
        '7' => (5.7, vec![vec![[0.6, 0.0], [5.2, 0.0], [1.8, 10.0]]]),
        '8' => (6.1, vec![
            arc_stroke(3.05, 2.45, 2.15, 2.45, 0.0, 360.0, 16),
            arc_stroke(3.05, 7.45, 2.45, 2.55, 0.0, 360.0, 16),
        ]),
        '9' => {
            let mut s = arc_stroke(2.9, 5.0, 2.5, 5.0, 135.0, 0.0, 12);
            push_arc(&mut s, 3.0, 2.9, 2.4, 2.9, 0.0, -360.0, 16);
            (6.1, vec![s])
        }

        // --- Punctuation & Symbols ---
        '.' => (2.3, vec![vec![[1.15, 9.7]]]),
        ',' => (2.5, vec![vec![[1.3, 9.5], [0.8, 11.4]]]),
        '-' | '–' | '—' => (4.4, vec![vec![[0.8, 5.9], [3.6, 5.9]]]),
        '_' => (5.6, vec![vec![[0.4, 11.2], [5.2, 11.2]]]),
        '/' => (4.3, vec![vec![[3.8, -0.2], [0.5, 10.8]]]),
        ':' => (2.4, vec![vec![[1.2, 3.8]], vec![[1.2, 9.4]]]),
        '·' | '•' => (3.4, vec![vec![[1.7, 5.2]]]),
        '+' => (5.4, vec![vec![[0.7, 5.5], [4.7, 5.5]], vec![[2.7, 3.5], [2.7, 7.5]]]),
        '#' => (6.2, vec![
            vec![[2.3, 0.8], [1.5, 9.2]],
            vec![[4.7, 0.8], [3.9, 9.2]],
            vec![[0.8, 3.7], [5.5, 3.7]],
            vec![[0.5, 6.7], [5.2, 6.7]],
        ]),
        '(' => (3.5, vec![arc_stroke(4.0, 5.2, 2.8, 6.0, 122.0, 238.0, 10)]),
        ')' => (3.5, vec![arc_stroke(-0.5, 5.2, 2.8, 6.0, -58.0, 58.0, 10)]),
        '!' => (2.4, vec![vec![[1.2, 0.0], [1.2, 7.2]], vec![[1.2, 9.7]]]),
        '?' => {
            let mut s = arc_stroke(2.7, 2.4, 2.1, 2.4, 195.0, 445.0, 12);
            s.push([2.7, 7.1]);
            (5.4, vec![s, vec![[2.7, 9.7]]])
        }
        '|' => (2.4, vec![vec![[1.2, -0.5], [1.2, 10.8]]]),
        '\'' | '’' => (2.2, vec![vec![[1.1, 0.4], [1.1, 2.6]]]),
        '@' => {
            let mut outer = arc_stroke(4.2, 5.4, 3.5, 4.4, 48.0, -350.0, 20);
            outer.push([6.2, 6.8]);
            (8.4, vec![outer, arc_stroke(4.1, 5.4, 1.7, 2.1, 0.0, 360.0, 14)])
        }
        _ => (0.0, Vec::new()),
    }
}

fn measure_text(text: &str, cap_height: f32, tracking: f32) -> f32 {
    let scale = cap_height / 10.0;
    let mut x = 0.0f32;
    let mut drawn = 0usize;
    for ch in text.chars() {
        let (adv, _) = vector_glyph(ch);
        if adv <= 0.0 {
            continue;
        }
        if drawn > 0 {
            x += tracking;
        }
        x += adv * scale;
        drawn += 1;
    }
    x
}

fn truncate_text_to_width(text: &str, cap_height: f32, tracking: f32, max_w: f32) -> String {
    let filtered: String = text.chars().filter(|&c| vector_glyph(c).0 > 0.0).collect();
    if measure_text(&filtered, cap_height, tracking) <= max_w {
        return filtered;
    }
    let ellipsis = "...";
    let ell_w = measure_text(ellipsis, cap_height, tracking);
    let mut out = String::new();
    for ch in filtered.chars() {
        let mut candidate = out.clone();
        candidate.push(ch);
        if measure_text(&candidate, cap_height, tracking) + ell_w > max_w {
            break;
        }
        out.push(ch);
    }
    out.push_str(ellipsis);
    out
}

#[allow(clippy::too_many_arguments)]
fn draw_text(
    canvas: &mut Canvas,
    text: &str,
    x: f32,
    y_cap_top: f32,
    cap_height: f32,
    tracking: f32,
    stroke_width: f32,
    color: Rgb,
    alpha: f32,
) {
    let scale = cap_height / 10.0;
    let radius = (stroke_width * 0.5).max(0.55);
    let mut cursor_x = x;
    let mut drawn = 0usize;
    let mut mapped = Vec::with_capacity(32);

    for ch in text.chars() {
        let (adv, strokes) = vector_glyph(ch);
        if adv <= 0.0 {
            continue;
        }
        if drawn > 0 {
            cursor_x += tracking;
        }
        for st in &strokes {
            mapped.clear();
            for &[gx, gy] in st {
                mapped.push([cursor_x + gx * scale, y_cap_top + gy * scale]);
            }
            canvas.draw_polyline_stroke(&mapped, radius, color, alpha);
        }
        cursor_x += adv * scale;
        drawn += 1;
    }
}

// ---------------------------------------------------------------------------
// Glyph Stroke Preprocessing & Rasterization
// ---------------------------------------------------------------------------

fn filter_valid_strokes(strokes: &[Stroke]) -> Vec<Stroke> {
    let mut out = Vec::with_capacity(strokes.len());
    for s in strokes {
        let pts: Stroke = s
            .iter()
            .copied()
            .filter(|&[x, y]| x.is_finite() && y.is_finite())
            .collect();
        if !pts.is_empty() {
            out.push(pts);
        }
    }
    out
}

fn strokes_within_em_bounds(strokes: &[Stroke]) -> bool {
    for s in strokes {
        for &[x, y] in s {
            if !(-60.0..=1060.0).contains(&x) || !(-60.0..=1060.0).contains(&y) {
                return false;
            }
        }
    }
    true
}

#[allow(clippy::too_many_arguments)]
fn draw_glyph_strokes(
    canvas: &mut Canvas,
    strokes: &[Stroke],
    em_box: Option<EmBox>,
    fit_when_no_em_box: bool,
    em_x0: f64,
    em_y0: f64,
    em_w: f64,
    em_h: f64,
    dest_x: f32,
    dest_y: f32,
    dest_w: f32,
    dest_h: f32,
    base_stroke_width: f64,
    ink_style: InkStyle,
    dark: bool,
    is_run: bool,
) {
    let valid = filter_valid_strokes(strokes);
    if valid.is_empty() {
        return;
    }
    let valid_em_box = em_box.filter(|&b| is_valid_em_box(b));
    let prepared: Vec<Stroke> = if let Some(eb) = valid_em_box {
        let base = if strokes_within_em_bounds(&valid) {
            valid
        } else {
            fit_box(&valid)
        };
        project_strokes_to_em_box(&base, eb)
    } else if fit_when_no_em_box || !strokes_within_em_bounds(&valid) {
        fit_box(&valid)
    } else {
        valid
    };

    let stroke_count = prepared.len();
    let optical_scale = em_box_optical_stroke_scale(valid_em_box);
    let em_width = adaptive_stroke_width(base_stroke_width, stroke_count) * optical_scale;
    let scale_x = (dest_w as f64) / em_w.max(1.0);
    let scale_y = (dest_h as f64) / em_h.max(1.0);
    let stroke_px = (em_width * scale_x.min(scale_y)) as f32;
    let radius = (stroke_px * 0.5).max(1.15);

    let mut mapped: Vec<[f32; 2]> = Vec::with_capacity(64);
    for (idx, st) in prepared.iter().enumerate() {
        let smoothed = smooth_stroke_points(st);
        if smoothed.is_empty() {
            continue;
        }
        mapped.clear();
        for &[gx, gy] in &smoothed {
            let px = dest_x + ((gx - em_x0) * scale_x) as f32;
            let py = dest_y + ((gy - em_y0) * scale_y) as f32;
            mapped.push([px, py]);
        }
        let color = match ink_style {
            InkStyle::Solid(c) => c,
            InkStyle::OrderGradient => order_step_rgb(idx, stroke_count, dark, is_run),
        };
        canvas.draw_polyline_stroke(&mapped, radius, color, 1.0);
    }
}

// ---------------------------------------------------------------------------
// Layout 1: 10-Hands Run Card Grid (`render_run_og_png`, 1200×630)
// ---------------------------------------------------------------------------

struct RunGridSpec {
    row_counts: Vec<usize>,
    card_w: f32,
    card_h: f32,
    gap_x: f32,
    gap_y: f32,
}

fn compute_run_grid(n: usize) -> RunGridSpec {
    match n {
        1 => RunGridSpec { row_counts: vec![1], card_w: 380.0, card_h: 410.0, gap_x: 0.0, gap_y: 0.0 },
        2 => RunGridSpec { row_counts: vec![2], card_w: 340.0, card_h: 372.0, gap_x: 32.0, gap_y: 0.0 },
        3 => RunGridSpec { row_counts: vec![3], card_w: 300.0, card_h: 336.0, gap_x: 26.0, gap_y: 0.0 },
        4 => RunGridSpec { row_counts: vec![4], card_w: 258.0, card_h: 296.0, gap_x: 24.0, gap_y: 0.0 },
        5 => RunGridSpec { row_counts: vec![3, 2], card_w: 240.0, card_h: 236.0, gap_x: 24.0, gap_y: 20.0 },
        6 => RunGridSpec { row_counts: vec![3, 3], card_w: 240.0, card_h: 236.0, gap_x: 24.0, gap_y: 20.0 },
        7 => RunGridSpec { row_counts: vec![4, 3], card_w: 232.0, card_h: 236.0, gap_x: 20.0, gap_y: 20.0 },
        8 => RunGridSpec { row_counts: vec![4, 4], card_w: 232.0, card_h: 236.0, gap_x: 20.0, gap_y: 20.0 },
        9 => RunGridSpec { row_counts: vec![5, 4], card_w: 208.0, card_h: 232.0, gap_x: 20.0, gap_y: 20.0 },
        _ => RunGridSpec { row_counts: vec![5, 5], card_w: 208.0, card_h: 232.0, gap_x: 20.0, gap_y: 20.0 },
    }
}

pub fn render_run_og_png(input: &RunOgPngInput) -> Vec<u8> {
    const BG: Rgb = [0xf7, 0xf5, 0xf0]; // #F7F5F0 warm washi
    const WHITE: Rgb = [0xff, 0xff, 0xff];
    const HEADER_RULE: Rgb = [0xe4, 0xdf, 0xd4]; // #E4DFD4
    const CARD_BORDER: Rgb = [0xdf, 0xd9, 0xcd]; // #DFD9CD
    const CROSSHAIR: Rgb = [0xef, 0xec, 0xe4]; // #EFECE4
    const BRAND_INK: Rgb = [0x1a, 0x19, 0x17];
    const MUTED_INK: Rgb = [0x6e, 0x68, 0x5f];
    const SHADOW_RGB: Rgb = [0x2a, 0x24, 0x1c];

    let mut canvas = Canvas::new(OG_WIDTH, OG_HEIGHT, BG);

    // Top header bar (y = 0..70, 1px bottom rule at y = 69)
    canvas.fill_rect_solid(0, 0, OG_WIDTH as i32, 69, WHITE);
    canvas.fill_rect_solid(0, 69, OG_WIDTH as i32, 70, HEADER_RULE);

    // Left brand lockup: cinnabar seal square + "SINOSPHERE SANS"
    draw_seal_stamp(&mut canvas, 36.0, 19.0, 32.0, DEFAULT_SEAL_RGB);
    draw_text(&mut canvas, "SINOSPHERE SANS", 82.0, 26.5, 17.0, 1.8, 2.05, BRAND_INK, 1.0);

    // Right header label: urlLabel -> title (if printable ASCII) -> fallback URL
    let right_raw = input
        .url_label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && measure_text(s, 14.5, 1.0) > 1.0)
        .map(String::from)
        .or_else(|| {
            input
                .title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty() && measure_text(s, 14.5, 1.0) > 1.0)
                .map(String::from)
        })
        .or_else(|| {
            input
                .id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|id| format!("sinosphere-sans.com/r/{id}"))
        })
        .unwrap_or_else(|| "sinosphere-sans.com".to_string());

    let right_label = truncate_text_to_width(&right_raw, 14.5, 0.9, 680.0);
    let right_w = measure_text(&right_label, 14.5, 0.9);
    if right_w > 0.0 {
        draw_text(
            &mut canvas,
            &right_label,
            1164.0 - right_w,
            27.5,
            14.5,
            0.9,
            1.6,
            MUTED_INK,
            1.0,
        );
    }

    // Main stage: y = 88..598 (510px tall)
    let stage_y0 = 88.0f32;
    let stage_h = 510.0f32;
    let items: &[OgGlyphItemInput] = if input.items.len() > 10 {
        &input.items[..10]
    } else {
        &input.items
    };

    if items.is_empty() {
        // Graceful empty fallback card
        let cw = 360.0f32;
        let ch = 360.0f32;
        let cx = (OG_WIDTH as f32 - cw) * 0.5;
        let cy = stage_y0 + (stage_h - ch) * 0.5;
        canvas.draw_soft_shadow_rounded_rect(cx, cy, cw, ch, 16.0, 3.0, 5.0, SHADOW_RGB, 0.055);
        canvas.draw_rounded_rect(cx, cy, cw, ch, 16.0, Some(WHITE), Some((CARD_BORDER, 2.0)));
        canvas.draw_dashed_hline(cx + 22.0, cx + cw - 22.0, cy + ch * 0.5, 7.0, 6.0, 1.5, CROSSHAIR, 1.0);
        canvas.draw_dashed_vline(cx + cw * 0.5, cy + 22.0, cy + ch - 22.0, 7.0, 6.0, 1.5, CROSSHAIR, 1.0);
        draw_seal_stamp(&mut canvas, cx + (cw - 64.0) * 0.5, cy + (ch - 64.0) * 0.5, 64.0, DEFAULT_SEAL_RGB);
        return encode_rgb_png(OG_WIDTH, OG_HEIGHT, &canvas.pixels);
    }

    let grid = compute_run_grid(items.len());
    let num_rows = grid.row_counts.len();
    let total_h = (num_rows as f32) * grid.card_h + ((num_rows.saturating_sub(1)) as f32) * grid.gap_y;
    let start_y = stage_y0 + (stage_h - total_h) * 0.5;

    let mut item_idx = 0usize;
    for (row_i, &count) in grid.row_counts.iter().enumerate() {
        let row_w = (count as f32) * grid.card_w + ((count.saturating_sub(1)) as f32) * grid.gap_x;
        let start_x = (OG_WIDTH as f32 - row_w) * 0.5;
        let cy = start_y + (row_i as f32) * (grid.card_h + grid.gap_y);

        for col_i in 0..count {
            let item = &items[item_idx];
            item_idx += 1;

            let cx = start_x + (col_i as f32) * (grid.card_w + grid.gap_x);
            canvas.draw_soft_shadow_rounded_rect(cx, cy, grid.card_w, grid.card_h, 16.0, 3.0, 5.0, SHADOW_RGB, 0.048);
            canvas.draw_rounded_rect(
                cx,
                cy,
                grid.card_w,
                grid.card_h,
                16.0,
                Some(WHITE),
                Some((CARD_BORDER, 2.0)),
            );

            // Faint dashed tian-grid crosshairs inside card
            let inset_x = (grid.card_w * 0.08).max(14.0);
            let inset_y = (grid.card_h * 0.08).max(14.0);
            canvas.draw_dashed_hline(
                cx + inset_x,
                cx + grid.card_w - inset_x,
                cy + grid.card_h * 0.5,
                6.0,
                5.0,
                1.5,
                CROSSHAIR,
                1.0,
            );
            canvas.draw_dashed_vline(
                cx + grid.card_w * 0.5,
                cy + inset_y,
                cy + grid.card_h - inset_y,
                6.0,
                5.0,
                1.5,
                CROSSHAIR,
                1.0,
            );

            // Resolve em-box (explicit emBox -> ref emBox from glyphId -> None)
            let resolved_em_box = item
                .em_box
                .filter(|&b| is_valid_em_box(b))
                .or_else(|| {
                    item.glyph_id
                        .as_deref()
                        .and_then(parse_glyph_id_cp)
                        .and_then(get_ref_em_box)
                });

            // Generous centered square glyph box inside card
            let glyph_pad = (grid.card_w.min(grid.card_h) * 0.055).max(10.0);
            let sq = grid.card_w.min(grid.card_h) - glyph_pad * 2.0;
            let gx = cx + (grid.card_w - sq) * 0.5;
            let gy = cy + (grid.card_h - sq) * 0.5;

            // Map em-window [40..960] (span 920) into sq so normal [130..870] fills ~80% of inner square boldly
            let base_w = if items.len() <= 4 { 46.0 } else { 50.0 };
            draw_glyph_strokes(
                &mut canvas,
                &item.strokes,
                resolved_em_box,
                true,
                40.0,
                40.0,
                920.0,
                920.0,
                gx,
                gy,
                sq,
                sq,
                base_w,
                InkStyle::OrderGradient,
                false,
                true,
            );
        }
    }

    encode_rgb_png(OG_WIDTH, OG_HEIGHT, &canvas.pixels)
}

// ---------------------------------------------------------------------------
// Layout 2: Handwritten Letter Paper (`render_letter_og_png`, 1200×630)
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct ResolvedLetterToken<'a> {
    is_space: bool,
    is_newline: bool,
    strokes: &'a [Stroke],
    em_box: Option<EmBox>,
    em_vx: f64,
    em_vw: f64,
    advance: f32,
}

fn compute_letter_token_metrics(em_box: Option<EmBox>, proportional_allowed: bool) -> (f64, f64, f32) {
    if !proportional_allowed {
        return (LETTER_EM_MIN, LETTER_EM_SPAN, 1.0);
    }
    let Some(b) = em_box.filter(|&b| is_valid_em_box(b)) else {
        return (LETTER_EM_MIN, LETTER_EM_SPAN, 1.0);
    };
    let box_w = b[2] - b[0];
    if box_w >= 420.0 {
        return (LETTER_EM_MIN, LETTER_EM_SPAN, 1.0);
    }
    let (vx, vw) = if b[0] < 280.0 && b[2] < 560.0 {
        let vx = LETTER_EM_MIN;
        let right = (b[2] + 115.0)
            .max(LETTER_EM_MIN + 370.0)
            .clamp(LETTER_EM_MIN + 340.0, LETTER_EM_MAX);
        (vx, right - vx)
    } else if b[2] > 720.0 && b[0] > 440.0 {
        let vx = (b[0] - 115.0)
            .min(LETTER_EM_MAX - 370.0)
            .clamp(LETTER_EM_MIN, LETTER_EM_MAX - 340.0);
        (vx, LETTER_EM_MAX - vx)
    } else {
        let vw = (box_w + 170.0).clamp(320.0, 520.0);
        let vx = ((b[0] + b[2]) * 0.5 - vw * 0.5).clamp(LETTER_EM_MIN, LETTER_EM_MAX - vw);
        (vx, vw)
    };
    let adv = (vw / LETTER_EM_SPAN) as f32;
    (vx, vw, adv)
}

fn wrap_horizontal_lines<'a>(
    tokens: &[ResolvedLetterToken<'a>],
    cell_size: f32,
    max_w: f32,
    char_gap: f32,
) -> Vec<(f32, Vec<usize>)> {
    let mut lines: Vec<(f32, Vec<usize>)> = Vec::new();
    let mut cur_line: Vec<usize> = Vec::new();
    let mut cur_w = 0.0f32;

    for (idx, tok) in tokens.iter().enumerate() {
        if tok.is_newline {
            lines.push((cur_w, std::mem::take(&mut cur_line)));
            cur_w = 0.0;
            continue;
        }
        let w = tok.advance * cell_size;
        let add = if cur_line.is_empty() { w } else { char_gap + w };
        if !cur_line.is_empty() && cur_w + add > max_w {
            lines.push((cur_w, std::mem::take(&mut cur_line)));
            cur_w = 0.0;
            if tok.is_space {
                continue;
            }
            cur_line.push(idx);
            cur_w = w;
        } else {
            cur_line.push(idx);
            cur_w += add;
        }
    }
    if !cur_line.is_empty() || lines.is_empty() {
        lines.push((cur_w, cur_line));
    }
    lines
}

fn wrap_vertical_columns<'a>(
    tokens: &[ResolvedLetterToken<'a>],
    cell_size: f32,
    max_h: f32,
    char_gap: f32,
) -> Vec<(f32, Vec<usize>)> {
    let mut cols: Vec<(f32, Vec<usize>)> = Vec::new();
    let mut cur_col: Vec<usize> = Vec::new();
    let mut cur_h = 0.0f32;

    for (idx, tok) in tokens.iter().enumerate() {
        if tok.is_newline {
            cols.push((cur_h, std::mem::take(&mut cur_col)));
            cur_h = 0.0;
            continue;
        }
        let h = if tok.is_space { cell_size * 0.55 } else { cell_size };
        let add = if cur_col.is_empty() { h } else { char_gap + h };
        if !cur_col.is_empty() && cur_h + add > max_h {
            cols.push((cur_h, std::mem::take(&mut cur_col)));
            cur_h = 0.0;
            if tok.is_space {
                continue;
            }
            cur_col.push(idx);
            cur_h = h;
        } else {
            cur_col.push(idx);
            cur_h += add;
        }
    }
    if !cur_col.is_empty() || cols.is_empty() {
        cols.push((cur_h, cur_col));
    }
    cols
}

pub fn render_letter_og_png(input: &LetterOgPngInput) -> Vec<u8> {
    let palette = resolve_paper_palette(&input.paper);
    let ink_style = resolve_ink_style(&input.ink, palette.dark);
    let is_vertical = input.dir.trim().eq_ignore_ascii_case("v");
    let seal_rgb = input
        .seal_color
        .as_deref()
        .and_then(parse_hex_color)
        .unwrap_or(DEFAULT_SEAL_RGB);

    let mut canvas = Canvas::new(OG_WIDTH, OG_HEIGHT, palette.outer);

    // Outer paper sheet & editorial inner frame
    let paper_x = 42.0f32;
    let paper_y = 30.0f32;
    let paper_w = (OG_WIDTH as f32) - paper_x * 2.0; // 1116
    let paper_h = (OG_HEIGHT as f32) - paper_y * 2.0; // 570
    let shadow_color = if palette.dark { [0x04, 0x05, 0x08] } else { [0x2a, 0x22, 0x18] };
    let shadow_alpha = if palette.dark { 0.34 } else { 0.075 };
    canvas.draw_soft_shadow_rounded_rect(
        paper_x,
        paper_y,
        paper_w,
        paper_h,
        14.0,
        4.0,
        7.0,
        shadow_color,
        shadow_alpha,
    );
    canvas.draw_rounded_rect(
        paper_x,
        paper_y,
        paper_w,
        paper_h,
        14.0,
        Some(palette.paper),
        Some((palette.border, 2.0)),
    );

    // Double-bordered inner frame
    let frame_x = paper_x + 14.0;
    let frame_y = paper_y + 14.0;
    let frame_w = paper_w - 28.0;
    let frame_h = paper_h - 28.0;
    canvas.draw_rounded_rect(
        frame_x,
        frame_y,
        frame_w,
        frame_h,
        8.0,
        None,
        Some((palette.inner_frame, 1.3)),
    );

    // Subtle top header lockup inside inner frame
    draw_text(
        &mut canvas,
        "SINOSPHERE SANS",
        frame_x + 28.0,
        frame_y + 19.0,
        11.5,
        1.8,
        1.35,
        palette.header_text,
        0.72,
    );
    canvas.draw_hline_aa(
        frame_x + 24.0,
        frame_x + frame_w - 24.0,
        frame_y + 44.0,
        1.0,
        palette.inner_frame,
        0.85,
    );

    // Prepare up to 48 visible tokens (showcases up to ~40+ handwritten glyphs cleanly)
    let prop_allowed = !is_vertical && !palette.is_genko;
    let mut resolved: Vec<ResolvedLetterToken<'_>> = Vec::with_capacity(input.tokens.len().min(64));
    let mut glyph_count = 0usize;
    for tok in &input.tokens {
        let kind = tok.kind.trim().to_ascii_lowercase();
        if kind == "newline" {
            if !resolved.is_empty() {
                resolved.push(ResolvedLetterToken {
                    is_space: false,
                    is_newline: true,
                    strokes: &[],
                    em_box: None,
                    em_vx: LETTER_EM_MIN,
                    em_vw: LETTER_EM_SPAN,
                    advance: 0.0,
                });
            }
            continue;
        }
        if kind == "space" {
            resolved.push(ResolvedLetterToken {
                is_space: true,
                is_newline: false,
                strokes: &[],
                em_box: None,
                em_vx: LETTER_EM_MIN,
                em_vw: LETTER_EM_SPAN,
                advance: if palette.is_genko { 1.0 } else { 0.48 },
            });
            continue;
        }
        if glyph_count >= 48 {
            break;
        }
        let valid_em = tok.em_box.filter(|&b| is_valid_em_box(b));
        let (em_vx, em_vw, advance) = compute_letter_token_metrics(valid_em, prop_allowed);
        resolved.push(ResolvedLetterToken {
            is_space: false,
            is_newline: false,
            strokes: &tok.strokes,
            em_box: valid_em,
            em_vx,
            em_vw,
            advance,
        });
        glyph_count += 1;
    }

    // Trim trailing empty newlines/spaces
    while resolved.last().is_some_and(|t| t.is_newline || t.is_space) {
        resolved.pop();
    }

    // Main writing zone (above signature seal & bottom URL strip)
    let area_x = frame_x + 38.0; // 94
    let area_y = frame_y + 62.0; // 106
    let area_w = frame_w - 76.0; // 1012
    let area_h = 398.0f32; // y = 106..504 (clean margin above seal at y=516..560)

    if !is_vertical {
        // --- Horizontal Letter Layout ---
        let mut chosen_cell = 44.0f32;
        let mut chosen_lines: Vec<(f32, Vec<usize>)> = Vec::new();
        let line_ratio = if palette.is_genko { 1.18f32 } else { 1.26f32 };

        if glyph_count == 0 {
            chosen_cell = 92.0;
        } else {
            let max_cell = if glyph_count <= 6 {
                148.0f32
            } else if glyph_count <= 14 {
                122.0f32
            } else {
                104.0f32
            };
            let mut cs = max_cell;
            while cs >= 44.0 {
                let char_gap = if palette.is_genko { 0.0 } else { cs * 0.06 };
                let lines = wrap_horizontal_lines(&resolved, cs, area_w, char_gap);
                let total_h = (lines.len() as f32) * cs * line_ratio;
                if total_h <= area_h + 2.0 {
                    chosen_cell = cs;
                    chosen_lines = lines;
                    break;
                }
                cs -= 3.0;
            }
            if chosen_lines.is_empty() {
                chosen_cell = 44.0;
                let char_gap = if palette.is_genko { 0.0 } else { chosen_cell * 0.06 };
                chosen_lines = wrap_horizontal_lines(&resolved, chosen_cell, area_w, char_gap);
                let max_rows = ((area_h / (chosen_cell * line_ratio)).floor() as usize).max(1);
                chosen_lines.truncate(max_rows);
            }
        }

        let row_step = chosen_cell * line_ratio;
        let num_lines = chosen_lines.len().max(1);
        let block_h = (num_lines as f32) * row_step;
        let start_y = area_y + ((area_h - block_h) * 0.5).max(0.0);

        // Faint horizontal writing rules across the paper
        if palette.is_genko {
            let cols = ((area_w / chosen_cell).floor() as usize).max(1);
            let grid_w = (cols as f32) * chosen_cell;
            let gx0 = area_x + (area_w - grid_w) * 0.5;
            let rows = ((area_h / row_step).floor() as usize).max(num_lines);
            let gy0 = area_y + ((area_h - (rows as f32) * row_step) * 0.5).max(0.0);
            for r in 0..rows {
                let ry = gy0 + (r as f32) * row_step;
                canvas.draw_hline_aa(gx0, gx0 + grid_w, ry, 1.0, palette.rule, 0.72);
                canvas.draw_hline_aa(gx0, gx0 + grid_w, ry + chosen_cell, 1.0, palette.rule, 0.72);
                for c in 0..=cols {
                    let rx = gx0 + (c as f32) * chosen_cell;
                    canvas.draw_vline_aa(rx, ry, ry + chosen_cell, 1.0, palette.rule, 0.65);
                }
            }
            // Render glyphs snapped to genko cells
            let block_top_r = (rows.saturating_sub(num_lines)) / 2;
            for (li, (_, line_indices)) in chosen_lines.iter().enumerate() {
                let row_idx = block_top_r + li;
                if row_idx >= rows {
                    break;
                }
                let ry = gy0 + (row_idx as f32) * row_step;
                let line_len = line_indices.len().min(cols);
                let col_offset = if num_lines == 1 && line_len < cols {
                    (cols - line_len) / 2
                } else {
                    0
                };
                for (ci, &tok_idx) in line_indices.iter().take(cols).enumerate() {
                    let tok = &resolved[tok_idx];
                    if tok.is_space || tok.strokes.is_empty() {
                        continue;
                    }
                    let rx = gx0 + ((col_offset + ci) as f32) * chosen_cell;
                    draw_glyph_strokes(
                        &mut canvas,
                        tok.strokes,
                        tok.em_box,
                        false,
                        LETTER_EM_MIN,
                        LETTER_EM_MIN,
                        LETTER_EM_SPAN,
                        LETTER_EM_SPAN,
                        rx + chosen_cell * 0.06,
                        ry + chosen_cell * 0.06,
                        chosen_cell * 0.88,
                        chosen_cell * 0.88,
                        48.0,
                        ink_style,
                        palette.dark,
                        false,
                    );
                }
            }
        } else {
            // Draw evenly spaced editorial horizontal writing guide rules spanning the sheet
            let rule_x0 = frame_x + 28.0;
            let rule_x1 = frame_x + frame_w - 28.0;
            let rule_alpha = if palette.dark { 0.85 } else { 0.78 };
            let mut ry = start_y + chosen_cell * 0.96;
            while ry > area_y + 12.0 {
                ry -= row_step;
            }
            ry += row_step;
            while ry <= area_y + area_h + 4.0 {
                canvas.draw_hline_aa(rule_x0, rule_x1, ry, 1.1, palette.rule, rule_alpha);
                ry += row_step;
            }
            if let Some(mr) = palette.margin_rule {
                canvas.draw_vline_aa(frame_x + 48.0, frame_y + 45.0, frame_y + frame_h - 14.0, 1.3, mr, 0.9);
            }

            let max_line_w = chosen_lines.iter().map(|(w, _)| *w).fold(0.0f32, f32::max);
            let block_x = if max_line_w < area_w * 0.88 {
                area_x + (area_w - max_line_w) * 0.5
            } else {
                area_x
            };
            let char_gap = chosen_cell * 0.06;

            for (li, (lw, line_indices)) in chosen_lines.iter().enumerate() {
                let row_y = start_y + (li as f32) * row_step;
                let mut cur_x = if num_lines == 1 {
                    area_x + (area_w - *lw) * 0.5
                } else {
                    block_x
                };
                for &tok_idx in line_indices {
                    let tok = &resolved[tok_idx];
                    let cell_w = tok.advance * chosen_cell;
                    if !tok.is_space && !tok.strokes.is_empty() {
                        draw_glyph_strokes(
                            &mut canvas,
                            tok.strokes,
                            tok.em_box,
                            false,
                            tok.em_vx,
                            LETTER_EM_MIN,
                            tok.em_vw,
                            LETTER_EM_SPAN,
                            cur_x,
                            row_y,
                            cell_w,
                            chosen_cell,
                            48.0,
                            ink_style,
                            palette.dark,
                            false,
                        );
                    }
                    cur_x += cell_w + char_gap;
                }
            }
        }
    } else {
        // --- Vertical Right-to-Left Letter Layout ---
        let mut chosen_cell = 44.0f32;
        let mut chosen_cols: Vec<(f32, Vec<usize>)> = Vec::new();
        let col_ratio = if palette.is_genko { 1.22f32 } else { 1.32f32 };

        if glyph_count == 0 {
            chosen_cell = 88.0;
        } else {
            let max_cell = if glyph_count <= 8 {
                114.0f32
            } else if glyph_count <= 18 {
                96.0f32
            } else {
                84.0f32
            };
            let mut cs = max_cell;
            while cs >= 44.0 {
                let char_gap = if palette.is_genko { 0.0 } else { cs * 0.06 };
                let cols = wrap_vertical_columns(&resolved, cs, area_h, char_gap);
                let total_w = (cols.len() as f32) * cs * col_ratio;
                if total_w <= area_w + 2.0 {
                    chosen_cell = cs;
                    chosen_cols = cols;
                    break;
                }
                cs -= 3.0;
            }
            if chosen_cols.is_empty() {
                chosen_cell = 44.0;
                let char_gap = if palette.is_genko { 0.0 } else { chosen_cell * 0.06 };
                chosen_cols = wrap_vertical_columns(&resolved, chosen_cell, area_h, char_gap);
                let max_cols = ((area_w / (chosen_cell * col_ratio)).floor() as usize).max(1);
                chosen_cols.truncate(max_cols);
            }
        }

        let col_step = chosen_cell * col_ratio;
        let num_cols = chosen_cols.len().max(1);
        let block_w = (num_cols as f32) * col_step;
        // Center columns horizontally; column 0 sits on the right and advances right-to-left
        let right_edge = area_x + (area_w + block_w) * 0.5;
        let rule_y0 = frame_y + 56.0;
        let rule_y1 = area_y + area_h + 6.0;

        if palette.is_genko {
            let total_cols = ((area_w / col_step).floor() as usize).max(num_cols);
            let rows_per_col = ((area_h / chosen_cell).floor() as usize).max(1);
            let grid_w = (total_cols as f32) * col_step;
            let grid_h = (rows_per_col as f32) * chosen_cell;
            let gx_right = area_x + (area_w + grid_w) * 0.5;
            let gy0 = area_y + (area_h - grid_h) * 0.5;

            for c in 0..total_cols {
                let cx = gx_right - ((c + 1) as f32) * col_step + (col_step - chosen_cell) * 0.5;
                canvas.draw_vline_aa(cx, gy0, gy0 + grid_h, 1.0, palette.rule, 0.72);
                canvas.draw_vline_aa(cx + chosen_cell, gy0, gy0 + grid_h, 1.0, palette.rule, 0.72);
                for r in 0..=rows_per_col {
                    let ry = gy0 + (r as f32) * chosen_cell;
                    canvas.draw_hline_aa(cx, cx + chosen_cell, ry, 1.0, palette.rule, 0.65);
                }
            }

            let col_offset = (total_cols.saturating_sub(num_cols)) / 2;
            for (ci, (_, col_indices)) in chosen_cols.iter().enumerate() {
                let gc = col_offset + ci;
                if gc >= total_cols {
                    break;
                }
                let cx = gx_right - ((gc + 1) as f32) * col_step + (col_step - chosen_cell) * 0.5;
                for (ri, &tok_idx) in col_indices.iter().take(rows_per_col).enumerate() {
                    let tok = &resolved[tok_idx];
                    if tok.is_space || tok.strokes.is_empty() {
                        continue;
                    }
                    let ry = gy0 + (ri as f32) * chosen_cell;
                    draw_glyph_strokes(
                        &mut canvas,
                        tok.strokes,
                        tok.em_box,
                        false,
                        LETTER_EM_MIN,
                        LETTER_EM_MIN,
                        LETTER_EM_SPAN,
                        LETTER_EM_SPAN,
                        cx + chosen_cell * 0.06,
                        ry + chosen_cell * 0.06,
                        chosen_cell * 0.88,
                        chosen_cell * 0.88,
                        48.0,
                        ink_style,
                        palette.dark,
                        false,
                    );
                }
            }
        } else {
            // Subtle vertical column guide rules spanning the sheet
            let rule_alpha = if palette.dark { 0.85 } else { 0.78 };
            let mut rx = right_edge;
            while rx + col_step <= frame_x + frame_w - 30.0 {
                rx += col_step;
            }
            while rx >= frame_x + 30.0 {
                canvas.draw_vline_aa(rx, rule_y0, rule_y1, 1.1, palette.rule, rule_alpha);
                rx -= col_step;
            }

            let max_col_h = chosen_cols.iter().map(|(h, _)| *h).fold(0.0f32, f32::max);
            let block_y = if max_col_h < area_h * 0.88 {
                area_y + (area_h - max_col_h) * 0.5
            } else {
                area_y
            };
            let char_gap = chosen_cell * 0.06;

            for (ci, (_, col_indices)) in chosen_cols.iter().enumerate() {
                let col_x = right_edge - ((ci + 1) as f32) * col_step + (col_step - chosen_cell) * 0.5;
                let mut cur_y = block_y;
                for &tok_idx in col_indices {
                    let tok = &resolved[tok_idx];
                    let step_h = if tok.is_space { chosen_cell * 0.55 } else { chosen_cell };
                    if !tok.is_space && !tok.strokes.is_empty() {
                        draw_glyph_strokes(
                            &mut canvas,
                            tok.strokes,
                            tok.em_box,
                            false,
                            LETTER_EM_MIN,
                            LETTER_EM_MIN,
                            LETTER_EM_SPAN,
                            LETTER_EM_SPAN,
                            col_x,
                            cur_y,
                            chosen_cell,
                            chosen_cell,
                            48.0,
                            ink_style,
                            palette.dark,
                            false,
                        );
                    }
                    cur_y += step_h + char_gap;
                }
            }
        }
    }

    // Bottom signature seal stamp + quiet URL label
    let seal_size = 44.0f32;
    let seal_y = frame_y + frame_h - seal_size - 16.0; // 526..570 -> inside inner frame (44..586)!
    let url_raw = input
        .url_label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && measure_text(s, 13.0, 0.9) > 1.0)
        .map(String::from)
        .or_else(|| {
            input
                .id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|id| format!("sinosphere-sans.com/l/{id}"))
        })
        .unwrap_or_else(|| "sinosphere-sans.com".to_string());
    let url_text = truncate_text_to_width(&url_raw, 13.0, 0.85, 860.0);
    let url_w = measure_text(&url_text, 13.0, 0.85);
    let url_y = seal_y + (seal_size - 13.0) * 0.5 + 4.0;

    if is_vertical {
        // Traditional vertical calligraphy: seal on bottom-left, quiet URL on bottom-right
        draw_seal_stamp(&mut canvas, frame_x + 26.0, seal_y, seal_size, seal_rgb);
        if url_w > 0.0 {
            draw_text(
                &mut canvas,
                &url_text,
                frame_x + frame_w - 28.0 - url_w,
                url_y,
                13.0,
                0.85,
                1.45,
                palette.muted_text,
                0.9,
            );
        }
    } else {
        // Horizontal letter: quiet URL on bottom-left, traditional seal on bottom-right
        draw_seal_stamp(
            &mut canvas,
            frame_x + frame_w - seal_size - 26.0,
            seal_y,
            seal_size,
            seal_rgb,
        );
        if url_w > 0.0 {
            draw_text(
                &mut canvas,
                &url_text,
                frame_x + 28.0,
                url_y,
                13.0,
                0.85,
                1.45,
                palette.muted_text,
                0.9,
            );
        }
    }

    encode_rgb_png(OG_WIDTH, OG_HEIGHT, &canvas.pixels)
}

// ---------------------------------------------------------------------------
// RFC 2083 8-bit RGB PNG Encoder (PNG Sub Scanline Filter + miniz_oxide zlib)
// ---------------------------------------------------------------------------

fn write_png_chunk(out: &mut Vec<u8>, chunk_type: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(data);
    let crc = crc32_update(crc32_bytes(chunk_type), data);
    out.extend_from_slice(&crc.to_be_bytes());
}

pub fn encode_rgb_png(width: usize, height: usize, rgb: &[u8]) -> Vec<u8> {
    let stride = width * 3;
    debug_assert_eq!(rgb.len(), stride * height);

    // Apply PNG Sub filter (filter byte = 1) per scanline:
    // horizontal flat fills & smooth gradients become long runs of 0x00 for tiny zlib output.
    let mut filtered = Vec::with_capacity((stride + 1) * height);
    for y in 0..height {
        let row = &rgb[y * stride..(y + 1) * stride];
        filtered.push(1u8); // Filter type 1: Sub
        filtered.push(row[0]);
        filtered.push(row[1]);
        filtered.push(row[2]);
        for i in 3..stride {
            filtered.push(row[i].wrapping_sub(row[i - 3]));
        }
    }

    // Compression level 5 balances ultra-fast WASM encode (~12ms) with compact PNG size (~25-75 KB).
    let compressed = compress_to_vec_zlib(&filtered, 5);

    let mut png = Vec::with_capacity(8 + 25 + 12 + compressed.len() + 12);
    // 8-byte PNG signature
    png.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);

    // IHDR (13 bytes)
    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&(width as u32).to_be_bytes());
    ihdr[4..8].copy_from_slice(&(height as u32).to_be_bytes());
    ihdr[8] = 8; // bit depth 8
    ihdr[9] = 2; // color type 2 (Truecolor RGB)
    ihdr[10] = 0; // compression method 0 (deflate)
    ihdr[11] = 0; // filter method 0
    ihdr[12] = 0; // interlace method 0 (none)
    write_png_chunk(&mut png, b"IHDR", &ihdr);

    // IDAT
    write_png_chunk(&mut png, b"IDAT", &compressed);

    // IEND
    write_png_chunk(&mut png, b"IEND", &[]);

    png
}

#[cfg(test)]
mod tests {
    use super::*;
    use miniz_oxide::inflate::decompress_to_vec_zlib;

    fn decode_png_rgb(png: &[u8]) -> (usize, usize, Vec<u8>) {
        assert_eq!(&png[0..8], &[137, 80, 78, 71, 13, 10, 26, 10]);
        let mut pos = 8usize;
        let (mut w, mut h) = (0usize, 0usize);
        let mut idat = Vec::new();
        let mut saw_iend = false;
        while pos + 12 <= png.len() {
            let len = u32::from_be_bytes(png[pos..pos + 4].try_into().unwrap()) as usize;
            let ctype: [u8; 4] = png[pos + 4..pos + 8].try_into().unwrap();
            let data = &png[pos + 8..pos + 8 + len];
            let crc = u32::from_be_bytes(png[pos + 8 + len..pos + 12 + len].try_into().unwrap());
            assert_eq!(crc, crc32_update(crc32_bytes(&ctype), data), "CRC mismatch on {:?}", std::str::from_utf8(&ctype));
            match &ctype {
                b"IHDR" => {
                    assert_eq!(len, 13);
                    w = u32::from_be_bytes(data[0..4].try_into().unwrap()) as usize;
                    h = u32::from_be_bytes(data[4..8].try_into().unwrap()) as usize;
                    assert_eq!(data[8], 8);
                    assert_eq!(data[9], 2);
                }
                b"IDAT" => idat.extend_from_slice(data),
                b"IEND" => {
                    saw_iend = true;
                    break;
                }
                _ => {}
            }
            pos += 12 + len;
        }
        assert!(saw_iend, "missing IEND");
        let raw = decompress_to_vec_zlib(&idat).expect("valid zlib stream");
        let stride = w * 3;
        assert_eq!(raw.len(), (stride + 1) * h);
        let mut rgb = vec![0u8; stride * h];
        for y in 0..h {
            let filter = raw[y * (stride + 1)];
            assert_eq!(filter, 1, "expected Sub filter");
            let src = &raw[y * (stride + 1) + 1..(y + 1) * (stride + 1)];
            let dst = &mut rgb[y * stride..(y + 1) * stride];
            dst[0] = src[0];
            dst[1] = src[1];
            dst[2] = src[2];
            for i in 3..stride {
                dst[i] = src[i].wrapping_add(dst[i - 3]);
            }
        }
        (w, h, rgb)
    }

    fn sample_char_strokes() -> Vec<Stroke> {
        vec![
            vec![[180.0, 260.0], [500.0, 240.0], [820.0, 250.0]],
            vec![[500.0, 140.0], [495.0, 520.0], [505.0, 860.0]],
            vec![[480.0, 420.0], [320.0, 620.0], [180.0, 780.0]],
            vec![[520.0, 430.0], [680.0, 640.0], [830.0, 800.0]],
        ]
    }

    #[test]
    fn iend_crc32_matches_png_spec() {
        assert_eq!(crc32_bytes(b"IEND"), 0xae42_6082);
    }

    #[test]
    fn renders_run_og_png_valid_compact_and_inked() {
        let items: Vec<OgGlyphItemInput> = (0..10)
            .map(|_| OgGlyphItemInput {
                glyph_id: Some("U+6728".to_string()),
                strokes: sample_char_strokes(),
                em_box: None,
            })
            .collect();
        let png = render_run_og_png(&RunOgPngInput {
            id: Some("k9m2p4x7".to_string()),
            title: Some("10-Hands Run".to_string()),
            url_label: Some("sinosphere-sans.com/r/k9m2p4x7".to_string()),
            items,
        });
        assert!(png.len() < 150_000, "run PNG too large: {} bytes", png.len());
        let (w, h, rgb) = decode_png_rgb(&png);
        assert_eq!((w, h), (1200, 630));
        // Top header bar interior is white
        let hdr_px = &rgb[(30 * w + 600) * 3..(30 * w + 600) * 3 + 3];
        assert_eq!(hdr_px, &[255, 255, 255]);
        // Dark ink pixels exist inside the main card grid area
        let dark_ink = (100..580)
            .flat_map(|y| (40..1160).map(move |x| (x, y)))
            .filter(|&(x, y)| {
                let p = &rgb[(y * w + x) * 3..(y * w + x) * 3 + 3];
                p[0] < 90 && p[1] < 90 && p[2] < 90
            })
            .count();
        assert!(dark_ink > 3000, "expected dark stroke ink, got {dark_ink} px");
    }

    #[test]
    fn renders_letter_og_png_themes_and_directions() {
        let tokens: Vec<LetterOgTokenInput> = (0..6)
            .map(|_| LetterOgTokenInput {
                kind: "glyph".to_string(),
                strokes: sample_char_strokes(),
                em_box: None,
            })
            .collect();
        let washi_h = render_letter_og_png(&LetterOgPngInput {
            id: Some("ab12cd34".to_string()),
            paper: "washi".to_string(),
            ink: "order".to_string(),
            dir: "h".to_string(),
            seal_color: Some("#b8372c".to_string()),
            url_label: Some("sinosphere-sans.com/l/ab12cd34".to_string()),
            tokens: tokens.clone(),
        });
        let night_v = render_letter_og_png(&LetterOgPngInput {
            id: Some("ab12cd34".to_string()),
            paper: "night".to_string(),
            ink: "sumi".to_string(),
            dir: "v".to_string(),
            seal_color: None,
            url_label: None,
            tokens,
        });
        assert!(washi_h.len() < 150_000, "washi letter PNG too large: {}", washi_h.len());
        assert!(night_v.len() < 150_000, "night letter PNG too large: {}", night_v.len());
        let (w1, h1, rgb_washi) = decode_png_rgb(&washi_h);
        let (w2, h2, rgb_night) = decode_png_rgb(&night_v);
        assert_eq!((w1, h1), (1200, 630));
        assert_eq!((w2, h2), (1200, 630));
        // Outer corners reflect paper theme (washi light vs night dark)
        assert!(rgb_washi[0] > 230 && rgb_washi[1] > 230);
        assert!(rgb_night[0] < 30 && rgb_night[1] < 30 && rgb_night[2] < 40);
    }

    #[test]
    fn handles_empty_inputs_and_unknown_themes_gracefully() {
        let empty_run = render_run_og_png(&RunOgPngInput::default());
        let (w, h, _) = decode_png_rgb(&empty_run);
        assert_eq!((w, h), (1200, 630));

        let empty_letter = render_letter_og_png(&LetterOgPngInput {
            paper: "unknown-paper".to_string(),
            ink: "unknown-ink".to_string(),
            dir: "h".to_string(),
            ..Default::default()
        });
        let (w2, h2, _) = decode_png_rgb(&empty_letter);
        assert_eq!((w2, h2), (1200, 630));
    }
}
