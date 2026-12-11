---
sidebar_position: 5
---

# License Check

At VGV, we keep track of the rights and restrictions external dependencies might impose on Dart or Flutter projects.

:::info
The License Check functionality is powered by [Very Good CLI's license checker](https://cli.vgv.dev/docs/commands/check_licenses), for a deeper understanding of some [inputs](#inputs) refer to its [documentation](https://cli.vgv.dev/docs/commands/check_licenses).
:::

## Steps

The License Check workflow consists of the following steps:

1. Setup Dart or Flutter
2. Set SSH Key (if provided)
3. Set Pub Tokens (if provided)
4. Install project dependencies
5. Check licenses

## Inputs

### `working_directory`

**Optional** The path to the root of the Dart or Flutter package.

**Default** `"."`

### `runs_on`

**Optional** An optional operating system on which to run the workflow.

**Default** `"ubuntu-latest"`

### `dart_sdk`

**Optional** Which Dart SDK version to use. It can be a version (e.g. `3.5.0`) or a channel (e.g. `stable`). Ignored when `flutter_version` is set.

**Default** `"stable"`

### `flutter_channel`

**Optional** The Flutter channel to use (e.g. `stable`, `beta`). Only used when `flutter_version` is set.

**Default** `"stable"`

### `flutter_version`

**Optional** Which Flutter SDK version to use. When set, Flutter is used instead of Dart to install dependencies. It can be a version (e.g. `3.24.0`) or a version constraint (e.g. `3.24.x`).

**Default** `""`

### `flutter_version_file`

**Optional** Path to a file that holds the Flutter version to use, such as `pubspec.yaml` or `.fvmrc`, resolved from the repository root rather than `working_directory`. This lets you keep a single source of truth for the Flutter version. When set, the workflow uses Flutter instead of Dart to install dependencies.

:::caution
`flutter_version_file` and `flutter_version` are mutually exclusive. Setting both fails the job with `Cannot specify both a version and a version file`.

Files other than `.fvmrc` and `fvm_config.json` (such as `pubspec.yaml`) are parsed with `yq`, which Windows runners don't provide. On Windows, use `.fvmrc` or `fvm_config.json`.
:::

**Default** `""`

### `flutter_sdk_cache_key`

**Optional** Used only when the workflow sets up Flutter. The key for the Flutter SDK cache, passed to the Flutter setup action as `cache-key`. It supports the action's `:os:`, `:channel:`, `:version:`, `:arch:` and `:hash:` placeholders.

The default key ends with a hash of every `pubspec.lock` in the repository, so any dependency change creates a new copy of the SDK cache. In a repository with many packages, those copies can fill the repository's cache storage. A key without that hash, such as `flutter-:os:-:channel:-:version:-:arch:-:hash:`, keeps one SDK cache per Flutter version. Pub dependencies are cached separately and keep their own key.

**Default** `""` (uses `flutter-:os:-:channel:-:version:-:arch:-:hash:` followed by a hash of every `pubspec.lock`)

### `allowed`

**Optional** Only allow the use of certain licenses. The expected format is a comma-separated list.

**Default** `"MIT,BSD-3-Clause,BSD-2-Clause,Apache-2.0"`

### `forbidden`

**Optional** Deny the use of certain licenses. The expected format is a comma-separated list.

**Default** `""`

:::warning
The allowed and forbidden options can't be used at the same time. If you want to use `forbidden` set `allowed` to an empty string.
:::

### `skip_packages`

**Optional** Skip packages from having their licenses checked.

**Default** `""`

### `dependency_type`

**Optional** The type of dependencies to check licenses for.

**Default** `"direct-main,transitive"`

### `ignore_retrieval_failures`

**Optional** Disregard licenses that failed to be retrieved.

**Default** `false`

### `timeout_minutes`

**Optional** The maximum number of minutes to let the job run before GitHub automatically cancels it.

**Default** `360`

## Secrets

### `ssh_key`

**Optional** An SSH key to use for setting up the credentials for fetching dependencies that are not publicly available.

### `pub_tokens`

**Optional** Authentication tokens for [custom package repositories](https://dart.dev/tools/pub/custom-package-repositories), used to resolve dependencies hosted somewhere other than pub.dev. Provide one entry per line in the form `<hosted-url> <token>`. Each entry is registered with [`dart pub token add`](https://dart.dev/tools/pub/cmd/pub-token) before dependencies are installed, so several repositories can be authenticated at once. The token is read through the recommended `--env-var` flag rather than being written to a configuration file. Lines that do not contain a space fail the workflow. See [Custom package repositories](#custom-package-repositories).

## Custom package repositories

When a package depends on a [custom (private) package repository](https://dart.dev/tools/pub/custom-package-repositories), pass the credentials through the [`pub_tokens`](#pub_tokens) secret. Store the tokens in a repository or organization [secret](https://docs.github.com/en/actions/security-guides/using-secrets-in-github-actions) with one `<hosted-url> <token>` pair per line:

```
https://dart-packages.example.com TOKEN_VALUE
https://another-repo.example.com ANOTHER_TOKEN_VALUE
```

Then forward that secret to the workflow:

```yaml
jobs:
  build:
    uses: VeryGoodOpenSource/very_good_workflows/.github/workflows/license_check.yml@v2
    secrets:
      pub_tokens: ${{secrets.PUB_TOKENS}}
```

The step only runs when the secret is provided, so packages that depend solely on pub.dev need no extra configuration.

## Example Usage

```yaml
name: license_check

concurrency:
  group: ${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: true

on:
  pull_request:
    paths:
      - 'pubspec.yaml'
      - '.github/workflows/license_check.yaml'
  push:
    branches:
      - main
    paths:
      - 'pubspec.yaml'
      - '.github/workflows/license_check.yaml'

jobs:
  license_check:
    uses: VeryGoodOpenSource/very_good_workflows/.github/workflows/license_check.yml@v2
    with:
      allowed: 'MIT,BSD-3-Clause,BSD-2-Clause,Apache-2.0'
```

The example [workflow file](https://docs.github.com/en/actions/quickstart#creating-your-first-workflow) will [trigger](https://docs.github.com/en/actions/using-workflows/triggering-a-workflow) the `license_check` job on every push to the `main` branch and on every pull request that modifies the `pubspec.yaml` or the `license_check.yaml` workflow file.

If you are [committing the `pubspec.lock`](https://dart.dev/guides/libraries/private-files#pubspec-lock) file for an application package you may consider adding it to the list of paths to trigger the workflow.

:::tip
For repositories with multiple packages we recommend adding a workflow file per package to avoid triggering a license check for packages which dependencies haven't been modified.
:::
