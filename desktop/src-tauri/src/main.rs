#![cfg_attr(
    all(target_os = "windows", not(debug_assertions)),
    windows_subsystem = "windows"
)]

use std::{sync::Mutex, time::Duration};

use base64::{engine::general_purpose::STANDARD, Engine};
use tauri::{
    webview::{NewWindowResponse, WebviewBuilder},
    LogicalPosition, LogicalSize, Manager, Rect, Url, Webview, WebviewUrl, Window, WindowEvent,
};

#[cfg(target_os = "macos")]
mod gowo_webkit;

const JITSI: &str = "https://meet.yaposo.su/";
const GOWO: &str = "https://gowo.io/";
const NATIVE_ACTION_PATH: &str = "/_watch/native-action";
#[cfg(target_os = "windows")]
const APP_ORIGIN: &str = "http://tauri.localhost";
#[cfg(not(target_os = "windows"))]
const APP_ORIGIN: &str = "tauri://localhost";

fn is_app_path(url: &Url, path: &str) -> bool {
    url.path() == path
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && APP_ORIGIN
            .split_once("://")
            .is_some_and(|(scheme, host)| url.scheme() == scheme && url.host_str() == Some(host))
}

fn gowo_url(input: &str) -> Option<Url> {
    let input = input.trim();
    if input.len() > 2048 {
        return None;
    }
    let url = Url::parse(input).ok()?;
    (url.scheme() == "https"
        && matches!(
            url.host_str(),
            Some("gowo.io" | "www.gowo.io" | "gowo.tv" | "www.gowo.tv")
        )
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() != "/")
        .then_some(url)
}

#[derive(Clone, Copy, PartialEq)]
enum Tab {
    Gowo,
    Meeting,
    Stage,
}

impl Tab {
    fn label(self) -> &'static str {
        match self {
            Self::Gowo => "gowo",
            Self::Meeting => "meeting",
            Self::Stage => "gowo",
        }
    }
}

struct Display {
    tab: Tab,
    stage_bounds: Option<[f64; 4]>,
}

struct Selected(Mutex<Display>);

fn inner_tab(view: &Webview, tab: Tab) -> Result<Webview, String> {
    view.app_handle()
        .get_webview(tab.label())
        .ok_or_else(|| "Вкладка недоступна".into())
}

fn show_tab(view: &Webview, tab: Tab, selected: &Selected) -> Result<(), String> {
    let mut current = selected
        .0
        .lock()
        .map_err(|_| "Не удалось получить активную вкладку")?;
    if current.tab == tab {
        return Ok(());
    }

    let meeting = inner_tab(view, Tab::Meeting)?;
    let gowo = inner_tab(view, Tab::Gowo)?;
    if tab == Tab::Gowo {
        gowo.set_bounds(content_rect(&view.window())?)
            .map_err(|error| error.to_string())?;
        gowo.show().map_err(|error| error.to_string())?;
        if let Err(error) = meeting.hide() {
            let _ = gowo.hide();
            return Err(error.to_string());
        }
    } else {
        meeting.show().map_err(|error| error.to_string())?;
        gowo.hide().map_err(|error| error.to_string())?;
    }

    if current.tab == Tab::Stage {
        if let Some(invite) = view.app_handle().get_webview("gowo-invite") {
            invite.hide().map_err(|error| error.to_string())?;
        }
        meeting
            .eval(include_str!("clear-stage.js"))
            .map_err(|error| error.to_string())?;
    }
    current.tab = tab;
    current.stage_bounds = None;
    Ok(())
}

fn meeting_url(input: &str) -> Result<Url, String> {
    let invalid = || "Вставьте ссылку https://meet.yaposo.su/r/… из Telegram".to_string();
    let mut url = Url::parse(input.trim()).map_err(|_| invalid())?;
    if url.scheme() != "https"
        || url.host_str() != Some("meet.yaposo.su")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(invalid());
    }
    let room = url
        .path()
        .strip_prefix("/r/")
        .map(|path| path.strip_suffix('/').unwrap_or(path))
        .ok_or_else(invalid)?;
    let mut bytes = room.bytes();
    if room.len() > 64
        || !bytes
            .next()
            .is_some_and(|byte| byte.is_ascii_alphanumeric())
        || !bytes.all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Err(invalid());
    }
    if room.eq_ignore_ascii_case("MeetInApp") {
        url.set_path("/r/MeetInApp");
    }
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

