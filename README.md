<p align="center">
  <img src="src-tauri/icons/icon.png" width="104" alt="">
</p>

<h1 align="center">PhotoPane</h1>

<p align="center">
  A lightweight, modern image editor for Windows, macOS, and Linux.<br>
  All the familiar tools, without the clutter.
</p>

<p align="center">
  <a href="https://github.com/sokoloff-rv/photopane/releases/latest"><b>Download</b></a> ·
  <a href="https://app.photopane.net/"><b>Try in Browser</b></a> ·
  <a href="README.ru.md">Русская версия</a>
</p>

![A poster made of layers in PhotoPane: a photo of a hiker in the rain, a color layer with a mask, and editable text with layer styles](docs/screenshots/en/main.jpg)

PhotoPane handles everything most people open a heavy photo editor for — fixing light and color, retouching, making clean cutouts, combining layers, and adding editable text — without the bloat. It opens layered Photoshop files, runs offline, and the installer is only about 9 MB on Windows and 20 MB on macOS. Your images stay on your computer and are never uploaded unless you explicitly run a cloud AI tool with your own API key.

## Why PhotoPane

- **Lightweight and offline:** An installer of about 9 MB on Windows and 20 MB on macOS, starts fast, opens layered `.psd` files, and needs no account or subscription.
- **Live GPU adjustment chains:** Keep multiple adjustment and filter windows open at the same time — they stack into a live pipeline with a Before / After split and render smoothly on your graphics card.
- **Local retouching and upscaling:** Content-Aware Fill (a classic algorithm or the MI-GAN and LaMa neural networks) and a built-in 2x/4x AI upscaler run directly on your machine with no cloud uploads required.
- **True side-by-side Compare:** Split the workspace into two independent copies of your document, each with its own full history, synced pan/zoom, and automatic scale matching after upscaling.
- **Optional, transparent AI:** Bring your own Recraft, Bria, or Topaz Labs (desktop app only) keys when you want them — PhotoPane validates limits before uploading, shows what an operation costs up front (and your balance, where the service reports it), and tracks spending locally.

## What it can do

**Layers & typography.** Work freely with layer groups, layer masks, clipping masks, 17 blend modes, opacity, and locked transparency. Add live layer styles — drop shadow, stroke, bevel and emboss, color and gradient overlays — that update as you edit. Free Transform includes distortion and perspective, and text layers stay editable with system fonts and Google Fonts. As you arrange layers, they snap to each other's edges and centers and to equal gaps, with the matching spacing marked in pixels.

**Light and color.** A single **Adjust** window brings together light, color, skin tone, clarity, grain, and vignette — complete with an Auto button and custom presets. For finer control, open Levels, Curves, the HSL Mixer, or Toning. Every adjustment previews live as you move the sliders, and several windows can stay open at once.

![Curves and Adjust open together over a photo of a woman in a red coat, with the Before / After line across it](docs/screenshots/en/adjust.jpg)

**Retouching.** Remove distractions with the Spot Healing Brush, Clone Stamp, and local Content-Aware Fill — just select what you want gone and PhotoPane rebuilds the area from surrounding textures right on your computer, with a classic algorithm or a local neural network (MI-GAN or LaMa). You also get Blur, Sharpen, Smudge, Dodge, Burn, and Color Replacement brushes.

**Filters.** Apply Gaussian, Motion, Radial, and Surface blur, or shape depth of field directly on the photo with Field Blur, Iris Blur, and Tilt-Shift with bokeh highlights. Unsharp Mask, Dehaze, Reduce Noise, Glow, Halftone, Emboss, 3D color LUTs (`.cube`), and more all support a Before / After split, with heavy filters accelerated on your GPU.

![Iris Blur with its handles on the canvas: the dancer stays sharp, the hall around her is blurred](docs/screenshots/en/blur.jpg)

**Selections & crop.** Make precise cutouts with rectangular and elliptical marquees, freehand, polygonal, and magnetic lassos (with Ctrl+drag point tweaking), and the Magic Wand, then refine edges with feather, expand, contract, and smooth. Crop freely, lock to ratios or exact pixel sizes, straighten angled shots with Perspective Crop, or expand past the canvas edges and fill the new space with a solid color, local content-aware fill, or AI.

**Compare.** Split the workspace into two independent copies of your document with their full history intact. Step one version back or try a different edit and inspect both side by side with synced zoom and pan.

![The original portrait and its black-and-white version side by side](docs/screenshots/en/compare.jpg)

**Files & color profiles.** Open PNG, JPEG, WebP, GIF, BMP, AVIF, and PSD files. Save PSD with layers, masks, styles, and editable text, or export to JPEG, PNG, WebP, and PDF with a live file-size preview as you choose the quality. Batch-process folders or groups of files in one go, and work accurately across sRGB, Display P3, and Adobe RGB color profiles.

