mod backend_http;
mod process;

use serde::Serialize;
use std::fs::OpenOptions;
use std::io::{self, Read};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, RunEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

const PORT: u16 = 17890;
const HOST: &str = "127.0.0.1";

struct AppState {
    data_dir: PathBuf,
    version: String,
    children: Mutex<Vec<Child>>,
    job: Mutex<Option<process::JobHandle>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DesktopInfo {
    api_base: String,
    data_dir: String,
    version: String,
    port: u16,
}

#[tauri::command]
fn desktop_info(state: tauri::State<'_, AppState>) -> DesktopInfo {
    DesktopInfo {
        api_base: format!("http://localhost:{}", PORT),
        data_dir: state.data_dir.display().to_string(),
        version: state.version.clone(),
        port: PORT,
    }
}

#[tauri::command(rename_all = "camelCase")]
async fn import_paths(
    project_id: String,
    paths: Vec<String>,
    group: Option<String>,
    idempotency_key: Option<String>,
) -> Result<serde_json::Value, String> {
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    let key = idempotency_key.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    tauri::async_runtime::spawn_blocking(move || {
        backend_http::import_files(
            PORT,
            &project_id,
            &paths,
            group.as_deref().unwrap_or("桌面导入"),
            &key,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

fn dev_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Tauri returns extended-length paths on Windows. Java's launcher cannot open a
/// `\\?\` path passed to `-jar`, and Python's venv discovery is also happier with
/// a normal path.
fn plain(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path
    }
}

fn first_existing(candidates: Vec<PathBuf>, label: &str) -> Result<PathBuf, String> {
    candidates
        .into_iter()
        .map(plain)
        .find(|path| path.is_file())
        .ok_or_else(|| format!("缺少{label}，安装包可能不完整。"))
}

fn resolve_jar(app: &AppHandle) -> Result<PathBuf, String> {
    let resource = app.path().resource_dir().map_err(|error| error.to_string())?;
    first_existing(
        vec![
            resource.join("backend/studio-backend-0.1.0.jar"),
            dev_root().join("backend/target/studio-backend-0.1.0.jar"),
        ],
        "后端运行包",
    )
}

fn resolve_worker(app: &AppHandle) -> Result<PathBuf, String> {
    let resource = app.path().resource_dir().map_err(|error| error.to_string())?;
    let candidates = vec![resource.join("worker"), dev_root().join("worker")];
    candidates
        .into_iter()
        .map(plain)
        .find(|path| path.join("studio_worker/__main__.py").is_file())
        .ok_or_else(|| "缺少图像引擎文件，安装包可能不完整。".to_string())
}

fn resolve_python(app: &AppHandle) -> PathBuf {
    let resource = app
        .path()
        .resource_dir()
        .map(|path| path.join("runtime/python/python.exe"))
        .unwrap_or_default();
    let candidates = vec![
        resource,
        dev_root().join(".runtime/python/cpython-3.12-windows-x86_64-none/python.exe"),
        dev_root().join(".venv/Scripts/python.exe"),
    ];
    candidates
        .into_iter()
        .map(plain)
        .find(|path| path.is_file())
        .unwrap_or_else(|| PathBuf::from("python"))
}

fn resolve_java(app: &AppHandle) -> PathBuf {
    let bundled = app
        .path()
        .resource_dir()
        .map(|path| path.join("runtime/jre/bin/java.exe"))
        .unwrap_or_default();
    let bundled = plain(bundled);
    if bundled.is_file() {
        bundled
    } else {
        PathBuf::from("java")
    }
}

fn tail_log(path: &Path, max_chars: usize) -> String {
    let mut value = String::new();
    if let Ok(mut file) = std::fs::File::open(path) {
        let _ = file.read_to_string(&mut value);
    }
    let trimmed = value.trim();
    if trimmed.len() <= max_chars {
        return trimmed.to_string();
    }
    let start = trimmed.len() - max_chars;
    format!("…{}", &trimmed[start..])
}

fn start_services(app: &AppHandle, data_dir: &Path) -> Result<(), String> {
    let jar = resolve_jar(app)?;
    let worker_dir = resolve_worker(app)?;
    let python = resolve_python(app);
    let java = resolve_java(app);

    TcpListener::bind((HOST, PORT))
        .map_err(|_| format!("本机端口 {} 已被占用。请关闭占用该端口的程序后重试。", PORT))?;

    let log_dir = data_dir
        .parent()
        .map(|path| path.join("logs"))
        .unwrap_or_else(|| data_dir.to_path_buf());
    std::fs::create_dir_all(&log_dir).map_err(|error| error.to_string())?;
    let backend_log = log_dir.join("backend.log");
    let worker_log = log_dir.join("worker.log");
    let backend_out = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&backend_log)
        .map_err(|error| error.to_string())?;
    let backend_err = backend_out.try_clone().map_err(|error| error.to_string())?;

    let token = uuid::Uuid::new_v4().simple().to_string();
    let api_url = format!("http://{}:{}", HOST, PORT);
    let job = process::JobHandle::new().map_err(|error| format!("无法创建进程守护：{error}"))?;

    let mut java_command = Command::new(&java);
    java_command
        .arg("-Xms64m")
        .arg("-Xmx2g")
        .arg("-Dfile.encoding=UTF-8")
        .arg("-jar")
        .arg(&jar)
        .arg(format!("--server.port={}", PORT))
        .arg(format!("--server.address={}", HOST))
        .env("STUDIO_DATA_DIR", data_dir)
        .env("STUDIO_WORKER_TOKEN", &token)
        .env("STUDIO_API_URL", &api_url)
        .stdin(Stdio::null())
        .stdout(Stdio::from(backend_out))
        .stderr(Stdio::from(backend_err))
        .current_dir(jar.parent().unwrap_or(data_dir));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        java_command.creation_flags(0x08000000);
    }
    let mut java_child = java_command
        .spawn()
        .map_err(|error| format!("无法启动本机 Java 服务：{error}。请确认安装包中的运行时完整。"))?;
    let _ = job.assign(&java_child);

    let deadline = Instant::now() + Duration::from_secs(120);
    let mut ready = false;
    while Instant::now() < deadline {
        if backend_http::healthy(PORT) {
            ready = true;
            break;
        }
        if let Ok(Some(status)) = java_child.try_wait() {
            let detail = tail_log(&backend_log, 2000);
            process::terminate_tree(java_child.id());
            return Err(format!(
                "本机服务启动后立即退出（{}）。\n{}",
                status,
                if detail.is_empty() { "后端日志为空。" } else { &detail }
            ));
        }
        std::thread::sleep(Duration::from_millis(350));
    }
    if !ready {
        process::terminate_tree(java_child.id());
        let detail = tail_log(&backend_log, 2000);
        return Err(format!(
            "本机服务在 120 秒内没有就绪。\n{}",
            if detail.is_empty() { "后端日志为空。" } else { &detail }
        ));
    }

    let worker_out = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&worker_log)
        .map_err(|error| error.to_string())?;
    let worker_err = worker_out.try_clone().map_err(|error| error.to_string())?;
    let mut worker_command = Command::new(&python);
    worker_command
        .args(["-m", "studio_worker"])
        .env_remove("PYTHONHOME")
        .env("PYTHONPATH", &worker_dir)
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .env("PYTHONPYCACHEPREFIX", data_dir.join("cache/pycache"))
        .env("STUDIO_DATA_DIR", data_dir)
        .env("STUDIO_WORKER_TOKEN", &token)
        .env("STUDIO_API_URL", &api_url)
        .stdin(Stdio::null())
        .stdout(Stdio::from(worker_out))
        .stderr(Stdio::from(worker_err))
        .current_dir(&worker_dir);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        worker_command.creation_flags(0x08000000);
    }
    let worker_child = worker_command
        .spawn()
        .map_err(|error| format!("无法启动本机图像引擎：{error}"))?;
    let _ = job.assign(&worker_child);

