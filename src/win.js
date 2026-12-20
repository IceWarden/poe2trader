'use strict';
// Windows glue: which window is focused, and sending the copy keystroke to the game.
// PoE2 only exposes a hovered item's details through its own Ctrl+C copy, so the
// hotkey presses that for the user. One key press -> one copy, nothing automated.

const GAME_TITLE = 'Path of Exile 2';
const VK = { SHIFT: 0x10, CONTROL: 0x11, ALT: 0x12, C: 0x43 };
const KEYEVENTF_KEYUP = 0x0002;

let user32 = null;
try {
  const koffi = require('koffi');
  const lib = koffi.load('user32.dll');
  user32 = {
    GetForegroundWindow: lib.func('void* __stdcall GetForegroundWindow()'),
    GetWindowTextW: lib.func('int __stdcall GetWindowTextW(void* hWnd, _Out_ uint8_t* lpString, int nMaxCount)'),
    MapVirtualKeyW: lib.func('uint32_t __stdcall MapVirtualKeyW(uint32_t uCode, uint32_t uMapType)'),
    keybd_event: lib.func('void __stdcall keybd_event(uint8_t bVk, uint8_t bScan, uint32_t dwFlags, uintptr_t dwExtraInfo)'),
  };
} catch (err) {
  console.error('Native Windows calls unavailable:', err.message);
}

function foregroundTitle() {
  if (!user32) return null;
  const hwnd = user32.GetForegroundWindow();
  if (!hwnd) return '';
  const buf = Buffer.alloc(512);
  const len = user32.GetWindowTextW(hwnd, buf, 256);
  return buf.toString('utf16le', 0, len * 2);
}

function isGameFocused() {
  return foregroundTitle() === GAME_TITLE;
}

function key(vk, up) {
  user32.keybd_event(vk, user32.MapVirtualKeyW(vk, 0) & 0xff, up ? KEYEVENTF_KEYUP : 0, 0);
}

// Presses Ctrl+C (or Ctrl+Alt+C) in the focused window. Modifiers the user is
// still holding from the hotkey are released first so they don't change the combo.
function sendCopy(advanced) {
  if (!user32) return false;
  key(VK.SHIFT, true);
  if (!advanced) key(VK.ALT, true);
  key(VK.CONTROL, false);
  if (advanced) key(VK.ALT, false);
  key(VK.C, false);
  key(VK.C, true);
  if (advanced) key(VK.ALT, true);
  key(VK.CONTROL, true);
  return true;
}

module.exports = { available: () => !!user32, foregroundTitle, isGameFocused, sendCopy, GAME_TITLE };
