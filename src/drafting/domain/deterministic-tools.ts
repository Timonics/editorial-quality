/**
 * Deterministic tool executors — Phase 3 of the 2026-10 external-review
 * remediation ("good hallmark-suppression prompt, weak accuracy prompt").
 *
 * The review found the model does its own hour/date/duration arithmetic
 * inside the tool loop and gets it wrong (a real GTA 6 draft computed
 * "05:00 UTC → midnight EST" correctly but fumbled the UK DST boundary).
 * These three tools move that arithmetic OUT of the model: it emits a
 * tool_use, OUR code computes the answer deterministically, and the
 * result goes back as a tool_result — computed, not hallucinated.
 *
 * Everything here is pure and side-effect-free (domain layer): given the
 * same input it always returns the same string, no IO, no clock, no
 * network. The tool metadata (`DETERMINISTIC_TOOL_DEFINITIONS`) is
 * provider-neutral (name/description/JSON-Schema inputSchema); each LLM
 * adapter maps it to its own wire format (Anthropic native tool shape /
 * OpenAI function shape) — the contract text stays identical regardless
 * of which provider is active, same philosophy as SEARCH_TOOL_* in
 * drafting-prompts.ts.
 */

export type DeterministicToolResult = { ok: true; result: string } | { ok: false; error: string };

/** Provider-neutral client-tool metadata — both adapters map this to their API's tool shape. */
export interface DeterministicToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

/** True when `name` is one of the deterministic tools this module executes. */
export function isDeterministicTool(name: string): boolean {
  return DETERMINISTIC_TOOL_DEFINITIONS.some((d) => d.name === name);
}

export const DETERMINISTIC_TOOL_DEFINITIONS: readonly DeterministicToolDefinition[] = [
  {
    name: 'convert_time',
    description:
      'Convert an absolute timestamp into one or more target time zones. Use for ANY timezone conversion, ' +
      'countdown, or local-time question — do NOT do this arithmetic yourself; timezone rules (DST boundaries ' +
      'especially) are easy to get wrong. Timezones MUST be IANA names (e.g. "America/New_York", ' +
      '"Europe/London") — NOT abbreviations like "EST" or "CST". A timestamp with an explicit offset ' +
      '("2026-11-19T05:00:00Z") is interpreted at that offset; a naive timestamp ("2026-11-19 05:00") is ' +
      'treated as UTC. BATCHING (round-2 external review, 2026-10): pass EVERY target zone you need in ONE ' +
      'call (toTimezone as an array) — each call costs a tool turn, and the tool budget is limited.',
    inputSchema: {
      type: 'object',
      properties: {
        isoTimestamp: {
          type: 'string',
          description: 'ISO 8601 timestamp, e.g. "2026-11-19T05:00:00Z" (naive "2026-11-19 05:00" = UTC).',
        },
        fromTimezone: {
          type: 'string',
          description:
            'IANA name of the zone the timestamp is expressed in (e.g. "UTC"). Validated; naive timestamps ' +
            'are interpreted as UTC regardless.',
        },
        toTimezone: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' } },
          ],
          description:
            'Target zone(s), as one IANA name or an array of them, e.g. "America/New_York" or ' +
            '["America/New_York", "Europe/London"]. Pass ALL needed zones in one call (batching saves tool ' +
            'turns). Aliases targetZone (single string) / targetZones (array) are also accepted.',
        },
      },
      required: ['isoTimestamp', 'fromTimezone', 'toTimezone'],
    },
  },
  {
    name: 'days_between',
    description:
      'Compute the exact integer number of days between two dates (YYYY-MM-DD or ISO 8601), via UTC-midnight ' +
      'arithmetic so DST transitions cannot skew the count. Use for ANY "how many days/weeks until", countdown, ' +
      'or duration question — do NOT count days yourself.',
    inputSchema: {
      type: 'object',
      properties: {
        startDate: { type: 'string', description: 'Start date, YYYY-MM-DD or ISO 8601.' },
        endDate: { type: 'string', description: 'End date, YYYY-MM-DD or ISO 8601.' },
      },
      required: ['startDate', 'endDate'],
    },
  },
  {
    name: 'calc',
    description:
      'Evaluate a basic arithmetic expression (digits, decimals, + - * / %, parentheses, spaces). Use for ANY ' +
      'arithmetic the article needs — prices, percentages, durations in hours — do NOT compute it yourself.',
    inputSchema: {
      type: 'object',
      properties: {
        expression: { type: 'string', description: 'e.g. "(79.99 * 1.08) - 10"' },
      },
      required: ['expression'],
    },
  },
];

