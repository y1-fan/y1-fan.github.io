# SpessaSynth 4.4.12 (vendored)

- `spessasynth.bundle.js` — one-off esbuild IIFE bundle of
  `spessasynth_lib@4.4.12` + `spessasynth_core@4.4.15`, global name `SpessaSynth`.
- `spessasynth_processor.min.js` — copied verbatim from
  `spessasynth_lib@4.4.12/dist/`.
- `LICENSE` — Apache-2.0, from the same package.

The runtime has no bundler. To rebuild after a version bump:

```sh
npm i esbuild@0.28.0 spessasynth_lib@4.4.12 spessasynth_core@4.4.15
echo 'import { WorkletSynthesizer, Sequencer } from "spessasynth_lib"; import { BasicMIDI } from "spessasynth_core"; export { WorkletSynthesizer, Sequencer, BasicMIDI };' > entry.js
npx esbuild entry.js --bundle --format=iife --global-name=SpessaSynth --minify --outfile=spessasynth.bundle.js
```

The worklet must be registered with
`audioContext.audioWorklet.addModule(".../spessasynth_processor.min.js")` before
`new SpessaSynth.WorkletSynthesizer(context)`.
