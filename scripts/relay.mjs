#!/usr/bin/env node
// @ts-check

import { parseArgs } from 'node:util';
import { context, formatContext, hookContext, learn } from './lib/brain.mjs';
import { getConfig, setConfig } from './lib/config.mjs';
import { doctor } from './lib/router.mjs';
import { redact } from './lib/secrets.mjs';
import { listTasks, readTask, repoRoot } from './lib/store.mjs';
import { cancel, delegate, evidence, init, integrate, plan, record, resume, rollback, verdict } from './lib/tasks.mjs';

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
    case 'config': {
      const [operation, key, value, ...rest] = args;
      if (operation === 'get' && value === undefined) {
        printJson(getConfig(repoRoot(), key));
      } else if (operation === 'set' && key && value !== undefined && rest.length === 0) {
        printJson(await setConfig(repoRoot(), key, value));
      } else {
        throw new Error('Usage: relay config get [key] | set <key> <json>');
      }
      break;
    }
    case 'doctor':
      parseArgs({ args });
      printJson(await doctor());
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
          isolate: { type: 'boolean' },
          sandbox: { type: 'boolean' },
        },
      });
      printJson(await plan(repoRoot(), values));
      break;
    }
    case 'delegate': {
      const { values: { executor }, positionals: [id, ...rest] } = parseArgs({
        args, allowPositionals: true, options: { executor: { type: 'string' } },
      });
      if (!id || rest.length || (executor !== undefined && executor !== 'codex' && executor !== 'sonnet')) {
        throw new Error('Usage: relay delegate <id> [--executor codex|sonnet]');
      }
      printJson(await delegate(repoRoot(), id, executor));
      break;
    }
    case 'record': {
      const { values, positionals: [id, ...rest] } = parseArgs({
        args, allowPositionals: true, options: { 'report-file': { type: 'string' } },
      });
      const reportFile = values['report-file'];
      if (!id || rest.length || !reportFile) throw new Error('Usage: relay record <id> --report-file <f>');
      printJson(await record(repoRoot(), id, reportFile));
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
      const task = id === undefined ? null : await readTask(root, id);
      if (task && values.json) {
        printJson(task);
        break;
      }
      const tasks = task ? [task] : await listTasks(root);
      if (values.json) {
        printJson({ tasks });
      } else {
        for (const item of tasks) {
          const title = item.title.replace(/[\r\n]+/g, ' ');
          const worktree = item.isolated ? ` (${item.branch}, ${item.workspace})` : '';
          console.log(`${item.id} ${item.status} ${item.attempts.length} ${title}${worktree}`);
        }
      }
      break;
    }
    case 'learn': {
      const { values } = parseArgs({
        args, options: {
          kind: { type: 'string' }, text: { type: 'string' },
          assumption: { type: 'boolean' }, source: { type: 'string' },
        },
      });
      printJson(await learn(repoRoot(), values));
      break;
    }
    case 'context': {
      const { values } = parseArgs({ args, options: { json: { type: 'boolean' }, hook: { type: 'boolean' } } });
      const root = repoRoot();
      if (values.hook) {
        const summary = await hookContext(root);
        if (summary) console.log(summary);
      } else {
        const snapshot = await context(root);
        if (values.json) printJson(snapshot);
        else console.log(formatContext(snapshot));
      }
      break;
    }
    case 'resume': {
      const { values: { extend }, positionals: [id, ...rest] } = parseArgs({
        args, allowPositionals: true, options: { extend: { type: 'string' } },
      });
      if (!id || rest.length) throw new Error('Usage: relay resume <id> [--extend <n>]');
      printJson(await resume(repoRoot(), id, extend));
      break;
    }
    case 'cancel': {
      const { positionals: [id, ...rest] } = parseArgs({ args, allowPositionals: true });
      if (!id || rest.length) throw new Error('Usage: relay cancel <id>');
      printJson(await cancel(repoRoot(), id));
      break;
    }
    case 'rollback': {
      const { values: { to }, positionals: [id, ...rest] } = parseArgs({
        args, allowPositionals: true, options: { to: { type: 'string' } },
      });
      if (!id || rest.length) throw new Error('Usage: relay rollback <id> [--to <n>]');
      printJson(await rollback(repoRoot(), id, to));
      break;
    }
    case 'integrate': {
      const { values, positionals: [id, ...rest] } = parseArgs({
        args, allowPositionals: true, options: { 'allow-protected': { type: 'boolean' } },
      });
      if (!id || rest.length) throw new Error('Usage: relay integrate <id> [--allow-protected]');
      printJson(await integrate(repoRoot(), id, values['allow-protected']));
      break;
    }
    default:
      throw new Error('Usage: relay <init|config|doctor|task create|delegate|record|evidence|verdict|status|learn|context|resume|cancel|rollback|integrate>');
  }
}

const argv = process.argv.slice(2);
try {
  await main(argv);
} catch (error) {
  if (argv[0] !== 'context' || !argv.includes('--hook')) {
    printJson({ error: redact(error instanceof Error ? error.message : String(error)) });
    process.exitCode = 1;
  }
}
