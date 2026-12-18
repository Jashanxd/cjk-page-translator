# Third-party notices

## Mozilla bergamot-translator (vendor/)

`vendor/bergamot-translator.js` and `vendor/bergamot.wasm` are Mozilla's WebAssembly build of
[bergamot-translator](https://github.com/mozilla/bergamot-translator) (Marian NMT), as shipped with Firefox
(`bergamot-translator` v3.0 from Firefox Remote Settings; glue code from
[mozilla-firefox/firefox](https://github.com/mozilla-firefox/firefox/tree/main/toolkit/components/translations/bergamot-translator)).
They are unmodified and licensed under the [Mozilla Public License 2.0](licenses/MPL-2.0.txt).
Source code: https://github.com/mozilla/bergamot-translator and https://github.com/mozilla/translations

## Firefox Translations models (models/)

The Korean, Japanese and Chinese (Simplified) to English models are Mozilla's
[Firefox Translations](https://github.com/mozilla/translations) models, downloaded unmodified from Firefox's
Remote Settings service. Their SHA-256 hashes are listed in `models.js`.
Licensed under the [Mozilla Public License 2.0](licenses/MPL-2.0.txt).

## OpenCC (t2s.js)

The Traditional → Simplified Chinese character table in `t2s.js` is derived from `TSCharacters.txt` in
[OpenCC](https://github.com/BYVoid/OpenCC) (Open Chinese Convert), licensed under the
[Apache License 2.0](licenses/Apache-2.0-OpenCC.txt).
