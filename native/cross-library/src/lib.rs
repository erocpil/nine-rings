//! Cross-only local Markdown storage. No file grants, window handles or
//! dependencies on the Nine Rings application database.
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::{
    fmt,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const APPLICATION: i32 = i32::from_be_bytes(*b"CRLB");
const SCHEMA: i32 = 1;
pub const MAX_SOURCE_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_TITLE_CHARS: usize = 256;
// Limit one reviewed import, not the number of documents in the library.
pub const MAX_IMPORT_ENTRIES: usize = 50_000;
pub const MAX_IMPORT_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug)]
pub enum Error {
    Sql(rusqlite::Error),
    Invalid(&'static str),
    Changed,
    Missing,
}
impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        Self::Sql(error)
    }
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Sql(cause) => write!(f, "文档库访问失败：{cause}"),
            Self::Invalid(reason) => f.write_str(reason),
            Self::Changed => f.write_str("文档版本已变化，操作未写入。请保留当前内容并重新核对。"),
            Self::Missing => f.write_str("文档库中找不到此文档。"),
        }
    }
}
impl std::error::Error for Error {}
type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    pub parent_id: Option<String>,
    pub title: String,
    pub created_ms: i64,
    pub modified_ms: i64,
    pub size: usize,
    pub has_draft: bool,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub source: String,
    pub draft: Option<String>,
    #[serde(flatten)]
    pub stamp: Stamp,
}
/// The content revision only changes on a save. Every write, including
/// draft cleanup, must compare the separate monotonically increasing version.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Stamp {
    pub version: i64,
    pub revision: i64,
    pub modified_ms: i64,
}
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Change {
    Checkpoint { source: String },
    Save { source: String },
    DiscardDraft,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewDocument {
    /// An earlier row in the same import, never a database key from outside.
    pub parent_index: Option<usize>,
    pub title: String,
    pub source: String,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
fn title_text(title: &str) -> Result<&str> {
    let title = title.trim();
    if title.is_empty()
        || title.chars().count() > MAX_TITLE_CHARS
        || title.chars().any(char::is_control)
    {
        return Err(Error::Invalid("标题应为 1 至 256 个字符的单行文字。"));
    }
    Ok(title)
}
fn check_source(source: &str) -> Result<()> {
    if source.len() > MAX_SOURCE_BYTES || source.contains('\0') {
        return Err(Error::Invalid("Markdown 正文不能超过 4 MiB 或包含空字符。"));
    }
    Ok(())
}
pub fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

const ENTRY_COLUMNS: &str = "id,parent_id,title,created_ms,modified_ms,size,has_draft";

pub struct Library(Connection);
impl Library {
    pub fn open(path: &Path) -> Result<Self> {
        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW
            | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let mut db = Connection::open_with_flags(path, flags)?;
        db.busy_timeout(Duration::from_secs(3))?;
        db.execute_batch(
            "PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;",
        )?;
        if !Self::schema_ready(&db)? {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            // Two first-open requests can be queued on different worker threads.
            if !Self::schema_ready(&tx)? {
                tx.execute_batch(include_str!("schema.sql"))?;
                tx.pragma_update(None, "application_id", APPLICATION)?;
                tx.pragma_update(None, "user_version", SCHEMA)?;
            }
            tx.commit()?;
        }
        Ok(Self(db))
    }
    fn schema_ready(db: &Connection) -> Result<bool> {
        let (app, version, populated): (i32, i32, bool) = db.query_row(
            "SELECT application_id, user_version, EXISTS(SELECT 1 FROM sqlite_schema)
             FROM pragma_application_id, pragma_user_version",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        match (app, version, populated) {
            (0, 0, false) => Ok(false),
            (APPLICATION, SCHEMA, true) => Ok(true),
            _ => Err(Error::Invalid("文档库标识或格式版本不兼容，已保留原文件。")),
        }
    }
    pub fn list(&self) -> Result<Vec<Entry>> {
        let mut query = self.0.prepare(&format!(
            "SELECT {ENTRY_COLUMNS} FROM documents ORDER BY position"
        ))?;
        let rows = query.query_map([], read_entry)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
    pub fn entry(&self, id: &str) -> Result<Option<Entry>> {
        Ok(self
            .0
            .query_row(
                &format!("SELECT {ENTRY_COLUMNS} FROM documents WHERE id=?1"),
                [id],
                read_entry,
            )
            .optional()?)
    }
    /// Literal, Unicode-aware search. Stream one row at a time and only
    /// return matching identities to the tree, never the contents or drafts.
    pub fn search(&self, query: &str) -> Result<Vec<String>> {
        let query = query.trim().to_lowercase();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let mut stmt = self.0.prepare("SELECT d.id, d.title, b.source FROM documents d JOIN bodies b USING(id) ORDER BY d.position")?;
        let mut rows = stmt.query([])?;
        let mut ids = Vec::new();
        while let Some(row) = rows.next()? {
            if row
                .get_ref(1)?
                .as_str()
                .map_err(|_| Error::Invalid("文档标题无效"))?
                .to_lowercase()
                .contains(&query)
                || row
                    .get_ref(2)?
                    .as_str()
                    .map_err(|_| Error::Invalid("文档正文无效"))?
                    .to_lowercase()
                    .contains(&query)
            {
                ids.push(row.get(0)?);
            }
        }
        Ok(ids)
    }
    pub fn create(&mut self, parent: Option<&str>, title: &str) -> Result<Entry> {
        let rows = [NewDocument {
            parent_index: None,
            title: title.into(),
            source: String::new(),
        }];
        let ids = self.insert_batch(parent, &rows)?;
        self.entry(&ids[0])?.ok_or(Error::Missing)
    }
    /// Assign fresh IDs and commit the complete hierarchy or none of it.
    pub fn insert_batch(
        &mut self,
        parent: Option<&str>,
        documents: &[NewDocument],
    ) -> Result<Vec<String>> {
        if documents.is_empty() {
            return Err(Error::Invalid("没有可导入的文档。"));
        }
        if documents.len() > MAX_IMPORT_ENTRIES {
            return Err(Error::Invalid("一次最多导入 50,000 个文档和目录节点。"));
        }
        let mut remaining = MAX_IMPORT_BYTES;
        for doc in documents {
            remaining = remaining
                .checked_sub(doc.title.len())
                .and_then(|bytes| bytes.checked_sub(doc.source.len()))
                .ok_or(Error::Invalid("一次导入的标题和正文不能超过 64 MiB。"))?;
        }
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(parent) = parent {
            require_entry(&tx, parent)?;
        }
        let mut ids: Vec<String> = Vec::with_capacity(documents.len());
        let now = now_ms();
        {
            let mut entry = tx.prepare("INSERT INTO documents(id,parent_id,title,created_ms,modified_ms,size) VALUES(?1,?2,?3,?4,?4,?5)")?;
            let mut body = tx.prepare("INSERT INTO bodies(id,source) VALUES(?1,?2)")?;
            for doc in documents {
                let title = title_text(&doc.title)?;
                check_source(&doc.source)?;
                let target = match doc.parent_index {
                    Some(index) => Some(
                        ids.get(index)
                            .ok_or(Error::Invalid("导入文档的父级顺序无效。"))?
                            .as_str(),
                    ),
                    None => parent,
                };
                let id = Uuid::new_v4().simple().to_string();
                entry.execute(params![id, target, title, now, doc.source.len()])?;
                body.execute(params![id, doc.source])?;
                ids.push(id);
            }
        }
        tx.commit()?;
        Ok(ids)
    }
    pub fn read(&self, id: &str) -> Result<Document> {
        self.0.query_row("SELECT b.source,b.draft,b.version,b.revision,d.modified_ms FROM bodies b JOIN documents d USING(id) WHERE id=?1", [id], |row| {
            Ok(Document{ source:row.get(0)?, draft:row.get(1)?, stamp:Stamp{version:row.get(2)?, revision:row.get(3)?,modified_ms:row.get(4)?} })
        }).optional()?.ok_or(Error::Missing)
    }
    pub fn write(&mut self, id: &str, expected_version: i64, change: Change) -> Result<Stamp> {
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (count, saved_size) = match change {
            Change::Save { source } => {
                check_source(&source)?;
                let count = tx.execute(
                    "UPDATE bodies SET version=version+1, revision=revision+1, source=?3, draft=NULL
                     WHERE id=?1 AND version=?2",
                    params![id, expected_version, source],
                )?;
                (count, Some(source.len()))
            }
            Change::Checkpoint { source } => {
                check_source(&source)?;
                let count = tx.execute(
                    "UPDATE bodies SET version=version+1, draft=NULLIF(?3,source)
                     WHERE id=?1 AND version=?2",
                    params![id, expected_version, source],
                )?;
                (count, None)
            }
            Change::DiscardDraft => (
                tx.execute(
                    "UPDATE bodies SET version=version+1, draft=NULL WHERE id=?1 AND version=?2",
                    params![id, expected_version],
                )?,
                None,
            ),
        };
        if count != 1 {
            return Err(Error::Changed);
        }
        if let Some(size) = saved_size {
            tx.execute(
                "UPDATE documents SET modified_ms=?2, size=?3, has_draft=0 WHERE id=?1",
                params![id, now_ms(), size],
            )?;
        } else {
            tx.execute(
                "UPDATE documents SET has_draft=(SELECT draft IS NOT NULL FROM bodies WHERE id=?1)
                 WHERE id=?1",
                [id],
            )?;
        }
        let stamp = tx.query_row(
            "SELECT b.version, b.revision, d.modified_ms
             FROM bodies b JOIN documents d USING(id) WHERE id=?1",
            [id],
            |row| {
                Ok(Stamp {
                    version: row.get(0)?,
                    revision: row.get(1)?,
                    modified_ms: row.get(2)?,
                })
            },
        )?;
        tx.commit()?;
        Ok(stamp)
    }
}

fn require_entry(db: &Connection, id: &str) -> Result<()> {
    if !db.query_row(
        "SELECT EXISTS(SELECT 1 FROM documents WHERE id=?1)",
        [id],
        |row| row.get::<_, bool>(0),
    )? {
        return Err(Error::Missing);
    }
    Ok(())
}
fn read_entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<Entry> {
    Ok(Entry {
        id: row.get(0)?,
        parent_id: row.get(1)?,
        title: row.get(2)?,
        created_ms: row.get(3)?,
        modified_ms: row.get(4)?,
        size: row.get(5)?,
        has_draft: row.get(6)?,
    })
}
