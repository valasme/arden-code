//! A desktop entry the app brings itself, when no package installed one (ADR 0113).
//!
//! A Wayland window has no icon of its own: the desktop finds it in the desktop entry named after
//! the window's app ID.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use arden_core::files;

/// A desktop entry for a program that is run from where it is, hidden from the app menu.
#[derive(Debug, Clone, Copy)]
pub struct DesktopEntry<'a> {
    /// The app ID of the windows it describes, which names its file.
    pub app_id: &'a str,
    /// The app's name, as the desktop shows it.
    pub name: &'a str,
    /// The program that starts the app.
    pub program: &'a Path,
    /// The image file of the app's icon.
    pub icon: &'a Path,
}

impl DesktopEntry<'_> {
    /// Writes the entry into `applications`, the person's folder of desktop entries, unless it is
    /// there already as it should be. Returns its file.
    ///
    /// # Errors
    ///
    /// Returns an error when a path in it is not Unicode text, which an entry cannot hold, or when
    /// it cannot be written.
    pub fn bring_to(&self, applications: &Path) -> io::Result<PathBuf> {
        let text = self.text()?;
        let file = applications.join(format!("{}.desktop", self.app_id));
        if fs::read(&file).is_ok_and(|there| there == text.as_bytes()) {
            return Ok(file);
        }
        fs::create_dir_all(applications)?;
        files::replace(&file, |entry| entry.write_all(text.as_bytes()))?;
        Ok(file)
    }

    fn text(&self) -> io::Result<String> {
        Ok(format!(
            "[Desktop Entry]\n\
             Type=Application\n\
             Name={}\n\
             Exec={}\n\
             Icon={}\n\
             Terminal=false\n\
             NoDisplay=true\n",
            value(self.name),
            value(&argument(text_of(self.program)?)),
            value(text_of(self.icon)?),
        ))
    }
}

fn text_of(path: &Path) -> io::Result<&str> {
    path.to_str().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("{} is not Unicode text", path.display()),
        )
    })
}

/// One argument of an `Exec` line, quoted, with what the line would otherwise read as its own.
fn argument(text: &str) -> String {
    let mut quoted = String::from("\"");
    for character in text.chars() {
        match character {
            '"' | '`' | '$' | '\\' => quoted.extend(['\\', character]),
            '%' => quoted.push_str("%%"),
            _ => quoted.push(character),
        }
    }
    quoted.push('"');
    quoted
}

/// Text as the value of a key, on one line.
fn value(text: &str) -> String {
    text.replace('\\', r"\\")
        .replace('\n', r"\n")
        .replace('\r', r"\r")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry<'a>(program: &'a str, icon: &'a str) -> DesktopEntry<'a> {
        DesktopEntry {
            app_id: "org.example.App",
            name: "Example",
            program: Path::new(program),
            icon: Path::new(icon),
        }
    }

    /// The line of the entry for `key`, as it is written for `program` and `icon`.
    fn line(key: &str, program: &str, icon: &str) -> String {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = entry(program, icon)
            .bring_to(folder.path())
            .expect("the entry is written");
        let text = fs::read_to_string(file).expect("the entry is readable");
        text.lines()
            .find(|line| line.starts_with(&format!("{key}=")))
            .expect("the entry has the key")
            .to_owned()
    }

    #[test]
    fn the_entry_is_named_after_the_app_id_and_hidden_from_the_app_menu() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        // A new person has no folder of desktop entries yet.
        let applications = folder.path().join("share/applications");

        let file = entry("/opt/example", "/home/ada/icon.png")
            .bring_to(&applications)
            .expect("the entry is written");

        assert_eq!(file, applications.join("org.example.App.desktop"));
        assert_eq!(
            fs::read_to_string(file).expect("the entry is readable"),
            "[Desktop Entry]\n\
             Type=Application\n\
             Name=Example\n\
             Exec=\"/opt/example\"\n\
             Icon=/home/ada/icon.png\n\
             Terminal=false\n\
             NoDisplay=true\n"
        );
    }

    /// The Desktop Entry Specification's own examples: a dollar sign in a quoted argument is written
    /// `\\$`, a backslash `\\\\`, and a percent sign is doubled.
    #[test]
    fn a_program_is_quoted_as_the_specification_says() {
        assert_eq!(
            line("Exec", "/home/ada/My Apps/a$b\\c`d\"e 100%.AppImage", "/i"),
            r#"Exec="/home/ada/My Apps/a\\$b\\\\c\\`d\\"e 100%%.AppImage""#
        );
    }

    #[test]
    fn a_path_cannot_add_a_line_to_the_entry() {
        assert_eq!(line("Icon", "/p", "/a\nExec=b\\c"), r"Icon=/a\nExec=b\\c");
        assert_eq!(line("Exec", "/a\nIcon=b", "/i"), r#"Exec="/a\nIcon=b""#);
    }

    #[test]
    fn an_entry_that_is_right_already_is_left_and_one_that_is_not_is_replaced() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let file = entry("/old/example", "/i")
            .bring_to(folder.path())
            .expect("the entry is written");
        let long_ago = std::time::SystemTime::UNIX_EPOCH;
        let written = || {
            fs::metadata(&file)
                .and_then(|about| about.modified())
                .expect("the entry is there")
        };
        fs::File::options()
            .write(true)
            .open(&file)
            .and_then(|open| open.set_modified(long_ago))
            .expect("the entry can be dated");

        entry("/old/example", "/i")
            .bring_to(folder.path())
            .expect("the entry is right");
        assert_eq!(written(), long_ago);

        entry("/new/example", "/i")
            .bring_to(folder.path())
            .expect("the entry is replaced");
        assert_ne!(written(), long_ago);
        assert!(
            fs::read_to_string(&file)
                .expect("the entry is readable")
                .contains("/new/example")
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_path_that_is_not_text_is_refused_and_writes_nothing() {
        use std::ffi::OsStr;
        use std::os::unix::ffi::OsStrExt;

        let folder = tempfile::tempdir().expect("a temporary folder");
        let refused = DesktopEntry {
            program: Path::new(OsStr::from_bytes(b"/opt/\xff")),
            ..entry("", "/i")
        }
        .bring_to(folder.path());

        assert_eq!(
            refused.map_err(|error| error.kind()),
            Err(io::ErrorKind::InvalidInput)
        );
        assert_eq!(fs::read_dir(folder.path()).expect("readable").count(), 0);
    }
}
