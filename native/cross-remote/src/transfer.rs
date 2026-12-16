//! A copy runs on the client. Only the peer connected to the selected endpoint
//! handles its chunks; bytes and staging handles are never sent to the webview.
use base64::{engine::general_purpose::STANDARD, Engine};
use nine_rings_file_host::file_core::{
    transfer::{self, Incoming, Review, Revision, CHUNK, UNKNOWN},
    ScopedDirectory,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Operation {
    Scan {
        node: String,
    },
    Missing {
        base: String,
        identity: String,
        relative: String,
    },
    Retire {
        request: transfer::retire::Removal,
    },
    Directory {
        node: String,
    },
    CreateDirectory {
        node: String,
        parent: String,
    },
    Inspect {
        node: String,
    },
    Read {
        node: String,
        expected: Review,
        offset: u64,
    },
    Begin {
        id: String,
        node: String,
        expected: Review,
        source: Revision,
    },
    Append {
        id: String,
        offset: u64,
        bytes: String,
    },
    Publish {
        id: String,
    },
    Abort {
        id: String,
    },
}

#[derive(Default)]
pub struct Receiver(Option<(String, Incoming)>);
impl Receiver {
    pub fn apply(
        &mut self,
        scope: &ScopedDirectory,
        read_only: bool,
        operation: Operation,
    ) -> Result<Value, String> {
        use Operation::*;
        match operation {
            Scan { node } => Ok(json!(transfer::inventory::scan(scope, &node)?)),
            Directory { node } => Ok(json!(transfer::inventory::directory(scope, &node)?)),
            Missing {
                base,
                identity,
                relative,
            } => {
                transfer::retire::missing(scope, &base, &identity, &relative)?;
                Ok(json!(true))
            }
            Inspect { node } => Ok(json!(transfer::inspect(scope, &node)?)),
            Read {
                node,
                expected,
                offset,
            } => Ok(json!(
                STANDARD.encode(transfer::read_chunk(scope, &node, &expected, offset)?)
            )),
            _ if read_only => Err("远程目录为只读。".into()),
            Retire { request } => Ok(json!(transfer::retire::retire(scope, &request)?)),
            CreateDirectory { node, parent } => {
                Ok(json!(transfer::inventory::create(scope, &node, &parent)?))
            }
            Begin {
                id,
                node,
                expected,
                source,
            } => {
                if id.is_empty() || id.len() > 128 || self.0.is_some() {
                    return Err("接收端正忙或传输编号无效。".into());
                }
                self.0 = Some((id, Incoming::begin(scope, node, expected, source)?));
                Ok(Value::Null)
            }
            Append { id, offset, bytes } => {
                let (_, incoming) = self
                    .0
                    .as_mut()
                    .filter(|(key, _)| *key == id)
                    .ok_or("传输会话已失效。")?;
                if bytes.len() > CHUNK.div_ceil(3) * 4 {
                    return Err("传输分段过大。".into());
                }
                incoming.append(
                    offset,
                    &STANDARD.decode(bytes).map_err(|_| "无效的传输分段。")?,
                )?;
                Ok(Value::Null)
            }
            Publish { id } => {
                let (_, incoming) = self
                    .0
                    .take_if(|(key, _)| *key == id)
                    .ok_or("传输会话已失效。")?;
                Ok(json!(incoming.publish(scope)?))
            }
            Abort { id } => {
                self.0.take_if(|(key, _)| *key == id);
                Ok(Value::Null)
            }
        }
    }
}

pub trait Endpoint {
    fn send(&mut self, request: Operation) -> Result<Value, String>;
    fn inspect(&mut self, node: &str) -> Result<Review, String> {
        serde_json::from_value(self.send(Operation::Inspect { node: node.into() })?)
            .map_err(|_| "无法核对传输版本，请检查服务版本。".to_owned())
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Plan {
    pub source: Review,
    pub target: Review,
}

pub fn review(
    source: &mut impl Endpoint,
    target: &mut impl Endpoint,
    from: &str,
    to: &str,
) -> Result<Plan, String> {
    let source = source.inspect(from)?;
    if source.file.is_none() {
        return Err("来源文件不存在。".into());
    }
    let target = target.inspect(to)?;
    if target.file.is_some() {
        return Err("目标存在同名文件，请核对差异。".into());
    }
    Ok(Plan { source, target })
}

pub struct Copy<'a> {
    pub id: &'a str,
    pub from: &'a str,
    pub to: &'a str,
    pub plan: &'a Plan,
}

impl Copy<'_> {
    pub fn run(
        &self,
        source: &mut impl Endpoint,
        target: &mut impl Endpoint,
        mut progress: impl FnMut(u64) -> Result<(), String>,
    ) -> Result<Review, String> {
        use Operation::*;
        let expected = self.plan.source.file.as_ref().ok_or("未核验来源。")?;
        progress(0)?;
        if source.inspect(self.from)? != self.plan.source {
            return Err("来源文件在预览后已变化，请重新比较。".into());
        }
        target.send(Begin {
            id: self.id.into(),
            node: self.to.into(),
            expected: self.plan.target.clone(),
            source: expected.clone(),
        })?;
        let result = (|| {
            let mut offset = 0;
            while offset < expected.size {
                progress(offset)?;
                let bytes = source.send(Read {
                    node: self.from.into(),
                    expected: self.plan.source.clone(),
                    offset,
                })?;
                let Value::String(bytes) = bytes else {
                    return Err("传输分段格式错误。".to_owned());
                };
                let count = (expected.size - offset).min(CHUNK as u64);
                if bytes.len() as u64 != count.div_ceil(3) * 4 {
                    return Err("传输分段长度不符。".into());
                }
                target.send(Append {
                    id: self.id.into(),
                    offset,
                    bytes,
                })?;
                offset += count;
            }
            if source.inspect(self.from)? != self.plan.source {
                return Err("传输期间来源文件已变化，请重新比较。".into());
            }
            progress(offset)?;
            match target.send(Publish { id: self.id.into() }) {
                Ok(value) => {
                    if let Ok(receipt) = serde_json::from_value::<Review>(value) {
                        if self.matches(&receipt) {
                            return Ok(receipt);
                        }
                    }
                }
                Err(error) if !error.starts_with(UNKNOWN) => return Err(error),
                Err(_) => (),
            }
            // Never replay publication. A dropped acknowledgement may be
            // reconciled only by reading the same parent and the full digest.
            if let Ok(receipt) = target.inspect(self.to) {
                if self.matches(&receipt) {
                    return Ok(receipt);
                }
            }
            Err(format!(
                "{UNKNOWN} 未收到有效回执，请重新连接并核对目标文件。"
            ))
        })();
        if result.is_err() {
            let _ = target.send(Abort { id: self.id.into() });
        }
        result
    }

    fn matches(&self, receipt: &Review) -> bool {
        receipt.parent == self.plan.target.parent
            && receipt
                .file
                .as_ref()
                .zip(self.plan.source.file.as_ref())
                .is_some_and(|(a, b)| a.size == b.size && a.digest == b.digest)
    }
}
