// Speak and See, Apache-2.0. Only built into the single-threaded Explorer WASM.
// One active session per instance. Records are [tag, payload length, ...f32 data].
use std::cell::{Cell, RefCell};

const LIMIT: usize = 65536; // 256 KiB between host drains
thread_local! {
    static DATA: RefCell<Vec<f32>> = const { RefCell::new(Vec::new()) };
    static OVERFLOW: Cell<bool> = const { Cell::new(false) };
    static MODE: Cell<u32> = const { Cell::new(0) };
    static TARGET: Cell<usize> = const { Cell::new(0) };
    static SEEN: Cell<u32> = const { Cell::new(0) };
    pub static STREAM: Cell<bool> = const { Cell::new(false) };
    pub static FIRST_LAYER: Cell<bool> = const { Cell::new(false) };
    pub static PROJECT: Cell<bool> = const { Cell::new(false) };
}

pub fn reset(mode: u32, chunk: usize) {
    clear();
    MODE.set(mode);
    TARGET.set(chunk);
    SEEN.set(0);
    STREAM.set(false);
    FIRST_LAYER.set(false);
    PROJECT.set(false);
}

pub fn clear() {
    DATA.with_borrow_mut(Vec::clear);
    OVERFLOW.set(false);
}
pub fn ptr() -> *const f32 {
    DATA.with_borrow(|v| v.as_ptr())
}
pub fn len() -> i32 {
    if OVERFLOW.get() {
        -1
    } else {
        DATA.with_borrow(|v| v.len() as i32)
    }
}
pub fn live() -> bool {
    MODE.get() != 0
}
pub fn selected(chunk: usize) -> bool {
    MODE.get() == 2 && TARGET.get() == chunk
}
pub fn first(flag: u32) -> bool {
    if MODE.get() != 2 || SEEN.get() & flag != 0 {
        return false;
    }
    SEEN.set(SEEN.get() | flag);
    true
}

pub fn record(tag: u8, parts: &[&[f32]]) {
    if !live() {
        return;
    }
    DATA.with_borrow_mut(|v| {
        let n: usize = parts.iter().map(|p| p.len()).sum();
        if v.len() + n + 2 > LIMIT {
            OVERFLOW.set(true);
            return;
        }
        v.extend_from_slice(&[tag as f32, n as f32]);
        for p in parts {
            v.extend_from_slice(p);
        }
    });
}
