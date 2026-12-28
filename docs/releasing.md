# Releasing

1. In Actions, run `Build` with the new version as the release tag, such as `1.0.1`.
2. Try the packages of the new release by hand.
3. In Actions, run `Publish to Chrome Web Store` and `Publish to addons.mozilla.org` with the same tag.
4. Pull `main`: `Build` has committed the version to it.

`Build` writes the version to both manifests, makes the packages, tests them and has addons.mozilla.org validate the Firefox package. Then it commits the manifests to `main` as `Version 1.0.1` and creates the release on that commit. It sends nothing to the stores. Each of the two `Publish` workflows takes its package of the release and sends it to its store, which reviews the version and publishes it by itself.

The version is three numbers and must be higher than the last one: the stores refuse anything else. If `Build` fails, fix the cause and run it again with the same version.

A version cannot be taken back from the stores: a mistake is fixed only by the next version, and its review takes days. So publishing is a run of its own for each store, started when the release has been tried: a version may go to one store now and to the other later. If a store refuses the package for a reason that passes, such as the previous version still being in review, run its workflow again later.

A `Publish` workflow fails at once if the keys of its store are not added. The very first version is uploaded to the stores by hand: download both `*-store.zip` packages from the release page.

The release has three packages. The stores take only `*-store.zip`, with `manifest.json` at the top. To try the extension by hand, load `*-firefox-store.zip` as it is in `about:debugging#/runtime/this-firefox`. Chrome loads only a folder: unpack `*-chrome.zip`, which holds one, and load it in `chrome://extensions` with developer mode on.

If addons.mozilla.org finds errors in the package, nothing is committed and no release is created: fix them and run `Build` again. If a store refuses the package later, fix the cause and make a release with a higher version: a release with the same tag cannot be created again.

`Test` runs by itself on every push to `main` and on pull requests.

`Check Google Translate` runs once a day and asks the real Google Translate the way the extension does without a key. The tests talk to a stand-in, so only this run tells that Google has changed or closed the address. GitHub sends a letter when it fails. A warning on the page of the run means that Google has limited the address of GitHub and nothing was learnt that day. GitHub turns scheduled runs off after 60 days without commits: turn `Check Google Translate` on again in Actions.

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
