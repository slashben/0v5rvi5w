// npm runs this before packing the repo root. A bare `npm pack` there would pack the whole repo
// under the release file name; the real tarball comes from `npm run pack` (which also triggers
// this as the `pack` script's pre-hook, with npm_command set to run-script).
if (process.env.npm_command !== 'run-script') {
  console.error('Do not run `npm pack` here: it packs the whole repo. Use `npm run pack`.');
  process.exit(1);
}
