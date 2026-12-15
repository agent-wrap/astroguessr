# AstroGuessr design system

The production site is [astroguessr.com](https://astroguessr.com/). Use Vite's relative base so the same build works at a site root or under a directory. Keep page state in the fragment. See the [URL and history contract](URLS.md).

Build a flight instrument for navigating real sky imagery. The sky is the main view; consoles explain what the player can do or what just happened. Use the Modern theme already in the app: square dark plates, thin rules, restrained mint telemetry, and one clear next action. Do not add a component library, a second theme, a new font, or decorative dashboard chrome.

## Source of truth

- **Styles:** `src/style.css` owns AstroGuessr tokens, layout and overrides. `src/phone-layout.css` owns the phone bars and sheets. `vendor/eva-modern/primitives.css` provides Modern styles for buttons, toggles, badges, sliders and popovers. Vendored CSS is not a component API.
- **Views to copy:** `src/main.ts` owns launch, cockpit, lock/reveal and inspectors; `src/journal-view.ts` owns ASTRODEX rows. Render with Effect UI typed builders; use model state and typed messages for changes, with classes and semantic attributes derived from state. Use native elements, not click handlers on generic containers.
- **Control builders:** Use `actionButton`, `pressedButton` and `controlGroup` from `src/ui-controls.ts`. The launch source picker is the reference for a full-cell multi-select. Don't add another wrapper.
- **Tooltips and forms:** Follow the recipes below; vendored CSS provides appearance, not behavior.

## Tokens and hierarchy

Use the token, not a new literal, when the role already exists. Keep new roles in the app's token blocks.

| Role | Existing token and value | Use |
| --- | --- | --- |
| Shell / control surfaces | `--eu-bg` `#09090b`, `--eu-surface` `#0f0f12`, `--eu-surface-2` `#18181b` | Neutral backgrounds. Modern secondary buttons use `--fx-card-2` `#27272a`. |
| Instrument over the sky | `--plate` `rgba(11, 13, 16, .94)` | `.instrument`: legible backing, not a floating label over bright stars. |
| Rules | `--edge` `rgba(204, 245, 229, .26)`, `--edge-strong` `rgba(204, 245, 229, .56)` | 1 px structural rules; stronger edges for a key boundary. Don't border every nested block. |
| Copy and data | `--eu-ink` `#fafafa`, `--dim` `#b6c4c4`, `--mint` `#a9ffdf` | Ink for readable copy, dim for secondary labels, mint for telemetry, enabled controls and focus. Use app `--mint`, not vendor `--eu-mint`, for cockpit mint. |
| Commit / caution | `--fx-yellow` `#d5b465`, `--fx-yellow-dim` `#372d17` | Gold for the next committing action; a subdued plate plus text for blocked/caution states. Red is for genuinely destructive or critical states, not normal warnings. |
| Sky comparisons | `--pin` `#ffca82`, `--target` `#79ffcb` | Player pin vs. target, always with distinct labels and shapes, never by color alone. |
| Launch selection | `--launch-selected-surface` `#132421e8` | Mint edge and text on the same selected surface for difficulty and source cells. The source-cell inset treatment belongs to that variant, not all toggles. |
| Guide | `--guide-accent` `#e5caff`, `--guide-surface` `#211729`, `--guide-attention` `#ff923f` | Lavender copy and plate, with an orange attention stroke reserved for onboarding. |

- **Type.** Geist for headings, copy and control names; Geist Mono (`--mono`) for coordinates, measurements, units, timestamps, channel labels and status. Default copy is 15 px / 1.4; drawer copy 13 px / 1.45; compact data and labels 10–12 px, not instructions or critical copy. Use 18–21 px for an instrument title and 29–52 px for a primary page heading, following the existing layouts. Use uppercase and measured tracking for short labels, not paragraphs. Keep native casing in names and sentences. The app name uses `public/astroguessr-lockup.svg`, not typeset text. Give the image an `alt` unless its parent already names the control.
- **Spacing.** Prefer 4 px between tight peers, 6–8 px between controls, 12 px for panel padding or group separation, and 16–24 px between sections. These are defaults, not a global grid to retrofit: launch already uses a 6 px control gap, inspectors use 5 px and a 7 px trigger offset. Align labels and values on the baseline, right-align comparable numeric values where appropriate, and reserve width for changing readouts. Keep units attached to values. Center peer button labels; left-align titles and any option with explanatory copy.
- **Surfaces.** One heading, one supporting line if needed, then controls/readout. Use muted rules to group related items. Let mint and the largest value draw the eye; reserve the filled gold button for one clear commit in the current panel. No pill rows, drop-shadow stacks, neon borders on idle controls, or gradients on buttons. Legibility scrims over real imagery are an exception.

## Reusable controls

| Control | Use | Don't |
| --- | --- | --- |
| **Action** (`.eu-btn`) | Native button, named for the action. Default `secondary` for tools, `primary` for Start or Lock Coordinates, `nominal` for a quiet outline, `emergency` only for destructive/critical actions. Use links for destinations and credits. | Don't give a one-shot action `aria-pressed`; don't use an icon or tooltip as its only accessible name. |
| **Independent pressed toggle** (`.eu-toggle`) | Native button with stable name and `aria-pressed`; several can be on, all can be off if valid. Group related controls with a named `role="group"`. Use for sources, map overlays and survey layers. The entire source cell is the button: centered name, 44 px minimum height, no checkbox or check glyph. “All sources” selects every source; it is an action, not a toggle. The adjacent status reflects the selection and explains why Start is unavailable when none are selected. | Don't change “JWST” to “Disable JWST” when pressed, put a checkbox inside the cell, or infer selection from hover, a CSS class or color alone. |
| **Single choice** | Current difficulty, view and projection controls are mutually exclusive: only one pressed button, selecting another replaces it, reselecting the current one never clears it. Use radio inputs with a shared name for a new form field that asks for exactly one answer; preserve native arrow-key behavior. | Don't make a radio group out of multi-source selection, add tab roles to map view buttons, or call a plain group a radiogroup unless it implements radio semantics. |
| **Disclosure / inspector** | Button with `aria-expanded` and `aria-controls` for Camera, result details or a drawer. Use native `details`/`summary` for inline non-modal disclosure, as in ASTRODEX distance details. | Don't express open/closed with `aria-pressed`. Don't nest a disclosure or another button inside an interactive row. |
| **Range / opacity** | Native `input[type="range"]` under its skin. Show distance only where the tier requires it (Hard and above). Provide a label, value and units, with formatted `aria-valuetext` and readable scale anchors. Real slider input and landmark choices set the estimate immediately, but do not submit it. Offer **Use preview** only before an estimate is set. Opacity applies live and displays a right-aligned percentage. | Don't make a draggable `div`, announce every slider tick, treat a programmatic value as the player's estimate, or make a drag the only way to adjust or reorder. |
| **Forms** | Use labeled native inputs for text, numeric and range entry, and the shared cockpit dropdown for compact single-choice lists. Keep a visible label and nearby instructions. | Don't use placeholders instead of labels or let flight shortcuts hijack editing. |

Use the control builders with messages and values from the caller's Effect UI view:

```ts
controlGroup(h, "Telescope sources", "source-options").children(
  pressedButton(h, toggleWebb, webbSelected, "source-option").children("Webb"),
  pressedButton(h, toggleHubble, hubbleSelected, "source-option").children("Hubble"),
)

let disabled: "" | undefined
if (noSources) disabled = ""
actionButton(h, start, { className: "launch-start", variant: "primary" })
  .attrs({ disabled, "aria-describedby": "source-status" })
  .children("Start")
```

**States.** Rest is a neutral plate and edge; hover is a small brightness change, not a selected state. Press feedback is transient; selected persists with edge and surface plus the correct semantic state. Keep the existing 2 px mint `:focus-visible` outline, normally offset 3 px (inset on flush, clipped rows). New touch controls need a 44 × 44 px hit area; don't copy older compact utility dimensions into new controls. Prefer native `disabled` for impossible actions plus visible reason text (e.g. “Select at least one source”); if an existing focusable `aria-disabled` pattern is necessary, guard the message as well as styling it. Labels, values and errors must make sense with color and motion removed.

## Cockpit, inspectors and archive

- **Type roles.** Use Geist 600 at 12/16 px with .06em uppercase tracking for launch actions, Explore's heading, Go and regular tools. On compact Explore and Flight actions, use 11/14 px and .04em tracking. Keep Start primary through its surface, not larger lettering; keep Explore a real heading. Keep survey and dropdown names in their native case. Use Geist Mono for coordinates, with 10/14 px captions, 12/16 px tabular values, and larger editable numbers. Tight Flight telemetry uses 11 px values and omits the redundant visible difficulty caption; secondary stamps such as PiP feed labels can stay smaller. Use Geist 13/18 px for short explanatory copy.
- **Cockpit.** On phones, use the bars in the [responsive contract](#responsive-contract). On wider screens, keep the atlas and exposure view as the work surface. Header: identity, view, score. At 340 px and below, move score and flight metrics beside the help tools instead of shrinking their text. Periphery: camera, coordinates, Lock Coordinates or result console, and the corner picture-in-picture (PiP). Reserve a bottom lane for imagery status and map credits so the Lock action and PiP don't move when the sky becomes transparent. Keep the aiming area clear and make decorative overlays pointer-transparent. Keep science and settings in drawers, not new permanent HUD panels.
- **Explore.** On phones, put live coordinates in the coordinate sheet and two sheet triggers in the bottom bar. On wider screens, align Camera, Projection, Surveys and Overlays in the same tool row. Keep live coordinates, the active panel, and the coordinate form in separate zones. Reserve the form's validation and marker-clear space so the fields and Go do not move. Use a named compact Clear marker action where space is tight so both fields can show signed decimal coordinates. Keep Share view feedback dismissible, with a selectable link even if clipboard access is denied. Place map credits and imagery status below the form. On compact screens keep one top row and one bottom action row.
- **Inspectors.** Reuse `.drawer.instrument` and the named Projection/Surveys/Overlays pattern. One settings inspector at a time. On phones, place it in the top sheet. The trigger opens a named region with a heading and an explicit close control. Match Escape/outside dismissal and return focus to the trigger on close; don't trap focus in a non-modal inspector. Cap height; scroll the contents, not the sky. Keep survey availability distinct from on/off. Display base first, with lower rows painted on top, and preserve keyboard Move up/down alongside drag reorder. Never re-sort a live or saved stack. Report fallback in the sky status; show retry, coverage and detail limits directly on the row. Put a six-dot drag handle on the left, the wavelength band next to the name and SOLO on the right. Keep opacity, credits and move buttons visible without a disclosure.
- **Search guides.** Render the projected footprint guide with a continuous opaque dark underlay and bright mint dashes above it. Keep the overlay at a fixed stroke weight and distinct from the solid target ring and amber pin.
- **Observation field.** Keep one Guess frame at the observation size, centered on the live camera. Field still zooms to the observation scale. Label Guess opacity as a guessed placement. Start with Observation off and do not consult target geometry or registration for the blend before Lock Coordinates. Hide both opacity sliders when Observation is off. Keep one slider in Camera when Observation is on, even at 0% opacity. Show the second slider only when the actual projected image is wide enough for the control, with extra room at the show threshold. Do not use the minimum aim marker to measure the image. Both sliders control the same value. Give them distinct accessible names. Camera's Observation and Frame toggles control the image and outline independently. Neither changes the camera pose.
- **Aligned comparison.** After Lock Coordinates, center the sky on the true target and fit its frame. Start a verified image at 50% with its outline visible. When Observation is on, use the same two opacity control locations in Reveal and Review, not in Details. Keep verified registration fixed when the image refines or the player pans. If the frame leaves the view or the slider does not fit below it, keep the slider in an available area of the sky. Do not align an unverified image. At zero opacity or in a secondary sky view, suspend refinement.
- **Gallery.** On compact screens, put the list in Browse and keep Browse, Selection and Original in the bottom row. Put Share view in Selection. Gallery scroll and camera are independent; activating a card sets the view, Return to target changes only its center, and Peek at sky preserves the previous opacity. Keep the source and credit next to the selection. Original is a separate modal image view, not a sky projection. Preserve the Gallery pose, blend, scroll and route on close, and restore focus to the launcher.
- **Metrics and feedback.** A metric has a label, tabular or mono value, and unit, not a colored tile by itself. Reserve `<output>` for changing readouts. Use short textual badges like “Required” or “Set” for state, not fake buttons. Use a polite `role="status"` for meaningful async changes; do not announce the timer or every coordinate update. Keep existing content visible while the map refines. When measured progress is available give `<progress>` a name; otherwise show what is loading. Distinguish loading, unavailable and genuinely empty; offer retry where recovery is possible.
- **Tooltips.** Keep descriptive tooltips supplementary: show on keyboard focus and hover, dismiss with Escape, and don't put actions inside them. Use an inline disclosure or inspector if the content is interactive or essential on touch. SIMBAD labels and tooltips stay neutral.
- **Flight guide.** Tour steps are interactive prompts, not ARIA tooltips. Dim and block the rest of the HUD outside the live pane and guide actions. Keep the prompt separate from scrolling pane content. Anchor it to the bottom bar on phones. Open Projection, Surveys, then Overlays. Show the step count. Use action builders for **Previous** (secondary, disabled on the first step), **Next** (primary, **Finish** on the last step), and **Skip tour** (quiet). Keep actions in the same order. Use a 4 px inset pseudo-element stroke in `--guide-attention`. Key `tour-attention` by step: the stroke pulses from orange to white-tinted orange twice (1.45 s per cycle, `ease-in-out`), then stays orange. Under reduced motion, it stays orange from the start. Do not animate prompt content or geometry, and do not use the orange stroke for ordinary hover, map data, selection or focus.
- **ASTRODEX.** Reuse the chronological/score-sorted record list, not a card gallery. Keep each attempt one named Review action with identity/date, a labeled three-up preview in the order **Observation / Your guess / Target**, and **Sky miss / Score**. Put Distance details in a sibling disclosure. Reserve each preview slot at load time and show a short fallback if its image cannot be fetched. Do not substitute the Target image for the player's guess or show a broken image. If images repeat information already in the row, keep `alt=""` and retain the visible feed labels.
- **Imagery.** Use credited real telescope/survey imagery; retain the exposure's framing and aspect ratio in play and reading views. Where primary Fit leaves space around the exposure, lighten only the blurred backing (brightness .76, opacity .84); keep foreground, Fill and PiP unchanged. Crop and shade the credited launch art for contrast; do not apply the launch crop to a clue or fill empty previews with unrelated stars. With no active survey above 0%, preserve overlays and show a static bottom warning, not a DSS2 backdrop. Reserve fallback and retry for positive-opacity selections. Retain survey attribution and science credits. Prefer fast local thumbnails where available.
- **Motion.** Use the existing short (~100–130 ms) feedback for buttons and contextual overlays. Do not animate geometry on every update or add flashing telemetry, ornamental parallax or perpetual decoration. Respect `prefers-reduced-motion` for both CSS animation and script-driven motion; retain a static status instead of an animated cue.

## Responsive contract

Use one top row and one bottom action row. Group Home and status on the left. Align Tools, the destination-labeled Guess or Observation switch, and Clear view on the right. Use Obs and the short score on narrow screens. Explore and Gallery omit the switch. Use matching gutters and gaps in both bars. Center labels in the bottom actions and cap the width of a lone action. Tools opens a vertical list for Camera, Projection, Surveys, Overlays and Help. Replace the list with the selected tool. Back returns to the list. Close returns to the sky. Observation offers Image tools and Help. Help contains Tutorial, music and credits. Put Hints in the bottom row in Observation. Keep Lock Coordinates and its save, retry or blocked status in the bottom row in Guess. On Hard and above, show Range required or Range set inside Estimate. Keep all action targets at least 44 × 44 CSS px.

Open one edge-attached sheet at a time. Top sheets open down from the toolbar; bottom sheets open up from the action bar. Keep the heading and Close visible while the body scrolls. In portrait, cap the sheet to 42% of the viewport height. On short landscape screens, cap sheet width to 46% and keep the sky center clear. If space is tight, protect Close and the commit action first. Use safe-area insets and let the viewport contract for the keyboard. Do not move the canvas or change its pose when a sheet opens. Leave exposed sky available for pan and pinch. Named triggers use `aria-controls` and `aria-expanded`. Close and Escape return focus to the trigger. Outside press closes without changing focus or canceling the sky gesture. Give nested dropdowns the first Escape. Do not trap focus.

Use Details in Reveal and Review for the result title, score, viewpoints and inline Science & credits. Put Finish flight in Details in Reveal only. Keep Next observation or Back to ASTRODEX in the bottom row. In Explore, place the coordinate form, live coordinates and marker actions in the coordinate sheet. Put the selectable link in the Share view sheet. In Gallery, selecting a card closes Browse. Selection holds the blend, credit, Return to target, Peek at sky and Share view. Original remains a separate modal. Launch, ASTRODEX, report and Credits remain pages.

Clear view closes the active sheet and stops held controls. It hides secondary controls and optional status. Keep the aim frame, required range status, Estimate, Lock Coordinates and save or retry status in Guess. Keep Next observation in Reveal, Back to ASTRODEX in Review, and a short warning if sky imagery is unavailable. Restore controls or Escape returns the bars with sheets closed. Reset Clear view on phase or route changes. Clear view and sheet placement add no history entries. Preserve the existing shared Explore camera and inspector fields.

During the phone guide, put the prompt and Previous, Next or Finish, and Skip tour in the bottom bar. Keep the prompt outside the active sheet body. Replace inactive actions and preserve the guide's dimming and finite pulse.

| Threshold | Behavior |
| --- | --- |
| **Desktop, 781 px and up** | Keep the three-part HUD header and 140 px lockup. Use `--gutter: clamp(16px, 2.3vw, 38px)`, 12 px frame inset, a 179 px camera rail, and PiP `clamp(142px, 15vw, 212px)` wide. Settings drawers are offset beside the camera. Main launch content is capped at 480 px; ASTRODEX content at 1060 px. |
| **780 px and below** | Use the compact rows and sheets. Keep one row at each edge and remove optional status before action labels. |
| **620 px** | ASTRODEX stacks identity, full-width triptych and metrics, in that order. |
| **520 / 415 / 370 px** | At 520 px reposition the launch art and use a vertical scrim. Reflow launch sources by their container width (415 and 250 px), not by viewport assumptions. On compact screens, the view switch belongs in the top row. |
| **Short landscape** | Use the phone bars and sheets on coarse-pointer landscape viewports up to 960 px wide and 480 px tall. Maintain `100dvh` and scroll the launch, archive or sheet body independently. |

Before merging a UI change, inspect launch, Guess and Reveal at desktop width, a narrow portrait (390 px and 360 px), and short touch landscape. Open the affected drawer, use Tab/Shift+Tab, Enter/Space and Escape, and test an unavailable or empty state. Check focus visibility, readable contrast over bright imagery, labels at browser zoom, 44 px targets on new touch controls, and reduced motion. Check that the PiP, result/lock action and drawer do not cover one another. Prefer moving or disclosing secondary controls over shrinking the main action or covering the sky.

## Cockpit dropdown

Use `cockpitDropdown` from `src/cockpit-dropdown.ts` for a compact, single-choice list that needs to collapse: ASTRODEX sort, SURVEYS filters, and Range landmarks. Keep the label visible above the current value. Keep short choices visible as peer controls when there is enough room, and use independent pressed buttons for multi-select. Use a native select only as the fallback when the browser lacks the Popover API. Do not use an ARIA menu or an editable combobox.

Use one stable, unique control ID and unique string option values. Pass a typed Effect UI message per option. A filter or sort has a controlled `value` and names its neutral entry explicitly (“All surveys”). A command picker such as Range landmarks uses a purposeful placeholder and omits `value`; it does not claim to record the committed range. Disabled choices stay in context but cannot be activated. Do not silently replace a selected item because the popup opened.

The button exposes its current value and expanded state. The named listbox owns focus while open. Arrows, Home/End and typeahead move the active outline past disabled options; Enter/Space commits. Escape cancels and restores focus to the trigger; outside interaction dismisses without stealing focus. Tab continues the page's normal focus order. The active mint edge is not selection: a selected item also has an inset dot and selected-surface treatment. Keep the popup keyboard-focus outline visible.

Anchor the square Modern popup to the trigger, 4 px apart; flip above when below is tighter, preserve an 8 px viewport margin, and scroll the list instead of stretching beyond the screen. Use the shared dark surface and mint/edge tokens. Use 44 px rows and triggers on narrow or coarse-pointer layouts. Don't put buttons, checkboxes, descriptions longer than one short line, or additional interactive content inside options; use an inspector for those.

```ts
cockpitDropdown(h, {
  id: "astro-dex-sort",
  label: "Sort by",
  value: model.journalSort,
  options: JournalSort.literals.map(sort => ({
    value: sort,
    label: sortLabels[sort],
    message: M.SortJournal({ sort }),
  })),
})
```