fn toggle_gowo_stage(view: &Webview) -> Result<(), String> {
    let selected = view.state::<Selected>();
    let tab = if selected.0.lock().map_err(|_| "Сцена недоступна")?.tab == Tab::Stage
    {
        Tab::Meeting
    } else {
        Tab::Stage
    };
    show_tab(view, tab, &selected)?;
    if tab == Tab::Stage {
        let invite = view
            .app_handle()
            .get_webview("gowo-invite")
            .ok_or("Поле приглашения недоступно")?;
        invite.show().map_err(|error| error.to_string())?;
        #[cfg(target_os = "macos")]
        gowo_webkit::raise_invite(&invite).map_err(|error| error.to_string())?;
        invite.set_focus().map_err(|error| error.to_string())?;
        invite
            .eval("document.querySelector('input')?.focus()")
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn handle_meeting_action(meeting: &Webview, action: &Url) -> Result<(), String> {
    let parameters: std::collections::HashMap<_, _> = action.query_pairs().collect();
    match parameters.get("action").map(|value| value.as_ref()) {
        Some("stage") => toggle_gowo_stage(meeting),
        #[cfg(target_os = "macos")]
        Some("copy") => {
            let current = meeting.url().map_err(|error| error.to_string())?;
            let invite = meeting_url(current.as_str())?;
            gowo_webkit::copy_text(invite.as_str())
                .then_some(())
                .ok_or("Не удалось скопировать ссылку".into())
        }
        _ => Err("Неизвестное действие".into()),
    }
}

#[cfg(target_os = "macos")]
fn open_meeting(meeting: &Webview, url: &str) -> Result<(), String> {
    let target = meeting_url(url)?;
    if meeting.url().ok().as_ref() != Some(&target) {
        meeting
            .navigate(target)
            .map_err(|error| error.to_string())?;
    }
    show_tab(meeting, Tab::Meeting, &meeting.state::<Selected>())
}

// These are CSS pixels from the same-origin Jitsi view, translated to the native window.
fn stage_bounds(rect: [f64; 4], width: f64, height: f64) -> Option<[f64; 4]> {
    let [x, y, w, h] = rect;
    if rect.iter().any(|value| !value.is_finite()) || w <= 0.0 || h <= 0.0 {
        return None;
    }
    let left = x.clamp(0.0, width).ceil();
    let top = y.clamp(0.0, height).ceil();
    let right = (x + w).clamp(0.0, width).floor();
    let bottom = (y + h).clamp(0.0, height).floor();
    (right - left >= 180.0 && bottom - top >= 120.0).then_some([
        left,
        top,
        right - left,
        bottom - top,
    ])
}

async fn update_stage(meeting: &Webview) -> Result<(), String> {
    let selected = meeting.state::<Selected>();
    if selected.0.lock().map_err(|_| "Сцена недоступна")?.tab != Tab::Stage {
        return Ok(());
    }
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    meeting
        .eval_with_callback(include_str!("stage.js"), move |data| {
            let _ = sender.try_send(data);
        })
        .map_err(|error| error.to_string())?;
    let data = tokio::time::timeout(Duration::from_secs(2), receiver.recv())
        .await
        .ok()
        .flatten();
    let size = content_size(&meeting.window()).map_err(|error| error.to_string())?;
    let bounds = data
        .as_deref()
        .and_then(|json| serde_json::from_str(json).ok())
        .and_then(|rect| stage_bounds(rect, size.width, size.height));

    let mut current = selected.0.lock().map_err(|_| "Сцена недоступна")?;
    if current.tab != Tab::Stage {
        let _ = meeting.eval(include_str!("clear-stage.js"));
        return Ok(());
    }
    if current.stage_bounds == bounds {
        return Ok(());
    }
    let gowo = inner_tab(meeting, Tab::Gowo)?;
    if let Some([x, y, w, h]) = bounds {
        gowo.set_bounds(Rect {
            position: LogicalPosition::new(x, y).into(),
            size: LogicalSize::new(w, h).into(),
        })
        .map_err(|error| error.to_string())?;
        gowo.show().map_err(|error| error.to_string())?;
        #[cfg(target_os = "macos")]
        if let Some(invite) = meeting.app_handle().get_webview("gowo-invite") {
            let _ = gowo_webkit::raise_invite(&invite);
        }
    } else {
        gowo.hide().map_err(|error| error.to_string())?;
    }
    current.stage_bounds = bounds;
    Ok(())
}

fn content_size(window: &Window) -> tauri::Result<LogicalSize<f64>> {
    let size = window
        .inner_size()?
        .to_logical::<f64>(window.scale_factor()?);
    Ok(size)
}

fn content_rect(window: &Window) -> Result<Rect, String> {
    Ok(Rect {
        position: LogicalPosition::new(0.0, 0.0).into(),
        size: content_size(window)
            .map_err(|error| error.to_string())?
            .into(),
    })
}

fn invite_rect(window: &Window) -> tauri::Result<Rect> {
    let size = content_size(window)?;
    let width = 450.0_f64.min(size.width);
    Ok(Rect {
        position: LogicalPosition::new((size.width - width) / 2.0, 16.0).into(),
        size: LogicalSize::new(width, 54.0).into(),
    })
}

fn install_gowo_invite(window: &Window) -> tauri::Result<()> {
    let app = window.app_handle().clone();
    let builder = WebviewBuilder::new("gowo-invite", WebviewUrl::App("gowo-invite.html".into()))
        .on_navigation(move |url| {
            if is_app_path(url, "/gowo-invite.html") {
                return true;
            }
            if !is_app_path(url, "/gowo-invite-action") {
                return false;
            }
            let app = app.clone();
            let url = url.clone();
            let _ = app
                .clone()
                .run_on_main_thread(move || handle_invite_action(&app, &url));
            false
        })
        .on_new_window(|_, _| NewWindowResponse::Deny);
    let rect = invite_rect(window)?;
    let invite = window.add_child(builder, rect.position, rect.size)?;
    invite.hide()
}

fn handle_invite_action(app: &tauri::AppHandle, url: &Url) {
    let state = app.state::<Selected>();
    if !state
        .0
        .lock()
        .is_ok_and(|current| current.tab == Tab::Stage)
    {
        return;
    }
    let Some(invite) = app.get_webview("gowo-invite") else {
        return;
    };
    let Some(gowo) = app.get_webview("gowo") else {
        return;
    };
    let result = if url.query() == Some("close") {
        Ok(())
    } else {
        url.query_pairs()
            .find(|(name, _)| name == "url")
            .and_then(|(_, value)| gowo_url(&value))
            .ok_or("Вставьте HTTPS-ссылку на комнату Gowo".to_string())
            .and_then(|target| gowo.navigate(target).map_err(|error| error.to_string()))
    };
    match result {
        Ok(()) => {
            let _ = invite.eval("document.querySelector('form')?.reset()");
            let _ = invite.hide();
            let _ = gowo.set_focus();
        }
        Err(error) => {
            if let Ok(message) = serde_json::to_string(&error) {
                let _ = invite.eval(format!("showInviteError({message})"));
            }
        }
    }
}

fn layout(window: &Window) -> tauri::Result<()> {
    let rect = Rect {
        position: LogicalPosition::new(0.0, 0.0).into(),
        size: content_size(window)?.into(),
    };
    if let Some(invite) = window.get_webview("gowo-invite") {
        invite.set_bounds(invite_rect(window)?)?;
    }
    if let Some(meeting) = window.get_webview("meeting") {
        meeting.set_bounds(rect)?;
    }
    let state = window.state::<Selected>();
    if let Ok(current) = state.0.lock() {
        if current.tab == Tab::Gowo {
            if let Some(gowo) = window.get_webview("gowo") {
                gowo.set_bounds(rect)?;
            }
        }
    }
    Ok(())
}

fn remote_tab(window: &Window, tab: Tab, url: &str) -> Result<Webview, Box<dyn std::error::Error>> {
    let initial_url = match tab {
        // The Windows WebView2 local origin differs from the deployed launcher API's
        // allowed desktop origin. Open the same launcher from its HTTPS origin there.
        Tab::Meeting if !cfg!(target_os = "windows") => WebviewUrl::App("meet-in-app.html".into()),
        Tab::Gowo if cfg!(target_os = "macos") => WebviewUrl::App("gowo-start.html".into()),
        _ => WebviewUrl::External(Url::parse(url)?),
    };
    let app = window.app_handle().clone();
    let builder = WebviewBuilder::new(tab.label(), initial_url)
        .on_navigation(move |url| {
            if tab == Tab::Meeting && url.scheme() == "https"
                && url.host_str() == Some("meet.yaposo.su") && url.port().is_none()
                && url.path() == NATIVE_ACTION_PATH
            {
                let app = app.clone();
                let action = url.clone();
                let _ = app.clone().run_on_main_thread(move || {
                    if let Some(meeting) = app.get_webview("meeting") {
                        let result = handle_meeting_action(&meeting, &action);
                        let message = result.as_ref().err().cloned()
                            .or_else(|| action.query_pairs().any(|(key, value)| key == "action" && value == "copy").then(|| "Ссылка скопирована".into()));
                        if let Some(message) = message.and_then(|message| serde_json::to_string(&message).ok()) {
                            let _ = meeting.eval(format!("document.querySelector('#conference iframe')?.contentWindow?.postMessage({{companionStatus: {message}}}, location.origin)"));
                        }
                    }
                });
                return false;
            }
            if (tab == Tab::Gowo && is_app_path(url, "/gowo-start.html"))
                || (tab == Tab::Meeting && is_app_path(url, "/meet-in-app.html")) {
                return true;
            }
            if url.scheme() != "https" {
                return false;
            }
            match tab {
                Tab::Meeting => url.host_str() == Some("meet.yaposo.su"),
                // Gowo's HTTPS player frames can use their publishers' domains.
                Tab::Gowo | Tab::Stage => url.host_str() != Some("accounts.google.com"),
            }
        })
        .on_new_window(|_, _| NewWindowResponse::Deny);
    let builder = if tab == Tab::Gowo {
        builder.initialization_script_for_all_frames(include_str!("gowo-fullscreen.js"))
    } else {
        builder
            .initialization_script_for_all_frames(include_str!("meeting-config.js"))
            .initialization_script_for_all_frames(include_str!("meeting-gowo-button.js").replace(
                "__COMPANION_GOWO_PNG__",
                &STANDARD.encode(include_bytes!("../../assets/gowo.png")),
            ))
    };
    let view = window.add_child(
        builder,
        LogicalPosition::new(0.0, 0.0),
        LogicalSize::new(1.0, 1.0),
    )?;
    #[cfg(target_os = "macos")]
    if tab == Tab::Gowo {
        gowo_webkit::load(&view, Url::parse(url)?)?;
    }
    Ok(view)
}

fn install_menu(app: &tauri::App, meeting: &Webview) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    use tauri::menu::PredefinedMenuItem;
    use tauri::menu::{Menu, MenuItem, Submenu};
    let call = MenuItem::with_id(app, "call", "Звонок", true, Some("CmdOrCtrl+1"))?;
    let catalog = MenuItem::with_id(app, "catalog", "Каталог Gowo", true, Some("CmdOrCtrl+2"))?;
    #[cfg(target_os = "macos")]
    let quit = PredefinedMenuItem::quit(app, Some("Выйти из Jitsi Companion"))?;
    #[cfg(not(target_os = "macos"))]
    let quit = MenuItem::with_id(
        app,
        "quit",
        "Выйти из Jitsi Companion",
        true,
        Some("Ctrl+Q"),
    )?;
    let app_menu = Submenu::with_items(app, "Jitsi Companion", true, &[&quit])?;
    let view_menu = Submenu::with_items(app, "Вид", true, &[&call, &catalog])?;
    #[cfg(target_os = "macos")]
    let edit = {
        let invite = MenuItem::with_id(
            app,
            "invite",
            "Открыть приглашение из буфера",
            true,
            Some("Cmd+Shift+V"),
        )?;
        view_menu.append(&invite)?;
        let copy = PredefinedMenuItem::copy(app, None)?;
        let paste = PredefinedMenuItem::paste(app, None)?;
        let cut = PredefinedMenuItem::cut(app, None)?;
        let select_all = PredefinedMenuItem::select_all(app, None)?;
        Submenu::with_items(app, "Правка", true, &[&copy, &paste, &cut, &select_all])?
    };
    #[cfg(target_os = "macos")]
    app.set_menu(Menu::with_items(app, &[&app_menu, &edit, &view_menu])?)?;
    #[cfg(not(target_os = "macos"))]
    app.set_menu(Menu::with_items(app, &[&app_menu, &view_menu])?)?;
    let meeting = meeting.clone();
    app.on_menu_event(move |_app, event| {
        let selected = meeting.state::<Selected>();
        let result = match event.id().as_ref() {
            "call" => show_tab(&meeting, Tab::Meeting, &selected),
            "catalog" => show_tab(&meeting, Tab::Gowo, &selected),
            #[cfg(not(target_os = "macos"))]
            "quit" => {
                _app.exit(0);
                return;
            }
            #[cfg(target_os = "macos")]
            "invite" => {
                let url = gowo_webkit::clipboard_text().unwrap_or_default();
                open_meeting(&meeting, &url)
            }
            _ => return,
        };
        if let Err(error) = result {
            let _ = show_tab(&meeting, Tab::Meeting, &selected);
            if let Ok(message) = serde_json::to_string(&error) {
                let _ = meeting.eval(format!("alert({message})"));
            }
        }
    });
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .manage(Selected(Mutex::new(Display {
            tab: Tab::Meeting,
            stage_bounds: None,
        })))
        .setup(|app| {
            let window = tauri::window::WindowBuilder::new(app, "main")
                .title("Jitsi Companion")
                .inner_size(1150.0, 760.0)
                .min_inner_size(700.0, 440.0)
                .visible(false)
                .build()?;
            let meeting = remote_tab(&window, Tab::Meeting, JITSI)?;
            remote_tab(&window, Tab::Gowo, GOWO)?.hide()?;
            install_gowo_invite(&window)?;
            layout(&window)?;
            install_menu(app, &meeting)?;
            tauri::async_runtime::spawn(async move {
                while meeting.app_handle().get_webview("meeting").is_some() {
                    let _ = update_stage(&meeting).await;
                    tokio::time::sleep(Duration::from_millis(300)).await;
                }
            });
            let resized = window.clone();
            window.on_window_event(move |event| {
                if matches!(
                    event,
                    WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }
                ) {
                    let _ = layout(&resized);
                }
            });
            window.show()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Jitsi Companion could not start");
}

#[cfg(test)]
mod tests {
    use super::{gowo_url, meeting_url, stage_bounds};

    #[test]
    fn keeps_stage_within_the_meeting_content() {
        assert_eq!(
            stage_bounds([-4.0, 30.0, 900.0, 500.0], 780.0, 460.0),
            Some([0.0, 30.0, 780.0, 430.0])
        );
        assert_eq!(stage_bounds([0.0, 10.0, 80.0, 80.0], 800.0, 550.0), None);
        assert_eq!(
            stage_bounds([0.0, f64::NAN, 800.0, 550.0], 800.0, 550.0),
            None
        );
    }

    #[test]
    fn keeps_gowo_invite_parameters_and_rejects_other_origins() {
        let invite = "https://gowo.io/orooms/fixture?platform=vibix#invite";
        assert_eq!(gowo_url(invite).unwrap().as_str(), invite);
        for bad in [
            "https://gowo.io.example/room",
            "https://gowo.io@elsewhere.test/room",
            "https://gowo.io:444/room",
            "http://gowo.io/room",
            "https://gowo.io/",
        ] {
            assert!(gowo_url(bad).is_none());
        }
    }

    #[test]
    fn keeps_only_the_room_address() {
        let url = meeting_url("https://meet.yaposo.su/r/meet-test/?test=1#config").unwrap();
        assert_eq!(url.as_str(), "https://meet.yaposo.su/r/meet-test/");
    }

    #[test]
    fn rejects_other_hosts_and_out_of_scope_paths() {
        for url in [
            "https://meet.yaposo.su.example/r/test",
            "https://name@meet.yaposo.su/r/test",
            "https://meet.yaposo.su:4433/r/test",
            "https://meet.yaposo.su/r/test/another",
            "http://meet.yaposo.su/r/test",
            "https://meet.yaposo.su/r/%2Ftest",
        ] {
            assert!(meeting_url(url).is_err(), "{url}");
        }
    }
}
