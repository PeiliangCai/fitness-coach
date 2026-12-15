import argparse
import base64
import os
import stat
import subprocess
import sys
from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import BadZipFile

from .apk import check_embedded_web_assets, inspect_apk, supports_web_asset_reuse
from .release import (
    CHANNEL, MANIFEST_LIMIT, InvalidRelease, android_release_directory, decode_manifest, file_hash, json_bytes,
    open_regular, read_manifest, require_directory, validate_payload,
)
from .web_bundle import MIB, build_web_bundle


APK_LIMIT = 512 * MIB


def openssl(*arguments, data=b""):
    result = subprocess.run(["openssl", *arguments], input=data, capture_output=True, check=True, timeout=30)
    return result.stdout


def check_keys(private_key, public_key, staged_key):
    with open_regular(public_key) as source:
        der = source.read(MANIFEST_LIMIT + 1)
    if not 0 < len(der) <= MANIFEST_LIMIT:
        raise InvalidRelease("Invalid Android public key length")
    staged_key.write_bytes(der)
    try:
        openssl("rsa", "-pubin", "-inform", "DER", "-in", staged_key, "-noout")
        derived_key = openssl("pkey", "-in", private_key, "-passin", "pass:", "-pubout", "-outform", "DER")
    except subprocess.CalledProcessError as error:
        raise InvalidRelease("Expected an RSA public DER key and an unencrypted release private key") from error
    if derived_key != der:
        raise InvalidRelease("Release private key does not match the Android public key")
    return der


def previous_release(directory, public_key, stage):
    try:
        manifest = read_manifest(directory)
    except FileNotFoundError:
        return None
    release, payload, signature = decode_manifest(manifest)
    signature_file = stage / "previous.sig"
    signature_file.write_bytes(signature)
    try:
        openssl("dgst", "-sha256", "-keyform", "DER", "-verify", public_key, "-signature", signature_file,
                "-sigopt", "rsa_padding_mode:pkcs1", data=payload)
    except subprocess.CalledProcessError as error:
        raise InvalidRelease("Current manifest is not signed by the Android public key") from error
    return release


def signed_manifest(release, private_key):
    payload = json_bytes(release)
    try:
        signature = openssl("dgst", "-sha256", "-sign", private_key, "-passin", "pass:",
                            "-sigopt", "rsa_padding_mode:pkcs1", data=payload)
    except subprocess.CalledProcessError as error:
        raise InvalidRelease("Could not sign the Android update manifest") from error
    manifest = json_bytes({"payload": base64.b64encode(payload).decode(), "signature": base64.b64encode(signature).decode()})
    if len(manifest) > MANIFEST_LIMIT:
        raise InvalidRelease("Signed manifest exceeds the Android download limit")
    return manifest


def private_directory(path):
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = require_directory(path)
    if info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise InvalidRelease(f"Release directory must be private and owned by the publisher: {path}")


