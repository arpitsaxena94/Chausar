# Chausar Android build

The Android wrapper is generated in GitHub Actions from the static game files.

1. Open **Actions → Chausar Android APK** in the repository.
2. Choose **Run workflow** on the default branch.
3. Wait for the build to complete.
4. Download the `chausar-android-debug-apk` artifact from the run.

The artifact is a debug APK for testing and sideloading. It is **not** a Play Store release: a production release needs a protected signing key, package/version policy, privacy and store assets, and a signed AAB/APK workflow.

The Android app bundles the game shell locally. Online rooms still require the live Chausar API and an internet connection.
