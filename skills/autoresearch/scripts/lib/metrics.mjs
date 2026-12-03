import { StringDecoder } from 'node:string_decoder';
export class MetricCollector {
  #streams = new Map();
  #metrics = {};
  get metrics() {
    return {
      ...this.#metrics
    };
  }
  #line(line) {
    const m = /^METRIC\s+([\w.µ]+)=(\S+)\s*$/.exec(line.trim());
    if (!m || ['__proto__', 'constructor', 'prototype'].includes(m[1])) return;
    const value = Number(m[2]);
    if (Number.isFinite(value)) this.#metrics[m[1]] = value;
  }
  feed(chunk, stream = 'stdout') {
    let s = this.#streams.get(stream);
    if (!s) {
      s = {
        decoder: new StringDecoder('utf8'),
        pending: ''
      };
      this.#streams.set(stream, s);
    }
    s.pending += typeof chunk === 'string' ? chunk : s.decoder.write(chunk);
    const lines = s.pending.split('\n');
    s.pending = lines.pop();
    for (const line of lines) this.#line(line);
    if (s.pending.length > 4096) s.pending = '';
  }
  finish() {
    for (const s of this.#streams.values()) this.#line(s.pending + s.decoder.end());
    this.#streams.clear();
    return this.metrics;
  }
}
export function parseMetricsFromText(text) {
  const c = new MetricCollector();
  c.feed(text);
  return c.finish();
}
export function isAutoresearchShCommand(command) {
  if (typeof command !== 'string' || /[;&|\n\r`$<>]/.test(command)) return false;
  const tokens = command.trim().split(/\s+/);
  let i = 0;
  const assignment = /^[A-Za-z_][A-Za-z0-9_]*=.*/;
  while (i < tokens.length) {
    if (assignment.test(tokens[i])) {
      i++;
      continue;
    }
    const cmd = tokens[i];
    if (!['env', 'time', 'nice', 'nohup'].includes(cmd)) break;
    i++;
    while (i < tokens.length && (tokens[i].startsWith('-') || cmd === 'env' && assignment.test(tokens[i]))) {
      const opt = tokens[i++];
      if (cmd === 'nice' && ['-n', '--adjustment'].includes(opt) || cmd === 'env' && ['-u', '--unset', '-C', '--chdir'].includes(opt) || cmd === 'time' && ['-o', '-f', '--output', '--format'].includes(opt)) i++;
    }
  }
  if (['bash', 'sh', 'source', '.'].includes(tokens[i])) {
    i++;
    while (tokens[i]?.startsWith('-')) i++;
  }
  return /^(?:\/|\.\.?\/|[\w.-]+\/)*\.auto\/measure\.sh$/.test(tokens[i] || '');
}
