//! Links as inputs: telling one from a file path, checking it before it becomes an engine
//! argument, and reading the link inside a dropped Internet shortcut (`.url`, `.webloc`).
//!
//! The engine does the real work (`<engine> resolve <link> --json`, `process <link>`); this
//! side only makes sure that what it passes on is one plain http(s) URL.

use crate::error::{AppError, ErrorKind};

pub const MAX_LINK_LEN: usize = 2048;

/// True when the text is an http(s) URL (the UI adds `https://` to bare links first).
pub fn is_link(s: &str) -> bool {
    let t = s.trim().to_ascii_lowercase();
    t.starts_with("https://") || t.starts_with("http://")
}

/// The link, trimmed, if it is safe to hand to the engine as one argument.
pub fn check_link(s: &str) -> Result<String, AppError> {
    let t = s.trim();
    let bad = |why: &str| AppError::new(ErrorKind::InvalidInput, format!("Not a usable link: {why}."));
    if !is_link(t) {
        return Err(bad("it should start with https://"));
    }
    if t.len() > MAX_LINK_LEN {
        return Err(bad("it is too long"));
    }
    if t.chars().any(|c| c.is_whitespace() || c.is_control() || c == '"') {
        return Err(bad("it contains spaces or quotes"));
    }
    let rest = &t[t.find("://").map(|i| i + 3).unwrap_or(0)..];
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    if host.is_empty() || !host.contains('.') {
        return Err(bad("it has no site name"));
    }
    Ok(t.to_string())
}

/// The URL inside a Windows Internet shortcut (`[InternetShortcut]` / `URL=...`) or a macOS
/// `.webloc` property list. `None` when there is none or it is not an http(s) link.
pub fn url_from_shortcut(text: &str) -> Option<String> {
    let from_ini = text.lines().find_map(|line| {
        let line = line.trim();
        let (key, value) = line.split_once('=')?;
        key.trim().eq_ignore_ascii_case("url").then(|| value.trim().to_string())
    });
    let from_plist = || {
        let after = text.split("<key>URL</key>").nth(1)?;
        let start = after.find("<string>")? + "<string>".len();
        let end = after[start..].find("</string>")? + start;
        Some(after[start..end].trim().replace("&amp;", "&"))
    };
    from_ini.or_else(from_plist).filter(|u| check_link(u).is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_are_told_apart_from_paths_and_checked() {
        assert!(is_link("https://www.youtube.com/watch?v=abc"));
        assert!(is_link("  HTTP://example.com "));
        assert!(!is_link(r"C:\music\song.mp3"));
        assert!(!is_link("youtu.be/abc"), "the UI adds the scheme first");
        assert_eq!(check_link(" https://youtu.be/abc ").unwrap(), "https://youtu.be/abc");
        for bad in ["https://exa mple.com/x", "https://localhost", "https://", "file:///C:/x", "https://a.b/\"x"] {
            assert_eq!(check_link(bad).unwrap_err().kind, ErrorKind::InvalidInput, "{bad}");
        }
        assert!(check_link(&format!("https://a.com/{}", "x".repeat(MAX_LINK_LEN))).is_err());
    }

    #[test]
    fn reads_links_from_internet_shortcuts() {
        let url_file = "[{000214A0-0000-0000-C000-000000000046}]\r\nProp3=19,11\r\n[InternetShortcut]\r\nIDList=\r\nURL=https://www.deezer.com/track/3135556\r\n";
        assert_eq!(url_from_shortcut(url_file).as_deref(), Some("https://www.deezer.com/track/3135556"));
        let webloc = r#"<?xml version="1.0"?><plist version="1.0"><dict><key>URL</key><string>https://www.youtube.com/watch?v=a&amp;t=3</string></dict></plist>"#;
        assert_eq!(url_from_shortcut(webloc).as_deref(), Some("https://www.youtube.com/watch?v=a&t=3"));
        assert_eq!(url_from_shortcut("[InternetShortcut]\nURL=file:///C:/secret.txt\n"), None);
        assert_eq!(url_from_shortcut("hello"), None);
    }
}
