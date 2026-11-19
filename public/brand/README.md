# ShipMantra brand assets

The ShipMantra logo is the **"Rising M"** mark: the letter M drawn as one continuous line, whose last stroke turns into a brass arrow pointing up and to the right (orders moving, the business growing).

All files in this folder, plus `app/favicon.ico`, `app/icon.svg`, `app/apple-icon.png`, `app/opengraph-image.png` and `app/components/brand/logoPaths.ts`, are generated. Don't edit them by hand.

## Regenerate

```sh
npm run brand:export
```

The command runs two scripts:

1. `scripts/brand/build-wordmark.mjs` writes every SVG from the master geometry.
   - The wordmark is set in Archivo ExtraBold and converted to outlines with opentype.js. The font is downloaded from Google Fonts into the OS temp folder; it is not committed.
   - It also writes the outlines to `logoPaths.ts` for the `<ShipMantraLogo>` component.
   - The SVGs are cleaned with SVGO. `viewBox` is kept and the two coloured paths are never merged.
2. `scripts/brand/export.mjs` rasterises the SVGs with sharp and png-to-ico.

## Files

### Marks

| | File | Use |
|---|---|---|
| ![](shipmantra-mark.svg) | `shipmantra-mark.svg` | Mark on light backgrounds |
| ![](shipmantra-mark-dark.svg) | `shipmantra-mark-dark.svg` | Mark on dark backgrounds |
| ![](shipmantra-mark-mono-black.svg) | `shipmantra-mark-mono-black.svg` | Single-colour print, stamps |
| ![](shipmantra-mark-mono-white.svg) | `shipmantra-mark-mono-white.svg` | Single-colour on dark |

### App icons

| | File | Use |
|---|---|---|
| ![](shipmantra-app-icon.svg) | `shipmantra-app-icon.svg` | App icon: graphite tile, mark at 72% |
| ![](shipmantra-app-icon-small.svg) | `shipmantra-app-icon-small.svg` | 16–32px: stroke 8.5, mark at 78% |
| ![](shipmantra-app-icon-maskable.svg) | `shipmantra-app-icon-maskable.svg` | Source of the maskable PWA icon: full bleed, mark at 60% |

### Logos

| | File | Use |
|---|---|---|
| ![](shipmantra-logo.svg) | `shipmantra-logo.svg` | Horizontal lockup, light backgrounds |
| ![](shipmantra-logo-dark.svg) | `shipmantra-logo-dark.svg` | Horizontal lockup, dark backgrounds |
| ![](shipmantra-logo-mono-black.svg) | `shipmantra-logo-mono-black.svg` | Single colour |
| ![](shipmantra-logo-mono-white.svg) | `shipmantra-logo-mono-white.svg` | Single colour on dark |
| ![](shipmantra-logo-stacked.svg) | `shipmantra-logo-stacked.svg` | Stacked lockup, light |
| ![](shipmantra-logo-stacked-dark.svg) | `shipmantra-logo-stacked-dark.svg` | Stacked lockup, dark |

### Rasters

| File | Size | Use |
|---|---|---|
| `icon-192.png`, `icon-512.png` | 192, 512 | PWA icons (`/site.webmanifest`) |
| `icon-maskable-512.png` | 512 | PWA maskable icon |
| `shipmantra-logo@1x.png`, `@2x.png`, `@3x.png` | 40 / 80 / 120 px high | Light lockup, transparent |
| `shipmantra-logo-dark@2x.png` | 80 px high | Email header on `#17191D` |
| `social-avatar-800.png` | 800×800 | WhatsApp, LinkedIn, Instagram, Google profiles |
| `og-image.png` | 1200×630 | Share preview (also `app/opengraph-image.png`) |
| `app/favicon.ico` | 16, 32, 48 | Browser tab |
| `app/apple-icon.png` | 180×180 | iOS home screen |

## Colours

| Name | Hex | Use |
|---|---|---|
| Graphite (ink) | `#17191D` | Ink part of the mark on light backgrounds; app-icon tile |
| Brass | `#C4953F` | Arrow part of the mark (always); "Mantra" on light |
| Brass light | `#E7C27A` | "Mantra" on dark backgrounds |
| White | `#FFFFFF` | Ink part of the mark on dark backgrounds |

## Lockup proportions

- Mark height = cap height × 1.35.
- The gap between mark and text = 0.35 × mark height.
- The text is vertically centred on the mark.
- Type: Archivo ExtraBold (800), letter-spacing −0.02em. "Ship" is set in ink and "Mantra" in brass (or brass light on dark).

## Clear space and minimum size

- **Clear space:** keep empty space equal to the height of the arrow head (about ¼ of the mark height) on all sides.
- **Minimum sizes:** mark 16px; lockup 96px wide on screen, 25mm in print.

## Do

- Keep the arrow brass on every coloured version.
- Use graphite ink on light backgrounds and white ink on dark.
- Use the mono files when only one colour is possible.

## Don't

- Rotate, stretch, outline or recolour the arrow.
- Add shadows or gradients.
- Redraw the mark or reset the wordmark in live text.

## In code

```tsx
import ShipMantraLogo, { SHIPMANTRA_COLORS } from "@/app/components/brand/ShipMantraLogo";

<ShipMantraLogo />                                  // lockup, light, mark 32px high
<ShipMantraLogo theme="dark" size={28} />           // on a dark bar
<ShipMantraLogo variant="mark" size={14} title="" />// decorative, next to the word
<ShipMantraLogo variant="app-icon" size={48} />
```
