use block2::RcBlock;
use objc2::{runtime::NSObjectProtocol, sel, MainThreadMarker};
use objc2_foundation::{NSError, NSString};
use objc2_web_kit::{
    WKContentRuleList, WKContentRuleListStore, WKInactiveSchedulingPolicy, WKWebView,
};
use tauri::{Manager, Url, Webview};

pub fn load(view: &Webview, url: Url) -> tauri::Result<()> {
    let gowo = view.clone();
    view.with_webview(move |platform| {
        let marker = MainThreadMarker::new().expect("WebKit callback runs on the main thread");
        // Tauri provides a live WKWebView on the main thread.
        let native = unsafe { &*platform.inner().cast::<WKWebView>() };
        let config = unsafe { native.configuration() };
        // Fullscreen is handled inside the web content so WebKit keeps its native bounds.
        let preferences = unsafe { config.preferences() };
        unsafe {
            preferences.setElementFullscreenEnabled(false);
            if preferences.respondsToSelector(sel!(setInactiveSchedulingPolicy:)) {
                preferences.setInactiveSchedulingPolicy(WKInactiveSchedulingPolicy::None);
            }
        }
        let controller = unsafe { config.userContentController() };
        let resources = gowo.app_handle().path().resource_dir().ok();
        let open = move || {
            if let Err(error) = gowo.navigate(url.clone()) {
                eprintln!("Could not open Gowo: {error}");
            }
        };
        let Some(store) = (unsafe { WKContentRuleListStore::defaultStore(marker) }) else {
            eprintln!("WebKit content blocking is unavailable");
            open();
            return;
        };
        let identifier = NSString::from_str("jitsi-companion.gowo-ads");
        let bundled_rules = include_str!("gowo-blocklist.json");
        let store_rules = resources
            .and_then(|folder| std::fs::read_to_string(folder.join("AdBlock-WebKit.json")).ok())
            .unwrap_or_else(|| bundled_rules.to_owned());
        let rules = NSString::from_str(&store_rules);
        let completion = RcBlock::new(move |list: *mut WKContentRuleList, error: *mut NSError| {
            // WebKit passes the compiled list or an error to its main-thread callback.
            if let Some(list) = unsafe { list.as_ref() } {
                unsafe { controller.addContentRuleList(list) };
            } else if let Some(error) = unsafe { error.as_ref() } {
                eprintln!("Gowo ad filter: {}", error.localizedDescription());
            }
            open();
        });
        unsafe {
            store.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(
                Some(&identifier),
                Some(&rules),
                Some(&completion),
            );
        }
    })
}

pub fn clipboard_text() -> Option<String> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
    let pasteboard = NSPasteboard::generalPasteboard();
    pasteboard
        .stringForType(unsafe { NSPasteboardTypeString })
        .map(|text| text.to_string())
}

pub fn copy_text(text: &str) -> bool {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
    let pasteboard = NSPasteboard::generalPasteboard();
    pasteboard.clearContents();
    pasteboard.setString_forType(&NSString::from_str(text), unsafe { NSPasteboardTypeString })
}

pub fn raise_invite(view: &Webview) -> tauri::Result<()> {
    use objc2_app_kit::{NSView, NSWindowOrderingMode};

    view.with_webview(|platform| {
        // The invite and the stage are siblings in the same native content view.
        let invite = unsafe { &*platform.inner().cast::<NSView>() };
        if !invite.isHidden() {
            if let Some(parent) = unsafe { invite.superview() } {
                parent.addSubview_positioned_relativeTo(invite, NSWindowOrderingMode::Above, None);
            }
        }
    })
}
