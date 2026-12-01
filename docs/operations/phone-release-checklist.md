# Phone and tablet release checklist

The real-device pass of the [phones and tablets design](../superpowers/specs/2026-11-16-phones-tablets-design.md) §9.4 (release checklist L7, test strategy §5.3). Emulation in CI (the `mobile`, `mobile-webkit` and `mobile-perf` Playwright projects, `tests/TESTING.md`) covers layout, taps and target sizes; this list covers what only a real phone shows: the on-screen keyboard, IME, selection handles, the share sheet, storage eviction and process kills.

**When:** at Gate 5 and at every stable promotion, never for weekly betas. **Devices:** the owner's iPhone, the bought mid-range Android (Samsung Galaxy A25/A35 class, Gboard and Samsung Keyboard), and the device cloud for the rest of the §9.3 list (iPhone SE, iPhone Pro Max, iPad with keyboard and trackpad, iPad mini, Pixel, Moto G, an Android tablet). Record each run in the release notes: date, build, device, OS, browser, pass or the issue filed.

Rows for features that haven't shipped yet (the web library, share links, comments) are checked once they do; mark them "n/a (not shipped)" until then.

1. **Edit (IME).** The §5.8 list on one iPhone and one Android (Gboard), with a second client typing in the same paragraph at about 5 characters a second:
   - type a sentence with autocorrect on, accept a suggestion, press Enter on a bolded suggestion;
   - compose at the end of a bold run, in an empty table cell, in a list item, in the title;
   - pause 6 s mid-word, then continue;
   - dictate (iOS microphone key, Gboard voice);
   - undo after each with the bar's ↶.

   Pass: both clients show exactly what was typed, no duplicated characters, the caret where expected. Keyboards: Gboard (English, Japanese, Persian), Samsung Keyboard, iOS (English with predictive text, Japanese Kana, Persian).
2. **Keyboard.** The phone bar rides the keyboard in portrait and landscape; rotate mid-typing and the caret stays visible; sheets with a field ride the keyboard.
3. **Storage.**
   - **iOS:** create in Safari and check the first-run card; install to the Home Screen and confirm an empty, separate library; import the zip. Leave the Home Screen app unopened for 8 days of Safari use (across the release week, on the owner's iPhone) and confirm the library is still there.
   - **Android:** install, confirm the same library, and check the `persist()` result shown.
4. **Durability.** Type, switch apps within 1 s, force-quit the browser from the app switcher, reopen: at most the last second is missing.
5. **Share.** Open a share link from Messages or Gmail on both platforms, in the in-app browser and the default browser. Try Just look, Open in browser and join, then Open a link… in the Home Screen app.
6. **Export.**
   - Export all: the zip lands in Files or Downloads.
   - Send a copy: HTML through the share sheet, Markdown as text, PDF through print.
   - Import the zip back.
7. **Touch organise.**
   - Move up and Move down from the outline row ⋯ and from library rows; Move to….
   - On a tablet, drag an outline row with a long-press.
   - The sandbox tab strip scrolls on a swipe without dragging a tab.
8. **Comments.** Add one from the selection cell (phone) and the row (iPad); reply in the bottom sheet with the keyboard up; resolve.
9. **iPad.**
   - Hardware keyboard shortcuts work, and shortcut glyphs appear in menus after ⌘B.
   - Trackpad hover shows tooltips; a finger never does.
   - Resizing the window across 768 px keeps focus.
10. **Undo gestures.** On iOS, shake and the three-finger swipe undo the last edit and never garble the document.
11. **Accessibility.** At 375 px: 200% browser text size and pinch zoom work; reduced motion is respected; both orientations work.