/** Dispatches to the named deterministic tool. Unknown names are an error — adapters check isDeterministicTool first. */
export function executeDeterministicTool(name: string, input: unknown): DeterministicToolResult {
  switch (name) {
    case 'convert_time':
      return executeConvertTime(input);
    case 'days_between':
      return executeDaysBetween(input);
    case 'calc':
      return executeCalc(input);
    default:
      return { ok: false, error: `Unknown deterministic tool: ${name}` };
  }
}

// ── convert_time ──────────────────────────────────────────────────────────

function asStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const v of value) {
    if (typeof v !== 'string' || v.length === 0) return null;
    out.push(v);
  }
  return out;
}

/** Intl throws RangeError on non-IANA names — this validates without converting anything. */
function isValidTimezone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function executeConvertTime(input: unknown): DeterministicToolResult {
  const i = (input ?? {}) as Record<string, unknown>;
  const isoTimestamp = typeof i.isoTimestamp === 'string' ? i.isoTimestamp.trim() : '';
  const fromTimezone = typeof i.fromTimezone === 'string' ? i.fromTimezone.trim() : '';
  // Target zones accept every shape a model plausibly emits: toTimezone as a
  // single string or an array (the documented form), plus the targetZone /
  // targetZones aliases (round-2 external review, 2026-10: batching several
  // zones into one call must not fail on parameter-shape drift).
  const rawZones = i.toTimezone ?? i.targetZones ?? i.targetZone;
  const toTimezone = typeof rawZones === 'string' ? [rawZones] : asStringArray(rawZones);
  if (!isoTimestamp) return { ok: false, error: 'Missing or invalid "isoTimestamp" input.' };
  if (!fromTimezone || !isValidTimezone(fromTimezone)) {
    return { ok: false, error: `Invalid "fromTimezone" — must be an IANA timezone name (e.g. "America/New_York"), got "${fromTimezone}".` };
  }
  if (!toTimezone || toTimezone.length === 0) {
    return { ok: false, error: 'Missing or invalid "toTimezone" input — an array of IANA timezone names.' };
  }
  for (const zone of toTimezone) {
    if (!isValidTimezone(zone)) {
      return { ok: false, error: `Invalid timezone "${zone}" — use IANA region names (e.g. "America/New_York"), not informal names like "Eastern".` };
    }
  }

  // Naive timestamps ("2026-11-19 05:00") are interpreted as UTC — the
  // model's research sources (store listings, patch notes) overwhelmingly
  // state times in UTC, and treating naive input as UTC keeps the rule
  // simple and predictable instead of guessing a zone.
  const normalized = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(isoTimestamp) && !/([zZ]|[+-]\d{2}:?\d{2})$/.test(isoTimestamp)
    ? isoTimestamp.replace(' ', 'T') + 'Z'
    : isoTimestamp;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) {
    return { ok: false, error: `Could not parse "isoTimestamp" "${isoTimestamp}" as a date.` };
  }

  // NOTE: explicit components rather than dateStyle/timeStyle — this
  // Node/ICU build throws "Invalid option : option" when dateStyle is
  // combined with timeZoneName, and the explicit form gives the same
  // "Nov 19, 2026, 12:00:00 AM EST" output everywhere.
  const formatter = (zone: string) =>
    new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      timeZoneName: 'short',
    });
  const lines = toTimezone.map((zone) => `${zone}: ${formatter(zone).format(date)}`);
  return { ok: true, result: lines.join('\n') };
}

// ── days_between ──────────────────────────────────────────────────────────

