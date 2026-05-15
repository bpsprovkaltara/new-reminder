const path = require('node:path');
const preset = require('@bpsprovkaltara/design-system/tailwind-preset');

/** @type {import('tailwindcss').Config} */
module.exports = {
  presets: [preset],
  content: [
    path.join(__dirname, 'index.html'),
    path.join(__dirname, 'src/**/*.{ts,tsx}'),
    path.join(__dirname, '../node_modules/@bpsprovkaltara/design-system/dist/**/*.js'),
  ],
};
