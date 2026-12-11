//! The window's own colour, light or night paper as the system or the app is set.
//!
//! Before the page paints its first frame, and at the edges while the window is resized, what
//! shows is the window's and the webview's background, white by default. With the system set to
//! dark that was a white flash at every start. The main window is created hidden
//! (tauri.conf.json), given the paper colour of the system's scheme here, then shown; it
//! follows when the system switches. The title bar follows the system by itself: no theme is
//! forced on the window, so the windowing library (tao) draws it light or dark and redraws it
//! when the setting changes (Windows), as macOS does for every window.
//!
//! Since v0.3.2 the app has its own setting (Settings, Appearance: Light, Dark or System). The
//! window is created with that theme (lib.rs builds it in `setup`, `"create": false` in
//! tauri.conf.json), so its title bar, its background and the page's `prefers-color-scheme`
//! are right from the first frame: night.css and every drawing made in code (design/scheme.ts)
//! follow the media query and need nothing more. On Windows the theme reaches WebView2's
//! preferred colour scheme; on macOS it is the app's NSAppearance, which the web view and the
//! title bar both follow. "System" sets no theme at all, the behaviour of v0.3.1.

use tauri::window::Color;
use tauri::Theme;

/// The page's paper in the default theme, Sienna Grit: `--sg-ground` in app/src/design/sienna.css,
/// light and dark. The theme is kept in the page's storage, out of reach here, so someone who
/// chose Pastel Hand-Drawn sees this ground for the moment before the page's first frame.
pub const PAPER_LIGHT: Color = Color(0xEF, 0xE2, 0xCE, 0xFF);
pub const PAPER_DARK: Color = Color(0x23, 0x17, 0x05, 0xFF);

/// The saved appearance as a window theme: `None` follows the system.
pub fn theme_for(appearance: Option<&str>) -> Option<Theme> {
    match appearance {
        Some("light") => Some(Theme::Light),
        Some("dark") => Some(Theme::Dark),
        _ => None,
    }
}

/// What Settings may save: `light`, `dark`, or `None` for the system's (`system` or nothing).
pub fn checked_appearance(appearance: Option<&str>) -> Result<Option<String>, String> {
    match appearance.map(str::trim).filter(|a| !a.is_empty()) {
        None | Some("system") => Ok(None),
        Some(a @ ("light" | "dark")) => Ok(Some(a.to_string())),
        Some(other) => Err(format!("Not an appearance: {other:?} (light, dark or system)")),
    }
}

/// The interface sizes Settings offers lie in this range (app/src/zoom.ts `ZOOM_STEPS`).
pub const ZOOM_MIN: f64 = 0.5;
pub const ZOOM_MAX: f64 = 2.0;

/// What Settings may save as the interface size: a zoom factor within ZOOM_MIN..ZOOM_MAX, to the
/// percent; `None` for 100 % (nothing saved). A value in the file that is not a number gives 100 %.
pub fn checked_zoom(zoom: f64) -> Result<Option<f64>, String> {
    if !zoom.is_finite() {
        return Err(format!("Not an interface size: {zoom}"));
    }
    let z = (zoom.clamp(ZOOM_MIN, ZOOM_MAX) * 100.0).round() / 100.0;
    Ok(if (z - 1.0).abs() < 1e-9 { None } else { Some(z) })
}

/// The saved interface size as the webview's zoom factor (1.0 when none is saved or it is bad).
pub fn zoom_for(saved: Option<f64>) -> f64 {
    saved.and_then(|z| checked_zoom(z).ok().flatten()).unwrap_or(1.0)
}

/// The paper for a scheme.
pub fn paper(theme: Theme) -> Color {
    if matches!(theme, Theme::Dark) {
        PAPER_DARK
    } else {
        PAPER_LIGHT
    }
}

/// Set the window's theme (`None`: the system's) and paint it in the matching paper.
pub fn apply<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, theme: Option<Theme>) {
    if let Err(e) = window.set_theme(theme) {
        eprintln!("window theme: {e}");
    }
    // The theme in effect now: the one set, or the system's once none is.
    let effective = theme.or_else(|| window.theme().ok()).unwrap_or(Theme::Light);
    if let Err(e) = window.set_background_color(Some(paper(effective))) {
        eprintln!("window background: {e}");
    }
}

/// Paint the window in the paper of its scheme (the saved one, else the system's), then show it.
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

    /// The value of the `n`th `--sg-ground` in a stylesheet (0: light, 1: dark).
    fn css_ground(css: &str, n: usize) -> String {
        let (at, _) = css.match_indices("--sg-ground:").nth(n).expect("--sg-ground in the stylesheet");
        let rest = &css[at + "--sg-ground:".len()..];
        rest[..rest.find(';').unwrap()].trim().to_uppercase()
    }

    #[test]
    fn the_window_is_the_colour_of_the_default_themes_ground_in_both_schemes() {
        let sienna = include_str!("../../src/design/sienna.css");
        assert_eq!(hex(PAPER_LIGHT), css_ground(sienna, 0));
        assert_eq!(hex(PAPER_DARK), css_ground(sienna, 1));
    }

    #[test]
    fn the_saved_appearance_becomes_the_window_theme() {
        assert_eq!(theme_for(Some("light")), Some(Theme::Light));
        assert_eq!(theme_for(Some("dark")), Some(Theme::Dark));
        assert_eq!(theme_for(None), None);
        assert_eq!(theme_for(Some("sepia")), None, "an unknown value in the file follows the system");
        assert_eq!(checked_appearance(Some("dark")), Ok(Some("dark".into())));
        assert_eq!(checked_appearance(Some(" light ")), Ok(Some("light".into())));
        assert_eq!(checked_appearance(Some("system")), Ok(None));
        assert_eq!(checked_appearance(None), Ok(None));
        assert!(checked_appearance(Some("Dark mode")).is_err());
    }

    #[test]
    fn the_interface_size_is_kept_in_range_and_100_percent_saves_nothing() {
        assert_eq!(checked_zoom(1.0), Ok(None));
        assert_eq!(checked_zoom(1.1), Ok(Some(1.1)));
        assert_eq!(checked_zoom(1.2549), Ok(Some(1.25)));
        assert_eq!(checked_zoom(9.0), Ok(Some(ZOOM_MAX)));
        assert_eq!(checked_zoom(0.1), Ok(Some(ZOOM_MIN)));
        assert!(checked_zoom(f64::NAN).is_err());
        assert_eq!(zoom_for(None), 1.0);
        assert_eq!(zoom_for(Some(1.25)), 1.25);
        assert_eq!(zoom_for(Some(f64::INFINITY)), 1.0, "a bad value in the file gives 100 %");
    }

    #[test]
    fn dark_paper_for_a_dark_system_light_paper_otherwise() {
        assert_eq!(hex(paper(Theme::Dark)), "#231705");
        assert_eq!(hex(paper(Theme::Light)), "#EFE2CE");
    }
}
