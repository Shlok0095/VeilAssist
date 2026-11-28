# Settings window: design decisions (2026-11-27)

What the Settings window should feel like: a polished, calm settings app where every area is one click away, nothing is hidden by a short window, and controls line up. The structure follows the open-source **settings-page** reference by Vedang Singh (MIT, https://github.com/Vedang-Singh/settings-page): a side panel with a search field and a profile card, an icon on every page, large page titles, and cards that rise in one after another. The polish takes its cues from modern product settings pages: two modes (Dark and Light), one violet accent, flat bordered cards with a hairline and a tiny shadow, filled icons for the current page. These are the decisions and the reasons, so later changes keep them.

An earlier pass shipped the reference's six pastel palettes and a theme picker. It read as thin and cheap (grey accent in dark mode, chunky bottom-edge shadows, round badges on every row), so it was replaced by the two-mode design below and the picker and its `uiPalette` setting were removed.

## Overlay entry

Opening settings from the **overlay gear** deep-links to the **Overlay** tab (`{ tab: 'overlay' }`) in the same full-size settings window as tray / shortcuts. The tokens are shared everywhere in the Settings family (Settings, first-run consent, onboarding, quit confirmation); the overlay, launcher and global chat keep their own look and font.

## Look: one theme file

`renderer/settings/theme.css` holds everything that changes with the mode:

- **Two modes.** Dark (the default) and Light, chosen by `data-color-scheme` on `<html>`: the existing **Theme** control (System / Light / Dark) in General sets it, `theme-init.js` paints it before the first frame from the `?theme=` URL param main passes, and the quit, consent and onboarding windows follow it because they share the stylesheet.
- **One accent.** Violet: `#7a5af8` in dark, `#6a3fd8` in light, always with white text (4.5:1 on both). It fills primary buttons, the chosen segment and chip, toggles, radio dots and the avatar, and tints the current row (14% accent) and hover rows (8%).
- **Tokens.** `--c1` accent, `--c2` side panel, `--c3` soft violet (icon tile), `--c4` page, `--ca` cards, `--c-line` hairlines, `--c1-text` text, plus `--text-secondary`, `--text-tertiary`, `--accent-text`, `--control-border`, `--focus-ring`, toggle and status colours. They are mapped onto the stylesheet's existing token names in one `.settings-body` block, so every panel follows a mode without being rewritten. `scripts/test-settings-theme.cjs` checks text (4.5:1), form-control edges and focus rings (3:1), toggles and every violet tint for both modes.
- **Type.** Inter (variable, bundled) for all interface text: 400 body, 600 labels and nav, 700 section titles. Manrope (variable, bundled) for the sidebar heading and page titles (28 px, 700). Both are `@fontsource-variable` packages, so no network font. `--font-ui` is declared on `.settings-body`, not `:root`: `designTokens.css` sets it to Poppins on `:root` for the overlay and the bundler decides which stylesheet comes last, so a `:root` declaration lost once and silently put Poppins back.
- **Shape and depth.** 8 px controls, 12 px cards, a hairline border and `0 1px 2px` shadow, never a glass highlight or a chunky bottom edge. Delete, Quit and confirm buttons are flat red (`#d92d20`, white text) instead of the overlay's glossy gradient.
- **Motion.** The page header and each card rise in one after another (staggered, 0.45 s). Hover and press change colour only: nothing in the rail or on a card changes size, because a 1 px growth in a scrolling list once added a horizontal scrollbar and made the hover flicker.

## Structure

Fourteen pages in five groups, in this order. All fourteen are one click away at the normal window height without scrolling.

| Group | Pages |
|---|---|
| Setup | Profile, AI Provider, Retrieval, Intelligence, Audio |
| Preferences | General, Overlay, Shortcuts |
| Meetings and devices | Meetings, Connectors, Companion |
| Privacy and data | Privacy |
| Support | Help, About |

The single source for ids, labels and groups is `renderer/settings/settingsTabs.js` (deep links such as `?tab=connectors&section=...` and the old aliases keep working).

## The sidebar

- **Heading, search, list, profile card.** A left-aligned "Settings" heading, a search field, thirteen icon rows, and the profile card at the foot. Profile is reached through that card (not repeated as a row): a gradient avatar with the initials of the active resume's name (a person icon until there is one), the name, the mode in use ("Interview mode") and a chevron. Quit is a quiet red text row under it.
- **Current page.** A violet-tinted row, a bold label and the **filled twin** of the icon, so the selection is a change of shape and weight as well as colour. Hover tints the row; nothing changes size.
- **Compact rhythm.** Rows are 36 px with no gap, so 13 rows, four dividers, the heading, the search field and the card + Quit footer need about 704 px of the 714 px a normal window gives. Measured in a real window: no scrolling at 1280x760; below that the list scrolls (never sideways) with soft edge shadows, and the footer stays visible.
- **Group names are spoken, not drawn.** Each group is still a labelled `role="group"` (screen readers announce it), but sighted users get a hairline divider instead of a heading.

## Icons

One icon per tab, declared once in `renderer/settings/tabIcons.js` and used by both the sidebar and the page header tile. All are Remix icons (the set the reference uses; Remix Icon License 1.0, free for use in apps): the **line** variant at 20 px in the rail and 22 px in the page tile, and the **fill** variant for the current page. Inside panels, `renderer/settings/icons.js` re-exports Remix icons under the short names the files already used, so no panel imports a vendor directly.

| Tab | Icon (line / fill) | Why |
|---|---|---|
| Profile | RiUser3 | a person |
| AI Provider | RiSparkling | the AI you choose |
| Retrieval | RiFileSearch | finding passages in documents |
| Intelligence | RiBrain | smart features |
| Audio | RiVoiceprint | a speech waveform |
| General | RiSettings3 | preferences |
| Overlay | RiPictureInPicture2 | a floating window |
| Shortcuts | RiKeyboardBox | keys |
| Meetings | RiCalendarEvent | meetings and recaps over time |
| Connectors | RiPlug | connecting out |
| Companion | RiSmartphone | a phone |
| Privacy | RiShieldCheck | protected data |
| Help | RiLifebuoy | getting help |
| About | RiInformation | information |

Icons are decorative (`aria-hidden`); the label carries the meaning. A test checks that every tab has exactly one line icon with an existing filled twin, that no two share one, and that every page title (including "AI Provider" and "Shortcuts", which differ from their rail labels) finds its tile icon.

## Pages

- **Header.** Every page opens the same way: a violet icon tile, the title, a one-line description, and the single "Reset to default" button on the right. The Connectors page is the one page without Reset (it holds credentials and rules, not preferences).
- **Cards and rows.** A section is a bordered card with a title and description, then rows: label and hint on the left, the control on the right, hairline dividers between rows. Dropdowns in rows share one width (232 px) so the right-hand column is a clean edge.
- **Honest copy.** About and Privacy say what the app really does: audio is never saved, queued screenshots stay on the device until an answer uses them, and a screenshot is sent to the AI provider along with the question when you take one.

## Accessibility

Audited in a real window, both modes, all fourteen pages (computed colours of every visible text node, form control and toggle, accessible names, 24 px targets): no contrast failures, no unnamed controls, no targets under 24 px. Form-control edges stay at 3:1 on the card, the page and the field fill; focus rings are a solid 2px at 3:1 on every surface; forced-colors (Windows High Contrast) rules keep toggles, radios and the current row visible.

## Tests that keep this in place

`scripts/test-settings-theme.cjs` (both modes' contrast matrix, tokens, first-paint scripts, fonts and their scope, icon facade and filled twins, flat depth, credits), `scripts/test-settings-nav-design.cjs` (icons, sidebar rhythm, profile card, hover never resizing, scroll shadows, current-page marker, Quit style, control width, copy) plus the existing `test-settings-nav-wiring.cjs`, `test-settings-ux-contract.cjs` and `test-settings-copy.cjs`, all registered in `scripts/run-ci-tests.mjs`.
