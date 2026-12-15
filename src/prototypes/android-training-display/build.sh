#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
    printf 'Usage: bash %s /path/to/display-preview.apk\n' "$0" >&2
    exit 2
fi

project_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
output=$1
build_cache=${XDG_CACHE_HOME:-"$HOME/.cache"}/fitness-coach-build
sdk=${ANDROID_SDK_ROOT:-${ANDROID_HOME:-"$build_cache/android"}}
android_jar="$sdk/platforms/android-36/android.jar"
tools="$sdk/build-tools/${ANDROID_BUILD_TOOLS_VERSION:-36.0.0}"
if [[ -z ${JAVA_HOME:-} && -x "$build_cache/jdk/bin/javac" ]]; then
    export JAVA_HOME="$build_cache/jdk"
fi
if [[ -n ${JAVA_HOME:-} ]]; then
    export PATH="$JAVA_HOME/bin:$PATH"
fi

if [[ ! -r $android_jar || ! -x "$tools/aapt2" ]]; then
    printf 'Android SDK Platform 36 and Build-Tools 36.0.0 are required. Check ANDROID_SDK_ROOT.\n' >&2
    exit 1
fi

work_dir=$(mktemp -d)
trap 'rm -rf -- "$work_dir"' EXIT
mkdir -p "$work_dir/generated" "$work_dir/classes" "$work_dir/dex"

"$tools/aapt2" compile --dir "$project_dir/src/main/res" -o "$work_dir/resources.zip"
"$tools/aapt2" link -I "$android_jar" --manifest "$project_dir/src/main/AndroidManifest.xml" \
    --min-sdk-version 26 --target-sdk-version 36 --version-code 1 --version-name 0.1 \
    --java "$work_dir/generated" -o "$work_dir/resources.apk" "$work_dir/resources.zip"

mapfile -d '' -t sources < <(find "$project_dir/src/main/java" "$work_dir/generated" -name '*.java' -print0)
javac --release 17 -encoding UTF-8 -classpath "$android_jar" -d "$work_dir/classes" "${sources[@]}"
jar --create --file "$work_dir/classes.jar" -C "$work_dir/classes" .
"$tools/d8" --min-api 26 --lib "$android_jar" --output "$work_dir/dex" "$work_dir/classes.jar"

jar --update --no-manifest --file "$work_dir/resources.apk" -C "$work_dir/dex" classes.dex
"$tools/zipalign" -f 4 "$work_dir/resources.apk" "$work_dir/aligned.apk"
keystore=${PREVIEW_KEYSTORE:-"${ANDROID_USER_HOME:-$HOME/.android}/debug.keystore"}
if [[ -z ${PREVIEW_KEYSTORE:-} && ! -r $keystore ]]; then
    keystore="$work_dir/debug.keystore"
    keytool -genkeypair -keystore "$keystore" -storepass android -keypass android \
        -alias androiddebugkey -dname 'CN=Android Debug,O=Android,C=US' -keyalg RSA -keysize 2048 -validity 10000
fi
"$tools/apksigner" sign --ks "$keystore" --ks-pass pass:android --key-pass pass:android \
    --ks-key-alias androiddebugkey --out "$work_dir/signed.apk" "$work_dir/aligned.apk"
"$tools/apksigner" verify "$work_dir/signed.apk"

mkdir -p -- "$(dirname -- "$output")"
install -m 644 "$work_dir/signed.apk" "$output"
printf '%s\n' "$output"
