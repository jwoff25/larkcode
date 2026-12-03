# LarkCode brand assets

Larkun, the LarkCode bird. Black `#222222` outline, yellow `#FFD600` belly.

| File                        | Use                                                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `larkcode-bird.png`         | The bird on a transparent background, for light backgrounds (README, docs). 1024×1024.                     |
| `larkcode-bird-sticker.png` | The bird with a white body and outline, readable on light and dark backgrounds. 1024×1024.                 |
| `larkcode-app-icon.png`     | The app icon: the sticker bird on a yellow rounded square. Same file as `packages/desktop/build/icon.png`. |

Where the bird is used:

- Desktop app: the icon (`packages/desktop/build/icon.png`, which electron-builder turns into `.icns` and `.ico`),
  the start screen and the project header. The UI inlines a 144×144 copy of the sticker as a data URL in
  `packages/ui/src/logo.ts`.
- Documentation site: `site/content/public/logo.png` (nav bar and home page) and `favicon.png`.
- Command line: an ASCII version in `packages/cli/src/banner.ts`, shown on `larkcode help`, `init` and `doctor` when
  stdout is a terminal.

This bird comes from the "Larkun" mascot in the original logo pack, with the graph arrow on its head redrawn as a
plain round head.

To regenerate `logo.ts` after changing the sticker:

```bash
python3 -c "from PIL import Image; Image.open('docs/brand/larkcode-bird-sticker.png').resize((144,144), Image.LANCZOS).save('/tmp/logo.png', optimize=True)"
printf '%s' "$(base64 -w0 /tmp/logo.png)"   # paste after data:image/png;base64, in packages/ui/src/logo.ts
```
