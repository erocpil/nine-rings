use cross_remote::{serve, Configuration};
use std::{io, path::PathBuf};

fn configuration() -> io::Result<Configuration> {
    let mut args = std::env::args_os().skip(1);
    match (args.next().as_deref(), args.next()) {
        (Some(command), None) if command == "--stdio" => {
            let directory = std::env::var_os("XDG_CONFIG_HOME")
                .filter(|path| !path.is_empty())
                .map(PathBuf::from)
                .or_else(|| {
                    std::env::var_os("HOME").map(|path| PathBuf::from(path).join(".config"))
                })
                .ok_or_else(|| io::Error::other("Cannot locate the Cross server configuration."))?;
            let input =
                std::fs::File::open(directory.join("cross/remote-root.json")).or_else(|error| {
                    if error.kind() == io::ErrorKind::NotFound {
                        std::fs::File::open(directory.join("file-workbench/remote-root.json"))
                    } else {
                        Err(error)
                    }
                })?;
            serde_json::from_reader(input).map_err(io::Error::other)
        }
        (Some(command), Some(directory)) if command == "--root" => {
            let read_only = match args.next().as_deref() {
                None => false,
                Some(flag) if flag == "--read-only" => true,
                _ => return Err(usage()),
            };
            if args.next().is_some() {
                return Err(usage());
            }
            Ok(Configuration {
                directory: directory.into(),
                read_only,
            })
        }
        _ => Err(usage()),
    }
}

fn usage() -> io::Error {
    io::Error::other("Usage: cross-files-server --stdio | --root DIRECTORY [--read-only]")
}

fn main() -> io::Result<()> {
    serve(configuration()?, io::stdin().lock(), io::stdout().lock())
}
