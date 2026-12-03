#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { runSupervisorProcess } from './lib/supervisor.mjs';
import * as runner from './lib/runner.mjs';
const [command, ...args] = process.argv.slice(2);
if (command === '_supervise') await runSupervisorProcess(args);else {
  const common = {
    cwd: {
      type: 'string'
    }
  };
  const input = {
    input: {
      type: 'string'
    },
    stdin: {
      type: 'boolean'
    }
  };
  const specs = {
    init: {
      ...common,
      ...input,
      name: {
        type: 'string'
      },
      'metric-name': {
        type: 'string'
      },
      'metric-unit': {
        type: 'string'
      },
      direction: {
        type: 'string'
      },
      objectives: {
        type: 'string'
      },
      'objectives-file': {
        type: 'string'
      },
      strategy: {
        type: 'string'
      },
      'adopt-untracked': {
        type: 'boolean'
      }
    },
    run: {
      ...common,
      ...input,
      description: {
        type: 'string',
        short: 'd'
      },
      hypothesis: {
        type: 'string'
      },
      'prev-learning': {
        type: 'string'
      },
      command: {
        type: 'string'
      },
      timeout: {
        type: 'string'
      },
      'checks-timeout': {
        type: 'string'
      },
      'keep-on-tie': {
        type: 'boolean'
      },
      'revisits-run': {
        type: 'string'
      },
      asi: {
        type: 'string'
      }
    },
    status: {
      ...common,
      json: {
        type: 'boolean'
      }
    },
    summary: {
      report: { type: 'boolean' },
      ...common,
      runs: {
        type: 'string'
      }
    },
    config: {
      ...common,
      patch: {
        type: 'string'
      },
      set: {
        type: 'string',
        multiple: true
      }
    },
    doctor: common
  };
  const names = {
    init: 'runInit',
    run: 'runExperiment',
    status: 'runStatus',
    summary: 'runSummary',
    config: 'runConfig',
    doctor: 'runDoctor'
  };
  if (!command || command === '--help' || command === '-h') console.log('Usage: autoresearch <init|run|status|summary|config|doctor> [options]');else if (!specs[command]) {
    console.error(`Unknown command: ${command}`);
    process.exitCode = 2;
  } else {
    try {
      const {
        values
      } = parseArgs({
        args,
        options: {
          ...specs[command],
          help: {
            type: 'boolean',
            short: 'h'
          }
        },
        strict: true
      });
      if (values.help) console.log(`Usage: autoresearch ${command} [options]`);else process.exitCode = (await runner[names[command]](values)).exitCode;
    } catch (error) {
      console.error(error.message);
      process.exitCode = error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || error.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' || error.code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL' ? 2 : error.exitCode ?? 1;
    }
  }
}
