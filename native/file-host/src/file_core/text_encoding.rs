//! The disk revision always covers the original bytes. Guessing an unmarked
//! legacy encoding, replacing invalid characters, or normalizing a second
//! byte spelling could otherwise silently change an unedited file.
use super::{Deserialize, Serialize, MAX_BYTES};
use encoding_rs::GB18030;
use std::borrow::Cow;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum TextEncoding {
    #[serde(rename = "auto")]
    Auto,
    #[default]
    #[serde(rename = "utf-8")]
    Utf8,
    #[serde(rename = "utf-16le")]
    Utf16Le,
    #[serde(rename = "utf-16be")]
    Utf16Be,
    #[serde(rename = "gb18030")]
    Gb18030,
}

#[derive(Clone, Copy)]
pub(crate) struct TextFormat<'a> {
    pub encoding: TextEncoding,
    pub bom: bool,
    pub line_ending: &'a str,
}

impl TextEncoding {
    fn marker(self) -> &'static [u8] {
        match self {
            Self::Utf8 => &[0xef, 0xbb, 0xbf],
            Self::Utf16Le => &[0xff, 0xfe],
            Self::Utf16Be => &[0xfe, 0xff],
            _ => &[],
        }
    }

    pub(super) fn decode(self, bytes: &[u8]) -> Result<(Cow<'_, str>, Self, bool), String> {
        let marked = [Self::Utf8, Self::Utf16Le, Self::Utf16Be]
            .into_iter()
            .find(|kind| bytes.starts_with(kind.marker()));
        let actual = if self == Self::Auto {
            marked.unwrap_or_default()
        } else {
            self
        };
        if marked.is_some_and(|kind| kind != actual) {
            return Err("TEXT_ENCODING: 文件的 BOM 与所选编码不符，请使用自动识别".into());
        }
        let bom = marked.is_some();
        let content = if bom {
            &bytes[actual.marker().len()..]
        } else {
            bytes
        };
        let text = match actual {
            Self::Utf8 => Cow::Borrowed(
                std::str::from_utf8(content)
                    .map_err(|_| "TEXT_ENCODING: 文件不是有效的 UTF-8 文本，请选择文件编码")?,
            ),
            Self::Utf16Le | Self::Utf16Be => {
                let (pairs, remainder) = content.as_chunks::<2>();
                if !remainder.is_empty() {
                    return Err("TEXT_ENCODING: UTF-16 文件末尾缺少字节".into());
                }
                let units = pairs.iter().map(|pair| {
                    if actual == Self::Utf16Le {
                        u16::from_le_bytes(*pair)
                    } else {
                        u16::from_be_bytes(*pair)
                    }
                });
                Cow::Owned(
                    char::decode_utf16(units)
                        .collect::<Result<String, _>>()
                        .map_err(|_| "TEXT_ENCODING: UTF-16 代理对不完整")?,
                )
            }
            Self::Gb18030 => {
                let decoded = GB18030
                    .decode_without_bom_handling_and_without_replacement(content)
                    .ok_or("TEXT_ENCODING: 文件不是有效的 GB18030 文本")?;
                let (encoded, _, errors) = GB18030.encode(&decoded);
                if errors || encoded != content {
                    return Err(
                        "TEXT_ENCODING: 此 GB18030 文件含有无法原样回写的字节，请先转换副本".into(),
                    );
                }
                decoded
            }
            Self::Auto => unreachable!(),
        };
        if text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t' | '\x0b' | '\x0c'))
        {
            return Err("这是二进制或不支持的文本文件".into());
        }
        Ok((text, actual, bom))
    }
}

