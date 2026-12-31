# Releasing

1. Set the same version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, run `npm install --package-lock-only` and `cargo check --manifest-path src-tauri/Cargo.toml`, and update `CHANGELOG.md`.
2. Merge to `main`.
3. Run the **Windows release** workflow on `main`. With **Publish** off it builds, signs, installs and uninstalls the app, and keeps the files as an artifact. With **Publish** on it also creates the GitHub release that installed apps read.

Updating uses the code of the installed version, so a change to it takes effect one release later. To try it before, build two versions with `--config` and another `productName`, `mainBinaryName`, `identifier`, key and endpoint, and without `installerHooks`, which would change the registration of the installed app.

## The update key

Installed apps accept only updates signed with the key whose public half is in `tauri.conf.json`. The private key is the `TAURI_SIGNING_PRIVATE_KEY` secret of the `release` environment, which only `main` can use, and has no password. Keep an offline copy: if the key is lost, installed apps can no longer be updated. Never commit it.

This signature is separate from Windows code signing. The installer has none; the Microsoft Store signs its own package.

To build a signed installer locally, set `TAURI_SIGNING_PRIVATE_KEY` to the path of the key and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to an empty string, then run `npm run desktop:build:release` and `node scripts/stage-release.mjs`.

## The Microsoft Store package

The **Store package** workflow builds an MSIX package, and installs a trial copy of it to see that it opens a document. Upload the file of the `store-package` artifact in Partner Center with the texts of [store-listing.md](store-listing.md). Partner Center checks and signs it. It is not signed before, so it cannot be installed directly.

- `Name` and `Publisher` in `packaging/windows/AppxManifest.xml` must be the ones shown in Partner Center under **Product identity**.
- The version is that of the app with 1 added to the first number: the Store does not accept 0.
- The packaged app leaves updates to the Store and does not ask GitHub. Its recent documents and settings are apart from those of the installer version, and Windows deletes them with the app.
- It needs Windows 11, which always has WebView2.
