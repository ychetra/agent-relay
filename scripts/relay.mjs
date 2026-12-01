#!/usr/bin/env node
// @ts-check

import { parseArgs } from 'node:util';
import { redact } from './lib/secrets.mjs';
import { listTasks, loadTask, repoRoot } from './lib/store.mjs';
import { delegate, evidence, init, plan, verdict } from './lib/tasks.mjs';

/** @param {unknown} value */
function printJson(value) {
  console.log(JSON.stringify(value));
}

/** @param {string[]} argv */
async function main([command, ...args]) {
  switch (command) {
    case 'init':
      parseArgs({ args });
      printJson(init(repoRoot()));
      break;
    case 'task': {
      const [subcommand, ...taskArgs] = args;
      if (subcommand !== 'create') throw new Error('Usage: relay task create --title T --criterion C');
      const { values } = parseArgs({
        args: taskArgs,
        options: {
          title: { type: 'string' },
          criterion: { type: 'string', multiple: true },
          'brief-file': { type: 'string' },
          kind: { type: 'string' },
          verify: { type: 'string', multiple: true },
        },
      });
      printJson(plan(repoRoot(), values));
      break;
    }
    case 'delegate': {
      const { positionals: [id, ...rest] } = parseArgs({ args, allowPositionals: true });
      if (!id || rest.length) throw new Error('Usage: relay delegate <id>');
      printJson(await delegate(repoRoot(), id));
      break;
    }
    case 'evidence': {
      const { positionals: [id, ...rest] } = parseArgs({ args, allowPositionals: true });
      if (!id || rest.length) throw new Error('Usage: relay evidence <id>');
      printJson(await evidence(repoRoot(), id));
      break;
    }
    case 'verdict': {
      const { values, positionals: [id, decision, ...rest] } = parseArgs({
        args, allowPositionals: true, options: {
          'allow-empty': { type: 'boolean' }, feedback: { type: 'string' }, 'feedback-file': { type: 'string' },
        },
      });
      if (!id || rest.length || (decision !== 'accept' && decision !== 'reject')) {
        throw new Error('Usage: relay verdict <id> accept [--allow-empty] | reject (--feedback <text> | --feedback-file <f>)');
      }
      if (decision === 'accept' && (values.feedback !== undefined || values['feedback-file'] !== undefined)) {
        throw new Error('accept refused: feedback is only valid for rejection.');
      }
      if (decision === 'reject' && values['allow-empty'] !== undefined) {
        throw new Error('reject refused: --allow-empty is only valid for acceptance.');
      }
      printJson(await verdict(repoRoot(), id, decision, values));
      break;
    }
    case 'status': {
      const { values, positionals: [id, ...rest] } = parseArgs({
        args, allowPositionals: true, options: { json: { type: 'boolean' } },
      });
      if (rest.length) throw new Error('Usage: relay status [id] [--json]');
      const root = repoRoot();
      const task = id === undefined ? null : loadTask(root, id);
      if (task && values.json) {
        printJson(task);
        break;
      }
      const tasks = task ? [task] : listTasks(root);
      if (values.json) {
        printJson({ tasks });
      } else {
        for (const item of tasks) {
          const title = item.title.replace(/[\r\n]+/g, ' ');
          console.log(`${item.id} ${item.status} ${item.attempts.length} ${title}`);
        }
      }
      break;
    }
    default:
      throw new Error('Usage: relay <init|task create|delegate|evidence|verdict|status>');
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  printJson({ error: redact(error instanceof Error ? error.message : String(error)) });
  process.exitCode = 1;
}
