const preset = require('@bpsprovkaltara/design-system/tailwind-preset');

/** @type {import('tailwindcss').Config} */
module.exports = {
  presets: [preset],
  content: ['./index.html', './src/**/*.{ts,tsx}', '../node_modules/@bpsprovkaltara/design-system/dist/**/*.js'],
};