    let state = app.state::<AppState>();
    {
        let mut children = state
            .children
            .lock()
            .map_err(|_| "进程表已损坏".to_string())?;
        children.push(java_child);
        children.push(worker_child);
    }
    *state.job.lock().map_err(|_| "进程守护已损坏".to_string())? = Some(job);
    Ok(())
}

fn monitor(app: AppHandle) {
    loop {
        std::thread::sleep(Duration::from_secs(2));
        let exited = {
            let state = app.state::<AppState>();
            let mut children = match state.children.lock() {
                Ok(children) => children,
                Err(_) => return,
            };
            children
                .first_mut()
                .and_then(|child| child.try_wait().ok().flatten())
        };
        if let Some(status) = exited {
            let _ = app
                .dialog()
                .message(format!(
                    "本机图像服务已停止（{}）。请重新启动数码蛋挞；已保存的项目和编辑记录不会丢失。",
                    status
                ))
                .title("数码蛋挞服务已停止")
                .kind(MessageDialogKind::Error)
                .blocking_show();
            app.exit(1);
            return;
        }
    }
}

fn cleanup(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        let pids: Vec<u32> = state
            .children
            .lock()
            .map(|children| children.iter().map(Child::id).collect())
            .unwrap_or_default();
        for pid in pids {
            process::terminate_tree(pid);
        }
        if let Ok(mut job) = state.job.lock() {
            *job = None;
        }
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![desktop_info, import_paths])
        .setup(|app| {
            let data_dir = app
                .path()
                .app_local_data_dir()
                .map_err(|error| io::Error::new(io::ErrorKind::Other, error.to_string()))?
                .join("data");
            let data_dir = plain(data_dir);
            std::fs::create_dir_all(&data_dir)?;
            let version = app.package_info().version.to_string();
            app.manage(AppState {
                data_dir: data_dir.clone(),
                version,
                children: Mutex::new(Vec::new()),
                job: Mutex::new(None),
            });

            tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("splash.html".into()),
            )
            .title("数码蛋挞")
            .inner_size(1440.0, 920.0)
            .min_inner_size(1080.0, 700.0)
            .resizable(true)
            .center()
            .build()?;

            let handle = app.handle().clone();
            std::thread::spawn(move || match start_services(&handle, &data_dir) {
                Ok(()) => {
                    if let Some(window) = handle.get_webview_window("main") {
                        match tauri::Url::parse(&format!("http://localhost:{}/", PORT)) {
                            Ok(url) => {
                                if let Err(error) = window.navigate(url) {
                                    let _ = handle
                                        .dialog()
                                        .message(format!("无法打开工作界面：{error}"))
                                        .title("数码蛋挞启动失败")
                                        .kind(MessageDialogKind::Error)
                                        .blocking_show();
                                    handle.exit(1);
                                    return;
                                }
                            }
                            Err(error) => {
                                let _ = handle
                                    .dialog()
                                    .message(format!("工作界面地址无效：{error}"))
                                    .title("数码蛋挞启动失败")
                                    .kind(MessageDialogKind::Error)
                                    .blocking_show();
                                handle.exit(1);
                                return;
                            }
                        }
                    }
                    monitor(handle);
                }
                Err(error) => {
                    let _ = handle
                        .dialog()
                        .message(format!(
                            "无法启动本机服务。\n\n{}\n\n日志目录：{}",
                            error,
                            data_dir
                                .parent()
                                .map(|path| path.join("logs").display().to_string())
                                .unwrap_or_default()
                        ))
                        .title("数码蛋挞启动失败")
                        .kind(MessageDialogKind::Error)
                        .blocking_show();
                    handle.exit(1);
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("无法构建数码蛋挞桌面应用")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                cleanup(app);
            }
        });
}
