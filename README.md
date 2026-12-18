<div align="center">

<img src="icons/128.png" width="96" alt="CJK Page Translator icon">

# CJK Page Translator

**Read Chinese, Japanese and Korean websites in English: automatically, instantly and offline.**

A free browser extension that translates whole web pages from Korean, Japanese and Chinese (Simplified and Traditional) into English as you browse.
The translation runs **on your own computer**: no page text is ever sent to Google, DeepL or anyone else.

![Manifest V3](https://img.shields.io/badge/Manifest-V3-4285F4)
![Works offline](https://img.shields.io/badge/works-offline-16a34a)
![No tracking](https://img.shields.io/badge/data%20sent-none-16a34a)
![Brave · Chrome · Edge](https://img.shields.io/badge/Brave%20·%20Chrome%20·%20Edge-supported-f97316)
![License](https://img.shields.io/badge/license-MIT%20%2B%20MPL--2.0-blue)

<img src="docs/demo-browsing.gif" alt="A Korean Wikipedia page switches to English in about half a second, then a clicked link is translated just as fast" width="900">

</div>

## Why

Lots of Korean, Japanese and Chinese sites have no English version, and the built-in translate buttons in browsers are slow, ask every time, send everything to a server, or stop working after you click a link.
This extension simply makes every CJK page English, keeps it English as you click around, and does it all locally.

## Features

- **Automatic.** Open a Korean, Japanese or Chinese page and it turns English by itself. No button to press.
- **Fast.** About half a second from the page appearing to English on a typical page. Text you've seen before (menus, buttons, headers) is instant.
- **Keeps up as you browse.** Clicking links, infinite scroll, opening comments, chat messages and single-page apps: new text is translated the moment it appears (usually under 0.1 s).
- **On-screen first.** What you're looking at is translated first; the rest of the page fills in quietly in the background.
- **Reads naturally.** Whole paragraphs are translated at once, so sentences that are broken up by links still come out as proper English, with the links kept in the right place.
- **Private and offline.** Uses Mozilla's Firefox Translations models running in WebAssembly inside your browser. Nothing leaves your computer, and it works with no internet connection.
- **One click back to the original.** Flip between the original and English at any time, or switch it off for one site.
- **Four languages:** Korean, Japanese, Simplified Chinese and Traditional Chinese.

<p align="center">
  <img src="docs/before-after.png" alt="Korean, Japanese and Chinese Wikipedia pages before and after translation to English" width="900">
</p>

## Install

Works in any Chromium-based browser: **Brave, Google Chrome, Microsoft Edge, Arc, Opera, Vivaldi**. (Tested in Brave.)

1. **Download** this repository: click the green **Code** button above, then **Download ZIP**, and unzip it.
   Or: `git clone https://github.com/Jashanxd/cjk-page-translator.git`
2. Open your browser's extensions page:
   - Brave: `brave://extensions`
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped folder (`cjk-page-translator-main`, the one with `manifest.json` inside).
5. Optional: pin it from the puzzle-piece menu in the toolbar.

Done. Visit any Korean, Japanese or Chinese website and watch it switch to English.

> Keep the folder where it is after installing: the browser loads the extension from it.
> To update, download the new version over the old folder and press the reload button on the extensions page.

## Using it

<img align="right" src="docs/popup.png" width="300" alt="The extension's toolbar menu">

Click the toolbar icon to:

- **Show original / Show English**: flip the current page back and forth (instant, translations are cached).
- **Translate pages automatically**: the on/off switch for everything.
- **Translate this site**: turn it off for a single website.
- **Translate this page**: appears on pages with only a little CJK text, which aren't translated automatically.

The menu also shows which languages are loaded in memory right now.

<br clear="right">

<p align="center">
  <img src="docs/demo-toggle.gif" alt="Switching a Chinese Wikipedia page between the original Chinese and English" width="760">
</p>

## How fast is it?

Measured on an Apple M4 Pro laptop, real websites:

| What | Time to English |
|---|---|
| Korean Wikipedia article (on-screen text) | **0.6 s** after the page appears |
| Clicking a link to another article | **0.7 s** after the new page appears |
| Japanese, Chinese Wikipedia; Naver News front page | 1.8 – 3.6 s after starting to load |
| New comment or chat message added to the page | **0.06 – 0.1 s** |
| Page or menu you've already seen | instant (cached) |
| First page after starting the browser | + about 1 s while the language model loads |

## How it works

```mermaid
flowchart LR
    A[Web page] -->|"finds CJK text, a paragraph at a time"| B[content.js]
    B -->|"on-screen text first"| C[background.js]
    C --> D[Offscreen engine page]
    D -->|cache hit| B
    D --> E1[Worker 1]
    D --> E2[Worker 2]
    D --> E3[Worker 3]
    D --> E4[Worker 4]
    E1 & E2 & E3 & E4 -->|"Bergamot / Marian NMT in WebAssembly"| D
    D -->|English HTML| B
    B -->|"updates text in place, watches for new text"| A
```

- **content.js** walks the page, groups text into paragraphs (text plus inline links and formatting) and sends each paragraph as a small piece of HTML, so the engine sees whole sentences and puts links back where they belong. A `MutationObserver` catches every bit of text that shows up later. It edits the existing text nodes instead of rebuilding the page, so sites built with React, Vue and similar keep working.
- **offscreen.js** runs a pool of four translation workers per language, with a priority queue so visible text always jumps ahead of background text, and an IndexedDB cache so repeated text is instant.
- **engine-worker.js** runs [Bergamot](https://github.com/mozilla/bergamot-translator) (Marian neural machine translation compiled to WebAssembly), the same engine and models Firefox uses for its built-in translation.
- **Traditional Chinese** is first converted to Simplified Chinese with [OpenCC](https://github.com/BYVoid/OpenCC)'s character table, then translated with the Simplified Chinese model, which gives much better results.

## Privacy

- No page text, URL or usage data is sent anywhere. There are no analytics and no network requests at all: the models ship inside the extension.
- Permissions used: `storage` (your on/off settings), `offscreen` (to run the engine), `unlimitedStorage` (translation cache), and access to pages so it can translate them.

## FAQ

**Does it work offline?**
Yes. Everything, including the ~200 MB of translation models, is included in the download.

**Is it as good as Google Translate or DeepL?**
It's good for reading and understanding pages, but it's a smaller model than the big cloud services, so expect some odd phrasing and the occasional wrong name. In exchange it's free, private and very fast.

**Does it translate text inside images?**
No, only real text on the page. Logos, banners and text baked into pictures stay as they are.

**How much memory does it use?**
About 300 MB for each language you're currently reading. A language is unloaded after 10 minutes without use.

**Does it work in Firefox or Safari?**
Not yet: it's built for Chromium browsers. Firefox already has the same offline translation built in.

**Why is the download so big?**
The three translation models (Korean, Japanese, Chinese → English) are about 70 MB each. That's what makes offline, private translation possible.

**A page didn't translate. What can I do?**
Pages with only a few CJK words aren't translated automatically, so open the menu and press **Translate this page**. If something looks broken, please [open an issue](https://github.com/Jashanxd/cjk-page-translator/issues) with the link.

## Project layout

| File | What it does |
|---|---|
| `manifest.json` | Extension manifest (Manifest V3) |
| `content.js` | Finds CJK text, sends it for translation, puts the English back, watches for new text |
| `background.js` | Service worker: starts the engine page and passes messages to it |
| `offscreen.html` / `offscreen.js` | Engine host: worker pools, priority queue, translation cache |
| `engine-worker.js` | One translation engine in a web worker |
| `vendor/` | Mozilla's Bergamot translator build (`bergamot-translator.js` + `bergamot.wasm`) |
| `models/` | Korean, Japanese and Chinese → English models from Firefox Translations |
| `models.js` | Model file list with Mozilla's SHA-256 hashes |
| `t2s.js` | Traditional → Simplified Chinese character table (from OpenCC) |
| `popup.html` / `popup.js` | The toolbar menu |

## Credits and licenses

- Extension code: [MIT](LICENSE).
- Translation engine ([bergamot-translator](https://github.com/mozilla/bergamot-translator)) and models ([Firefox Translations](https://github.com/mozilla/translations)) by Mozilla: [MPL-2.0](licenses/MPL-2.0.txt).
- Traditional → Simplified table from [OpenCC](https://github.com/BYVoid/OpenCC): [Apache-2.0](licenses/Apache-2.0-OpenCC.txt).

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for details.

---

<sub>Keywords: translate Korean website to English, Japanese to English page translator, Chinese to English browser extension, offline translator extension, private on-device translation, Brave translate extension, Naver / Baidu / Bilibili / Yahoo Japan in English.</sub>
