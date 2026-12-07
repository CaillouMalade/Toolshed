//! The window's own colour, light or night paper as the system is set.
//!
//! Before the page paints its first frame, and at the edges while the window is resized, what
//! shows is the window's and the webview's background, white by default. With the system set to
//! dark that was a white flash at every start. The main window is created hidden
//! (tauri.conf.json), given the paper colour of the system's scheme here, then shown; it
//! follows when the system switches. The title bar follows the system by itself: no theme is
//! forced on the window, so the windowing library (tao) draws it light or dark and redraws it
//! when the setting changes (Windows), as macOS does for every window.

use tauri::window::Color;
use tauri::Theme;

/// `--color-paper` in app/src/design/tokens.css (light) and app/src/design/night.css (dark).
pub const PAPER_LIGHT: Color = Color(0xFF, 0xFB, 0xF3, 0xFF);
pub const PAPER_DARK: Color = Color(0x1E, 0x1B, 0x2C, 0xFF);

/// The paper for a scheme.
pub fn paper(theme: Theme) -> Color {
    if matches!(theme, Theme::Dark) {
        PAPER_DARK
    } else {
        PAPER_LIGHT
    }
}

/// Paint the window in the paper of the system's scheme, then show it.
pub fn show_on_paper<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    let theme = window.theme().unwrap_or(Theme::Light);
    if let Err(e) = window.set_background_color(Some(paper(theme))) {
        eprintln!("window background: {e}");
    }
    if let Err(e) = window.show() {
        eprintln!("showing the window: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(c: Color) -> String {
        format!("#{:02X}{:02X}{:02X}", c.0, c.1, c.2)
    }

    /// The value of `--color-paper` in a stylesheet.
    fn css_paper(css: &str) -> String {
        let at = css.find("--color-paper:").expect("--color-paper in the stylesheet");
        let rest = &css[at + "--color-paper:".len()..];
        rest[..rest.find(';').unwrap()].trim().to_uppercase()
    }

    #[test]
    fn the_window_is_the_colour_of_the_page_paper_in_both_schemes() {
        let light = include_str!("../../src/design/tokens.css");
        let dark = include_str!("../../src/design/night.css");
        assert_eq!(hex(PAPER_LIGHT), css_paper(light));
        assert_eq!(hex(PAPER_DARK), css_paper(dark));
    }

    #[test]
    fn dark_paper_for_a_dark_system_light_paper_otherwise() {
        assert_eq!(hex(paper(Theme::Dark)), "#1E1B2C");
        assert_eq!(hex(paper(Theme::Light)), "#FFFBF3");
    }
}
