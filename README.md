# Sophia Translator

A Firefox and Chrome extension that translates web pages in place with Google Translate or DeepL. Text is sent and translated part by part, shortly before you scroll to it.

## What it does

- Translates the page as you scroll, including menus that open later, text loaded by scripts, frames and shadow DOM.
- Shows the original again with one click, without reloading.
- Keeps links, bold text and `<code>` where they are and sends a paragraph to the translator as one sentence.
- Never sends editors, form fields, code or preformatted text when it translates a page.
- Translates selected text from the context menu or with `Alt+Shift+K`. `Alt+Shift+L` translates the page.
- Can always translate a site or a language, and never translate a site or a language.
- Works without a key. You can use your own [Cloud Translation API](https://cloud.google.com/translate/docs/setup) or [DeepL API](https://www.deepl.com/pro-api) key instead.

## Browsers

| Browser | Version |
|---|---|
| Firefox | 140 and later, including ESR 153 |
| Firefox for Android | 142 and later |
| Chrome, Edge and other Chromium browsers | 125 and later |

Firefox for Android has no context menu or shortcuts for extensions. To translate a piece of text there, use "Translate text" in the extension.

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

## Translation services

By default the extension uses the public address `translate.googleapis.com`, like many other translators. Google does not document it and may limit or close it at any time. If Google starts to refuse requests, the extension waits and tries again, then suggests using your own key.

With your own key the extension uses the documented Cloud Translation API or DeepL API, Free or Pro. DeepL supports fewer languages than Google. Keys are stored only in your browser, and text goes only to the service you chose.

## Build

There is no bundler and nothing to install. PowerShell 7 copies the files and packs them:

```powershell
.\build.ps1
```

The packages appear in `dist`, two for each browser: `*-store.zip` has `manifest.json` at the top, as the stores require, the other one holds a folder to unpack. To try the extension without packing, load `dist\firefox\manifest.json` in `about:debugging#/runtime/this-firefox`, or the `dist\chrome` folder in `chrome://extensions` with developer mode on.

GitHub Actions tests every push. See [releasing](docs/releasing.md).

## Tests

The tests run the built extension in Chrome, Firefox and Firefox ESR against a local page and stand-ins for Google and DeepL. They need PowerShell 7.4 and Node.js. The latest browsers are downloaded to the `browsers` folder:

```powershell
.\Scripts\Test.ps1
```

## Translations

The texts are in `src/_locales`. English is the source, and `crowdin.yml` describes the files for Crowdin. The build stops if a translation loses a placeholder or is too long for the stores.

## License

[MIT](LICENSE). See also the [privacy policy](PRIVACY.md).

Google Translate is a trademark of Google LLC. DeepL is a trademark of DeepL SE. This extension is not affiliated with either company.
