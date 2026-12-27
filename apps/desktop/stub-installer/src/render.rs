//! Direct2D / DirectWrite renderer for the Chrome-style minimal installer card.

use windows::core::w;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Direct2D::Common::{
    D2D1_ALPHA_MODE_IGNORE, D2D1_COLOR_F, D2D1_FIGURE_BEGIN_HOLLOW, D2D1_FIGURE_END_OPEN,
    D2D1_GRADIENT_STOP, D2D1_PIXEL_FORMAT, D2D_RECT_F, D2D_SIZE_U,
};
use windows::Win32::Graphics::Direct2D::{
    D2D1CreateFactory, ID2D1Factory, ID2D1HwndRenderTarget, ID2D1LinearGradientBrush,
    ID2D1SolidColorBrush, ID2D1StrokeStyle, D2D1_ANTIALIAS_MODE_PER_PRIMITIVE,
    D2D1_CAP_STYLE_ROUND, D2D1_DRAW_TEXT_OPTIONS_CLIP, D2D1_ELLIPSE, D2D1_EXTEND_MODE_CLAMP,
    D2D1_FACTORY_TYPE_SINGLE_THREADED, D2D1_GAMMA_2_2, D2D1_HWND_RENDER_TARGET_PROPERTIES,
    D2D1_LINEAR_GRADIENT_BRUSH_PROPERTIES, D2D1_LINE_JOIN_ROUND, D2D1_PRESENT_OPTIONS_NONE,
    D2D1_RADIAL_GRADIENT_BRUSH_PROPERTIES, D2D1_RENDER_TARGET_PROPERTIES, D2D1_ROUNDED_RECT,
    D2D1_STROKE_STYLE_PROPERTIES, D2D1_TEXT_ANTIALIAS_MODE_CLEARTYPE,
};
use windows::Win32::Graphics::DirectWrite::{
    DWriteCreateFactory, IDWriteFactory, IDWriteTextFormat, DWRITE_FACTORY_TYPE_SHARED,
    DWRITE_FONT_STRETCH_NORMAL, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_WEIGHT_REGULAR,
    DWRITE_FONT_WEIGHT_SEMI_BOLD, DWRITE_MEASURING_MODE_NATURAL, DWRITE_PARAGRAPH_ALIGNMENT_CENTER,
    DWRITE_PARAGRAPH_ALIGNMENT_NEAR, DWRITE_TEXT_ALIGNMENT_CENTER, DWRITE_TEXT_ALIGNMENT_LEADING,
    DWRITE_TEXT_ALIGNMENT_TRAILING, DWRITE_WORD_WRAPPING_NO_WRAP, DWRITE_WORD_WRAPPING_WRAP,
};
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows_numerics::Vector2;

use crate::theme::{
    rgba, DipRect, FrameView, HitControl, Palette, CARD_HEIGHT_ERROR, CARD_HEIGHT_PROGRESS,
    CARD_WIDTH, CLOSE_RECT, ERROR_CLOSE_RECT, ERROR_RETRY_RECT,
};
use crate::worker::APP_TITLE;

const fn pt(x: f32, y: f32) -> Vector2 {
    Vector2 { X: x, Y: y }
}

const fn d2d_rect(left: f32, top: f32, right: f32, bottom: f32) -> D2D_RECT_F {
    D2D_RECT_F { left, top, right, bottom }
}

const fn rrect(rect: D2D_RECT_F, r: f32) -> D2D1_ROUNDED_RECT {
    D2D1_ROUNDED_RECT { rect, radiusX: r, radiusY: r }
}

pub(crate) struct Renderer {
    d2d: ID2D1Factory,
    target: Option<ID2D1HwndRenderTarget>,
    fmt_title: IDWriteTextFormat,
    fmt_status: IDWriteTextFormat,
    fmt_detail: IDWriteTextFormat,
    fmt_error: IDWriteTextFormat,
    fmt_btn: IDWriteTextFormat,
}

