/**
 * Setup Orchestrator
 * Coordinates the entire AWOS setup process
 * Single Responsibility: Orchestration of setup workflow
 */

const { AWOS_ASCII, AWOS_SUBTITLE, style } = require('../config/constants');
const { directories, copyOperations } = require('../config/setup-config');
const {
  showHeader,
  showStep,
  log,
  clearLine,
  showSummary,
} = require('../utils/logger');
const { createDirectories } = require('../services/directory-creator');
const { executeCopyOperations } = require('../services/file-copier');
const { configureMcp } = require('../services/mcp-configurator');
const {
  configureMarketplace,
} = require('../services/marketplace-configurator');
const { runMigrations } = require('../migrations/runner');
const { readJsonConfig } = require('../utils/json-config');
const path = require('path');
const { MCP_FILE } = require('../services/mcp-configurator');
const { SETTINGS_FILE } = require('../services/marketplace-configurator');

/**
 * Read-only check of every user-owned config file the installer will edit.
 * Throws (with the file name and a fix hint) before any mutation happens.
 * @param {string} workingDir
 * @returns {Promise<void>}
 */
async function preflightUserConfigs(workingDir) {
  await readJsonConfig(path.join(workingDir, MCP_FILE), {
    label: MCP_FILE,
    objectKey: 'mcpServers',
  });
  await readJsonConfig(path.join(workingDir, SETTINGS_FILE), {
    label: SETTINGS_FILE,
    objectKey: 'extraKnownMarketplaces',
  });
}

/**
 * Run the setup process
 * @param {Object} config - Setup configuration
 * @param {string} config.workingDir - The working directory where setup will be performed
 * @param {string} config.packageRoot - The root directory of the AWOS package
 * @param {boolean} config.dryRun - Run in dry-run mode (preview changes only)
 * @param {Function} [config.promptForOverwrite] - Async callback invoked by
 *   the file-copier for operations declared `preserveOnUpdate: true` when it
 *   finds existing files that would be overwritten. Signature:
 *   `async ({operation, files}) => boolean`. Defaults to a no-op that returns
 *   `false`, which is the safe default for non-interactive callers (CI,
 *   tests, piped runs); the CLI entry point wires a TTY-aware default.
 * @returns {Promise<void>}
 */
async function runSetup({
  workingDir,
  packageRoot,
  dryRun = false,
  promptForOverwrite,
}) {
  const TOTAL_STEPS = 6;

  // Display header
  showHeader(AWOS_ASCII, AWOS_SUBTITLE);

  // Show dry-run mode notice
  if (dryRun) {
    log(`${style.warn('DRY-RUN MODE:')} No files will be modified`, 'info');
    console.log('');
  }

  // Step 1: Initialization
  showStep(
    'Initialization',
    'Checking environment and preparing setup',
    1,
    TOTAL_STEPS
  );
  log(`Working directory: ${style.dim(workingDir)}`, 'item');
  // Validate the user-owned JSON files edited in steps 5-6 up front: a
  // malformed file must stop the run before anything else is written.
  await preflightUserConfigs(workingDir);

  // Step 2: Creating directories
  showStep(
    'Creating Directories',
    'Setting up project structure',
    2,
    TOTAL_STEPS
  );
  const directoryStatistics = await createDirectories({
    baseDir: workingDir,
    directories,
    dryRun,
  });
  clearLine();

  // Step 3: Running migrations
  showStep(
    'Running Migrations',
    'Updating existing project structure',
    3,
    TOTAL_STEPS
  );
  const migrationStatistics = await runMigrations(workingDir, { dryRun });
  clearLine();

  // Step 4: Installing components
  showStep(
    'Installing Components',
    'Copying commands, templates, and scripts',
    4,
    TOTAL_STEPS
  );
  const fileStatistics = await executeCopyOperations({
    packageRoot,
    targetDir: workingDir,
    copyOperations,
    promptForOverwrite,
    dryRun,
  });

  // Step 5: Configure MCP
  showStep(
    'Configuring MCP',
    'Setting up MCP server configuration',
    5,
    TOTAL_STEPS
  );
  const mcpStatistics = await configureMcp({ workingDir, dryRun });
  clearLine();

  // Step 6: Register Marketplace
  showStep(
    'Registering Marketplace',
    'Adding AWOS plugin marketplace to settings',
    6,
    TOTAL_STEPS
  );
  const marketplaceStatistics = await configureMarketplace({
    workingDir,
    dryRun,
  });
  clearLine();

  // Display summary with combined statistics
  const statistics = {
    ...directoryStatistics,
    ...fileStatistics,
    ...mcpStatistics,
    ...marketplaceStatistics,
    migrations: migrationStatistics.applied,
  };
  showSummary(statistics, { dryRun });
}

module.exports = { runSetup, preflightUserConfigs };
