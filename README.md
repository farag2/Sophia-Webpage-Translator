<div align="center">

<img src="./src/icons/icon-128.png" alt="Sophia Webpage Translator" width="96">

# Sophia Webpage Translator

Translates web pages in place with Google Translate or DeepL, part by part as you scroll

<kbd>
	<a href="https://chromewebstore.google.com/detail/sophia-webpage-translator/jblbjckecpkonmcilcmciacdfadggfkk">
		<picture>
			<source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/badge/Chrome%20Web%20Store.svg?logo=chromewebstore&amp;variant=outline&amp;size=sm&amp;mode=dark">
			<img src="https://shieldcn.dev/badge/Chrome%20Web%20Store.svg?logo=chromewebstore&amp;variant=outline&amp;size=sm&amp;mode=light" alt="Chrome Web Store">
		</picture>
	</a>
</kbd>
<kbd>
	<a href="https://addons.mozilla.org/firefox/addon/sophia-webpage-translator/">
		<picture>
			<source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/badge/Firefox%20Add--ons.svg?logo=firefoxbrowser&amp;variant=outline&amp;size=sm&amp;mode=dark">
			<img src="https://shieldcn.dev/badge/Firefox%20Add--ons.svg?logo=firefoxbrowser&amp;variant=outline&amp;size=sm&amp;mode=light" alt="Firefox Add-ons">
		</picture>
	</a>
</kbd>
<kbd>
	<a href="https://github.com/farag2/Sophia-Webpage-Translator/releases/latest">
		<picture>
			<source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/github/release/farag2/Sophia-Webpage-Translator.svg?variant=outline&amp;size=sm&amp;mode=dark">
			<img src="https://shieldcn.dev/github/release/farag2/Sophia-Webpage-Translator.svg?variant=outline&amp;size=sm&amp;mode=light" alt="Latest release">
		</picture>
	</a>
</kbd>
<kbd>
	<a href="https://github.com/farag2/Sophia-Webpage-Translator/actions/workflows/Test.yml">
		<picture>
			<source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/github/ci/farag2/Sophia-Webpage-Translator.svg?workflow=Test.yml&amp;label=tests&amp;variant=outline&amp;size=sm&amp;mode=dark">
			<img src="https://shieldcn.dev/github/ci/farag2/Sophia-Webpage-Translator.svg?workflow=Test.yml&amp;label=tests&amp;variant=outline&amp;size=sm&amp;mode=light" alt="Tests">
		</picture>
	</a>
</kbd>

<br>
<br>

<img src="./img/page.png" alt="A page translated from Spanish into English, with the popup of the extension" width="800">

</div>

## Install

Get the extension for your browser:

<a href="https://chromewebstore.google.com/detail/sophia-webpage-translator/jblbjckecpkonmcilcmciacdfadggfkk"><img src="./img/chrome-web-store.png" alt="Available in the Chrome Web Store" height="60"></a> <a href="https://addons.mozilla.org/firefox/addon/sophia-webpage-translator/"><img src="./img/firefox-add-on.svg" alt="Get the add-on for Firefox" height="60"></a>

