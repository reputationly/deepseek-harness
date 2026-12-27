#!/usr/bin/env python3
"""Keep the current 蒜狸小助手 installers on this host.

The release pipeline publishes to R2 and serves them through EdgeOne; this box keeps a local copy so a
domestic download can be served without paying for a cross-border origin pull every time.

When OBS credentials are configured, the same run also mirrors every R2 version directory for each
target to OBS. R2 is the source of truth for the retained version set: OBS keeps exactly the versions
still present under ``suanli-assistant/<target>/versions/`` in R2, and removes version directories that
R2 no longer has. The mirror also refreshes the OBS ``nightly*.yml``, ``latest.json`` and floating
download names so OBS links stay on its own public origin. The release publisher writes a public
``versions.json`` under each target listing the retained version directories and file sizes; this task
reads that manifest, so it does not need R2 credentials. Missing version files are fetched from the
public R2 origin.

Every run reads the published ``latest.json`` (it already carries ``size`` and ``sha256``) and compares
that against the copy recorded beside the file:

* same checksum  -> nothing happens, not even a request for the package;
* different      -> the package is fetched as byte ranges in parallel, assembled beside the old file,
                    verified as a whole, and only then swapped in — the directory never stops serving
                    a complete file, and a truncated download can never reach it;
* leftovers      -> packages the release no longer points at are removed after the swap.

One connection to the CDN is capped around 0.5–1.2 MB/s here while several run at ~8 MB/s together, so a
single package is split into ranges instead of being pulled on one connection. ``SUANLI_SYNC_ROOT``
overrides the destination, which is what makes a rehearsal safe on a production host.
"""

import base64
import fcntl
import hashlib
import hmac
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.parse
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from email.utils import formatdate

ROOT = os.environ.get("SUANLI_SYNC_ROOT", "/srv/downloads/suanli-assistant")
# 直接取 R2 的自定义域名，而不是走 CDN：同步是我们自己的后台流量，没必要绕一圈
# （走 CDN 时请求会先到本机源站、再触发回退到 R2，白白多一跳，还占用 CDN 额度）。
BASE = os.environ.get("SUANLI_SYNC_BASE", "https://aijisuan.kdns.fr/suanli-assistant")
NAMESPACE = "suanli-assistant"
TARGETS = ("win32-x64", "darwin-arm64", "darwin-x64", "win32-arm64", "linux-x64")
STATE = os.path.join(ROOT, ".state.json")
OBS_STATE = os.path.join(ROOT, ".obs-state.json")
LOCK = "/var/lock/suanli-installer-sync.lock"

# Ranges per package: enough to saturate the link, few enough that three packages never open a swarm.
SEGMENTS = 6
# Below this size splitting costs more than it saves.
SEGMENT_MIN_SIZE = 32 << 20

OBS_DEFAULTS = {
    "endpoint": "https://obs.cn-central-221.ovaijisuan.com",
    "bucket": "download",
    "acl": "public-read",
}
CACHE_CONTROL = {
    "immutable": "public, max-age=31536000, immutable",
    "floating": "public, max-age=300",
    "pointer": "no-cache, max-age=60",
}
OBS_ACL_VALUES = ("public-read", "private", "none")


