//! Parse only the native :name:$DATA suffix. Never interpret a stream as a
//! relative path or decode UTF-16 names lossily.
use std::io;

pub(super) fn named_suffix(name: &[u16]) -> io::Result<Option<&[u16]>> {
    let invalid = || io::Error::other("无法核验附加数据流名称");
    let end = name
        .iter()
        .position(|unit| *unit == 0)
        .ok_or_else(invalid)?;
    let name = &name[..end];
    let data = [58, 36, 68, 65, 84, 65]; // :$DATA
    let body = name
        .strip_prefix(&[58])
        .and_then(|rest| rest.strip_suffix(&data))
        .ok_or_else(invalid)?;
    if body.is_empty() {
        return Ok(None);
    }
    if body.iter().any(|unit| matches!(*unit, 47 | 58 | 92)) {
        return Err(invalid());
    }
    Ok(Some(name))
}

pub(super) fn charge(count: usize, left: &mut u64, size: i64) -> io::Result<u64> {
    let bytes = u64::try_from(size).map_err(io::Error::other)?;
    if count >= 1024 || bytes > *left {
        return Err(io::Error::other(
            "附加数据流超过 1024 项或 256 MiB 核验预算",
        ));
    }
    *left -= bytes;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_stream_suffix_distinguishes_primary_and_never_joins_a_path() {
        let wide = |name: &str| name.encode_utf16().chain([0]).collect::<Vec<_>>();
        assert_eq!(named_suffix(&wide("::$DATA")).unwrap(), None);
        let unicode = wide(":资料. 1:$DATA");
        assert_eq!(
            named_suffix(&unicode).unwrap(),
            Some(&unicode[..unicode.len() - 1])
        );
        for name in [
            "",
            ":",
            ":name",
            "other:$DATA",
            ":../file:$DATA",
            ":a\\b:$DATA",
            ":a:b:$DATA",
            ":n:$INDEX_ALLOCATION",
        ] {
            assert!(named_suffix(&wide(name)).is_err());
        }
        assert!(named_suffix(&unicode[..unicode.len() - 1]).is_err());
    }
    #[test]
    fn stream_budget_refuses_overflow_negative_and_excessive_empty_entries() {
        let mut left = 9;
        assert_eq!(charge(0, &mut left, 8).unwrap(), 8);
        for n in [-1, 2, i64::MAX] {
            assert!(charge(1, &mut left, n).is_err());
        }
        assert_eq!(charge(1023, &mut left, 1).unwrap(), 1);
        assert!(charge(1024, &mut left, 0).is_err());
        assert_eq!(left, 0);
    }
}
