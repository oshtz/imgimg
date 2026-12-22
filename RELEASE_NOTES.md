# imgimg v0.5.0

Cloud jobs you have paid for now survive a restart or a dropped connection, and you can back up your whole library to one file.

## Paid jobs

- Quit or lose your connection while a Replicate, FAL or Kie job is running, and imgimg picks the same job up again when you reopen it.
- **Retry** rejoins a job that imgimg lost contact with, at no extra charge. If the provider reports that the job failed, **Retry** starts a new paid run.
- **Cancel** now stops the job at Replicate, FAL and ComfyUI. Kie jobs can't be stopped once submitted, so Kie may still charge for them.

## Backup and restore

- **Settings → Backup** saves your generations, media, boards, prompts and workflows to one ZIP file. API keys and interface preferences are not included.
- Restoring a backup restarts the app. Your current library is moved to a separate folder and is never deleted.

## Fixes

- Arrows drawn between items on a board are saved with the board.
- Clearing a board, deleting an enhancer preset and discarding workflow edits now wait for you to confirm.

## Upgrading

- First launch upgrades the local database to schema v7. The app backs up populated databases before migration.
- The separate Compare and Iterate views are gone, because the canvas does both. Your threads and comparisons are in the **Library**, and models pinned in Iterate move to the canvas prompt bar. Gallery, Audio Desk and Prompts remain under **More views**. Click the logo to open Generate.
- On Apple Silicon, download the signed and notarized DMG. On Windows x64, download the unsigned `imgimg-Portable.exe`. Verify downloads against `SHA256SUMS.txt`.
