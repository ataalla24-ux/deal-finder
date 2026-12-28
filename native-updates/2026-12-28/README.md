# FreeFinder native update · 2026-12-28

The separate native project contains the iOS app, App Clip and Android app. This source update targets the development snapshot based on iOS 1.50 (108) and Android 1.53 (89). It contains changes to 16 existing files and adds scripts/test-native-review.py. It does not include signing material or a distributable binary.

Use a clean working copy of the original project. The first command only checks the patch. The second writes the changes. Skip these steps on an already updated checkout.

    python3 native-updates/2026-12-28/apply.py /path/to/app
    python3 native-updates/2026-12-28/apply.py /path/to/app --apply

The helper accounts for the workstation-specific import in the old artwork test. The updated test uses the local Sharp dependency in FreeFinderMerchantWorker. To check the native readers, run the following from the deal-finder checkout with the native development tools installed and a fresh output filename.

    node scripts/build-app-feed.mjs ../deals-app.json
    python3 /path/to/app/scripts/test-native-review.py docs/deals.json ../deals-app.json

The new readers prefer the compact public feed and retain the v1 fallback. Deploy the merchant and referral workers before distributing the clients so campaign conflicts and expired Apple reservations can be handled consistently.
