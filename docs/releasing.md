# Releasing

1. Raise `version` in `manifests/firefox.json` and `manifests/chrome.json`. The numbers must match.
2. In Actions, run `Build` with this version as the release tag, such as `1.0.1`.

`Build` makes the packages, tests them, has addons.mozilla.org validate the Firefox package, creates the release and sends the packages to both stores. The stores review the version and then publish it by themselves.

A store is skipped until its keys are added. The very first version is uploaded to the stores by hand: download both `*-store.zip` packages from the release page.

The release has three packages. The stores take only `*-store.zip`, with `manifest.json` at the top. To try the extension by hand, load `*-firefox-store.zip` as it is in `about:debugging#/runtime/this-firefox`. Chrome loads only a folder: unpack `*-chrome.zip`, which holds one, and load it in `chrome://extensions` with developer mode on.

If addons.mozilla.org finds errors in the package, no release is created: fix them and run `Build` again. If a store refuses the package later, fix the cause and raise the version: a release with the same tag cannot be created again.

`Test` runs by itself on every push to `main` and on pull requests.

## Store keys

Settings → Secrets and variables → Actions → New repository secret.

| Secret | Where to find it |
|---|---|
| `AMO_KEY`, `AMO_SECRET` | JWT issuer and JWT secret at https://addons.mozilla.org/developers/addon/api/key/ |
| `CHROME_PUBLISHER_ID` | Chrome Web Store Developer Dashboard, Publisher → Settings |
| `CHROME_ITEM_ID` | The Package tab of the extension in the same place, 32 letters |
| `CHROME_SERVICE_ACCOUNT` | The whole JSON key file of the service account |

The service account for Chrome:

1. Create a project at https://console.cloud.google.com and enable the Chrome Web Store API.
2. Create a service account without roles and a JSON key for it.
3. Add the address of the account in the Developer Dashboard, section Account.
