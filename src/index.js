/**
 * AWOS Application Entry Point
 * Minimal entry point that bootstraps the setup process
 * Single Responsibility: Application initialization and error handling
 */

const { runSetup } = require('./core/setup-orchestrator');
const { log } = require('./utils/logger');
const { createDefaultOverwritePrompt } = require('./utils/prompt');
const { parseCliArgs, USAGE } = require('./utils/cli-args');

/**
 * Main application entry point
 * Handles setup execution and error handling
 */
async function main() {
  const workingDir = process.cwd();
  const packageRoot = __dirname + '/..';

  // Parse and validate command line arguments before touching the disk:
  // an unknown flag (or --help / --version) must never run the install.
  const args = parseCliArgs(process.argv.slice(2));
  if (args.error) {
    console.error(`awos: ${args.error}\n\n${USAGE}`);
    process.exit(2);
  }
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (args.version) {
    console.log(require('../package.json').version);
    return;
  }
  const { dryRun, forceOverwrite, forcePreserve } = args;

  // The prompt fires only for copy operations marked `preserveOnUpdate`
  // (currently just .claude/commands/awos). In TTY mode the user gets an
  // explanation + file list + [y/N] prompt; otherwise we default to
  // preserve so unattended runs never clobber user customization.
  const promptForOverwrite = createDefaultOverwritePrompt({
    forceOverwrite,
    forcePreserve,
    isTTY: Boolean(process.stdin.isTTY),
  });

  try {
    await runSetup({ workingDir, packageRoot, dryRun, promptForOverwrite });
  } catch (err) {
    console.error('');
    log(`Error during setup: ${err.message}`, 'error');
    console.error(err.stack);
    process.exit(1);
  }
}

module.exports = { main };
