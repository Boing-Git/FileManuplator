//! filemanuplator's engine for a web page. The page (`ui/`) starts this program
//! once per request, inside a worker, with a file system that exists only in
//! the browser's memory: the picked files are in `/in`, and whatever the engine
//! writes to `/out` is the result. The request is the first argument and the
//! answer goes to stdout, both as JSON.

use fm_core::types::{FileContext, PipelineStep, Plugin, Tool};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// Every plugin from FM-Plugins, compiled in by build.rs as (file name, TOML).
mod bundled {
    include!(concat!(env!("OUT_DIR"), "/bundled_plugins.rs"));
}

const LAVENDER: u32 = 0x6750A4;

/// Image formats the engine can write by itself.
const IMAGE_TARGETS: &[&str] = &["png", "jpg", "webp", "gif", "bmp", "tiff"];

#[derive(Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum Request {
    Plugins,
    Scheme {
        id: String,
        dark: bool,
    },
    Swatches {
        dark: bool,
    },
    ImageTargets,
    /// What the desktop app would offer for a file of this name.
    #[serde(rename_all = "camelCase")]
    Routes {
        file_name: String,
        /// The browser's guess, for names without a known extension.
        #[serde(default)]
        mime: String,
    },
    #[serde(rename_all = "camelCase")]
    Process {
        /// The file in `/in` to work on.
        input: String,
        /// Its name as the user knows it, when `input` is a converted copy.
        file_name: String,
        plugin_id: Option<String>,
        target: Option<String>,
        #[serde(default)]
        state: HashMap<String, String>,
    },
    /// Source code and data files as Markdown, for pandoc.
    Fence {
        input: String,
    },
}

fn main() {
    let answer = std::env::args()
        .nth(1)
        .ok_or_else(|| "No request.".to_string())
        .and_then(|text| serde_json::from_str(&text).map_err(|e| format!("Bad request: {e}")))
        .and_then(|request| answer(request, Path::new("/in"), Path::new("/out")));
    println!(
        "{}",
        match answer {
            Ok(value) => json!({ "ok": value }),
            Err(error) => json!({ "error": error }),
        }
    );
}

