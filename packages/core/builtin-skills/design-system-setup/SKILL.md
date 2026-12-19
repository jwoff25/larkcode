---

name: design-system-setup
description: How to set up and keep to a web UI's component kit and design tokens, such as shadcn/ui on Tailwind CSS or plain CSS custom properties, so every screen is assembled from well-made parts instead of one-off styles. Use whenever a task builds or changes a web interface.
license: Apache-2.0 (see LICENSE). Written for LarkCode; it summarises the public conventions of the kits it names.
---

# Design System Setup

Good interfaces are assembled, not improvised: a small set of tokens (colours, type, spacing, radius, shadow) and
a kit of components that already handle states, focus and accessibility. This skill says how to set them up once
and then keep to them. When the project already has a kit or tokens, use those and skip the setup.

## In LarkCode

- **Design (HLD):** the design system names the kit and lists the tokens (palette with roles, fonts, type scale,
  spacing and radius). LarkCode checks the palette's contrast and saves it.
- **Plan (LLD):** the first UI chunk sets up the kit and writes every token into one place. No later chunk adds a
  colour, size or font that isn't a token.
- **Chunks:** build screens from the kit's components and the tokens. After each UI chunk LarkCode opens the page,
  screenshots it, checks contrast, tap targets, phone widths and stray colours, fonts and sizes, and a design
  reviewer compares the screenshots with the HLD. What they find comes back to you to fix, so keep to the tokens.

## Tokens: one source of truth

- Name tokens by role, not by value: `background`, `foreground` (text), `muted-foreground`, `primary`,
  `primary-foreground`, `card`, `border`, `ring`, `destructive`. A role name survives a palette change; `blue-500`
  in a component doesn't.
- Map the HLD's palette roles onto these names: background → `background`, surface → `card` (and `popover`),
  text → `foreground`, muted-text → `muted-foreground`, primary → `primary`, on-primary → `primary-foreground`,
  accent → `accent`, border → `border` and `input`, danger → `destructive`.
- Keep the scales: spacing on the 4 or 8 px grid, the type scale's sizes only, one radius scale. Dark mode is a
  second set of values for the same names, never different names.

## React with shadcn/ui on Tailwind CSS (v4)

shadcn/ui is not a package you import: its components are source files you own, normally added with its CLI. You
write files rather than run commands, so write them as the CLI would:

- `package.json` dependencies: `tailwindcss` and its Vite or PostCSS plugin (`@tailwindcss/vite` or
  `@tailwindcss/postcss`), `class-variance-authority`, `clsx`, `tailwind-merge`, `lucide-react` for icons,
  `radix-ui` for the primitives the components use, and `tw-animate-css` for their animations.
- `components.json` at the root, `src/lib/utils.ts` with the `cn(...inputs)` helper (`twMerge(clsx(inputs))`), and
  each component in `src/components/ui/<name>.tsx` (button, input, label, card, dialog...), using `cn` and `cva`
  variants exactly in shadcn's style. Add only the components the chunk uses.
- The tokens live in the main stylesheet: `@import "tailwindcss";`, the tokens as CSS variables in `:root` (and
  `.dark`), and an `@theme inline` block that maps them to Tailwind's names, such as
  `--color-background: var(--background);`, `--color-primary: var(--primary);`, `--font-sans: <body font>;` and
  `--radius-lg: var(--radius);`. Components then use `bg-background`, `text-muted-foreground`, `rounded-lg`.
- Never write a raw colour (`bg-[#3b82f6]`, `text-gray-500`) or an off-scale size (`p-[13px]`) in a component.
- Load the fonts properly: `@fontsource/<family>` packages or a `<link>` with `display=swap`, plus a fallback stack.

Vue (shadcn-vue) and Svelte (shadcn-svelte) follow the same file layout and token names in their own syntax.

## A page without a framework

- One stylesheet, such as `styles/tokens.css`, defines every token as a custom property on `:root` (and in a
  `@media (prefers-color-scheme: dark)` block, or under `[data-theme="dark"]`, when there is a dark mode):
  `--color-background`, `--color-foreground`, `--color-primary`, `--font-body`, `--text-base`, `--space-4`,
  `--radius-md`...
- A second stylesheet sets the base: box-sizing, the body font and colour, headings on the type scale, focus
  rings, and a few component classes (`.button`, `.button--primary`, `.input`, `.card`) built only from tokens.
- Every other rule uses `var(--...)`. Load the stylesheets in this order in every page.

## Native apps

Use the platform's components and theme rather than custom look-alikes: SwiftUI's system controls with an asset
catalogue of named colours and Dynamic Type; Material 3 components with a `MaterialTheme` (Compose) or
`ThemeData(colorScheme: ...)` (Flutter) built from the palette.

## Before calling a chunk done

1. Does every colour, font, size, spacing and radius in the new code come from a token?
2. Are new controls the kit's components, with their hover, focus, disabled and loading states?
3. Does the screen still work at 390 px wide, and is every control at least 24 by 24 px?
