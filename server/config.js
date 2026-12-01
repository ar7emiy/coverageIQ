// ============================================================================
// config.js — runtime settings for the CoverageIQ viewer (Node backend).
//
// ROLE IN THE SYSTEM
//   The viewer never talks to OneDrive or to the Copilot agent. The agent
//   writes `{prefix}_{name}_analysis.md` into a OneDrive folder through the
//   OneDrive MCP write procedure; the OneDrive sync client mirrors that folder
//   to local disk; this server just reads those LOCAL folders. INPUT_DIR /
//   OUTPUT_DIR below are therefore the integration point between the two
//   halves of the system (see docs/ARCHITECTURE.md).
//
// EXPORTS
//   INPUT_DIR         folder holding source policy PDFs      ({prefix}_{name}.pdf)
//   OUTPUT_DIR        folder holding agent analyses          ({prefix}_{name}_analysis.md)
//   POLL_INTERVAL_MS  intended refresh cadence. NOTE: not read by the server;
//                     public/index.html defines its own POLL_INTERVAL_MS (keep
//                     the two in step by hand).
//   PORT              HTTP port (default 5175)
//
// Defaults point at the bundled sample data (test_coverageIQ_data/). Switch
// to the real folders either by (a) setting env vars — no file edit needed:
//   COVERAGEIQ_INPUT_DIR=... COVERAGEIQ_OUTPUT_DIR=... node server/server.js
// or (b) swapping the module.exports blocks at the bottom of this file.
// ============================================================================
const path = require('path');

const ROOT = path.join(__dirname, '..');

module.exports = {
  INPUT_DIR: process.env.COVERAGEIQ_INPUT_DIR || path.join(ROOT, 'test_coverageIQ_data', 'input'),
  OUTPUT_DIR: process.env.COVERAGEIQ_OUTPUT_DIR || path.join(ROOT, 'test_coverageIQ_data', 'output'),
  POLL_INTERVAL_MS: 3000,
  PORT: process.env.PORT || 5175,
};

// ============================================================
// REAL ONEDRIVE FOLDERS (smkenney's laptop)
// To switch over: comment out the module.exports block above,
// then uncomment the module.exports block below.
// ============================================================
// module.exports = {
//   INPUT_DIR: 'C:\\Users\\smkenney\\OneDrive\\coverageIQ_AI\\input',
//   OUTPUT_DIR: 'C:\\Users\\smkenney\\OneDrive\\coverageIQ_AI\\output',
//   POLL_INTERVAL_MS: 3000,
//   PORT: process.env.PORT || 5175,
// };
