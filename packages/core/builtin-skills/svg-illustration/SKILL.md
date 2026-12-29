---

name: svg-illustration
description: How to put icons, illustrations, logos and other SVG artwork in a web interface so they look professionally drawn. Covers when to use an icon library or a real asset instead of drawing, and how to plan, construct, shade and check a drawing made in code. Use whenever a web interface needs an icon, picture or illustration.
license: Apache-2.0 (see LICENSE). Written for LarkCode.
---

# SVG Illustration

SVG written from imagination goes wrong in the same ways: parts that don't touch, blobs that don't read as anything,
mixed styles, a cartoon where the page needed a photo. You can't see what you draw, so draw less, use existing
artwork where there is some, and construct the rest from simple shapes at coordinates you have worked out.

## In LarkCode

- **Design (HLD):** say in the design direction which pictures the product has and where each comes from: the user's
  file, an icon library, or drawn in code. For drawn ones, set one style (see "One style" below). Ask the user for
  photos, logos and mascots only they can supply.
- **Mocks:** nothing outside can load, so inline the few icons a screen needs, in the style of the library the product
  will use. Where the product will show a photo, draw a plain tinted panel with a short label, never an imitation
  of the photo.
- **Chunks:** put each illustration in its own component or `.svg` file, away from layout code. LarkCode screenshots
  the page and a design reviewer looks at the drawings. When one comes back, simplify it, replace it with a library
  icon or remove it. Don't add detail to a drawing that doesn't read.

## Draw or don't

Take the first that fits:

1. **The user's own artwork:** files in the project or sent in the chat. Never redraw a logo or mascot.
2. **Interface icons:** one icon library for the whole product, the one the project has, or else `lucide-react` (or
   the `lucide-*` package for the framework). Don't hand-draw a common icon, use emoji as icons, or mix libraries.
3. **Other companies' logos:** the `simple-icons` package or the company's own file, never from memory.
4. **No picture:** strong type, real product UI, real data or a well-set colour area often beats an illustration. A
   section doesn't need a picture to be finished, and scattered blobs, waves and sparkles are not design.
5. **Drawn in code:** good for objects made of simple shapes (a mug, a plant, a book, a building, a planet), abstract
   geometric compositions, patterns, diagrams and simple maps.

