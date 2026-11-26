// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--mcp") {
        let code = hexo_editor_lib::mcp::run_mcp_cli(&args);
        std::process::exit(code);
    }
    hexo_editor_lib::run()
}