def curl_capture(args, timeout):
    """Run curl with the flags every request here needs; return status, stdout, stderr."""
    completed = subprocess.run(
        ["curl", "-fsS", "-L", "--retry", "3", "--retry-delay", "5",
         "--connect-timeout", "20", "--max-time", str(timeout)] + args,
        text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    return completed.returncode == 0, completed.stdout, completed.stderr


def run_curl(args, timeout):
    """Run curl with the flags every request here needs; return (ok, stdout)."""
    ok, stdout, _ = curl_capture(args, timeout)
    return ok, stdout


def http_text(url):
    ok, body = run_curl([url], 60)
    return body if ok else None


def sha256_of(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def range_count(size):
    if size < SEGMENT_MIN_SIZE:
        return 1
    return max(1, min(SEGMENTS, size // SEGMENT_MIN_SIZE))


def fetch_segment(url, start, end, destination, timeout=3600):
    """Fetch one inclusive byte range; the CDN answers ranges with 206."""
    ok, _ = run_curl(["-r", "%d-%d" % (start, end), "-o", destination, url], timeout)
    if not ok:
        return 0
    return os.path.getsize(destination)


def download(url, destination, size):
    """Assemble the object from parallel ranges; returns True when every byte arrived."""
    pieces = range_count(size)
    if pieces == 1:
        return fetch_segment(url, 0, size - 1, destination) == size

    bounds = []
    step = size // pieces
    for index in range(pieces):
        start = index * step
        end = size - 1 if index == pieces - 1 else start + step - 1
        bounds.append((start, end))

    parts = ["%s.part%d" % (destination, index) for index in range(pieces)]
    with ThreadPoolExecutor(max_workers=pieces) as pool:
        sizes = list(pool.map(
            lambda item: fetch_segment(url, item[1][0], item[1][1], parts[item[0]]),
            list(enumerate(bounds)),
        ))

    wanted = [end - start + 1 for start, end in bounds]
    if sizes != wanted:
        for part in parts:
            if os.path.exists(part):
                os.unlink(part)
        return False

    with open(destination, "wb") as assembled:
        for part in parts:
            with open(part, "rb") as piece:
                shutil.copyfileobj(piece, assembled, 1 << 20)
    for part in parts:
        os.unlink(part)
    return os.path.getsize(destination) == size


def load_state():
    try:
        with open(STATE) as handle:
            return json.load(handle)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def save_state(state):
    temporary = STATE + ".tmp"
    with open(temporary, "w") as handle:
        json.dump(state, handle, indent=2, sort_keys=True)
    os.replace(temporary, STATE)


def current_files():
    """Read every target index; return the packages the release currently points at.

    Each entry is keyed by the path it is served under, mirroring the bucket layout, because the CDN
    will ask this host for exactly the key it asked R2 for:

        <target>/versions/<version>/<artifact>   immutable, what the feed and latest.json link
        <target>/latest/<stable>                 the floating name a page can hard-code

    Both names are hard links to one downloaded copy, so mirroring costs one file per package.
    """
    wanted = {}
    for target in TARGETS:
        body = http_text("%s/%s/latest.json" % (BASE, target))
        if body is None:
            sys.stderr.write("no index for %s; keeping what is on disk\n" % target)
            continue
        try:
            index = json.loads(body)
        except json.JSONDecodeError:
            sys.stderr.write("unreadable index for %s; keeping what is on disk\n" % target)
            continue
        version = index.get("version")
        for entry in index.get("files") or []:
            url = entry.get("url")
            stable = entry.get("stableUrl")
            if not url or not stable:
                continue
            artifact = url.rsplit("/", 1)[-1]
            wanted["%s/versions/%s/%s" % (target, version, artifact)] = {
                "url": url,
                "size": entry.get("size"),
                "sha256": entry.get("sha256"),
                "version": version,
                "link": "%s/latest/%s" % (target, stable.rsplit("/", 1)[-1]),
            }
    return wanted


def sync(name, wanted, state):
    """Fetch one package when the published identity differs from the local copy."""
    path = os.path.join(ROOT, name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    recorded = state.get(name) or {}

    # Without a state file (first run, or the last run was interrupted) the file on disk is adopted
    # only after hashing it: guessing "same" from size alone would keep serving a wrong package.
    if os.path.exists(path) and not recorded and os.path.getsize(path) == wanted["size"]:
        if sha256_of(path) == wanted["sha256"]:
            state[name] = dict(wanted)
            recorded = state[name]

    same = (
        os.path.exists(path)
        and recorded.get("sha256") == wanted["sha256"]
        and recorded.get("size") == wanted["size"]
        and os.path.getsize(path) == wanted["size"]
    )
    if same:
        print("up to date %s (%s)" % (name, wanted.get("version")), flush=True)
        return

    link = os.path.join(ROOT, wanted["link"])

    # 一旦确认本地不是发布端当前这一版，先撤掉浮动链接：请求会落到「本地缺失 → 回退 R2」，
    # 拿到的一定是当前版本；否则在下载失败的窗口里，latest/ 会继续吐上一个版本的字节。
    if os.path.lexists(link):
        os.unlink(link)
        print("unlinked stale %s" % wanted["link"], flush=True)

    def give_up(reason):
        """Drop the stale floating name instead of leaving it pointing at the previous release."""
        if os.path.lexists(link):
            os.unlink(link)
            print("unlinked stale %s" % wanted["link"], flush=True)
        state.pop(name, None)
        sys.stderr.write("%s for %s\n" % (reason, name))

    print("fetching %s (%s, %d ranges)" % (name, wanted.get("version"), range_count(wanted["size"])), flush=True)
    partial = path + ".new"
    attempts = 3
    for attempt in range(1, attempts + 1):
        if download(wanted["url"], partial, wanted["size"]):
            actual = sha256_of(partial)
            if actual == wanted["sha256"]:
                break
            sys.stderr.write("checksum mismatch for %s (attempt %d): got %s\n" % (name, attempt, actual))
        else:
            sys.stderr.write("download failed for %s (attempt %d)\n" % (name, attempt))
        if os.path.exists(partial):
            os.unlink(partial)
        if attempt == attempts:
            give_up("giving up")
            return
        time.sleep(5)

    os.replace(partial, path)
    os.makedirs(os.path.dirname(link), exist_ok=True)
    if os.path.lexists(link):
        os.unlink(link)
    os.link(path, link)
    state[name] = {
        "sha256": wanted["sha256"],
        "size": wanted["size"],
        "version": wanted.get("version"),
        "url": wanted["url"],
    }
    print("synced %s (%s)" % (name, wanted.get("version")), flush=True)


def prune(wanted, state):
    """Drop packages and version directories the release no longer points at."""
    keep_links = {entry["link"] for entry in wanted.values()}
    for current, directories, files in list(os.walk(ROOT))[::-1]:
        for name in files:
            full = os.path.join(current, name)
            relative = os.path.relpath(full, ROOT)
            if relative.startswith(".") or ".part" in name or name.endswith(".new"):
                continue
            if relative in wanted or relative in keep_links:
                continue
            os.unlink(full)
            state.pop(relative, None)
            print("removed stale %s" % relative, flush=True)
        for name in directories:
            full = os.path.join(current, name)
            if name == "versions" or os.path.relpath(full, ROOT) in {w.split("/versions/")[0] for w in wanted}:
                continue
            if not os.listdir(full):
                os.rmdir(full)


def local_xml_name(tag):
    """Return an XML element's local name without its namespace."""
    return tag.rsplit("}", 1)[-1]


def parse_listing(xml_text):
    """Read ListBucketResult or ListObjectsV2 entries and pagination state."""
    root = ET.fromstring(xml_text)
    entries = []
    truncated = False
    next_token = None
    for element in root.iter():
        name = local_xml_name(element.tag)
        if name == "Contents":
            key = None
            size = None
            for child in element:
                child_name = local_xml_name(child.tag)
                if child_name == "Key":
                    key = child.text
                elif child_name == "Size":
                    try:
                        size = int(child.text or "0")
                    except ValueError:
                        size = None
            if key is not None and size is not None:
                entries.append((key, size))
        elif name == "IsTruncated":
            truncated = (element.text or "").strip().lower() == "true"
        elif name in ("NextContinuationToken", "NextMarker"):
            next_token = element.text
    return entries, truncated, next_token


def obs_settings():
    """Return OBS upload settings, or None when the mirror is unconfigured."""
    access_key = os.environ.get("OBS_ACCESS_KEY_ID", "").strip()
    secret_key = os.environ.get("OBS_SECRET_ACCESS_KEY", "").strip()
    if not access_key and not secret_key:
        return None
    if not access_key or not secret_key:
        raise ValueError("OBS_ACCESS_KEY_ID and OBS_SECRET_ACCESS_KEY must be configured together")
    endpoint = (os.environ.get("OBS_ENDPOINT", "").strip() or OBS_DEFAULTS["endpoint"]).rstrip("/")
    parsed = urllib.parse.urlparse(endpoint)
    if parsed.scheme != "https" or parsed.path not in ("", "/") or parsed.params or parsed.query or parsed.fragment:
        raise ValueError("OBS_ENDPOINT must be an https origin without a path, query, or fragment")
    bucket = os.environ.get("OBS_BUCKET", "").strip() or OBS_DEFAULTS["bucket"]
    public_base = (
        os.environ.get("OBS_PUBLIC_BASE", "").strip()
        or "https://%s.%s" % (bucket, parsed.netloc)
    ).rstrip("/")
    public_parsed = urllib.parse.urlparse(public_base)
    if (public_parsed.scheme != "https" or public_parsed.path not in ("", "/")
            or public_parsed.params or public_parsed.query or public_parsed.fragment):
        raise ValueError("OBS_PUBLIC_BASE must be an https origin without a path, query, or fragment")
    acl_value = os.environ.get("OBS_OBJECT_ACL", "").strip() or OBS_DEFAULTS["acl"]
    if acl_value not in OBS_ACL_VALUES:
        raise ValueError("OBS_OBJECT_ACL must be one of %s" % ", ".join(OBS_ACL_VALUES))
    return {
        "endpoint": endpoint,
        "bucket": bucket,
        "public_base": public_base,
        "access_key": access_key,
        "secret_key": secret_key,
        "acl": None if acl_value == "none" else acl_value,
    }


def obs_authorization(settings, method, key, content_type, date, obs_headers):
    """Build the native OBS Authorization header for one request."""
    canonical_headers = "".join(
        "%s:%s\n" % (name, str(obs_headers[name]).strip())
        for name in sorted(obs_headers)
    )
    resource = "/%s/%s" % (settings["bucket"], key) if key else "/%s/" % settings["bucket"]
    string_to_sign = "%s\n\n%s\n%s\n%s%s" % (
        method.upper(), content_type, date, canonical_headers, resource,
    )
    signature = base64.b64encode(hmac.new(
        settings["secret_key"].encode("utf-8"),
        string_to_sign.encode("utf-8"),
        hashlib.sha1,
    ).digest()).decode("ascii")
    return "OBS %s:%s" % (settings["access_key"], signature)


def obs_url(settings, key="", query=""):
    """Build the bucket virtual-host URL of one OBS object or listing."""
    parsed = urllib.parse.urlparse(settings["endpoint"])
    host = "%s.%s" % (settings["bucket"], parsed.netloc)
    path = "/" + urllib.parse.quote(key, safe="/-_.~") if key else "/"
    return "%s://%s%s%s" % (parsed.scheme, host, path, query)


def obs_list_objects(settings, prefix):
    """List every OBS object below one prefix and return (key, size) pairs."""
    entries = []
    marker = None
    while True:
        query = "?prefix=%s&max-keys=1000" % urllib.parse.quote(prefix, safe="")
        if marker:
            query += "&marker=%s" % urllib.parse.quote(marker, safe="")
        date = formatdate(usegmt=True)
        authorization = obs_authorization(settings, "GET", "", "", date, {})
        args = [
            "-H", "Authorization: " + authorization,
            "-H", "Date: " + date,
            "-H", "Expect:",
            obs_url(settings, "", query),
        ]
        ok, body, error = curl_capture(args, 120)
        if not ok:
            raise RuntimeError("OBS list %s failed: %s" % (prefix, error.strip()[:300]))
        try:
            page, truncated, token = parse_listing(body)
        except ET.ParseError as error:
            raise RuntimeError("OBS list %s returned unreadable XML: %s" % (prefix, error)) from error
        entries.extend(page)
        if not truncated:
            return entries
        marker = token or (page[-1][0] if page else None)
        if not marker:
            raise RuntimeError("OBS list %s was truncated without a marker" % prefix)


def obs_put_file(settings, key, path, content_type, cache_control, filename=None):
    """Upload one local file to OBS with metadata and the configured ACL."""
    date = formatdate(usegmt=True)
    obs_headers = {}
    if settings["acl"] is not None:
        obs_headers["x-obs-acl"] = settings["acl"]
    authorization = obs_authorization(settings, "PUT", key, content_type, date, obs_headers)
    args = [
        "-X", "PUT", "--upload-file", path,
        "-H", "Authorization: " + authorization,
        "-H", "Date: " + date,
        "-H", "Expect:",
        "-H", "Content-Type: " + content_type,
        "-H", "Cache-Control: " + cache_control,
    ]
    for name, value in obs_headers.items():
        args.extend(["-H", "%s: %s" % (name, value)])
    if filename is not None:
        args.extend(["-H", 'Content-Disposition: attachment; filename="%s"' % filename.replace('"', "")])
    args.append(obs_url(settings, key))
    ok, _, error = curl_capture(args, 1800)
    if not ok:
        raise RuntimeError("OBS upload %s failed: %s" % (key, error.strip()[:300]))


def obs_put_text(settings, key, text, content_type, cache_control):
    """Upload one small generated text object to OBS."""
    descriptor, path = tempfile.mkstemp(prefix="suanli-obs-meta-", suffix=".tmp")
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as output:
            output.write(text)
        obs_put_file(settings, key, path, content_type, cache_control)
    finally:
        if os.path.exists(path):
            os.unlink(path)


def obs_delete(settings, key):
    """Delete one OBS object."""
    date = formatdate(usegmt=True)
    authorization = obs_authorization(settings, "DELETE", key, "", date, {})
    args = [
        "-X", "DELETE",
        "-H", "Authorization: " + authorization,
        "-H", "Date: " + date,
        "-H", "Expect:",
        obs_url(settings, key),
    ]
    ok, _, error = curl_capture(args, 120)
    if not ok:
        raise RuntimeError("OBS delete %s failed: %s" % (key, error.strip()[:300]))


def content_type_of(name):
    """Return the content type used by the release publisher for one artifact."""
    if name.endswith(".dmg"):
        return "application/x-apple-diskimage"
    if name.endswith(".zip"):
        return "application/zip"
    if name.endswith(".exe"):
        return "application/vnd.microsoft.portable-executable"
    return "application/octet-stream"


def obs_public_url(value, settings, target, version):
    """Rewrite one R2 URL to the matching OBS public URL."""
    marker = "/%s/" % NAMESPACE
    position = value.find(marker)
    if position >= 0:
        return settings["public_base"] + value[position:]
    return "%s/%s/%s/versions/%s/%s" % (
        settings["public_base"], NAMESPACE, target, version, value.rsplit("/", 1)[-1],
    )


FEED_URL_LINE = re.compile(r"^(\s*(?:-\s+)?(?:url|path):\s*)(\S+)\s*$", re.MULTILINE)


def rewrite_feed(source, settings, target, version):
    """Point one electron-builder feed's file URLs at the OBS public origin."""
    return FEED_URL_LINE.sub(
        lambda match: match.group(1) + obs_public_url(match.group(2), settings, target, version),
        source,
    )


def rewrite_index(index, settings, target):
    """Point one latest.json's download URLs at the OBS public origin."""
    version = index.get("version")
    result = dict(index)
    if isinstance(result.get("feed"), str):
        result["feed"] = obs_public_url(result["feed"], settings, target, version)
    files = []
    for entry in result.get("files") or []:
        copied = dict(entry)
        for field in ("url", "stableUrl"):
            if isinstance(copied.get(field), str):
                copied[field] = obs_public_url(copied[field], settings, target, version)
        files.append(copied)
    result["files"] = files
    return result


def read_index(target):
    """Read one target's current R2 index, or None when it is unavailable."""
    body = http_text("%s/%s/latest.json" % (BASE, target))
    if body is None:
        return None
    try:
        return json.loads(body)
    except json.JSONDecodeError:
        return None


def read_manifest(target):
    """Read one target's public R2 retained-version manifest, or None when absent."""
    body = http_text("%s/%s/versions.json" % (BASE, target))
    if body is None:
        return None
    try:
        data = json.loads(body)
    except json.JSONDecodeError as error:
        raise ValueError("versions.json for %s is not valid JSON" % target) from error
    if data.get("schema") != 1 or data.get("target") != target:
        raise ValueError("versions.json for %s has an unsupported schema or target" % target)
    versions = {}
    for entry in data.get("versions") or []:
        version = entry.get("version")
        if not isinstance(version, str) or not version:
            raise ValueError("versions.json for %s has an invalid version" % target)
        files = {}
        for item in entry.get("files") or []:
            name = item.get("name")
            size = item.get("size")
            if not isinstance(name, str) or not name or not isinstance(size, int) or size < 0:
                raise ValueError("versions.json for %s has an invalid file" % target)
            files["%s/%s/versions/%s/%s" % (NAMESPACE, target, version, name)] = size
        if not files:
            raise ValueError("versions.json for %s version %s has no files" % (target, version))
        versions[version] = files
    if not versions:
        raise ValueError("versions.json for %s has no versions" % target)
    return versions


def load_obs_state():
    """Read the last successfully mirrored current version per target."""
    try:
        with open(OBS_STATE) as handle:
            return json.load(handle)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def save_obs_state(state):
    """Persist the last successfully mirrored current version per target."""
    temporary = OBS_STATE + ".tmp"
    with open(temporary, "w") as handle:
        json.dump(state, handle, indent=2, sort_keys=True)
    os.replace(temporary, OBS_STATE)


def obs_source_path(key, size, temp_root):
    """Return a verified local path for one R2 object, downloading it when necessary."""
    prefix = NAMESPACE + "/"
    if not key.startswith(prefix):
        raise RuntimeError("unexpected R2 key outside %s: %s" % (NAMESPACE, key))
    relative = key[len(prefix):]
    local = os.path.join(ROOT, relative)
    if os.path.exists(local) and os.path.getsize(local) == size:
        return local, False
    destination = os.path.join(temp_root, relative)
    os.makedirs(os.path.dirname(destination), exist_ok=True)
    url = "%s/%s" % (BASE, relative)
    if not download(url, destination, size):
        if os.path.exists(destination):
            os.unlink(destination)
        raise RuntimeError("download failed for OBS mirror: %s" % key)
    if os.path.getsize(destination) != size:
        os.unlink(destination)
        raise RuntimeError("downloaded size mismatch for OBS mirror: %s" % key)
    return destination, True


def stable_files(index):
    """Return the current version's stable copies described by an index."""
    result = []
    for entry in index.get("files") or []:
        url = entry.get("url")
        stable = entry.get("stableUrl")
        if not url or not stable:
            continue
        result.append({
            "name": url.rsplit("/", 1)[-1],
            "stable_name": stable.rsplit("/", 1)[-1],
            "size": entry.get("size"),
        })
    return result


def sync_obs_target(settings, target, r2_versions, index, obs_state, temp_root):
    """Align one target's OBS versions, stable copies, and pointers with R2."""
    current_version = index.get("version")
    if not isinstance(current_version, str) or not current_version:
        raise RuntimeError("R2 index has no version")
    if current_version not in r2_versions:
        raise RuntimeError("current version %s is not present in R2 version listing" % current_version)
    prefix = "%s/%s/" % (NAMESPACE, target)
    existing = dict(obs_list_objects(settings, prefix))
    existing_versions = {}
    existing_latest = {}
    for key in existing:
        relative = key[len(prefix):]
        parts = relative.split("/")
        if len(parts) >= 3 and parts[0] == "versions":
            existing_versions.setdefault(parts[1], {})[key] = existing[key]
        elif len(parts) >= 2 and parts[0] == "latest":
            existing_latest[key] = existing[key]

    expected_stable = {}
    for entry in stable_files(index):
        stable_key = "%slatest/%s" % (prefix, entry["stable_name"])
        expected_stable[stable_key] = entry
    force_stable = obs_state.get(target) != current_version

    for version in sorted(r2_versions):
        for key in sorted(r2_versions[version]):
            size = r2_versions[version][key]
            if existing.get(key) == size:
                continue
            path, temporary = obs_source_path(key, size, temp_root)
            try:
                name = key.rsplit("/", 1)[-1]
                obs_put_file(settings, key, path, content_type_of(name), CACHE_CONTROL["immutable"], filename=name)
            finally:
                if temporary and os.path.exists(path):
                    os.unlink(path)
            print("obs uploaded %s" % key, flush=True)

    for stable_key in sorted(expected_stable):
        entry = expected_stable[stable_key]
        size = r2_versions[current_version].get("%sversions/%s/%s" % (prefix, current_version, entry["name"]), entry.get("size"))
        if not isinstance(size, int):
            raise RuntimeError("stable file %s has no size" % entry["name"])
        if not force_stable and existing.get(stable_key) == size:
            continue
        version_key = "%sversions/%s/%s" % (prefix, current_version, entry["name"])
        path, temporary = obs_source_path(version_key, size, temp_root)
        try:
            obs_put_file(
                settings, stable_key, path, content_type_of(entry["stable_name"]),
                CACHE_CONTROL["floating"], filename=entry["stable_name"],
            )
        finally:
            if temporary and os.path.exists(path):
                os.unlink(path)
        print("obs updated %s" % stable_key, flush=True)

    feed_url = index.get("feed")
    if not isinstance(feed_url, str) or not feed_url:
        raise RuntimeError("R2 index has no feed URL")
    feed_name = os.path.basename(urllib.parse.urlparse(feed_url).path)
    feed_text = http_text("%s/%s/%s" % (BASE, target, feed_name))
    if feed_text is None:
        raise RuntimeError("could not fetch R2 feed %s" % feed_name)
    if ("version: %s" % current_version) not in feed_text:
        raise RuntimeError("R2 feed %s does not name %s" % (feed_name, current_version))
    obs_put_text(
        settings, "%s%s" % (prefix, feed_name),
        rewrite_feed(feed_text, settings, target, current_version),
        "text/yaml; charset=utf-8", CACHE_CONTROL["pointer"],
    )
    obs_put_text(
        settings, "%slatest.json" % prefix,
        json.dumps(rewrite_index(index, settings, target), ensure_ascii=False, indent=2) + "\n",
        "application/json; charset=utf-8", CACHE_CONTROL["pointer"],
    )
    print("obs updated metadata for %s" % target, flush=True)

    for version in sorted(set(existing_versions) - set(r2_versions)):
        for key in sorted(existing_versions[version]):
            obs_delete(settings, key)
            print("obs deleted %s" % key, flush=True)
    for version in sorted(set(existing_versions) & set(r2_versions)):
        extra = set(existing_versions[version]) - set(r2_versions[version])
        for key in sorted(extra):
            obs_delete(settings, key)
            print("obs deleted %s" % key, flush=True)
    for key in sorted(set(existing_latest) - set(expected_stable)):
        obs_delete(settings, key)
        print("obs deleted %s" % key, flush=True)


def sync_obs():
    """Mirror the R2 version set to OBS after the local origin cache is updated."""
    try:
        settings = obs_settings()
    except ValueError as error:
        sys.stderr.write("OBS configuration invalid: %s\n" % error)
        return
    if settings is None:
        print("OBS mirror not configured; skipping", flush=True)
        return
    cleanup_obs_temp_files()
    state = load_obs_state()
    changed = False
    with tempfile.TemporaryDirectory(prefix="suanli-obs-") as temp_root:
        for target in TARGETS:
            try:
                index = read_index(target)
                if index is None:
                    continue
                versions = read_manifest(target)
                if versions is None:
                    sys.stderr.write("no R2 versions.json for %s; skipping OBS mirror\n" % target)
                    continue
                sync_obs_target(settings, target, versions, index, state, temp_root)
                state[target] = index.get("version")
                changed = True
            except Exception as error:                                # noqa: BLE001
                sys.stderr.write("OBS sync aborted for %s: %s\n" % (target, error))
    if changed:
        save_obs_state(state)


def cleanup_partial_files(root):
    """Remove incomplete downloads left anywhere below the cache root."""
    for current, _, files in os.walk(root):
        for name in files:
            if ".part" not in name and not name.endswith(".new"):
                continue
            path = os.path.join(current, name)
            try:
                os.unlink(path)
                print("removed partial %s" % os.path.relpath(path, root), flush=True)
            except FileNotFoundError:
                pass
            except OSError as error:
                sys.stderr.write("could not remove partial %s: %s\n" % (path, error))


def cleanup_obs_temp_files():
    """Remove OBS temporary downloads left by an interrupted run."""
    directory = tempfile.gettempdir()
    root = os.path.realpath(ROOT)
    for name in os.listdir(directory):
        if not name.startswith("suanli-obs-"):
            continue
        path = os.path.join(directory, name)
        if os.path.realpath(path) == root:
            continue
        try:
            if os.path.isdir(path) and not os.path.islink(path):
                shutil.rmtree(path)
            else:
                os.unlink(path)
        except FileNotFoundError:
            pass
        except OSError as error:
            sys.stderr.write("could not remove OBS temp %s: %s\n" % (path, error))


def main():
    os.makedirs(ROOT, exist_ok=True)
    lock = open(LOCK, "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("already running", flush=True)
        return

    cleanup_partial_files(ROOT)

    wanted = current_files()
    if not wanted:
        sys.stderr.write("no published index reachable; nothing to do\n")
        return

    state = load_state()
    # Packages go one at a time; each one is already parallel across ranges, so overlapping them too
    # would just open eighteen connections to the same edge node.
    for name, entry in sorted(wanted.items()):
        try:
            sync(name, entry, state)
        except Exception as error:                                    # noqa: BLE001
            sys.stderr.write("sync aborted for %s: %s\n" % (name, error))
    prune(wanted, state)
    save_state(state)
    try:
        sync_obs()
    except Exception as error:                                        # noqa: BLE001
        sys.stderr.write("OBS mirror aborted: %s\n" % error)


if __name__ == "__main__":
    main()