| Browser | Version | Where |
|---|---|---|
| Chrome, Edge and other Chromium browsers | 125 and later | [Chrome Web Store](https://chromewebstore.google.com/detail/sophia-webpage-translator/jblbjckecpkonmcilcmciacdfadggfkk) |
| Firefox | 140 and later, including ESR 153 | [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/sophia-webpage-translator/) |
| Firefox for Android | 142 and later | [Firefox Add-ons](https://addons.mozilla.org/android/addon/sophia-webpage-translator/) |

Edge asks to allow extensions from other stores before it installs from the Chrome Web Store.

### From an archive

The packages are on the [releases](https://github.com/farag2/Sophia-Webpage-Translator/releases/latest) page. An extension installed this way is not updated by the browser.

Chrome and other Chromium browsers:

1. Download `sophia-translator-<version>-chrome.zip` and unpack it. Keep the folder: the browser loads the extension from it every time.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Press **Load unpacked** and choose the unpacked `sophia-translator-<version>-chrome` folder.

Firefox:

1. Download `sophia-translator-<version>-firefox-store.zip`. Do not unpack it.
2. Open `about:debugging#/runtime/this-firefox`.
3. Press **Load Temporary Add-on…** and choose the archive.

Firefox removes such an add-on when it closes, because the regular Firefox keeps only add-ons signed by Mozilla. Firefox ESR, Developer Edition and Nightly can keep it: set `xpinstall.signatures.required` to `false` in `about:config`, rename the archive to `.xpi` and choose it in `about:addons` under the gear button, **Install Add-on From File…**.

## How to use

### Translate a page

1. Open a page in a language you do not read.
2. Press the button of the extension on the toolbar, then **Translate page**. In Chrome the button is under the puzzle icon until you pin it.
3. Scroll. Text is translated shortly before it comes into view, so a long page stays fast and only what you read is sent.
4. To see the original again, press the button and **Show original**.

The same from the keyboard is `Alt+Shift+L`, and from the menu of the right mouse button it is **Translate page / show original**. The language of the page is detected by itself; both languages can be changed in the popup.

For example, [deskmodder.de](https://www.deskmodder.de/blog/), a German blog about Windows, before and after:

<img src="./img/deskmodder-original.png" alt="deskmodder.de in German" width="800">

<img src="./img/deskmodder-translated.png" alt="deskmodder.de translated into English" width="800">

### Translate selected text

Select the text, press the right mouse button and choose **Translate selected text**, or press `Alt+Shift+K`. The translation appears next to the selection, and the page stays as it is.

<img src="./img/selection.png" alt="The translation of a selected paragraph in a small window under it, light theme on the left and dark theme on the right" width="800">

The extension follows the light or dark theme of the browser. This picture and the two below are split by a line: the light theme is on the left, the dark one on the right.

### Translate your own text

Press the button of the extension, then **Translate text**. Type or paste the text and press **Translate**.

Firefox for Android has no context menu or shortcuts for extensions, so this is also the way to translate a piece of a page there.

<img src="./img/text.png" alt="The page where typed text is translated, light theme on the left and dark theme on the right" width="800">

### Translate without a click

The popup has three checkboxes for the page you are on:

- **Always translate** the site.
- **Always translate pages in** the language of the page.
- **Never translate** the site automatically.

The browser then asks for access to that site, or to all sites for a language. The lists are in the settings, together with the other choices: what else to translate, and which service to use.

Pages on your computer and local network are not translated because of their language, only when you ask or when you listed the site.

<img src="./img/settings.png" alt="The settings of the extension, light theme on the left and dark theme on the right" width="800">

### Use your own key

The extension works without a key. In the settings under **Translation service** you can choose the [Cloud Translation API](https://cloud.google.com/translate/docs/setup) or the [DeepL API](https://www.deepl.com/pro-api), Free or Pro, and enter your own key. The key is stored only in your browser.

## What it does

- Translates the page as you scroll, including menus that open later, text loaded by scripts, frames and shadow DOM.
- Shows the original again with one click, without reloading.
- Keeps links, bold text and `<code>` where they are and sends a paragraph to the translator as one sentence.
- Never sends editors, form fields, code or preformatted text when it translates a page.
- Translates selected text and text you type.
- Can always translate a site or a language, and never translate a site or a language.
- Works without a key, or with your own Google or DeepL key.
- Follows the light or dark theme of the browser.

## Questions

**Which pages cannot be translated?**

The browser's own pages, such as settings and the new tab, the stores of extensions (addons.mozilla.org and the Chrome Web Store) and the built-in PDF viewer. Browsers keep every extension away from them. To translate a piece of such a page, copy it to **Translate text**.

**What does the extension see?**

Only the page on which you press its button, use its menu or a shortcut. Access to other sites is asked for only when you choose to always translate a site or a language.

**What is sent, and where?**

The text of the page goes to the service you chose, Google Translate or DeepL, and nowhere else. Page addresses, form fields and passwords are not sent, and the developer receives nothing. See the [privacy policy](PRIVACY.md).

**The translation has stopped working. Why?**

Without a key the extension uses the public address `translate.googleapis.com`, like many other translators. Google does not document it and may limit or close it at any time. The extension waits and tries again, then suggests using your own key. With a key it uses the documented Cloud Translation API or DeepL API. DeepL supports fewer languages than Google.

## Permissions

| Permission | Why |
|---|---|
| `activeTab`, `scripting` | Translate the tab in which you press the button, use the menu or a shortcut |
| `storage` | Keep the settings |
| `contextMenus` | "Translate page" and "Translate selected text" |
| `declarativeNetRequestWithHostAccess` | Remove the `Origin` header, which contains an ID unique to your browser, from the extension's own requests |
| `translate.googleapis.com`, `translation.googleapis.com` | Google Translate |
| `api-free.deepl.com`, `api.deepl.com`, optional | Asked for only when you choose DeepL |
| Access to other sites, optional | Asked for only when you choose to always translate a site or a language |

## Build

There is no bundler and nothing to install. PowerShell 7 copies the files and packs them:

```powershell
.\build.ps1
```

The packages appear in `dist`: `*-store.zip` for each browser has `manifest.json` at the top, as the stores require, and `*-chrome.zip` holds a folder to unpack. To try the extension without packing, load `dist\firefox\manifest.json` in `about:debugging#/runtime/this-firefox`, or the `dist\chrome` folder in `chrome://extensions` with developer mode on.

GitHub Actions tests every push. See [releasing](docs/releasing.md).

## Tests

The tests run the built extension in the latest Chrome, Firefox and Firefox ESR, and in the oldest Chrome and Firefox that the manifests allow, against a local page and stand-ins for Google and DeepL. They need PowerShell 7.4. The browsers are downloaded to the `browsers` folder:

```powershell
.\Scripts\Test.ps1
```

## Translations

The texts are in `src/_locales`. English is the source, and `crowdin.yml` describes the files for Crowdin. The build stops if a translation loses a placeholder or is too long for the stores.

## License

[MIT](LICENSE).

Google Translate is a trademark of Google LLC. DeepL is a trademark of DeepL SE. This extension is not affiliated with either company. The screenshots of deskmodder.de show the site of its owners and are here only as an example of a translation.
