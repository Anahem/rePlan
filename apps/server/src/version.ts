import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

/** Server version: the package version, plus the git commit when the image provides it. */
export const VERSION = process.env.GIT_COMMIT
  ? `${pkg.version}+${process.env.GIT_COMMIT}`
  : pkg.version;