impl Renderer {
    pub(crate) fn new() -> Result<Self, windows::core::Error> {
        let d2d: ID2D1Factory =
            unsafe { D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)? };
        let dwrite: IDWriteFactory = unsafe { DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)? };

        let make_fmt = |size, weight, align, valign, wrap| -> Result<IDWriteTextFormat, windows::core::Error> {
            unsafe {
                let fmt = dwrite
                    .CreateTextFormat(
                        w!("Segoe UI Variable Text"),
                        None,
                        weight,
                        DWRITE_FONT_STYLE_NORMAL,
                        DWRITE_FONT_STRETCH_NORMAL,
                        size,
                        w!(""),
                    )
                    .or_else(|_| {
                        dwrite.CreateTextFormat(
                            w!("Segoe UI"),
                            None,
                            weight,
                            DWRITE_FONT_STYLE_NORMAL,
                            DWRITE_FONT_STRETCH_NORMAL,
                            size,
                            w!(""),
                        )
                    })?;
                let _ = fmt.SetTextAlignment(align);
                let _ = fmt.SetParagraphAlignment(valign);
                let _ = fmt.SetWordWrapping(wrap);
                Ok(fmt)
            }
        };

        Ok(Self {
            d2d,
            target: None,
            fmt_title: make_fmt(
                15.0,
                DWRITE_FONT_WEIGHT_SEMI_BOLD,
                DWRITE_TEXT_ALIGNMENT_LEADING,
                DWRITE_PARAGRAPH_ALIGNMENT_CENTER,
                DWRITE_WORD_WRAPPING_NO_WRAP,
            )?,
            fmt_status: make_fmt(
                12.5,
                DWRITE_FONT_WEIGHT_REGULAR,
                DWRITE_TEXT_ALIGNMENT_LEADING,
                DWRITE_PARAGRAPH_ALIGNMENT_CENTER,
                DWRITE_WORD_WRAPPING_NO_WRAP,
            )?,
            fmt_detail: make_fmt(
                11.5,
                DWRITE_FONT_WEIGHT_REGULAR,
                DWRITE_TEXT_ALIGNMENT_TRAILING,
                DWRITE_PARAGRAPH_ALIGNMENT_CENTER,
                DWRITE_WORD_WRAPPING_NO_WRAP,
            )?,
            fmt_error: make_fmt(
                12.0,
                DWRITE_FONT_WEIGHT_REGULAR,
                DWRITE_TEXT_ALIGNMENT_LEADING,
                DWRITE_PARAGRAPH_ALIGNMENT_NEAR,
                DWRITE_WORD_WRAPPING_WRAP,
            )?,
            fmt_btn: make_fmt(
                12.5,
                DWRITE_FONT_WEIGHT_SEMI_BOLD,
                DWRITE_TEXT_ALIGNMENT_CENTER,
                DWRITE_PARAGRAPH_ALIGNMENT_CENTER,
                DWRITE_WORD_WRAPPING_NO_WRAP,
            )?,
        })
    }

    pub(crate) fn resize(&mut self, width: u32, height: u32, dpi: f32) {
        if let Some(rt) = &self.target {
            unsafe {
                let _ = rt.Resize(&D2D_SIZE_U { width, height });
                rt.SetDpi(dpi, dpi);
            }
        }
    }

    fn ensure_target(
        &mut self,
        hwnd: HWND,
        rc: RECT,
        dpi: f32,
    ) -> Result<ID2D1HwndRenderTarget, windows::core::Error> {
        if let Some(rt) = &self.target {
            return Ok(rt.clone());
        }
        let width = (rc.right - rc.left).max(1) as u32;
        let height = (rc.bottom - rc.top).max(1) as u32;
        let rt_props = D2D1_RENDER_TARGET_PROPERTIES {
            pixelFormat: D2D1_PIXEL_FORMAT {
                format: DXGI_FORMAT_B8G8R8A8_UNORM,
                alphaMode: D2D1_ALPHA_MODE_IGNORE,
            },
            dpiX: dpi,
            dpiY: dpi,
            ..Default::default()
        };
        let hwnd_props = D2D1_HWND_RENDER_TARGET_PROPERTIES {
            hwnd,
            pixelSize: D2D_SIZE_U { width, height },
            presentOptions: D2D1_PRESENT_OPTIONS_NONE,
        };
        let rt = unsafe { self.d2d.CreateHwndRenderTarget(&rt_props, &hwnd_props)? };
        unsafe {
            rt.SetAntialiasMode(D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);
            rt.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_CLEARTYPE);
        }
        self.target = Some(rt.clone());
        Ok(rt)
    }

    pub(crate) fn render(&mut self, hwnd: HWND, client_rc: RECT, view: &FrameView<'_>) {
        let Ok(rt) = self.ensure_target(hwnd, client_rc, view.dpi) else {
            return;
        };
        let pal = Palette::for_theme(view.dark);
        let h = if view.error.is_some() { CARD_HEIGHT_ERROR } else { CARD_HEIGHT_PROGRESS };

        unsafe {
            rt.BeginDraw();
            rt.Clear(Some(&pal.bg));
            if let Ok(brush) = rt.CreateSolidColorBrush(&pal.text, None) {
                self.draw_close_button(&rt, &brush, &pal, view);
                if let Some(err) = view.error {
                    self.draw_error_card(&rt, &brush, &pal, view, err);
                } else {
                    self.draw_progress_card(&rt, &brush, &pal, view);
                }
                // On Win10 (no DWM rounded border) draw a crisp 1px hairline.
                if !view.rounded_by_dwm {
                    brush.SetColor(&pal.border);
                    rt.DrawRectangle(&d2d_rect(0.5, 0.5, CARD_WIDTH - 0.5, h - 0.5), &brush, 1.0, None);
                }
            }
            if rt.EndDraw(None, None).is_err() {
                self.target = None;
            }
        }
    }

    unsafe fn draw_close_button(
        &self,
        rt: &ID2D1HwndRenderTarget,
        brush: &ID2D1SolidColorBrush,
        pal: &Palette,
        view: &FrameView<'_>,
    ) {
        let r = CLOSE_RECT;
        let is_hover = view.hovered == HitControl::Close;
        let is_press = view.pressed == HitControl::Close;
        let enabled = view.error.is_some() || view.cancellable;

        if enabled && (is_hover || is_press) {
            brush.SetColor(if is_press { &pal.icon_press } else { &pal.icon_hover });
            rt.FillRoundedRectangle(&rrect(r.d2d(), 6.0), brush);
        }

        let mut c = if is_hover || is_press { pal.text } else { pal.muted };
        if !enabled {
            c = pal.muted;
            c.a *= 0.35;
        }
        brush.SetColor(&c);

        let cx = (r.left + r.right) * 0.5;
        let cy = (r.top + r.bottom) * 0.5;
        let arm = 4.5;
        let stroke = self.round_stroke();
        rt.DrawLine(pt(cx - arm, cy - arm), pt(cx + arm, cy + arm), brush, 1.4, stroke.as_ref());
        rt.DrawLine(pt(cx + arm, cy - arm), pt(cx - arm, cy + arm), brush, 1.4, stroke.as_ref());
    }

    unsafe fn draw_progress_card(
        &self,
        rt: &ID2D1HwndRenderTarget,
        brush: &ID2D1SolidColorBrush,
        pal: &Palette,
        view: &FrameView<'_>,
    ) {
        self.draw_zenith_logo(rt, 24.0, 26.0, 40.0);

        let title = format!("Installing {APP_TITLE}");
        draw_text(rt, &title, &self.fmt_title, d2d_rect(78.0, 25.0, CARD_WIDTH - 48.0, 46.0), brush, &pal.text);

        let detail_w = if view.detail.is_empty() { 0.0 } else { 112.0 };
        draw_text(
            rt,
            view.status,
            &self.fmt_status,
            d2d_rect(78.0, 48.0, CARD_WIDTH - 24.0 - detail_w, 66.0),
            brush,
            &pal.muted,
        );
        if !view.detail.is_empty() {
            draw_text(
                rt,
                view.detail,
                &self.fmt_detail,
                d2d_rect(CARD_WIDTH - 134.0, 48.0, CARD_WIDTH - 24.0, 66.0),
                brush,
                &pal.muted,
            );
        }

        let (bar_l, bar_r, bar_t, bar_h) = (24.0, CARD_WIDTH - 24.0, 96.0, 5.0);
        let bar_b = bar_t + bar_h;
        brush.SetColor(&pal.track);
        rt.FillRoundedRectangle(&rrect(d2d_rect(bar_l, bar_t, bar_r, bar_b), bar_h * 0.5), brush);

        let bar_w = bar_r - bar_l;
        let (fill_l, fill_r) = match view.progress {
            Some(p) => {
                let p = p.clamp(0.0, 1.0);
                if p <= 0.001 {
                    return;
                }
                (bar_l, (bar_l + (bar_w * p).max(bar_h)).min(bar_r))
            }
            None => {
                // Smooth Chrome-style indeterminate sliding capsule.
                let cycle = (view.elapsed_s * 0.85) % 1.0;
                let tau = std::f32::consts::PI * 2.0;
                let eased = 0.5 - 0.5 * (cycle * tau).cos();
                let seg_w = bar_w * (0.28 + 0.14 * (cycle * tau).sin().abs());
                let x = bar_l - seg_w + (bar_w + seg_w) * (cycle * 0.72 + eased * 0.28);
                (x.max(bar_l), (x + seg_w).min(bar_r))
            }
        };

        if fill_r > fill_l + 0.5 {
            if let Ok(grad) = self.brand_gradient(rt, bar_l, bar_t, bar_r, bar_t) {
                rt.FillRoundedRectangle(&rrect(d2d_rect(fill_l, bar_t, fill_r, bar_b), bar_h * 0.5), &grad);
            }
        }
    }

    unsafe fn draw_error_card(
        &self,
        rt: &ID2D1HwndRenderTarget,
        brush: &ID2D1SolidColorBrush,
        pal: &Palette,
        view: &FrameView<'_>,
        err: &str,
    ) {
        brush.SetColor(&pal.err_bg);
        rt.FillRoundedRectangle(&rrect(d2d_rect(24.0, 26.0, 64.0, 66.0), 10.0), brush);
        brush.SetColor(&pal.err_fg);
        let stroke = self.round_stroke();
        rt.DrawLine(pt(44.0, 37.5), pt(44.0, 47.5), brush, 2.4, stroke.as_ref());
        rt.FillEllipse(&D2D1_ELLIPSE { point: pt(44.0, 54.0), radiusX: 1.6, radiusY: 1.6 }, brush);

        let title = format!("Couldn't install {APP_TITLE}");
        draw_text(rt, &title, &self.fmt_title, d2d_rect(78.0, 24.0, CARD_WIDTH - 48.0, 46.0), brush, &pal.text);
        draw_text(rt, err, &self.fmt_error, d2d_rect(78.0, 50.0, CARD_WIDTH - 24.0, 118.0), brush, &pal.muted);

        let close_bg = match (view.pressed == HitControl::ErrorClose, view.hovered == HitControl::ErrorClose) {
            (true, _) => pal.btn_sec_press,
            (_, true) => pal.btn_sec_hover,
            _ => pal.btn_sec_bg,
        };
        self.draw_button(rt, brush, pal, ERROR_CLOSE_RECT, "Close", close_bg, Some(pal.btn_sec_border), pal.text, view.focused == HitControl::ErrorClose);

        let retry_bg = match (view.pressed == HitControl::Retry, view.hovered == HitControl::Retry) {
            (true, _) => rgba(0x5B4CE0, 1.0),
            (_, true) => rgba(0x7C6DF8, 1.0),
            _ => rgba(0x6D5DF6, 1.0),
        };
        self.draw_button(rt, brush, pal, ERROR_RETRY_RECT, "Retry", retry_bg, None, rgba(0xFFFFFF, 1.0), view.focused == HitControl::Retry);
    }

    #[allow(clippy::too_many_arguments)]
    unsafe fn draw_button(
        &self,
        rt: &ID2D1HwndRenderTarget,
        brush: &ID2D1SolidColorBrush,
        pal: &Palette,
        rect: DipRect,
        label: &str,
        bg: D2D1_COLOR_F,
        border: Option<D2D1_COLOR_F>,
        fg: D2D1_COLOR_F,
        focused: bool,
    ) {
        let rr = rrect(rect.d2d(), 7.0);
        brush.SetColor(&bg);
        rt.FillRoundedRectangle(&rr, brush);
        if let Some(bc) = border {
            brush.SetColor(&bc);
            rt.DrawRoundedRectangle(&rr, brush, 1.0, None);
        }
        if focused {
            brush.SetColor(&pal.focus_ring);
            let ring = rrect(d2d_rect(rect.left - 2.0, rect.top - 2.0, rect.right + 2.0, rect.bottom + 2.0), 9.0);
            rt.DrawRoundedRectangle(&ring, brush, 1.5, None);
        }
        draw_text(rt, label, &self.fmt_btn, rect.d2d(), brush, &fg);
    }

    /// Draws the Zenith icon directly from packages/brand/logo.svg geometry.
    unsafe fn draw_zenith_logo(&self, rt: &ID2D1HwndRenderTarget, x: f32, y: f32, size: f32) {
        let s = |v: f32| v / 1024.0 * size;
        let tile = rrect(d2d_rect(x + s(32.0), y + s(32.0), x + s(992.0), y + s(992.0)), s(224.0));
        if let Ok(grad) = self.brand_gradient(rt, x + size * 0.1, y, x + size * 0.9, y + size) {
            rt.FillRoundedRectangle(&tile, &grad);
        }
        if let Ok(stops) = rt.CreateGradientStopCollection(
            &[
                D2D1_GRADIENT_STOP { position: 0.0, color: rgba(0xFFFFFF, 0.35) },
                D2D1_GRADIENT_STOP { position: 1.0, color: rgba(0xFFFFFF, 0.0) },
            ],
            D2D1_GAMMA_2_2,
            D2D1_EXTEND_MODE_CLAMP,
        ) {
            let glow_props = D2D1_RADIAL_GRADIENT_BRUSH_PROPERTIES {
                center: pt(x + s(512.0), y + s(328.0)),
                gradientOriginOffset: pt(0.0, 0.0),
                radiusX: s(520.0),
                radiusY: s(520.0),
            };
            if let Ok(glow) = rt.CreateRadialGradientBrush(&glow_props, None, &stops) {
                rt.FillRoundedRectangle(&tile, &glow);
            }
        }
        if let Ok(white) = rt.CreateSolidColorBrush(&rgba(0xFFFFFF, 1.0), None) {
            rt.FillEllipse(&D2D1_ELLIPSE { point: pt(x + s(512.0), y + s(356.0)), radiusX: s(96.0), radiusY: s(96.0) }, &white);
            if let Ok(path) = self.d2d.CreatePathGeometry() {
                if let Ok(sink) = path.Open() {
                    sink.BeginFigure(pt(x + s(236.0), y + s(726.0)), D2D1_FIGURE_BEGIN_HOLLOW);
                    sink.AddLine(pt(x + s(512.0), y + s(486.0)));
                    sink.AddLine(pt(x + s(788.0), y + s(726.0)));
                    sink.EndFigure(D2D1_FIGURE_END_OPEN);
                    if sink.Close().is_ok() {
                        let stroke = self.round_stroke();
                        rt.DrawGeometry(&path, &white, s(100.0), stroke.as_ref());
                    }
                }
            }
        }
    }

    unsafe fn brand_gradient(
        &self,
        rt: &ID2D1HwndRenderTarget,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
    ) -> Result<ID2D1LinearGradientBrush, windows::core::Error> {
        let stops = rt.CreateGradientStopCollection(
            &[
                D2D1_GRADIENT_STOP { position: 0.0, color: rgba(0x5B6CFF, 1.0) },
                D2D1_GRADIENT_STOP { position: 0.55, color: rgba(0x8B5CF6, 1.0) },
                D2D1_GRADIENT_STOP { position: 1.0, color: rgba(0xE5489E, 1.0) },
            ],
            D2D1_GAMMA_2_2,
            D2D1_EXTEND_MODE_CLAMP,
        )?;
        let props = D2D1_LINEAR_GRADIENT_BRUSH_PROPERTIES {
            startPoint: pt(x0, y0),
            endPoint: pt(x1, y1),
        };
        rt.CreateLinearGradientBrush(&props, None, &stops)
    }

    unsafe fn round_stroke(&self) -> Option<ID2D1StrokeStyle> {
        let props = D2D1_STROKE_STYLE_PROPERTIES {
            startCap: D2D1_CAP_STYLE_ROUND,
            endCap: D2D1_CAP_STYLE_ROUND,
            lineJoin: D2D1_LINE_JOIN_ROUND,
            ..Default::default()
        };
        self.d2d.CreateStrokeStyle(&props, None).ok()
    }
}

unsafe fn draw_text(
    rt: &ID2D1HwndRenderTarget,
    text: &str,
    fmt: &IDWriteTextFormat,
    rect: D2D_RECT_F,
    brush: &ID2D1SolidColorBrush,
    color: &D2D1_COLOR_F,
) {
    let wide: Vec<u16> = text.encode_utf16().collect();
    brush.SetColor(color);
    rt.DrawText(&wide, fmt, &rect, brush, D2D1_DRAW_TEXT_OPTIONS_CLIP, DWRITE_MEASURING_MODE_NATURAL);
}