fn answer(request: Request, in_dir: &Path, out_dir: &Path) -> Result<Value, String> {
    Ok(match request {
        Request::Plugins => json!(plugins()),
        Request::Scheme { id, dark } => {
            let seed = fm_core::theme::seed_for(&id).unwrap_or(LAVENDER);
            let roles: HashMap<_, _> = fm_core::theme::roles(seed, dark).into_iter().collect();
            json!(roles)
        }
        Request::Swatches { dark } => fm_core::theme::PRESETS
            .iter()
            .map(|(id, label, seed)| {
                let primary = fm_core::theme::roles(*seed, dark)
                    .into_iter()
                    .find(|(role, _)| *role == "primary")
                    .map(|(_, hex)| hex);
                json!({ "id": id, "label": label, "primary": primary })
            })
            .collect(),
        Request::ImageTargets => json!(IMAGE_TARGETS),
        Request::Routes { file_name, mime } => routes(&file_name, &mime),
        Request::Process {
            input,
            file_name,
            plugin_id,
            target,
            state,
        } => {
            let (steps, output_name) = match (plugin_id, target) {
                (Some(id), _) => {
                    let plugin = find_plugin(&id)?;
                    let steps = plugin.default_pipeline()?.to_vec();
                    let name = output_name(&plugin, &steps, &file_name);
                    (steps, name)
                }
                (None, Some(target)) if IMAGE_TARGETS.contains(&target.as_str()) => (
                    vec![convert_step()],
                    format!("{}.{target}", stem(&file_name)),
                ),
                _ => return Err("Nothing to run: no plugin or target format given.".into()),
            };
            run(
                &steps,
                &staged(in_dir, &input),
                &out_dir.join(output_name),
                &state,
            )?;
            Value::Null
        }
        Request::Fence { input } => {
            let input = staged(in_dir, &input);
            let text = fm_core::converter::code_as_markdown(&input)?;
            std::fs::write(out_dir.join("wrapped.md"), text).map_err(|e| e.to_string())?;
            Value::Null
        }
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PluginInfo {
    id: &'static str,
    plugin: Option<Plugin>,
    /// Actions that need a desktop program (ffmpeg, ImageMagick, …).
    desktop_only: Vec<String>,
    /// Why the plugin failed to load, if it did.
    problem: Option<String>,
}

fn plugins() -> Vec<PluginInfo> {
    bundled::PLUGINS
        .iter()
        .map(|(id, text)| match fm_core::parser::parse_plugin(text) {
            Ok((plugin, _warnings)) => PluginInfo {
                id,
                desktop_only: fm_core::validate::external_actions(&plugin),
                plugin: Some(plugin),
                problem: None,
            },
            Err(problem) => PluginInfo {
                id,
                plugin: None,
                desktop_only: Vec::new(),
                problem: Some(problem),
            },
        })
        .collect()
}

fn find_plugin(id: &str) -> Result<Plugin, String> {
    let (_, text) = bundled::PLUGINS
        .iter()
        .find(|(file, _)| *file == id)
        .ok_or_else(|| format!("No plugin named '{id}'."))?;
    fm_core::parser::parse_plugin(text).map(|(plugin, _)| plugin)
}

/// The desktop app's routing for a file: which tool converts it, to what, and
/// which plugins take it as a plain conversion target.
fn routes(file_name: &str, browser_mime: &str) -> Value {
    const UNKNOWN: &str = "application/octet-stream";
    let path = Path::new(file_name);
    let mut mime = fm_core::detector::guess_from_extension(path);
    if mime == UNKNOWN && !browser_mime.is_empty() {
        mime = browser_mime.to_string();
    }
    let (route, _) = fm_core::config::resolve_route(&mime, path);
    let plugins: Vec<&str> = bundled::PLUGINS
        .iter()
        .filter(|(_, text)| {
            fm_core::parser::parse_plugin(text).is_ok_and(|(p, _)| {
                p.target.is_some()
                    && p.accepts_mime(&mime)
                    && p.extensions
                        .as_ref()
                        .is_none_or(|exts| exts.iter().any(|e| has_extension(file_name, e)))
                    && !fm_core::validate::needs_its_tab(&p)
            })
        })
        .map(|(id, _)| *id)
        .collect();
    json!({
        "mime": mime,
        "tool": route.as_ref().map(|r| match r.tool {
            Tool::ImageMagick => "magick",
            Tool::Ffmpeg => "ffmpeg",
            Tool::Pandoc => "pandoc",
        }),
        "targets": route.as_ref().map(|r| r.targets.clone()).unwrap_or_default(),
        "pandocFrom": route.as_ref().map(|r| r.pandoc_from.clone()),
        "rawText": route.as_ref().is_some_and(|r| r.raw_text),
        "plugins": plugins,
    })
}

/// `movie.mkv` has `.mkv`, and `movie.mkv.part03` has `.part`.
fn has_extension(name: &str, extension: &str) -> bool {
    let dotted = format!(".{}", extension.trim_start_matches('.'));
    name.rfind(&dotted)
        .is_some_and(|i| name[i + dotted.len()..].chars().all(|c| c.is_ascii_digit()))
}

fn output_name(plugin: &Plugin, steps: &[PipelineStep], file_name: &str) -> String {
    // Parts go back to the name they were split from.
    if steps.iter().any(|s| s.action == "join_bytes")
        && let Some((base, _)) = file_name.rsplit_once(".part")
    {
        return fm_core::engine::safe_file_name(base);
    }
    let name = fm_core::engine::safe_file_name(&plugin.output_name(file_name));
    // A picture opened by the browser (HEIC, AVIF) comes out as one we can write.
    let writes_image = steps.iter().any(|s| s.action == "export_image");
    let known = Path::new(&name)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .is_some_and(|e| IMAGE_TARGETS.contains(&e.as_str()) || e == "jpeg" || e == "tif");
    if writes_image && !known {
        return format!("{}.jpg", stem(&name));
    }
    name
}

fn stem(name: &str) -> String {
    Path::new(name)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "converted".into())
}

fn staged(in_dir: &Path, name: &str) -> PathBuf {
    in_dir.join(fm_core::engine::safe_file_name(name))
}

/// A one-step pipeline that re-encodes an image in its output's format.
fn convert_step() -> PipelineStep {
    PipelineStep {
        step: 1,
        action: "export_image".into(),
        target_file: Some("{file.path}".into()),
        output_file: Some("{output.path}".into()),
        ..Default::default()
    }
}

fn run(
    steps: &[PipelineStep],
    input: &Path,
    output: &Path,
    state: &HashMap<String, String>,
) -> Result<(), String> {
    let mime = fm_core::detector::detect_mime_type(input);
    let ctx = FileContext::from_paths(input, output, &mime);
    fm_core::engine::execute_pipeline(steps, &ctx, state)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dirs(name: &str) -> (PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("fm_web_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let dirs = (root.join("in"), root.join("out"));
        std::fs::create_dir_all(&dirs.0).unwrap();
        std::fs::create_dir_all(&dirs.1).unwrap();
        dirs
    }

    fn has_plugins() -> bool {
        !bundled::PLUGINS.is_empty()
    }

    #[test]
    fn bundled_plugins_load() {
        for info in plugins() {
            assert!(info.problem.is_none(), "{}: {:?}", info.id, info.problem);
        }
    }

    #[test]
    fn routes_match_the_desktop_table() {
        let md = routes("notes.md", "");
        assert_eq!(md["tool"], "pandoc");
        assert_eq!(md["rawText"], false);
        let py = routes("tool.py", "");
        assert_eq!(py["rawText"], true);
        assert_eq!(routes("clip.mp4", "")["tool"], "ffmpeg");
        // No known extension: the browser's word counts.
        assert_eq!(routes("photo", "image/png")["tool"], "magick");
    }

    #[test]
    fn parts_are_recognised_with_and_without_a_number() {
        assert!(has_extension("movie.mkv.part03", ".part"));
        assert!(has_extension("movie.mkv.part", ".part"));
        assert!(!has_extension("movie.particle.mkv", ".part"));
    }

    #[test]
    fn a_split_file_joins_back_to_itself() {
        if !has_plugins() {
            return;
        }
        let (in_dir, out_dir) = dirs("join");
        std::fs::write(in_dir.join("a b.bin.part00"), b"hello ").unwrap();
        std::fs::write(in_dir.join("a b.bin.part01"), b"world").unwrap();
        let request = json!({
            "cmd": "process", "input": "a b.bin.part00", "fileName": "a b.bin.part00",
            "pluginId": "discord_join.toml",
        });
        answer(serde_json::from_value(request).unwrap(), &in_dir, &out_dir).unwrap();
        assert_eq!(
            std::fs::read(out_dir.join("a b.bin")).unwrap(),
            b"hello world"
        );
    }

    #[test]
    fn photoforge_gives_a_heic_photo_a_format_it_can_write() {
        if !has_plugins() {
            return;
        }
        let plugin = find_plugin("photoforge.toml").unwrap();
        let steps = plugin.default_pipeline().unwrap().to_vec();
        assert_eq!(output_name(&plugin, &steps, "IMG_1.HEIC"), "IMG_1.jpg");
        assert_eq!(output_name(&plugin, &steps, "IMG_1.png"), "IMG_1.png");
    }
}
