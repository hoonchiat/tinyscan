# esptool-js (vendored)

`esptool.js` is the unmodified `bundle.js` from the npm package
[esptool-js](https://github.com/espressif/esptool-js) **0.7.1** by Espressif
Systems, licensed under the Apache License 2.0 (see `LICENSE`). The IDE uses
it to flash the TinyScan firmware over Web Serial.

To update: `npm pack esptool-js@<version>`, then copy `package/bundle.js` here
as `esptool.js` and `package/LICENSE` as `LICENSE`, and update the hash below
(the test suite checks it).

SHA-256 of `esptool.js` (= `package/bundle.js` of 0.7.1):
`d6a4b0b7c9b747a7370cfa976164a962f56332d5faa7c3b45cdb95a2a8b1d456`
