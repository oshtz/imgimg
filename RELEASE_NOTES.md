# imgimg v0.4.0

You can now compare models, continue an edit thread and save a sequence of generations as a reusable workflow without leaving the canvas.

## Generate and compare

- Type `!` to insert a saved prompt. Paste or attach reference images and reorder them to choose which image anchors the edit.
- Open the sliders to adjust the seed, dimensions, LoRA and other settings supported by the selected model. The prompt bar estimates the run total when every model has a saved price.
- Use **Enhance prompt** to rewrite a draft with your configured provider. You can undo the rewrite. The provider may charge for enhancement.
- Compare up to six image models side by side. **Library → Comparisons** brings finished results back onto the board without running them again.
- Start an **Iterate** thread to use each new image as the next reference on compatible models. Resume earlier threads from **Library → Threads**.

## History and reusable workflows

- Open **History** on a result to trace its sources, rerun the original recipe or branch with a different prompt or seed.
- Choose **Save as workflow** to keep a sequence of edits. Add placeholders such as `[SUBJECT]` and fill them in once for the whole sequence under **Library → Workflows**.
- Queued jobs survive board changes. After an interruption, choose **Retry** on the failed cell. Restarting the app never automatically resubmits paid work.

## Upgrading

- First launch upgrades the local database to schema v6. The app backs up populated databases before migration. Saved workflows keep their own copies of reference inputs, even if you delete the original history. Delete the saved workflow to remove those copies.
- Generate, Compare and Iterate remain available under **More views**.
- On Apple Silicon, download the signed and notarized DMG. On Windows x64, download the unsigned `imgimg-Portable.exe`. Verify downloads against `SHA256SUMS.txt`.
