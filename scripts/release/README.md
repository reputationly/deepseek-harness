# Suanli Assistant releases and updates

English | [中文](README.zh.md)

<a id="summary"></a>

## Summary

Use these scripts to publish platform packages to Cloudflare R2, keep update pointers consistent and configure client updates. The domestic origin sync task mirrors the retained R2 versions to Huawei OBS.

<a id="table-of-contents"></a>

## Table of Contents

- [Version numbering](#version-numbering)
- [Publishing](#publishing)
- [Bucket layout](#bucket-layout)
- [Three entry points](#three-entry-points)
- [Cache headers](#cache-headers)
- [Huawei OBS mirror](#huawei-obs-mirror)
- [After publishing: refresh pointers](#after-publishing-refresh-pointers)
- [Client update discovery](#client-update-discovery)
- [Unsigned-package limitations](#unsigned-package-limitations)
- [Dev Note](#dev-note)

<a id="version-numbering"></a>

## Version numbering

```
<upstream DSH version>.ov.<UTC build minute>
0.2.2-rc.1.ov.202611081619
```

- The prefix follows the upstream `package.json`; an upstream version change updates it automatically.
- The suffix is a UTC timestamp to the minute, so successive builds under one upstream version increase.
- `electron-updater` compares semver. This version sorts above the bare `0.2.2-rc.1`, allowing packaged releases to replace that upstream prerelease.
- Two builds in one minute receive the same version. Wait one minute between consecutive releases.

Generate it with `node scripts/release/aurora-version.mjs`. CI calculates it once in `prepare`.

<a id="publishing"></a>

## Publishing

Manually trigger `.github/workflows/suanli-assistant-release.yml` with these inputs:

| Input | Meaning |
|---|---|
| `version` | Leave empty to generate automatically |
| `keep` | Version directories retained per platform; default 2 |

The flow is `prepare → build(matrix) → publish`: calculate one version; package and upload an artifact per platform; then upload packages, update pointers and clean up in `publish` after every platform succeeds. The matrix builds macOS arm64 and x64, Windows x64 and ARM64, and Linux x64. `publish` writes R2 and updates its pointers; the domestic origin host then mirrors R2's retained version set to Huawei OBS through its synchronization task.

If a platform fails, no platform is published. Advancing a pointer to a missing platform artifact would make client updates return 404.

`prepare` first runs `node scripts/release/plugin-freshness.mjs`. It stops the release when the `dist` branch of an external plugin pinned in `apps/cli/package.json` has a newer package than the pinned one; merge the plugin upgrade pull request first.

<a id="bucket-layout"></a>

## Bucket layout

```
suanli-assistant/
  darwin-arm64/
    nightly-mac.yml                    # update pointer, rewritten on release
    latest.json                        # current version, size and sha256
    versions.json                      # retained versions and file sizes
    latest/suanli-assistant-*.dmg/.zip  # fixed filenames, replaced on release
    versions/<version>/...             # immutable rollback/differential files
  darwin-x64/                          # Intel Macs, same layout as darwin-arm64
  win32-x64/
    nightly.yml
    latest.json
    latest/suanli-assistant-win32-x64-unsigned.exe
    versions/<version>/...
  win32-arm64/                         # Windows on ARM, same layout as win32-x64
  linux-x64/
    nightly-linux.yml
    latest.json
    latest/suanli-assistant-linux-x64-unsigned.AppImage
    versions/<version>/...
```

R2 and the OBS mirror use the same key layout. Each store's feed and `latest.json` link to that store's public origin, so OBS downloads stay on the OBS domain.

- Add version directories without changing existing versions. Republishing the same version overwrites it, so check the version before publishing.
- Retain the latest `keep` directories per target and exclude the version currently being published from cleanup.
- Keep one fixed-name copy under `latest/`, replaced in place. Do not add a version-named duplicate: it doubles storage, CDN caching and prefetch usage without any link using it.

<a id="three-entry-points"></a>

### Three entry points

| Entry | Consumer | Cache |
|---|---|---|
| `versions/<version>/<file>` | Download URLs in `nightly.yml`, differential updates | One year + `immutable` |
| `latest.json` | Download page, support and version lookup | `no-cache`, seconds |
| `latest/suanli-assistant-<platform>-unsigned.<ext>` | Fixed links opened by users | Five minutes |

Use the third form for a fixed user-facing download link. Putting a 319 MB package at a fixed path with long caching leaves some users on old bytes after releases, with different behavior across edge nodes.

<a id="cache-headers"></a>

### Cache headers

The publishing script sets cache headers. Without explicit `Cache-Control`, a CDN in front of R2 can use the heuristic `TTL = (current time - Last-Modified) × 10%`; newly published packages then have only seconds of freshness and early downloads repeatedly reach the origin. Each object therefore receives its own header from `CACHE_CONTROL` in `aurora-publish.mjs`.

Configure the CDN consistently:

- Packages under `versions/` and `latest/`: follow their own `Cache-Control`.
- `nightly.yml`, `nightly-mac.yml`, `nightly-linux.yml` and `latest.json`: no caching or at most 60 seconds. Long caching of these pointers prevents clients from discovering updates.
- Enable range-based origin fetching. Disable pre-refresh and smart compression; packages are already compressed.

R2 uploads use Cloudflare R2's S3-compatible interface with `curl --aws-sigv4`; OBS uploads use its native `Authorization: OBS` signature. Neither requires AWS CLI or an SDK.

<a id="huawei-obs-mirror"></a>

## Huawei OBS mirror

The production OBS mirror is maintained by `scripts/ops/suanli-installer/sync.py` on the domestic origin host, not by this release workflow. It reads each target's public `versions.json` manifest and makes OBS contain exactly that version set. R2's retention therefore controls OBS too: three retained R2 generations produce three OBS generations; two produce two. The mirror uploads the matching installers, blockmaps, feeds, `latest.json` indexes and stable download copies, with metadata URLs rewritten to `https://download.obs.cn-central-221.ovaijisuan.com`. The default bucket is `download` at `https://obs.cn-central-221.ovaijisuan.com`.

The host loads `OBS_ACCESS_KEY_ID` and `OBS_SECRET_ACCESS_KEY` from `/etc/suanli/obs.env`, with optional `OBS_ENDPOINT`, `OBS_BUCKET`, `OBS_PUBLIC_BASE` and `OBS_OBJECT_ACL` overrides. The sync task reads each target's public `versions.json` manifest to learn the retained R2 version set, so it does not need R2 credentials. See the [domestic origin README](../ops/suanli-installer/README.md) for deployment and acceptance commands.

`aurora-publish.mjs` still accepts `--storage obs` or `--storage both` for manual one-off publication from a local artifact directory. The release workflow uses only R2 because direct GitHub runner uploads to OBS are too slow.

Packaged clients check for updates on OBS: the release workflow sets `DSH_BRAND_UPDATE_BASE` to `https://download.obs.cn-central-221.ovaijisuan.com`, so new unsigned builds embed the OBS public origin in `app-update.yml`. R2 remains the publication source, and existing installations keep the origin embedded in their build until they install a new version. The domestic-origin sync task refreshes the OBS feed every fifteen minutes, so a new release can take that long to appear there.

<a id="after-publishing-refresh-pointers"></a>

## After publishing: refresh pointers

At the end of `publish`, EdgeOne is refreshed when the repository has these secrets. Otherwise the step is skipped:

| Secret | Meaning |
|---|---|
| `EO_SECRET_ID` / `EO_SECRET_KEY` | Subaccount credentials requiring only `teo:CreatePrefetchTask` and `teo:CreatePurgeTask` |
| `EO_ZONE_ID` | Zone ID such as `zone-…` |

The step purges the target feed (`nightly.yml`, `nightly-mac.yml`, or `nightly-linux.yml`), `latest.json` and fixed filenames under `latest/` so pointers and downloaded packages agree.

The existing EdgeOne free-plan limitation is described in the [plan comparison](https://cloud.tencent.com/document/product/1552/94165): URL prefetch has zero quota and returns `LimitExceeded.BatchQuota`. This step therefore does not call `CreatePrefetchTask`. If the plan later includes prefetch quota, add it using the URL list already collected by the script.

The first user at each edge node still makes a cold origin request; subsequent users hit cache.

The step uses `continue-on-error`: packages have already been uploaded, so a slow CDN should leave a warning in the run summary rather than mark the completed upload as failed. Inspect the request list without calling the API:

```
node scripts/release/eo-cache.mjs --index artifacts/win32-x64-latest.json --dry-run
```

<a id="client-update-discovery"></a>

## Client update discovery

The package contains `Contents/Resources/app-update.yml`, or `resources/app-update.yml` on Windows and Linux:

```yaml
provider: generic
url: https://download.obs.cn-central-221.ovaijisuan.com/suanli-assistant/darwin-arm64
channel: nightly
```

The build generates it from `DSH_BRAND_UPDATE_BASE`. When unset, the file is absent and the client does not check for updates.
The target directory in the URL is `darwin-arm64`, `darwin-x64`, `win32-x64`, `win32-arm64`, or `linux-x64`.

<a id="unsigned-package-limitations"></a>

## Unsigned-package limitations

macOS uses native Squirrel.Mac to install updates and validates the new package's code signature. An unsigned package can detect and download an update, but the system rejects replacement installation.

Windows NSIS replacement installation does not apply that check. Unsigned packages can update automatically, with a SmartScreen prompt.

Linux AppImage builds use electron-updater’s AppImage updater and the `nightly-linux.yml` feed.

Working macOS automatic installation requires a Developer ID certificate and notarization.

<a id="dev-note"></a>

## Dev Note

None.
