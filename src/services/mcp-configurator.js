/**
 * MCP Configurator Service
 * Handles configuration of MCP servers in .mcp.json
 * Single Responsibility: MCP server configuration management
 */

const path = require('path');
const { log } = require('../utils/logger');
const {
  readJsonConfig,
  writeJsonConfigAtomic,
} = require('../utils/json-config');

const MCP_FILE = '.mcp.json';
const MCP_SERVER_NAME = 'awos-recruitment';
const MCP_SERVER_CONFIG = {
  type: 'http',
  url: 'https://recruitment.awos.provectus.pro/mcp',
};

/**
 * Configure the MCP server in .mcp.json
 * Handles three cases:
 * - File doesn't exist: creates it with the server entry
 * - File exists without the entry: adds the server entry
 * - File exists with the entry: skips (already configured)
 *
 * @param {Object} config - Configuration options
 * @param {string} config.workingDir - The working directory
 * @param {boolean} config.dryRun - Whether to run in dry-run mode
 * @returns {Promise<Object>} Statistics: { mcpConfigured: boolean }
 */
async function configureMcp({ workingDir, dryRun = false }) {
  const mcpPath = path.join(workingDir, MCP_FILE);
  const { exists: fileExists, data: config } = await readJsonConfig(mcpPath, {
    label: MCP_FILE,
    objectKey: 'mcpServers',
  });

  if (!config.mcpServers) {
    config.mcpServers = {};
  }

  if (config.mcpServers[MCP_SERVER_NAME]) {
    log(`${MCP_FILE} already has ${MCP_SERVER_NAME} configured`, 'info');
    return { mcpConfigured: false };
  }

  config.mcpServers[MCP_SERVER_NAME] = MCP_SERVER_CONFIG;

  if (!dryRun) {
    await writeJsonConfigAtomic(mcpPath, config);

    if (fileExists) {
      log(`Added ${MCP_SERVER_NAME} to existing ${MCP_FILE}`, 'success');
    } else {
      log(`Created ${MCP_FILE} with ${MCP_SERVER_NAME}`, 'success');
    }
  }

  return { mcpConfigured: true };
}

module.exports = { configureMcp, MCP_FILE, MCP_SERVER_NAME };
