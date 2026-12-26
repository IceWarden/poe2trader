# PoE2 Trader

Standalone Path of Exile 2 price checker for Windows. Hover an item in game, press **F4**, and a
window shows the cheapest comparable listings from the official trade site.

Unlike min-only price checkers, every stat is searched with a **min and a max** around your
roll, so a 50 life item is compared with 45–55 life items, not 250 life ones.

> PoE2 Trader is a fan-made tool. It is not affiliated with or endorsed by Grinding Gear Games.
> It uses the web API behind the official trade site, which is undocumented and can change or
> stop working at any time.

## Install

1. Download **PoE2-Trader.exe** from the [latest release](https://github.com/IceWarden/poe2trader/releases/latest).
2. Put it wherever you like and run it. There is no installer and it needs no admin rights.

The exe is not code-signed, so Windows SmartScreen may warn about an unknown publisher the first
time: choose **More info**, then **Run anyway**. Only do that for a file from the release page above.

The first start takes a few seconds while the app unpacks itself. After that it sits in the system
tray (right-click the gold disc to quit). Needs 64-bit Windows 10 or 11.

To remove it, quit it, then delete the exe, `%LOCALAPPDATA%\poe2trader` (the unpacked app) and
`%APPDATA%\poe2trader` (your settings and trade-site sign-in).

## Use

The game must run in Windowed or Windowed Fullscreen mode for the window to appear on top of it.

- **F4** over an item: copies the item (the app presses Ctrl+C for you), searches, shows results.
- **Shift+F4**: opens the window without a price check, showing whatever it showed last. Press it again to hide it.
- The window leaves the keyboard with the game, even when you click or drag it. It only takes it while
  you type in a number box or use the settings.
- **Padlock**: drag the window where you want it and click the padlock, and it always opens there. While
  unlocked it opens at the side of the screen away from the item.
- Tick or untick stats and the listings follow. After editing a min or max, press **Search** or Enter.
  Every listing has every ticked stat, within the ranges shown.
- Runes, enchants and implicits are separate from the item's own mods, like on the trade site. They are
  labelled and start unticked. The same stat from two mods is added up.
- **Total Armour / Evasion / Energy Shield** and **Total Physical / Elemental / Total DPS** are compared at 20%
  quality, like the trade site does. Armour is only compared with the same mix of defences: a pure armour
  piece never with evasion or energy shield gear. Mods already in a total start unticked.
- White and blue items are searched by base, rarity and minimum **item level**. Untick **Same base** to look wider.
- **±5 / 10 / 20 / 30%** buttons change the range for all stats at once and search again.
- If too few listings match, the ranges are widened ×3. The min and max boxes and the status line show that.
  Ticked stats and **Same base** are never ignored; untick something yourself to find more.
- **✕** hides the window, and so does **Esc** while it has the keyboard. **Open on trade site** opens the ticked stats and ranges on the official
  site in your browser immediately, without waiting for this window's search.
- Out of game: copy an item with Ctrl+C, then use **Price check the clipboard** (window or tray menu).

## Settings (gear icon)

- **Price check hotkey**: click the button and press the new key or combination.
- **Open window hotkey**: changed the same way; Shift+F4 by default.
- **When I press the price check hotkey**: show results in the app window, or open the capped search straight in your browser.
- **Check for updates**: looks for a new version right away and installs it; "Restart now" then switches to it.
- **Hotkeys only active while Path of Exile 2 is focused**: on by default, so both keys work normally elsewhere.
  Turn it off to open the window from any program.
- **Trade site account**: optional. The button signs you in or out, depending on your current status;
  the start screen also offers **Sign in** while you are signed out. Signing in opens pathofexile.com's own login page in a window; the app never
  sees your password. It keeps the resulting site cookies, like a browser does, and sends them only to
  pathofexile.com. **Sign out** deletes them.
- League, listing type, default range %, how many listings to aim for before widening.
- **Install new versions automatically**: see below.

Settings are stored in `%APPDATA%\poe2trader\settings.json`, next to a small diagnostic log.

## Updates

Each time it starts, the app asks GitHub whether this repository has a newer
[release](https://github.com/IceWarden/poe2trader/releases). If so, it downloads the new exe in
the background, checks it against the SHA-256 checksum GitHub publishes for it, and replaces the old exe.
The new version runs the next time you start the app, or straight away if you press **Restart now**.

- Turn off **Install new versions automatically** to be told about new versions and choose for yourself.
- The check contains no information about you beyond what any web request does (your IP address).
- If GitHub cannot be reached, the app just starts as usual. The settings page shows the result.

## Run from source

Needs [Node.js](https://nodejs.org) 22.12 or newer.

```powershell
npm install
npm start
```

A source copy tells you about new releases but never updates itself; use `git pull`.

```powershell
npm test
node scripts/check.js test/sample-ring.txt
npm run dist
```

`scripts/check.js` runs a live price check from the command line. `npm run dist` builds
`dist\PoE2-Trader.exe`.

To release: raise `version` in `package.json` (`npm version patch`), then push the commit and its `v1.2.3`
tag. GitHub Actions tests, builds and publishes the exe, and running apps update on their next start.

## Notes

- It uses the trade site's web API and the game's own Ctrl+C item copy. It never reads game memory,
  and one key press performs one copy.
- The trade site rate-limits searches; the app waits rather than exceed the limits.
- If the game runs as administrator, this app must too, or Windows blocks the simulated Ctrl+C.

## Licence

Copyright (C) 2026 IceWarden. Released under the [GNU General Public License v3.0](LICENSE).
