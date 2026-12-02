import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';

const licenseFiles = {
  'Switchstep.txt': './LICENSE',
  'fflate.txt': './node_modules/fflate/LICENSE',
  'Papa-Parse.txt': './node_modules/papaparse/LICENSE',
  'Three.txt': './node_modules/three/LICENSE',
  'Manrope.txt': './node_modules/@fontsource-variable/manrope/LICENSE'
};

export default defineConfig({
  base: './',
  plugins: [{
    name: 'switchstep-license-files',
    apply: 'build',
    generateBundle() {
      for (const [file, input] of Object.entries(licenseFiles)) {
        this.emitFile({ type: 'asset', fileName: `licenses/${file}`, source: readFileSync(new URL(input, import.meta.url)) });
      }
    }
  }]
});