**Optional AI.** Upscale images 2x or 4x with a local model (downloaded once, then works offline), or connect Recraft, Bria, and, in the desktop app, Topaz Labs using your own API keys (PhotoPane picks the right Topaz model for your photo automatically). Enhance Quality cleans noise and compression marks from a layer with the same models, without changing the image size. Remove backgrounds onto a non-destructive mask, select subjects, fill a selected area with something you describe, or extend images while cropping, describing what should appear in the new area — with upfront size checks, per-operation cost previews, account balances, and local spending tracking.

**Learn as you go.** Open **Help → Learn PhotoPane** (`F1`) for a searchable, plain-language guide to every tool, adjustment, and filter in a floating window that stays beside your work.

![The Learn PhotoPane window open beside a photo, at the section about tools](docs/screenshots/en/learn.jpg)

The interface is available in English and Russian, with the keyboard shortcuts you already know from Photoshop. Your settings, tool options, and presets can be exported to a file and imported on another computer (**Edit → Settings → Transfer Settings**).

## Download

Grab the latest release from the [Releases](https://github.com/sokoloff-rv/photopane/releases/latest) page:

| System | File |
| --- | --- |
| Windows 10 and 11 | `…-setup.exe` (installer) or `.msi`; `…_portable.zip` — the portable version, runs without installation (from a USB stick, for example) |
| macOS 11 and newer (Apple Silicon and Intel) | `.dmg` |
| Linux | `.deb`, `.rpm`, or `.AppImage` |

- **Windows:** The installer isn't code-signed yet, so Windows SmartScreen may show a *"Windows protected your PC"* prompt the first time you run it. Click **More info** and then **Run anyway** (only needed once).
- **macOS:** The app isn't notarized by Apple yet. On the first launch, open **System Settings → Privacy & Security** and click **Open Anyway** next to the notice for PhotoPane (only needed once).

## Privacy

PhotoPane requires no account and collects no telemetry or usage data. All your images are opened, edited, and saved locally on your computer. Google Fonts come from Google's servers, and nothing is sent there until you agree: the font list is built into the app and makes no network requests. Once you agree (PhotoPane asks before the first download), picking a font, clicking Download all, or agreeing to download the fonts of a PSD you open sends Google your IP address and the name of the font. Downloaded fonts are kept on your device and work offline, and you can turn font downloads off again in Settings. Local AI models are downloaded from Hugging Face, also only after you agree; none of your images are sent there. The desktop app asks GitHub at startup whether there is a new version; you can turn that off in Settings.

Cloud AI features (Recraft, Bria, and, in the desktop app only, Topaz Labs) send images to the service you choose, using your own API key, only when you explicitly start them. Depending on the command, that's the image as you see it, the selected layers (or only the selected area), the selected area with the part of the image around it (Generative Fill) or the part inside the crop frame, together with your description, or the files you picked for batch processing; hidden layers are never sent. If other layers cover part of a selected layer, that part is sent too. Remove Background and, when nothing is selected, Enhance Quality send a visible layer whole, including what its mask hides and what lies past the edges of the canvas. The window tells you when a layer has parts like these.

The keys themselves are stored only on your device. A settings export leaves them out unless you choose to include them, and then they're encrypted with a password you set; the file never holds a key in plain text.

<details>
<summary><b>Building from source</b></summary>

PhotoPane is written in plain TypeScript (no UI framework) using Canvas 2D, WebGL2 shaders, Web Workers, ONNX Runtime Web for local upscaling, and [Tauri 2](https://v2.tauri.app/) for the native desktop wrapper — which keeps the installers small: about 9 MB on Windows and 20 MB on macOS.

**Requirements:** Node.js 22+ (plus Rust 1.77+ and Tauri system dependencies for desktop builds).

```bash
npm install
npm run dev            # run the web version on http://localhost:5178
npm run desktop        # run the Tauri desktop app in dev mode
npm run desktop:build  # build native installers
```

**Running tests:**

```bash
npm run typecheck                           # type check of the app and the tests
npm test                                    # unit tests (Vitest)
npx playwright install chromium webkit      # once: the browsers for the browser tests (on Linux add --with-deps)
npm run test:e2e                            # browser tests (Playwright) in Chromium and WebKit
```

The browser tests build the app with test access switched on (`VITE_TEST_HOOKS=1`, see `src/testhooks.ts`) and serve it on port 5394 (`PP_TEST_PORT` sets another). One browser or one file: `npx playwright test --project=chromium tests/e2e/render.spec.ts`. The tests use only pictures they make themselves and no network.

On Windows, close any running PhotoPane window and run `npm run test:desktop` after building the desktop executable. Set `PP_DESKTOP_EXE` to use a different build. The test runs a temporary portable copy in WebView2 and checks Ctrl+S against a PNG it creates on disk.

</details>

## License

PhotoPane is free software: you can use, study, change and share it under the terms of the
[GNU Affero General Public License v3.0](LICENSE) or any later version. Anything built on PhotoPane and
distributed — as a desktop app or offered to users over a network — must be released under the same license,
with its source code. Third-party open-source component licenses are listed in [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).

PhotoPane is an independent project and is not affiliated with or endorsed by Adobe Inc., Recraft, Bria, or Topaz Labs. Photoshop and Adobe RGB are registered trademarks of Adobe Inc.
