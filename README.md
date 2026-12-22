# imgimg

Tauri 2 desktop app for AI image, video, and audio generation. Local ComfyUI workflows plus cloud providers, with a built-in gallery, canvas, and prompt enhancement.

## What it does

The **canvas** is the home screen: an infinite board where images, video, audio and 3D models sit side by side.

- **Prompt bar** — describe what you want at the bottom of the board. Selected images become references, so each edit lands next to its source and the board keeps the chain of how you got there.
- **Prompt shortcuts** — type `!` to insert a saved prompt. Paste images or attach files for references. Choose a preset on supported workflows. *Enhance prompt* sends the draft to your configured provider and may incur charges. You can undo the rewrite before generating.
- **Generation settings** — open the sliders in the prompt bar to set a seed, dimensions, a local LoRA or other inputs supported by the current workflow or model. Overrides apply to the current model across runs and reset when you switch models or boards.
- **History** — select a result and open *History* to follow its source and branches. *Show connections* draws links on the board. *Rerun original* uses the saved inputs. Change the prompt or seed to create a branch, or choose *Edit this result* to use the output as a new reference.
- **Reusable workflows** — open *History* on a successful single-image result and choose *Save as workflow*. Pick the first step and put placeholders such as `[SUBJECT]` in any prompts. In *Library → Workflows*, fill each value once for all steps. If the first step used a reference, you can replace it with one selected canvas image.
- **Queue** — submitted jobs keep their place when you switch boards. If the app closes while a Replicate, FAL or Kie job is running, it picks the job up again at the next start. If it loses contact with one, select the failed cell and choose *Retry* to collect the same job without paying again. A job the provider reports as failed is run again by *Retry*, which may cost money. Restarting never automatically resubmits a paid request. Cancelling also stops the job at Replicate, FAL or ComfyUI; Kie offers no way to do that, so a cancelled Kie job may still be charged.
- **Variable grids** — write `[COLOR]` (or any `[NAME]`) in a prompt, list values, and get a labelled grid in a frame.
- **Compare** — choose up to six image models in the prompt bar, apply the selection, then review the shared aspect ratio and press *Generate*. Each prompt and repetition gets its own row. *Library → Comparisons* restores recent results in a labelled frame without running them again.
- **Iterate** — start a thread from the image prompt bar and generate one result per turn. For models that accept images, *Select latest result* makes the next turn use the new image as a reference. Resume an existing thread from *Library → Threads*.
- **Tools** — on a selected image: relight, new angles, close-ups, reframe to social sizes, image to video, extend a video, upscale. Save a sequence of tools as a reusable chain. Tools use the edit and video models you choose in the Tools menu.
- **Agent** — a chat that can see the images you select, edit them, run tools and lay out a whole brief as a board. It asks before generating unless you turn that off.
- **3D models** — drop a `.glb`, `.gltf`, `.obj`, `.fbx` or `.stl` on a board (or use *Add a 3D model* in the command palette). Every model is seen through the board's fixed isometric camera. Double-click one to orbit it in place, pick a lens and move the light; *Render view* puts a picture of that view beside it as an ordinary image, ready to use as a reference. Files a model points to outside itself are never loaded. To make one, select an image and pick **3D** in the prompt bar: it runs an image-to-3D model on Replicate or FAL and puts the result on the board.
- **Library** — everything you generate or import, with thumbnails, search, tags, favourites, collections, what each item cost, and the full recipe that made it. Drag items onto any board.
- **Share** — export a selection, a frame or a whole board as a self-contained web page, a PDF or a PNG.
- **Command palette** — `Cmd/Ctrl+K` jumps to any board, view, workflow or setting.

Workflows that make full sets or layered images run from the workflow dashboard, which opens from the logo. Gallery, Audio Desk and Prompts are in the sidebar, under *More views*.

In the prompt bar, drag reference thumbnails or use the arrow keys to reorder them. The first reference anchors the branch. Comparisons use the same references across models, up to the lowest input limit. The prompt bar estimates the run total when every model has a saved price.

Saved workflows keep a local copy of the recipes and reference inputs in SQLite (schema v7). They survive deletion of the source history. Delete a workflow separately to remove its saved inputs. Older recipes may lack inputs. Runs use the current workflow templates and models, and some providers ignore seeds, so output may vary.

Each step runs once and supplies the first reference for the next edit. Other references keep their saved order. Cloud steps may incur charges. Switching boards, closing the app, stopping the workflow or losing a result prevents further steps from starting. Jobs already submitted stay in the normal queue and follow its restart rules.

Cost tracking is exact only where the provider reports it (OpenRouter). For other providers you can enter a price per run in an item's details; those figures are shown as estimates.

## Stack

- **Desktop shell**: Tauri 2
- **Backend**: Rust (`src-tauri/`) - all generation, storage, and provider logic
- **Frontend**: React + Vite + Tailwind (`web/`)
- **Data**: SQLite, stored in the app's per-user data directory

## Providers

