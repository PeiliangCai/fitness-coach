#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "$0")/.."

fitness_ios_mode="${1:-simulator}"
case "$fitness_ios_mode" in
  simulator) ;;
  archive)
    : "${FITNESS_IOS_TEAM_ID:?Set FITNESS_IOS_TEAM_ID to the signing team ID.}"
    if [[ "${VITE_API_BASE_URL:-}" != https://* ]]; then
      echo 'Set VITE_API_BASE_URL to the HTTPS API address for the iOS archive.' >&2
      exit 2
    fi
    ;;
  *)
    echo 'Usage: bash scripts/build-ios.sh [simulator|archive]' >&2
    exit 2
    ;;
esac

if [[ "$(uname -s)" != Darwin ]] || ! command -v xcodebuild >/dev/null; then
  echo 'Run this script on a macOS runner with Xcode 26 or newer.' >&2
  exit 2
fi

npm ci
npm test
npm run sync:ios

mkdir -p artifacts
fitness_ios_project=(-project ios/App/App.xcodeproj -scheme App -configuration Release)
if [[ "$fitness_ios_mode" == simulator ]]; then
  xcodebuild "${fitness_ios_project[@]}" -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath artifacts/ios-build CODE_SIGNING_ALLOWED=NO build
  ditto -c -k --sequesterRsrc --keepParent \
    artifacts/ios-build/Build/Products/Release-iphonesimulator/App.app artifacts/fitness-coach-ios-simulator.zip
else
  xcodebuild "${fitness_ios_project[@]}" -destination 'generic/platform=iOS' \
    -archivePath "$PWD/artifacts/FitnessCoach.xcarchive" -allowProvisioningUpdates \
    DEVELOPMENT_TEAM="$FITNESS_IOS_TEAM_ID" archive
fi
