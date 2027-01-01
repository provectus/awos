/**
 * CLI argument parsing for the AWOS installer.
 * Single Responsibility: turn argv into a validated options object before
 * anything touches the filesystem.
 *
 * The installer writes into process.cwd(), so an unrecognised flag must
 * never fall through to a real install: `--help`, `--version` or a typo such
 * as `--dryrun` used to run the full setup.
 */

const { parseArgs } = require('node:util');

const USAGE = [
  'Usage: npx @provectus/awos [options]',
  '',
  'Installs or updates AWOS in the current directory.',
  '',
  'Options:',
  '  --dry-run        Preview the changes without writing any file',
  '  --overwrite      Replace customized .claude wrappers without asking',
  '  --no-overwrite   Keep customized .claude wrappers without asking',
  '  -h, --help       Show this help and exit',
  '  -v, --version    Print the installer version and exit',
].join('\n');

const OPTIONS = {
  'dry-run': { type: 'boolean', default: false },
  overwrite: { type: 'boolean', default: false },
  'no-overwrite': { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
  version: { type: 'boolean', short: 'v', default: false },
};

/**
 * Parse installer arguments.
 * @param {string[]} argv - Arguments after the script name.
 * @returns {{error: string}|{help: boolean, version: boolean, dryRun: boolean,
 *   forceOverwrite: boolean, forcePreserve: boolean}}
 *   `error` is set (and nothing else) when the arguments are invalid.
 */
function parseCliArgs(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: OPTIONS,
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    return { error: error.message };
  }

  if (values.overwrite && values['no-overwrite']) {
    return {
      error: '--overwrite and --no-overwrite cannot be used together',
    };
  }

  return {
    help: values.help,
    version: values.version,
    dryRun: values['dry-run'],
    forceOverwrite: values.overwrite,
    forcePreserve: values['no-overwrite'],
  };
}

module.exports = { parseCliArgs, USAGE };
