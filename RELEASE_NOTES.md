# imgimg v0.5.2

This release fixes problems on the canvas and in the prompt bar. Two of them could remove items you could not see, or start a generation you did not ask for.

## Canvas

- **Select All**, a dragged selection box and the lasso no longer pick up hidden layers. Before, pressing Delete afterwards removed the hidden layers too. New arrows no longer attach to hidden items.
- Presentations stay on the current slide when the board changes, for example when a result arrives. Before, they went back to the first slide.
- Resize handles no longer disappear when you switch to another tool and back, or scroll a selected item off screen and back.
- After you resize a note or frame, its handles sit on its edge, and the last part of the drag is kept.
- Drawings are listed as "Drawing" in the layers panel, not "Image".

## Prompt bar

- Pressing Enter to confirm Japanese, Chinese or Korean text no longer starts a generation.
- In workflows that accept both images and audio, changing the images no longer removes or replaces the audio.
- The preset menu closes when you leave the prompt.

## Command line

- `imgimg` commands no longer fail at random with "read ECONNRESET" when they send several requests in a row.

## Upgrading

- Your library does not change if you are coming from v0.5.0 or v0.5.1. From older versions, the first launch upgrades the database to schema v7 after backing it up.
- On Apple Silicon, download the signed and notarized DMG. On Windows x64, download the unsigned `imgimg-Portable.exe`. Verify downloads against `SHA256SUMS.txt`.
