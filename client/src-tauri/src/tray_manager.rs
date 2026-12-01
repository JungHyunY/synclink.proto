use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::Manager;

pub fn init_tray(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let show_item = MenuItem::with_id(app, "show", "SyncLink 열기", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "SyncLink 완전 종료", true, None::<&str>)?;
    let tray_menu = Menu::with_items(app, &[&show_item, &sep, &quit_item])?;

    let icon = if let Some(icon) = app.default_window_icon() {
        icon.clone()
    } else {
        let img = image::load_from_memory(include_bytes!("../icons/32x32.png"))?.to_rgba8();
        let (width, height) = img.dimensions();
        tauri::image::Image::new_owned(img.into_raw(), width, height)
    };

    let builder = TrayIconBuilder::new()
        .icon(icon)
        .menu(&tray_menu)
        .show_menu_on_left_click(false)
        .tooltip("SyncLink Enterprise Remote Desktop");

    builder
        .on_menu_event(|app, event| {
            match event.id.as_ref() {
                "show" => {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                    }
                }
                "quit" => {
                    app.exit(0);
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
        })
        .build(app)?;

    println!("🛎️ [TrayManager] System tray icon initialized successfully");
    Ok(())
}
