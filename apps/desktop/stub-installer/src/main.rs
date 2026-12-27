#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod feed;
mod net;
mod render;
mod theme;
mod ui;
mod worker;

fn main() {
    ui::run();
}
