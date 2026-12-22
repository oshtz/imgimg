# imgimg v0.5.1

This release fixes Kie, which could not return results in any earlier version, and makes recovering paid jobs more reliable.

## Kie

- imgimg now checks Kie jobs at the address Kie documents, and reads its results and error messages correctly. Before, a job could be accepted and charged without its result ever arriving. The v0.5.0 notes said Kie jobs could be picked up again after a restart; that did not work until this version.
- Kie runs with workflows you add yourself. If yours uses the endpoint `/api/v1/task/create`, change it to `/api/v1/jobs/createTask`, because Kie does not have the old one. Check that the request body matches the model's page in the [Kie docs](https://docs.kie.ai/).

## Paid jobs

- A finished result is no longer lost if the app closes while saving it. imgimg collects it again at the next start, at no extra charge.
- If the server holding a finished result is briefly unavailable, **Retry** now collects that result instead of paying for a new run.

## Security

- Updated `postcss-selector-parser` for a published advisory.

## Upgrading

- Your library does not change if you are coming from v0.5.0. From older versions, the first launch upgrades the database to schema v7 after backing it up.
- On Apple Silicon, download the signed and notarized DMG. On Windows x64, download the unsigned `imgimg-Portable.exe`. Verify downloads against `SHA256SUMS.txt`.