- **ComfyUI** - local GPU generation via a running ComfyUI instance
- **OpenRouter** - cloud image generation + prompt enhancement
- **Replicate** - cloud image / video / audio
- **FAL** - cloud image / video / audio
- **Kie** - cloud generation with your own workflows. Set `meta.engine` to `kie` and `meta.kie.endpoint` to `/api/v1/jobs/createTask` and put the request body from the model's page in the [Kie docs](https://docs.kie.ai/) under `prompt.template`

API keys are configured in-app under Settings → API Keys and stored in the native OS credential vault (Windows Credential Manager or macOS Keychain).

## Prerequisites

- [Node.js](https://nodejs.org/) 24+
- [Rust](https://www.rust-lang.org/tools/install) toolchain + [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform
- *(Optional)* [ComfyUI](https://github.com/comfyanonymous/ComfyUI) running locally if you want local generation

## Quick Start

```bash
# Install root and web dependencies (Rust crates fetch on first cargo build)
npm run install:all

# Run the desktop app in dev mode
npm run tauri:dev

# Produce a release bundle for the current platform
npm run tauri:build
```

## Tests

```bash
npm run lint        # web (ESLint)
npm run test        # web (vitest)
npm run test:coverage # web coverage with enforced thresholds
npm run test:rust   # src-tauri (cargo test)
npm run test:cli    # command line client (node --test)
npm run test:all    # all three
npm run check:versions # package/Cargo/Tauri version alignment
```

## Command line and MCP

imgimg can act as a [Model Context Protocol](https://modelcontextprotocol.io) server so an AI agent, an editor or a script on the same computer can generate into your library. It is **off by default**. Turn it on under Settings → Connect.

The server offers four tools: `list_models`, `generate`, `get_generation` and `search_library`. Settings → Connect shows the address and access token and has a "Copy configuration" button for MCP clients:

```json
{
  "mcpServers": {
    "imgimg": {
      "type": "http",
      "url": "http://127.0.0.1:47821/mcp",
      "headers": { "Authorization": "Bearer <token from Settings>" }
    }
  }
}
```

The `imgimg` command in `cli/` uses the same server and needs only Node.js. Once the server is on it finds the address and token by itself:

```bash
node cli/imgimg.mjs models
node cli/imgimg.mjs generate "a red bicycle, studio light" -m <model id>   # prints the saved file paths
node cli/imgimg.mjs generate "make it night" -m <edit model id> --from <generation id>
node cli/imgimg.mjs library bicycle --limit 5
node cli/imgimg.mjs --help
```

Run `npm link` in the repository root to install it as `imgimg`. The app has to be running.

Anything that holds the token can start generations with your provider accounts, which can cost money. See [SECURITY.md](SECURITY.md) for how the server is locked down.

## Security and Local Data

imgimg stores settings, generation metadata, workflows, canvas state, Iterate threads, and Audio Desk metadata in the app's per-user SQLite database. Provider API keys are stored separately in the native OS credential vault; Tauri commands return only presence flags and masked hints.

Generated assets use immutable UUID filenames and atomic `.part` writes. SQLite migrations are versioned and create a consistent database backup before upgrading an existing schema. Treat the app data directory, exported archives, backups, and logs as private user data.

Settings → Backup saves the library (database and media) to one ZIP and restores it on this or another computer. API keys and interface preferences are not included. A restore restarts the app and moves the library it replaces to a `library-before-restore-…` folder in the app data directory; delete that folder when you no longer need it.

Generated media stays local unless you send a generation request to a configured cloud provider. Cloud provider requests are governed by that provider's own terms and data handling.

## Project Structure

```
src-tauri/    Rust backend (Tauri commands, SQLite, provider clients)
web/          React + Vite frontend
cli/          Command line client for the local MCP server (no dependencies)
workflows/    Bundled generic workflow templates (see below)
scripts/      Dev helper scripts
```

## Workflows

Generic workflow templates bundled with the app (copied into the Tauri bundle as resources):

- `replicate-image.json`, `replicate-video.json`, `replicate-audio.json`
- `fal-image.json`, `fal-video.json`, `fal-audio.json`
- `openrouter-image.json`

User-authored and ComfyUI workflows are managed at runtime from the app's data directory. See [`workflows/README.md`](workflows/README.md) for template format, injection tokens, and metadata.

## Packaging and releases

The npm packages are marked `private` to prevent accidental npm publication. Desktop artifacts are built only from `v*` tags or an explicit manual workflow run. Windows releases are unsigned x64 portable executables and may trigger SmartScreen or antivirus warnings; verify them against the published SHA-256 manifest. macOS releases are signed and notarized Apple Silicon DMGs. Release CI also verifies tests, coverage, dependency audits, version alignment, checksums, and SBOM generation. The workflow never creates or moves Git tags.

The app does not self-replace or execute downloaded updates. Download newer builds manually from [GitHub Releases](https://github.com/oshtz/imgimg/releases).

macOS release secrets:

- `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`

## License

imgimg is released under the [MIT License](LICENSE).
