// Renders public/favicon.svg into the PNG icons the manifest and iOS need.
// Run with `pnpm --filter @replan/web icons` after changing the SVG; commit the PNGs.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const pub = fileURLToPath(new URL('../public/', import.meta.url));
const svg = await readFile(`${pub}favicon.svg`, 'utf8');
const square = svg.replace('rx="112"', 'rx="0"');

// [file, size, svg, scale of the glyph inside the canvas]
const targets = [
  ['pwa-192x192.png', 192, svg, 1],
  ['pwa-512x512.png', 512, svg, 1],
  ['apple-touch-icon.png', 180, square, 1],
  // Maskable: full-bleed background, glyph inside the 80% safe zone.
  ['maskable-512x512.png', 512, square, 0.8],
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [file, size, source, scale] of targets) {
  await page.setViewportSize({ width: size, height: size });
  const inner = Math.round(size * scale);
  const transparent = source === svg;
  await page.setContent(
    `<html><body style="margin:0;background:${transparent ? 'transparent' : '#0f172a'};display:grid;place-items:center;height:${size}px">` +
      `<div style="width:${inner}px;height:${inner}px">${source.replace('<svg ', `<svg width="${inner}" height="${inner}" `)}</div>` +
      `</body></html>`,
  );
  await page.screenshot({ path: `${pub}${file}`, omitBackground: transparent });
  console.log(`wrote ${file}`);
}
await browser.close();