/** Parses YYYY-MM-DD via explicit UTC-midnight arithmetic, or falls back to Date.parse for full ISO. */
function parseUtcMidnight(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (m) {
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return null;
  const d = new Date(parsed);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function executeDaysBetween(input: unknown): DeterministicToolResult {
  const i = (input ?? {}) as Record<string, unknown>;
  const startDate = typeof i.startDate === 'string' ? i.startDate : '';
  const endDate = typeof i.endDate === 'string' ? i.endDate : '';
  if (!startDate || !endDate) return { ok: false, error: 'Missing "startDate" or "endDate" input.' };
  const start = parseUtcMidnight(startDate);
  const end = parseUtcMidnight(endDate);
  if (start === null || end === null) {
    return { ok: false, error: `Could not parse dates — expected YYYY-MM-DD or ISO 8601, got "${startDate}" / "${endDate}".` };
  }
  const days = Math.round((end - start) / 86_400_000);
  return { ok: true, result: `${days} days` };
}

// ── calc ──────────────────────────────────────────────────────────────────

const CALC_ALLOWED_RE = /^[0-9.+\-*/%() \t]+$/;

type CalcToken = { kind: 'num'; value: number } | { kind: 'op'; op: string };

/**
 * Tokenizer for a strict arithmetic grammar: decimals, + - * / % and
 * parentheses only. Anything else (letters, semicolons, quotes) is
 * rejected BEFORE evaluation — the charset gate is the injection defense,
 * so "1; alert(1)" or "process.exit()" never reach the parser.
 */
function tokenizeCalc(expression: string): CalcToken[] | null {
  if (!CALC_ALLOWED_RE.test(expression)) return null;
  const tokens: CalcToken[] = [];
  let i = 0;
  while (i < expression.length) {
    const ch = expression[i];
    if (ch === ' ' || ch === '\t') {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < expression.length && /[0-9.]/.test(expression[j])) j++;
      const raw = expression.slice(i, j);
      if ((raw.match(/\./g) ?? []).length > 1) return null;
      const value = Number(raw);
      if (Number.isNaN(value)) return null;
      tokens.push({ kind: 'num', value });
      i = j;
      continue;
    }
    tokens.push({ kind: 'op', op: ch });
    i++;
  }
  return tokens;
}

/**
 * Shunting-yard with unary +/- support: a + or - that appears where an
 * operand is expected (start of input, after another operator, or after
 * '(') is folded into the following number's sign. Precedence: * / % bind
 * tighter than + -; % is integer-style remainder. No exponentiation, no
 * functions, no variables — a deliberately tiny surface.
 */
function evaluateCalcTokens(tokens: CalcToken[]): number | null {
  const output: number[] = [];
  const ops: string[] = [];
  const precedence: Record<string, number> = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2 };
  let expectOperand = true;
  const apply = (): boolean => {
    const op = ops.pop();
    if (op === undefined) return false;
    const b = output.pop();
    const a = output.pop();
    if (a === undefined || b === undefined) return false;
    switch (op) {
      case '+':
        output.push(a + b);
        return true;
      case '-':
        output.push(a - b);
        return true;
      case '*':
        output.push(a * b);
        return true;
      case '/':
        if (b === 0) return false;
        output.push(a / b);
        return true;
      case '%':
        if (b === 0) return false;
        output.push(a % b);
        return true;
      default:
        return false;
    }
  };

  for (const token of tokens) {
    if (token.kind === 'num') {
      output.push(token.value);
      expectOperand = false;
      continue;
    }
    const op = token.op;
    if (op === '(') {
      ops.push(op);
      expectOperand = true;
      continue;
    }
    if (op === ')') {
      while (ops.length > 0 && ops[ops.length - 1] !== '(') {
        if (!apply()) return null;
      }
      if (ops.pop() !== '(') return null; // unbalanced — no matching '('
      expectOperand = false;
      continue;
    }
    // + - * / %
    if (expectOperand) {
      if (op === '-') {
        // Unary minus: negate the NEXT number by pushing 0 and subtracting.
        output.push(0);
        ops.push('-');
        // Still expect an operand after this.
        continue;
      }
      if (op === '+') continue; // unary plus is a no-op
      return null; // "* 3" or "/ 2" where an operand belongs
    }
    while (ops.length > 0 && ops[ops.length - 1] !== '(' && precedence[ops[ops.length - 1]] >= precedence[op]) {
      if (!apply()) return null;
    }
    ops.push(op);
    expectOperand = true;
  }

  if (expectOperand) return null; // trailing operator, nothing after it
  while (ops.length > 0) {
    if (ops[ops.length - 1] === '(') return null; // unbalanced '('
    if (!apply()) return null;
  }
  return output.length === 1 ? output[0] : null;
}

function executeCalc(input: unknown): DeterministicToolResult {
  const i = (input ?? {}) as Record<string, unknown>;
  const expression = typeof i.expression === 'string' ? i.expression : '';
  if (!expression.trim()) return { ok: false, error: 'Missing or invalid "expression" input.' };
  const tokens = tokenizeCalc(expression);
  if (!tokens) {
    return {
      ok: false,
      error: `Invalid expression — only digits, decimals, + - * / %, parentheses and spaces are allowed, got "${expression}".`,
    };
  }
  const value = evaluateCalcTokens(tokens);
  if (value === null) {
    return { ok: false, error: `Could not evaluate expression "${expression}" — unbalanced parentheses or malformed operators.` };
  }
  // Round float noise (0.1+0.2) to 10 decimal places so the model reads a clean number.
  const rounded = Math.round(value * 1e10) / 1e10;
  return { ok: true, result: String(rounded) };
}