impl TextFormat<'_> {
    /// Validate the exact outgoing bytes before opening a staging file or a
    /// save dialog. Save-as may normalize mixed endings, never ordinary save.
    pub(crate) fn encode(self, source: &str, copy: bool) -> Result<Vec<u8>, String> {
        if source.len() as u64 > MAX_BYTES && self.encoding == TextEncoding::Utf8 {
            return Err("文件超过 4 MiB".into());
        }
        if source
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\t' | '\x0b' | '\x0c'))
        {
            return Err("文本包含不支持的控制字符".into());
        }
        let text = match self.line_ending {
            "crlf" => Cow::Owned(source.replace('\n', "\r\n")),
            "cr" => Cow::Owned(source.replace('\n', "\r")),
            "lf" => Cow::Borrowed(source),
            "mixed" if !copy => return Err("文件包含混合换行符，请使用另存为副本".into()),
            _ if copy => Cow::Borrowed(source),
            _ => return Err("换行格式无效".into()),
        };
        let mut bytes = Vec::new();
        if self.bom {
            if self.encoding.marker().is_empty() {
                return Err("所选编码不支持 BOM".into());
            }
            bytes.extend_from_slice(self.encoding.marker());
        }
        match self.encoding {
            TextEncoding::Auto => return Err("保存时必须指定实际编码".into()),
            TextEncoding::Utf8 => bytes.extend_from_slice(text.as_bytes()),
            TextEncoding::Utf16Le => bytes.extend(text.encode_utf16().flat_map(u16::to_le_bytes)),
            TextEncoding::Utf16Be => bytes.extend(text.encode_utf16().flat_map(u16::to_be_bytes)),
            TextEncoding::Gb18030 => {
                let (encoded, _, errors) = GB18030.encode(&text);
                if errors {
                    return Err("GB18030 无法表示部分字符，请另存为 UTF-8 副本".into());
                }
                bytes.extend_from_slice(&encoded);
            }
        }
        if bytes.len() as u64 > MAX_BYTES {
            return Err("按原换行格式编码后文件超过 4 MiB".into());
        }
        let (decoded, _, bom) = self.encoding.decode(&bytes)?;
        if decoded != text || bom != self.bom {
            return Err("编码无法无损保存，请另存为 UTF-8 副本".into());
        }
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use TextEncoding::*;

    #[test]
    fn unmarked_input_is_never_guessed_and_invalid_bytes_are_rejected() {
        assert!(Auto.decode(&[0xd6, 0xd0]).is_err());
        assert_eq!(Gb18030.decode(&[0xd6, 0xd0]).unwrap().0, "中");
        assert!(Auto.decode(&[0, b'a']).is_err());
        assert!(Utf16Le.decode(b"a").is_err());
        assert!(Utf16Le.decode(&[0, 0xd8]).is_err());
        assert!(Utf16Be.decode(&[0xff, 0xfe, b'a', 0]).is_err());
        assert!(Gb18030.decode(&[0x81]).is_err());
        assert!(Gb18030.decode(&[0x80]).is_err()); // Euro alias does not round-trip.
        assert!(Gb18030.decode(&[b'a', 0, b'b']).is_err());
        assert!(serde_json::from_str::<TextEncoding>("\"latin1\"").is_err());
    }

    #[test]
    fn no_character_replacement_or_bom_ambiguity_during_save() {
        let gb = TextFormat {
            encoding: Gb18030,
            bom: false,
            line_ending: "lf",
        };
        assert!(gb.encode("\u{e5e5}", false).is_err());
        assert!(TextFormat { bom: true, ..gb }.encode("abc", false).is_err());
        assert!(TextFormat {
            encoding: Auto,
            ..gb
        }
        .encode("abc", false)
        .is_err());
        for encoding in [Utf8, Utf16Le, Utf16Be] {
            assert!(TextFormat { encoding, ..gb }
                .encode("\u{feff}body", false)
                .is_err());
            let bytes = TextFormat {
                encoding,
                bom: true,
                ..gb
            }
            .encode("\u{feff}body", false)
            .unwrap();
            assert_eq!(
                Auto.decode(&bytes).unwrap(),
                (Cow::Borrowed("\u{feff}body"), encoding, true)
            );
        }
        let mixed = TextFormat {
            line_ending: "mixed",
            ..gb
        };
        assert!(mixed.encode("a\nb", false).is_err());
        assert_eq!(mixed.encode("a\nb", true).unwrap(), b"a\nb");
        let large = "a".repeat((MAX_BYTES / 2 + 1) as usize);
        assert!(TextFormat {
            encoding: Utf16Be,
            ..gb
        }
        .encode(&large, false)
        .is_err());
    }
}
