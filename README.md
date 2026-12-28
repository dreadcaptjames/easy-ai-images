# Easy AI Images

Make pictures and video with AI on your own computer. Describe what you want, press **Create**.

It runs [ComfyUI](https://github.com/Comfy-Org/ComfyUI) behind the scenes, so you never see a node, a Python prompt or a folder full of mystery files.

- **Everything stays on your machine.** No account, no cloud, no telemetry, no content filter.
- **Finds and installs models** from Civitai and Hugging Face. It looks inside each file, tells you whether it will work before you download it, and fetches the helper files it needs.
- **Pictures and video**, from a description or from a picture you already have.
- **Make bigger and Fix faces** on any finished picture. The original is always kept.
- **Add-ons (LoRAs)** are only offered for models they fit.
- **Updates itself** when you say so. It looks for new versions once a day, which you can turn off.
- **No lock-in.** Pictures and models are ordinary files in one folder, you can use models you already have without copying them, and the full ComfyUI editor is one click away in Settings.

## Install

Download the installer for Windows (`.exe`) or Linux (`.AppImage`, `.deb`) from the [latest release](https://github.com/dreadcaptjames/easy-ai-images/releases/latest). They are not code-signed yet, so Windows shows a "Windows protected your PC" notice; choose *More info*, then *Run anyway*.

The first start sets up a private copy of Python, PyTorch and ComfyUI in one folder you choose. That needs an internet connection and about 16 GB of disk. To uninstall everything, remove the app and delete that folder (`EasyAI` in your home folder unless you changed it).

| | Works | Comfortable |
|---|---|---|
| Graphics card | none (slow), or any NVIDIA, AMD RX 6000+ or Intel Arc | NVIDIA with 8 GB or more |
| Memory | 16 GB | 32 GB |
| System | Windows 10/11 or 64-bit Linux (Windows 11 for AMD) | |

So far this has been tested on Windows and Linux without a graphics card. The graphics card setups follow ComfyUI's own instructions but have not been tried on real cards yet, so reports are welcome.

## Which models work

| Pictures | Video |
|---|---|
| Stable Diffusion 1.5, 2, 3.5 · SDXL (with Pony, Illustrious, NoobAI) · Flux.1 · Flux.2 · Chroma · Z-Image · Krea 2 · Qwen-Image | Wan 2.1 · Wan 2.2 (5B and 14B) |

Anything else can still be downloaded and used in the ComfyUI view. GGUF files are not supported.

## Work on it

```
npm install
npm run fetch-uv     # the tool that installs the engine
npm run dev          # start the app
npm test             # fast tests
npm run test:window  # drives the real window
npm run smoke -- tests/generate.smoke.ts   # installs the real engine and makes a picture
npm run dist:linux   # or dist:win
```

| Where | What |
|---|---|
| `src/core` | Everything except the window; runs and is tested without Electron |
| `src/core/identify.ts` | Recognises a model from its file header |
| `src/core/families.ts` | Settings and helper files for each kind of model |
| `src/core/workflows.ts` | Turns a request into a ComfyUI graph |
| `src/core/faces.ts` | Finds faces and decides what to redraw |
| `src/core/installer.ts` | Sets up the engine; the ComfyUI version is pinned here |
| `src/main`, `src/preload`, `src/renderer` | The desktop app and its screens |

To support a new kind of model, teach `identify.ts` to recognise it, describe it in `families.ts`, and give it a loader in `workflows.ts`. `tests/graphs.smoke.ts` then checks that the real engine accepts the result. After changing the ComfyUI version, run all the smoke tests.

## License

[MIT](LICENSE). ComfyUI (GPL-3.0) and the models are downloaded separately and have their own licenses; some models limit commercial use, so check a model's page if that matters to you.