Don't attempt realistic people, faces, hands, animals in motion, vehicles in perspective or photographic scenes. Show
the subject through its objects instead (a barber's scissors and comb, not a barber), or leave a sized slot for the
user's image and tell them so.

## One style

Decide these once, and use them for every drawing in the product:

- **Construction:** flat filled shapes, or outlines of one stroke width with round caps and joins. Not both.
- **View:** straight from the front or the side. Never mix views in one drawing. For isometric, compute every point:
  `x = (a - b) * 0.866`, `y = (a + b) * 0.5 - h`.
- **Colour:** 3 to 5 hues from the design system's palette, each in 2 or 3 tones (base, shade, light). Use CSS
  variables where dark mode changes them. Avoid gradients as a substitute for form.
- **Light:** from one side. Every object has its shade on the other side.
- **Corners and detail:** the same corner radius and amount of detail in every object.

## Plan before writing paths

1. **Name the subject** and the 3 to 6 parts that make it recognisable. If it wouldn't read as a solid black
   silhouette, choose a clearer view or object.
2. **Set the canvas:** a `viewBox` in round units, such as `0 0 320 240` (24 by 24 for icons). Keep every shape inside
   it with a margin of about 5%, including stroke widths.
3. **Set the anchors:** a ground line every object rests on, a centre line for each object, and a box (x, y, width,
   height) for each part. Check proportions against the real thing: a mug is about as wide as it is tall, and a door
   is about twice as tall as it is wide.
4. **Order the layers** back to front: background, contact shadows, far parts, near parts, details.
5. **Plan the other widths.** Make a group of each figure with what belongs to it: its platform, label, light and
   shadow, in one box with one set of coordinates, also when some are HTML placed over an SVG. On a phone, keep each
   group whole and close to its size on a wide screen, and move the groups closer together: a wide scene is mostly the
   space between them. A beam starts at its lamp and ends on the floor around the figure it lights. Don't shrink the
   whole scene until its labels can't be read, don't stretch the background to another shape (let the wall and floor
   run on instead), and don't put controls over the figures or labels.

## Construct

- Use `rect`, `circle`, `ellipse`, `line` and `polygon` first. Write a `path` only for an outline they can't make, with
  as few points as possible (usually 4 to 8). Many small curves make a lumpy blob.
- Use whole-number coordinates. Close filled paths with `Z`.
- **Attach parts by overlapping them.** A handle, leaf, leg or branch starts inside its parent and is drawn before it,
  so the parent hides the join. Two shapes that only touch show a gap.
- **Smooth curves:** where two `C` segments meet, the control points on either side lie on a straight line through the
  shared point (or use `S`). For a symmetric shape, mirror the x values around its centre line.
- **Repeat by reuse:** draw one leaf, window or petal around `0 0`, then place it with `<use>` and
  `translate() rotate() scale()`. Generate long series (ticks, rays, dots, waves) with a loop and `Math.sin` or
  `Math.cos`, not by hand, and round the results so server and browser markup match.
- **Shade by clipping:** put the shade shape over the base and clip it to the base's outline, so it can't spill out.
- Ground each object with a flat ellipse under it. Leave empty space around the subject.
- Vary size: one large main object, one or two smaller ones. Equal objects in a row look like clip art.

## A worked example

Everything rests on y=204, the leaves start inside the pot, the handle is hidden behind the mug, and the light comes
from the left. Follow the method, not the subject: draw what this product is about, in its own palette.

```svg
<svg viewBox="0 0 320 240" role="img" aria-labelledby="desk-title">
  <title id="desk-title">A mug beside a potted plant</title>
  <defs>
    <path id="desk-leaf" d="M0 0C-20 -18 -20 -52 0 -80C20 -52 20 -18 0 0Z" />
    <clipPath id="desk-pot"><path d="M58 142H142L132 204H68Z" /></clipPath>
    <clipPath id="desk-mug"><path d="M186 140H254V188A16 16 0 0 1 238 204H202A16 16 0 0 1 186 188Z" /></clipPath>
  </defs>
  <!-- ground: every object rests on y=204 -->
  <circle cx="160" cy="116" r="100" fill="#E8EFE6" />
  <ellipse cx="104" cy="205" rx="52" ry="5" fill="#C3D1C2" />
  <ellipse cx="226" cy="205" rx="50" ry="5" fill="#C3D1C2" />
  <!-- plant: one leaf, reused; back leaves darker; all start inside the pot -->
  <g fill="#2F6B4F">
    <use href="#desk-leaf" transform="translate(100 146) rotate(-62) scale(.9)" />
    <use href="#desk-leaf" transform="translate(100 146) rotate(62) scale(.9)" />
    <use href="#desk-leaf" transform="translate(100 146) scale(1.3)" />
  </g>
  <g fill="#4C9A6E">
    <use href="#desk-leaf" transform="translate(100 148) rotate(-32) scale(1.1)" />
    <use href="#desk-leaf" transform="translate(100 148) rotate(32) scale(1.1)" />
  </g>
  <!-- pot: base, shade clipped to it, then the rim over the leaf stems -->
  <path d="M58 142H142L132 204H68Z" fill="#D9734E" />
  <path d="M112 142H142V204H104Z" fill="#B95A39" clip-path="url(#desk-pot)" />
  <rect x="52" y="130" width="96" height="16" rx="4" fill="#E58A66" />
  <!-- mug: handle first, so the body hides its ends -->
  <path d="M250 154H262A14 14 0 0 1 262 182H250" fill="none" stroke="#2B4A6F" stroke-width="9" />
  <path d="M186 140H254V188A16 16 0 0 1 238 204H202A16 16 0 0 1 186 188Z" fill="#3E6799" />
  <rect x="234" y="140" width="20" height="64" fill="#2B4A6F" clip-path="url(#desk-mug)" />
  <path d="M208 126C200 116 216 110 208 98M230 126C222 116 238 110 230 98" fill="none"
    stroke="#9DB3A5" stroke-width="5" stroke-linecap="round" />
</svg>
```

## Write it properly

- Always a `viewBox`. Size it with CSS and keep its aspect ratio.
- `id`s are shared by the whole page: prefix them per drawing, and use `useId()` in a React component that can appear
  twice. In JSX, attributes are camelCase (`strokeWidth`, `clipPath`).
- Icons use `currentColor`, and have `aria-hidden="true"` next to a text label. A button with only an icon has an
  `aria-label` on the button.
- A picture that carries meaning has `role="img"` and a `<title>`; a decorative one has `aria-hidden="true"`.
- Put words in HTML beside the drawing rather than in `<text>`, which doesn't wrap or follow the page's fonts in a file.
- Animate `transform` and `opacity` only, a little, and stop under `prefers-reduced-motion`.

## Before calling a drawing done

Go through the numbers, since you can't see the picture:

1. Is every part's box inside the `viewBox`, and does every attached part overlap its parent?
2. Does every object stand on the ground line, with the same light side?
3. Are the layers in the right order, with nothing important covered?
4. At a phone's width, is it still the same scene: light on what it lights, shadows under their objects, nothing
   stretched, covered or cut off?
5. Would someone name the subject without the caption, at the size it is shown?
6. Does it match the product's other drawings and icons in style, colour and stroke?
7. Would the page be better with a library icon, or without it? If so, take it out.
