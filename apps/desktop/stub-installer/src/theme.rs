//! Layout geometry, hit-test targets and light/dark palettes for the installer card.

use windows::Win32::Graphics::Direct2D::Common::{D2D1_COLOR_F, D2D_RECT_F};

pub(crate) const CARD_WIDTH: f32 = 420.0;
pub(crate) const CARD_HEIGHT_PROGRESS: f32 = 128.0;
pub(crate) const CARD_HEIGHT_ERROR: f32 = 186.0;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum HitControl {
    None,
    Close,
    Retry,
    ErrorClose,
}

#[derive(Clone, Copy)]
pub(crate) struct DipRect {
    pub(crate) left: f32,
    pub(crate) top: f32,
    pub(crate) right: f32,
    pub(crate) bottom: f32,
}

impl DipRect {
    pub(crate) const fn new(left: f32, top: f32, right: f32, bottom: f32) -> Self {
        Self { left, top, right, bottom }
    }

    pub(crate) fn contains(self, x: f32, y: f32) -> bool {
        x >= self.left && x <= self.right && y >= self.top && y <= self.bottom
    }

    pub(crate) fn d2d(self) -> D2D_RECT_F {
        D2D_RECT_F { left: self.left, top: self.top, right: self.right, bottom: self.bottom }
    }
}

pub(crate) const CLOSE_RECT: DipRect = DipRect::new(CARD_WIDTH - 38.0, 10.0, CARD_WIDTH - 10.0, 38.0);
pub(crate) const ERROR_CLOSE_RECT: DipRect =
    DipRect::new(CARD_WIDTH - 192.0, 134.0, CARD_WIDTH - 112.0, 166.0);
pub(crate) const ERROR_RETRY_RECT: DipRect =
    DipRect::new(CARD_WIDTH - 104.0, 134.0, CARD_WIDTH - 24.0, 166.0);

pub(crate) const fn rgba(rgb: u32, a: f32) -> D2D1_COLOR_F {
    D2D1_COLOR_F {
        r: ((rgb >> 16) & 0xFF) as f32 / 255.0,
        g: ((rgb >> 8) & 0xFF) as f32 / 255.0,
        b: (rgb & 0xFF) as f32 / 255.0,
        a,
    }
}

const fn colorref(rgb: u32) -> u32 {
    ((rgb >> 16) & 0xFF) | (((rgb >> 8) & 0xFF) << 8) | ((rgb & 0xFF) << 16)
}

pub(crate) struct Palette {
    pub(crate) bg: D2D1_COLOR_F,
    pub(crate) border_colorref: u32,
    pub(crate) border: D2D1_COLOR_F,
    pub(crate) text: D2D1_COLOR_F,
    pub(crate) muted: D2D1_COLOR_F,
    pub(crate) track: D2D1_COLOR_F,
    pub(crate) icon_hover: D2D1_COLOR_F,
    pub(crate) icon_press: D2D1_COLOR_F,
    pub(crate) btn_sec_bg: D2D1_COLOR_F,
    pub(crate) btn_sec_hover: D2D1_COLOR_F,
    pub(crate) btn_sec_press: D2D1_COLOR_F,
    pub(crate) btn_sec_border: D2D1_COLOR_F,
    pub(crate) err_bg: D2D1_COLOR_F,
    pub(crate) err_fg: D2D1_COLOR_F,
    pub(crate) focus_ring: D2D1_COLOR_F,
}

impl Palette {
    pub(crate) fn for_theme(dark: bool) -> Self {
        if dark {
            Self {
                bg: rgba(0x1C1D24, 1.0),
                border_colorref: colorref(0x313340),
                border: rgba(0xFFFFFF, 0.09),
                text: rgba(0xF3F4F6, 1.0),
                muted: rgba(0x9CA3AF, 1.0),
                track: rgba(0x2E313D, 1.0),
                icon_hover: rgba(0xFFFFFF, 0.08),
                icon_press: rgba(0xFFFFFF, 0.14),
                btn_sec_bg: rgba(0xFFFFFF, 0.06),
                btn_sec_hover: rgba(0xFFFFFF, 0.11),
                btn_sec_press: rgba(0xFFFFFF, 0.16),
                btn_sec_border: rgba(0xFFFFFF, 0.14),
                err_bg: rgba(0x3B1D24, 1.0),
                err_fg: rgba(0xF87171, 1.0),
                focus_ring: rgba(0x8B5CF6, 0.85),
            }
        } else {
            Self {
                bg: rgba(0xFFFFFF, 1.0),
                border_colorref: colorref(0xE2E5EC),
                border: rgba(0x0F172A, 0.08),
                text: rgba(0x111827, 1.0),
                muted: rgba(0x5F6368, 1.0),
                track: rgba(0xE8EAED, 1.0),
                icon_hover: rgba(0x0F172A, 0.06),
                icon_press: rgba(0x0F172A, 0.11),
                btn_sec_bg: rgba(0xF3F4F6, 1.0),
                btn_sec_hover: rgba(0xE5E7EB, 1.0),
                btn_sec_press: rgba(0xD1D5DB, 1.0),
                btn_sec_border: rgba(0xD1D5DB, 1.0),
                err_bg: rgba(0xFEE2E2, 1.0),
                err_fg: rgba(0xDC2626, 1.0),
                focus_ring: rgba(0x6D5DF6, 0.85),
            }
        }
    }
}

pub(crate) struct FrameView<'a> {
    pub(crate) dark: bool,
    pub(crate) rounded_by_dwm: bool,
    pub(crate) dpi: f32,
    pub(crate) elapsed_s: f32,
    pub(crate) status: &'a str,
    pub(crate) detail: &'a str,
    pub(crate) progress: Option<f32>,
    pub(crate) cancellable: bool,
    pub(crate) error: Option<&'a str>,
    pub(crate) hovered: HitControl,
    pub(crate) pressed: HitControl,
    pub(crate) focused: HitControl,
}
