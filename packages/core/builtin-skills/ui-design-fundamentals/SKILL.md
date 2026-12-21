---

name: ui-design-fundamentals
description: The fundamentals of good interface design for websites, web apps, desktop and mobile apps, such as hierarchy, spacing, type scale, colour and contrast, states and platform conventions, drawn from WCAG, Nielsen Norman Group, Material Design, Apple's Human Interface Guidelines and Refactoring UI. Use whenever a task has a user interface.
license: Apache-2.0 (see LICENSE). Written for LarkCode; it summarises and links the public sources it names.
---

# UI Design Fundamentals

A short, opinionated summary of what well-regarded design guidance agrees on. The sources are listed at the end; when
a rule here and the project's own design system disagree, the project wins.

## In LarkCode

- **Design (HLD):** write the design direction before anything is planned: the feel in a sentence or two, tied to
  the subject and the audience; the type (families, a scale, body size and line height); a palette of 4 to 6 named
  colours with their roles and the contrast of text on each background; spacing and radius scales; the layout of
  each main screen, drawn as a styled HTML mock; and the states every screen needs. Turn a style word in the request ("sketch", "minimal",
  "playful") into specific, high-quality choices, not the first thing that comes to mind. When the project already
  has a look, the direction is to match it.
- **Plan (LLD):** the first UI chunk sets up the tokens (CSS custom properties, a theme file, or the platform's
  equivalent) and the base styles; later chunks use only those tokens, never a new one-off colour or size.
- **Chunks:** every chunk that adds UI follows the direction. For a web UI, LarkCode screenshots the page after the
  chunk, checks it automatically and has a design reviewer compare it with the direction, and sends back what they
  find; still check your work against the checklist at the end.

## Hierarchy first

- Every screen has one primary job. Make the one thing a person most needs (the main action, the key number, the
  live content) the most prominent, and let everything else recede.
- Build hierarchy with size, weight and colour together, not size alone. Secondary text gets a quieter colour or a
  lighter weight rather than a smaller size that is hard to read.
- Emphasise by de-emphasising: soften the competitors rather than shouting louder. One primary button per view;
  the rest are secondary (outlined or tinted) or tertiary (text).
- Design the content first, the chrome last. Start from real content and its longest and emptiest forms.

## Spacing and layout

- Use a spacing scale built on 4 or 8 px (for example 4, 8, 12, 16, 24, 32, 48, 64, 96) and pick from it only. Most
  interfaces have too little whitespace: start generous and remove space, not the other way round.
- Group by proximity: space inside a group is clearly smaller than the space between groups, so borders and boxes
  are rarely needed to show what belongs together.
- Align everything to a few edges. Left-align text in left-to-right languages; centre only short, standalone
  lines. Keep running text to about 45 to 80 characters a line.
- Layout follows content: a narrow form shouldn't stretch to fill a wide screen. Design the smallest screen first
  for the web, then add columns where there is room.
- Use fewer containers. Not everything needs a card; cards for everything flatten the hierarchy.

## Typography

- At most two families (often one is enough). Choose them for the subject, and load them properly (with a fallback
  stack and `font-display: swap` on the web); never fall back on a novelty system font such as Comic Sans to suggest
  a style.
- A type scale with a fixed ratio (about 1.2 to 1.333), for example 12, 14, 16, 20, 24, 30, 36, 48. Body text 16 px
  or larger on the web (17 pt on iOS, 14 to 16 sp on Android). Line height about 1.4 to 1.6 for body text and
  tighter (1.1 to 1.25) for large headings.
- Two or three weights are plenty. Use sentence case for headings, labels and buttons.
- Numbers that are compared or that update (timers, scores, prices) use tabular figures.

## Colour and contrast

- Start in greyscale and get the hierarchy right; then add colour with a purpose. Build each colour as a range of
  shades (around 9 steps from light to dark) rather than one hex value, and give greys a slight tint of the
  brand's hue.
- One accent colour for the primary action and the current selection; semantic colours for success, warning and
  danger; everything else neutral.
- Contrast (WCAG 2.2 AA): 4.5:1 for normal text, 3:1 for large text (24 px, or 18.5 px bold) and for the edges of
  controls, focus indicators and meaningful graphics. Never put grey text on a coloured background; use a lighter
  or darker shade of that colour instead.
- Never use colour as the only signal; add an icon, a label or a pattern. Design dark mode as its own palette (raise
  surfaces by lightening them, desaturate bright colours), not as inverted colours.

## Depth, shape and motion

- Pick one radius scale and one shadow scale (for example small for controls, medium for cards, large for dialogs)
  and use them consistently; nested corners get a smaller radius than their parent.
- Shadows show elevation, so things that float (menus, dialogs) cast more shadow than things that sit (cards).
- Motion explains change: what appeared, where it came from, what it is linked to. Keep it short (about 150 to
  300 ms), ease out on entry, and respect reduced-motion settings.

## Interaction and states

- Follow Nielsen's usability heuristics: show system status, speak the user's language, let people undo, stay
  consistent, prevent errors, prefer recognition over recall, keep it minimal, and help people recover from errors.
- Every interactive element has hover (where a pointer exists), focus, active, disabled and, where it applies,
  loading states. Focus is always visible.
- Every view has its empty, loading, error, partial and full states designed, plus very long and very short content.
  An empty state says what to do next.
- Targets: at least 24 by 24 CSS px on the web (WCAG 2.2), 44 by 44 pt on iOS and 48 by 48 dp on Android. Put the
  most-used actions within easy reach and make them large (Fitts's law); keep the number of choices on a screen
  small (Hick's law).
- Feedback within 100 ms for direct actions; show progress for anything over about a second.

## Platform conventions

- **Web:** semantic HTML first (buttons, links, labels, headings in order), then style it. Responsive from about
  320 px wide upward. Respect browser zoom and the user's font size.
- **iOS and macOS:** follow Apple's Human Interface Guidelines: system navigation patterns (tab bars, navigation
  stacks, sheets), SF Pro or Dynamic Type sizes, safe areas, and the platform's controls rather than look-alikes.
- **Android:** follow Material Design 3: its type and colour roles, elevation, navigation bar or rail, and 48 dp
  targets.
- **Desktop apps:** menus and keyboard shortcuts for every main action, resizable windows that keep working at
  small sizes, and the platform's conventions for dialogs and button order.
- **Games and playful work:** a strong illustrative style is welcome, but the controls and text around it still
  follow the rules above.

## Before calling a screen done

1. Is the primary action obvious within a second, and is there only one?
2. Does every size, colour, radius and shadow come from the tokens?
3. Does text meet contrast, and does nothing rely on colour alone?
4. Does it work at 320 px wide, at 200% zoom and with the keyboard only?
5. Are the empty, loading and error states designed?
6. Does it look made for this subject, or could it be any app? Remove one decoration.

## Sources

- W3C, Web Content Accessibility Guidelines (WCAG) 2.2: https://www.w3.org/TR/WCAG22/
- Nielsen Norman Group, 10 Usability Heuristics for User Interface Design: https://www.nngroup.com/articles/ten-usability-heuristics/
- Google, Material Design 3: https://m3.material.io/
- Apple, Human Interface Guidelines: https://developer.apple.com/design/human-interface-guidelines/
- Adam Wathan and Steve Schoger, Refactoring UI: https://www.refactoringui.com/
- Matthew Butterick, Practical Typography: https://practicaltypography.com/
- Jon Yablonski, Laws of UX: https://lawsofux.com/
