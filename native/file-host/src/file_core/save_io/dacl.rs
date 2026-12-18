//! ReplaceFileW can upgrade a legacy, unprotected DACL to automatic
//! inheritance. Compare the displaced file and all preflight reads exactly.
//! Only the new target may contain a second, inherited copy of the original
//! allow list. Do not sort, deduplicate arbitrary ACEs or discard control bits.
pub(super) fn matches_published(before: Option<&[u32]>, after: Option<&[u32]>) -> bool {
    if before == after {
        return true;
    }
    let (Some(old), Some(new)) = (before, after) else {
        return false;
    };
    // Self-relative SECURITY_DESCRIPTOR, DACL only. Little-endian DWORDs:
    // revision/control, owner, group, SACL, DACL offset; then ACL header.
    const LEGACY: u32 = 0x8004_0001;
    const AUTO_INHERITED: u32 = 0x0400_0000;
    const INHERITED_ACE: u32 = 0x1000;
    let [LEGACY, 0, 0, 0, 20, old_acl, count, entries @ ..] = old else {
        return false;
    };
    let [control, 0, 0, 0, 20, new_acl, new_count, rest @ ..] = new else {
        return false;
    };
    if *control != LEGACY | AUTO_INHERITED
        || *count == 0
        || *count > u16::MAX as u32 / 2
        || *new_count != count * 2
        || old_acl & 0xffff != 2
        || new_acl & 0xffff != 2
        || (old_acl >> 16) as usize != 8 + entries.len() * 4
        || (new_acl >> 16) as usize != 8 + rest.len() * 4
    {
        return false;
    }
    let Some(inherited) = rest.strip_prefix(entries) else {
        return false;
    };
    if inherited.len() != entries.len() {
        return false;
    }
    let mut offset = 0;
    for _ in 0..*count {
        let Some(&header) = entries.get(offset) else {
            return false;
        };
        // Only ordinary ACCESS_ALLOWED_ACE entries without flags. Check
        // complete mask and SID bytes in place, including their order.
        let bytes = (header >> 16) as usize;
        if header & 0xffff != 0 || bytes < 16 || !bytes.is_multiple_of(4) {
            return false;
        }
        let end = offset + bytes / 4;
        if end > entries.len()
            || inherited[offset] != header | INHERITED_ACE
            || entries[offset + 1..end] != inherited[offset + 1..end]
        {
            return false;
        }
        offset = end;
    }
    offset == entries.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_exact_inherited_copies_of_plain_allows_are_equivalent_after_replace() {
        let old = [
            0x8004_0001,
            0,
            0,
            0,
            20,
            0x300002,
            2,
            0x140000,
            2032127,
            257,
            83886080,
            18,
            0x140000,
            1179785,
            257,
            83886080,
            19,
        ];
        let mut new = vec![0x8404_0001, 0, 0, 0, 20, 0x580002, 4];
        new.extend(&old[7..]);
        new.extend(&old[7..]);
        new[17] |= 0x1000;
        new[22] |= 0x1000;
        let check = |a: &[u32], b: &[u32]| matches_published(Some(a), Some(b));
        assert!(matches_published(None, None));
        assert!(!matches_published(None, Some(&new)));
        assert!(check(&old, &old));
        assert!(check(&old, &new));
        assert!(!check(&new, &old));
        for i in 0..new.len() {
            let mut changed = new.clone();
            changed[i] ^= 1;
            assert!(!check(&old, &changed), "word {i}");
            assert!(!check(&old, &new[..i]));
        }
        for i in 0..old.len() {
            assert!(!check(&old[..i], &new));
        }
        for invalid in [0x140001, 0x141000, 0x10000, 0x130000, 0xfc0000] {
            let mut invalid_old = old;
            invalid_old[7] = invalid;
            let mut changed = new.clone();
            changed[7] = invalid;
            changed[17] = invalid | 0x1000;
            assert!(!check(&invalid_old, &changed));
        }
    }
}
