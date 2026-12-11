//! Claude Code's output, one line at a time, with a ceiling on how much of a line is held: a frame
//! larger than that is skipped and reported, and never held in memory whole.

use std::io::{self, BufRead, BufReader, Read};

/// One line of Claude Code's output.
#[derive(Debug, PartialEq, Eq)]
pub enum Line {
    /// A line, without its ending.
    Text(String),
    /// A line longer than the limit, skipped: how many bytes it had.
    TooLong { bytes: usize },
}

/// The lines of a reader, none held longer than `limit` bytes.
pub struct BoundedLines<R> {
    reader: BufReader<R>,
    limit: usize,
}

impl<R: Read> BoundedLines<R> {
    pub fn new(reader: R, limit: usize) -> Self {
        Self {
            reader: BufReader::new(reader),
            limit,
        }
    }
}

impl<R: Read> Iterator for BoundedLines<R> {
    type Item = io::Result<Line>;

    fn next(&mut self) -> Option<Self::Item> {
        let mut held = Vec::new();
        let mut bytes = 0;
        let mut ended = false;
        loop {
            let buffer = match self.reader.fill_buf() {
                Ok(buffer) => buffer,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => return Some(Err(error)),
            };
            if buffer.is_empty() {
                break;
            }
            let (part, used) = match buffer.iter().position(|byte| *byte == b'\n') {
                Some(at) => {
                    ended = true;
                    (&buffer[..at], at + 1)
                }
                None => (buffer, buffer.len()),
            };
            bytes += part.len();
            // Past the limit, the rest of the line is read and let go.
            if bytes <= self.limit {
                held.extend_from_slice(part);
            } else {
                held = Vec::new();
            }
            self.reader.consume(used);
            if ended {
                break;
            }
        }
        if !ended && bytes == 0 {
            return None;
        }
        if bytes > self.limit {
            return Some(Ok(Line::TooLong { bytes }));
        }
        if held.last() == Some(&b'\r') {
            held.pop();
        }
        Some(Ok(Line::Text(String::from_utf8_lossy(&held).into_owned())))
    }
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;

    fn read(text: &str, limit: usize) -> Vec<Line> {
        BoundedLines::new(Cursor::new(text.as_bytes().to_vec()), limit)
            .map(|line| line.expect("read"))
            .collect()
    }

    #[test]
    fn gives_each_line_without_its_ending() {
        assert_eq!(
            read("one\r\ntwo\nthree", 10),
            vec![
                Line::Text("one".into()),
                Line::Text("two".into()),
                Line::Text("three".into())
            ]
        );
    }

    #[test]
    fn skips_a_line_longer_than_the_limit_and_says_how_long_it_was() {
        assert_eq!(
            read("ok\n0123456789abcdef\nnext\n", 8),
            vec![
                Line::Text("ok".into()),
                Line::TooLong { bytes: 16 },
                Line::Text("next".into())
            ]
        );
    }

    #[test]
    fn a_line_of_exactly_the_limit_is_kept() {
        assert_eq!(read("12345678\n", 8), vec![Line::Text("12345678".into())]);
    }
}
