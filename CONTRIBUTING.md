# Contributing to Cookhouse

To use the desktop app, follow the [installation guide](docs/user/cookhouse.md). The steps below are for contributors working on the source.

## Report a problem

Search [existing issues](https://github.com/Arasuo/cookhouse-app/issues) first. Include your operating system, Cookhouse version, a small example and the result you expected. Remove personal paths, private project data, tokens and sign-in links. Send security issues through [private reporting](.github/SECURITY.md).

## Run from source

Use Node.js 26.14.0 and pnpm 12.26.0 as pinned in the root package. On a Mac with npm installed, `./cookhouse-desktop` prepares the pinned tools and starts an isolated development app under `~/.cookhouse-desktop`. For the local web client on macOS or Linux, use `./cookhouse`. Keep development data separate from the packaged app's profile.

```sh
pnpm install --frozen-lockfile
pnpm exec vp run check scripts/build-desktop-artifact.ts
pnpm exec vp test run scripts/build-desktop-artifact.test.ts
```

For a desktop build, install the native compiler tools for your system and Rust with the requested target. On an Apple silicon Mac, for example, run the following commands from the repository root.

```sh
pnpm exec node scripts/build-desktop-artifact.ts --platform mac --target dmg --arch arm64 --build-version 0.1.0 --output-dir release
```

The [Windows workflow](.github/workflows/cookhouse-windows.yml) documents the Windows x64 build and first-launch check. Release builds must keep a distinct profile, omit hosted account settings and upstream update channels, and include the license notices. Use test accounts and isolated profiles for reproduction. Never check in a profile, database, environment file or signing key.

## Suggest a change

Keep each change focused. Check the affected packages, test the behavior you changed and show any visible changes with sample data. Describe how you tested it and anything you could not verify. Changes to this fork belong in this repository.

The [MIT license](LICENSE) covers the source code. Respect the [upstream trademark policy](TRADEMARK.md) and third-party licenses.
