import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sync as installer_sync


class ObsSigningTests(unittest.TestCase):
    def test_native_authorization_matches_reference_vector(self):
        settings = {
            "endpoint": "https://obs.cn-central-221.ovaijisuan.com",
            "bucket": "download",
            "public_base": "https://download.obs.cn-central-221.ovaijisuan.com",
            "access_key": "AKTEST",
            "secret_key": "SKTEST",
            "acl": "public-read",
        }
        authorization = installer_sync.obs_authorization(
            settings,
            "PUT",
            "suanli-assistant/win32-x64/versions/1.0.0/test.exe",
            "application/vnd.microsoft.portable-executable",
            "Sun, 27 Dec 2026 09:29:01 GMT",
            {"x-obs-acl": "public-read", "x-obs-meta-test": "value"},
        )
        self.assertEqual("OBS AKTEST:Nb4sSJuT4PRE268cpG4oxzr7j14=", authorization)

    def test_listing_reader_handles_namespaces(self):
        body = (
            '<ListBucketResult xmlns="http://obs.example.com/doc/2015-06-30/">'
            '<IsTruncated>false</IsTruncated>'
            '<Contents><Key>suanli-assistant/a</Key><Size>12</Size></Contents>'
            '</ListBucketResult>'
        )
        self.assertEqual(([("suanli-assistant/a", 12)], False, None), installer_sync.parse_listing(body))


class RetainedVersionManifestTests(unittest.TestCase):
    def test_reads_retained_versions_and_sizes(self):
        body = json.dumps({
            "schema": 1,
            "target": "win32-x64",
            "versions": [
                {
                    "version": "1.0.0",
                    "files": [
                        {"name": "a.exe", "size": 100},
                        {"name": "a.exe.blockmap", "size": 5},
                    ],
                },
            ],
        })
        with mock.patch.object(installer_sync, "http_text", return_value=body):
            versions = installer_sync.read_manifest("win32-x64")
        self.assertEqual({
            "1.0.0": {
                "suanli-assistant/win32-x64/versions/1.0.0/a.exe": 100,
                "suanli-assistant/win32-x64/versions/1.0.0/a.exe.blockmap": 5,
            },
        }, versions)

    def test_rejects_a_manifest_for_another_target(self):
        body = json.dumps({"schema": 1, "target": "linux-x64", "versions": []})
        with mock.patch.object(installer_sync, "http_text", return_value=body):
            with self.assertRaises(ValueError):
                installer_sync.read_manifest("win32-x64")


class CleanupTests(unittest.TestCase):
    def test_removes_partial_cache_files_recursively(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root, "win32-x64", "versions", "1.0.0")
            directory.mkdir(parents=True)
            (directory / "installer.exe.part0").write_text("partial")
            (directory / "installer.exe.new").write_text("partial")
            (directory / "installer.exe").write_text("complete")
            installer_sync.cleanup_partial_files(root)
            self.assertFalse((directory / "installer.exe.part0").exists())
            self.assertFalse((directory / "installer.exe.new").exists())
            self.assertTrue((directory / "installer.exe").exists())

    def test_removes_stale_obs_temp_entries(self):
        with tempfile.TemporaryDirectory() as directory:
            (Path(directory) / "suanli-obs-old").mkdir()
            (Path(directory) / "suanli-obs-old" / "part").write_text("partial")
            (Path(directory) / "suanli-obs-meta-old.tmp").write_text("partial")
            keep = Path(directory) / "unrelated"
            keep.write_text("keep")
            with mock.patch.object(installer_sync.tempfile, "gettempdir", return_value=directory):
                installer_sync.cleanup_obs_temp_files()
            self.assertFalse((Path(directory) / "suanli-obs-old").exists())
            self.assertFalse((Path(directory) / "suanli-obs-meta-old.tmp").exists())
            self.assertTrue(keep.exists())