@contextmanager
def release_lock(directory):
    import fcntl

    descriptor = os.open(directory / ".publish.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise InvalidRelease("Invalid release lock file")
        fcntl.flock(descriptor, fcntl.LOCK_EX)
        yield
    finally:
        os.close(descriptor)


def sync_directory(directory):
    descriptor = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def stage_apk(source, destination):
    digest = sha256()
    size = 0
    with open_regular(source) as source_file, destination.open("xb") as output:
        os.fchmod(output.fileno(), 0o600)
        if os.fstat(source_file.fileno()).st_size > APK_LIMIT:
            raise InvalidRelease("APK exceeds the Android download limit")
        for content in iter(lambda: source_file.read(MIB), b""):
            size += len(content)
            if size > APK_LIMIT:
                raise InvalidRelease("APK exceeds the Android download limit")
            digest.update(content)
            output.write(content)
        output.flush()
        os.fsync(output.fileno())
    return digest.hexdigest(), size


def install_artifact(source, directory, digest, size, extension):
    destination = directory / f"{digest}.{extension}"
    try:
        os.link(source, destination)
    except FileExistsError:
        with open_regular(destination) as existing:
            if os.fstat(existing.fileno()).st_size != size or file_hash(existing) != digest:
                raise InvalidRelease(f"Content-addressed artifact is corrupt: {destination.name}")
    sync_directory(directory)


def compare_versions(release, previous):
    if previous is None:
        return
    if release["webVersion"] < previous["webVersion"] or release["nativeVersion"] < previous["nativeVersion"]:
        raise InvalidRelease("webVersion and nativeVersion cannot go backwards")
    if release["nativeVersion"] == previous["nativeVersion"] and release["apkSha256"] != previous["apkSha256"]:
        raise InvalidRelease("Changing the APK bytes requires a higher nativeVersion")
    if release["webVersion"] == previous["webVersion"] and release != previous:
        raise InvalidRelease("Changing the published manifest requires a higher webVersion")


def publish_release(args):
    if sys.platform != "linux":
        raise InvalidRelease("Run the Android publisher in Linux or WSL")
    directory = args.release_dir.expanduser().absolute()
    dist = args.dist.expanduser().absolute()
    dist_target = dist.resolve()
    inputs = (directory, args.apk, args.private_key, args.public_key)
    if any(path.expanduser().resolve().is_relative_to(dist_target) for path in inputs):
        raise InvalidRelease("The APK, keys and release directory must be outside the web dist")
    private_key = args.private_key.expanduser()
    private_directory(directory)
    with release_lock(directory), TemporaryDirectory(prefix=".staging-", dir=directory) as temporary:
        stage = Path(temporary)
        public_key = stage / "public.der"
        key_bytes = check_keys(private_key, args.public_key.expanduser(), public_key)
        previous = previous_release(directory, public_key, stage)
        web, apk = stage / "web.zip", stage / "install.apk"
        apk_digest, apk_size = stage_apk(args.apk.expanduser(), apk)
        with inspect_apk(apk, args.native_version, args.native_label, key_bytes) as embedded:
            reuse = supports_web_asset_reuse(embedded, args.native_min, args.native_max, args.native_version)
            web_assets = build_web_bundle(dist, web, embedded if reuse else None)
            with open_regular(web) as source:
                web_digest = file_hash(source)
            release = {
                "schema": 1, "channel": CHANNEL, "webVersion": args.web_version,
                "nativeMin": args.native_min, "nativeMax": args.native_max, "webSha256": web_digest,
                "webBytes": web.stat().st_size, "nativeVersion": args.native_version, "nativeLabel": args.native_label,
                "apkSha256": apk_digest, "apkBytes": apk_size,
            }
            validate_payload(release)
            compare_versions(release, previous)
            if previous is None or release["nativeVersion"] > previous["nativeVersion"]:
                check_embedded_web_assets(embedded, web_assets)
        signed = signed_manifest(release, private_key) if release != previous else None

        packages, bundles = directory / "packages", directory / "bundles"
        private_directory(packages)
        private_directory(bundles)
        install_artifact(apk, packages, apk_digest, apk_size, "apk")
        install_artifact(web, bundles, web_digest, release["webBytes"], "zip")
        if signed is not None:
            manifest = stage / "manifest.json"
            with manifest.open("xb") as output:
                os.fchmod(output.fileno(), 0o600)
                output.write(signed)
                output.flush()
                os.fsync(output.fileno())
            os.replace(manifest, directory / "manifest.json")
        sync_directory(directory)
    return release


def main():
    parser = argparse.ArgumentParser(description="Build, sign and atomically publish the Android update feed.")
    parser.add_argument("--dist", type=Path, required=True, help="Completed production Vite dist directory")
    parser.add_argument("--apk", type=Path, required=True, help="Signed Fitness Coach APK")
    parser.add_argument("--private-key", type=Path, required=True, help="RSA release private key")
    parser.add_argument("--public-key", type=Path, required=True, help="RSA public DER key pinned in the APK")
    parser.add_argument("--release-dir", type=Path, default=android_release_directory(), help="Private Linux release directory")
    parser.add_argument("--web-version", type=int, required=True)
    parser.add_argument("--native-min", type=int, required=True)
    parser.add_argument("--native-max", type=int, required=True)
    parser.add_argument("--native-version", type=int, required=True)
    parser.add_argument("--native-label", required=True)
    args = parser.parse_args()
    try:
        release = publish_release(args)
    except (InvalidRelease, OSError, BadZipFile, RuntimeError, subprocess.TimeoutExpired) as error:
        parser.exit(1, f"Publish failed: {error}\n")
    print(json_bytes(release).decode())
