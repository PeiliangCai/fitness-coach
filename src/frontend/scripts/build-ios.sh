#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "$0")/.."

fitness_ios_mode="${1:-simulator}"
case "$fitness_ios_mode" in
  simulator)
    export VITE_FEEDBACK_ENABLED="${VITE_FEEDBACK_ENABLED-true}"
    ;;
  archive)
    : "${FITNESS_IOS_TEAM_ID:?Set FITNESS_IOS_TEAM_ID to the signing team ID.}"
    if [[ "${VITE_API_BASE_URL:-}" != https://* ]]; then
      echo 'Set VITE_API_BASE_URL to the HTTPS API address for the iOS archive.' >&2
      exit 2
    fi
    export VITE_FEEDBACK_ENABLED="${VITE_FEEDBACK_ENABLED-false}"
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

fitness_ios_check_workout_extension() {
  local fitness_ios_app="$1"
  local fitness_ios_widget="$fitness_ios_app/PlugIns/WorkoutLiveActivity.appex"
  local fitness_ios_app_info="$fitness_ios_app/Info.plist"
  local fitness_ios_widget_info="$fitness_ios_widget/Info.plist"
  local fitness_ios_host_id fitness_ios_extension_id fitness_ios_executable

  if [[ ! -f "$fitness_ios_widget_info" ]]; then
    echo "WorkoutLiveActivity.appex is missing from $fitness_ios_app." >&2
    return 1
  fi

  fitness_ios_host_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$fitness_ios_app_info")"
  fitness_ios_extension_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$fitness_ios_widget_info")"
  fitness_ios_executable="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$fitness_ios_widget_info")"
  if [[ "$fitness_ios_extension_id" != "$fitness_ios_host_id.WorkoutLiveActivity" ||
        ! -x "$fitness_ios_widget/$fitness_ios_executable" ||
        "$(/usr/libexec/PlistBuddy -c 'Print :NSSupportsLiveActivities' "$fitness_ios_app_info")" != true ||
        "$(/usr/libexec/PlistBuddy -c 'Print :NSExtension:NSExtensionPointIdentifier' "$fitness_ios_widget_info")" != com.apple.widgetkit-extension ||
        "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$fitness_ios_widget_info")" != "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$fitness_ios_app_info")" ||
        "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$fitness_ios_widget_info")" != "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$fitness_ios_app_info")" ]]; then
    echo 'The embedded workout activity has invalid bundle metadata or a missing executable.' >&2
    return 1
  fi
  echo "Verified embedded WidgetKit extension $fitness_ios_extension_id."
}

npm ci
npm test
npm run sync:ios

mkdir -p artifacts
fitness_ios_project=(-project ios/App/App.xcodeproj -scheme App -configuration Release)
if [[ "$fitness_ios_mode" == simulator ]]; then
  xcodebuild "${fitness_ios_project[@]}" -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath artifacts/ios-build CODE_SIGNING_ALLOWED=NO build
  fitness_ios_check_workout_extension artifacts/ios-build/Build/Products/Release-iphonesimulator/App.app
  ditto -c -k --sequesterRsrc --keepParent \
    artifacts/ios-build/Build/Products/Release-iphonesimulator/App.app artifacts/fitness-coach-ios-simulator.zip
else
  xcodebuild "${fitness_ios_project[@]}" -destination 'generic/platform=iOS' \
    -archivePath "$PWD/artifacts/FitnessCoach.xcarchive" -allowProvisioningUpdates \
    DEVELOPMENT_TEAM="$FITNESS_IOS_TEAM_ID" archive
  fitness_ios_check_workout_extension artifacts/FitnessCoach.xcarchive/Products/Applications/App.app
fi