class ObsMirrorTests(unittest.TestCase):
    def test_mirrors_r2_version_set_and_urls(self):
        target = "win32-x64"
        prefix = "%s/%s/" % (installer_sync.NAMESPACE, target)
        old_version = "1.0.0"
        current_version = "2.0.0"
        settings = {
            "endpoint": "https://obs.example.test",
            "bucket": "download",
            "public_base": "https://download.obs.example.test",
            "access_key": "AKTEST",
            "secret_key": "SKTEST",
            "acl": "public-read",
        }
        r2_versions = {
            old_version: {prefix + "versions/%s/a.exe" % old_version: 100},
            current_version: {
                prefix + "versions/%s/b.exe" % current_version: 200,
                prefix + "versions/%s/b.exe.blockmap" % current_version: 5,
            },
        }
        index = {
            "version": current_version,
            "feed": "https://download.ovaijisuan.com/suanli-assistant/%s/nightly.yml" % target,
            "files": [{
                "name": "b.exe",
                "url": "https://download.ovaijisuan.com/suanli-assistant/%s/versions/%s/b.exe" % (target, current_version),
                "stableUrl": "https://download.ovaijisuan.com/suanli-assistant/%s/latest/b.exe" % target,
                "size": 200,
                "sha256": "abc",
            }],
        }
        existing = [
            (prefix + "versions/0.9.0/old.bin", 1),
            (prefix + "versions/%s/a.exe" % old_version, 100),
            (prefix + "versions/%s/b.exe" % current_version, 200),
            (prefix + "versions/%s/extra.bin" % current_version, 7),
            (prefix + "latest/old.exe", 3),
            (prefix + "latest/b.exe", 200),
        ]
        uploads = []
        metadata = []
        deletes = []

        def put_file(_settings, key, _path, content_type, cache_control, filename=None):
            uploads.append((key, content_type, cache_control, filename))

        def put_text(_settings, key, text, _content_type, _cache_control):
            metadata.append((key, text))

        def delete(_settings, key):
            deletes.append(key)

        def feed_text(_url):
            return "version: %s\nfiles:\n  - url: https://download.ovaijisuan.com/suanli-assistant/%s/versions/%s/b.exe\n" % (
                current_version, target, current_version,
            )

        with mock.patch.object(installer_sync, "obs_list_objects", return_value=existing), \
                mock.patch.object(installer_sync, "obs_source_path", return_value=("unused", False)), \
                mock.patch.object(installer_sync, "obs_put_file", side_effect=put_file), \
                mock.patch.object(installer_sync, "obs_put_text", side_effect=put_text), \
                mock.patch.object(installer_sync, "obs_delete", side_effect=delete), \
                mock.patch.object(installer_sync, "http_text", side_effect=feed_text):
            installer_sync.sync_obs_target(
                settings, target, r2_versions, index, {target: old_version}, "/tmp/unused-obs-test",
            )

        self.assertEqual([
            (prefix + "versions/%s/b.exe.blockmap" % current_version,
             "application/octet-stream", installer_sync.CACHE_CONTROL["immutable"], "b.exe.blockmap"),
            (prefix + "latest/b.exe",
             "application/vnd.microsoft.portable-executable", installer_sync.CACHE_CONTROL["floating"], "b.exe"),
        ], uploads)
        self.assertEqual([
            prefix + "nightly.yml",
            prefix + "latest.json",
        ], [key for key, _ in metadata])
        self.assertIn("https://download.obs.example.test/suanli-assistant/%s/versions/%s/b.exe" % (target, current_version), metadata[0][1])
        self.assertIn("https://download.obs.example.test/suanli-assistant/%s/latest/b.exe" % target, metadata[1][1])
        self.assertEqual([
            prefix + "versions/0.9.0/old.bin",
            prefix + "versions/%s/extra.bin" % current_version,
            prefix + "latest/old.exe",
        ], deletes)


if __name__ == "__main__":
    unittest.main()
