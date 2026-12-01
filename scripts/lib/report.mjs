// @ts-check

import { redact } from './secrets.mjs';

/**
 * @typedef {{
 *   summary: string, filesChanged: string[], testsRun: {command: string, passed: boolean}[],
 *   notes: string
 * }} RelayReport
 */

/** @param {string} text @returns {RelayReport | null} */
export function parseReport(text) {
  const open = '<relay-report>';
  const end = text.lastIndexOf('</relay-report>');
  if (end < 0) return null;
  const start = text.lastIndexOf(open, end);
  if (start < 0) return null;

  try {
    /** @type {RelayReport | null} */
    const report = JSON.parse(text.slice(start + open.length, end));
    if (typeof report?.summary !== 'string' || typeof report.notes !== 'string'
        || !Array.isArray(report.filesChanged) || !report.filesChanged.every((file) => typeof file === 'string')
        || !Array.isArray(report.testsRun) || !report.testsRun.every((test) =>
          typeof test?.command === 'string' && typeof test.passed === 'boolean')) return null;

    return {
      summary: redact(report.summary),
      filesChanged: report.filesChanged.map(redact),
      testsRun: report.testsRun.map(({ command, passed }) => ({ command: redact(command), passed })),
      notes: redact(report.notes),
    };
  } catch {
    return null;
  }
}
