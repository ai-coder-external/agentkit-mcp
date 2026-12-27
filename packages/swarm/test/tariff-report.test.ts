import { describe, expect, it } from 'vitest';
import { type AttemptUsage, WEB_PRICE_VERSION, WORKSPACE_PRICE_VERSION } from '../src/index.js';
import { openNodeSyncSql } from '../src/node-sqlite.js';
import {
  readTariffOptions,
  tariffReport as report,
  type TariffRecord,
  tariffQuery,
  tariffRows,
} from '../src/tariff-report.js';

const attempt: AttemptUsage = {
  assignmentId: 'issue-0',
  attemptId: 'attempt',
  model: { calls: 1, inputUnits: 100, cachedInputUnits: 40, outputUnits: 10, actualMicros: 10_000 },
  workspace: { usedMs: 0, platformMs: 0, actualMicros: 0, isComplete: true },
  toolMicros: 0,
  openMicros: 0,
};
type Spend = NonNullable<TariffRecord['snapshot']>['spend'];
const spend = (over: Partial<Spend> = {}): Spend => ({
  capMicros: 1_000_000,
  actualMicros: 10_000,
  heldMicros: 0,
  unknownMicros: 0,
  remainingMicros: null,
  ...over,
});
const snapshot = (over: Partial<NonNullable<TariffRecord['snapshot']>> = {}) => ({
  state: 'completed' as const,
  spend: spend(),
  usage: [attempt],
  ...over,
});
const ledger = (over: Partial<NonNullable<TariffRecord['ledger']>> = {}) => ({
  valid: 1,
  ownerMatches: 1,
  versionMatches: 1,
  entries: 3,
  first: 1_000_000,
  hold: 1_000_000,
  settle: 10_000,
  release: 990_000,
  unknown: 0,
  ...over,
});
const run = (over: Partial<TariffRecord> = {}): TariffRecord => ({
  id: 'r1',
  priceVersion: WORKSPACE_PRICE_VERSION,
  phase: 'ended',
  state: 'completed',
  submittedAt: 1,
  capMicros: 1_000_000,
  reason: null,
  snapshot: snapshot(),
  ledger: ledger(),
  ...over,
});
const tariffReport = (runs: TariffRecord[]) => report(runs, 7);
/** A run the gateway ended because the runtime lost it. */
const lost = (over: Partial<TariffRecord> = {}) =>
  run({
    state: 'failed',
    reason: { code: 'runtime_unavailable', retryable: true },
    snapshot: snapshot({ state: 'active' }),
    ...over,
  });

describe('the report of the simulated tariff', () => {
  it('shows cost, price in USD and credits, and margin, marked as simulated', () => {
    const text = tariffReport([run()]);
    expect(text).toMatch(/^SIMULATED\. Nobody is charged/);
    expect(text).toContain('Runs started in the last 7 days. Not listed: runs started earlier');
    expect(text).toContain('cost $0.010000: settled $0.010000, held or unknown $0.000000');
    expect(text).toContain('simulated price $0.030000 (3.00 credits)');
    expect(text).toContain('gross margin $0.020000, 66.7%');
    expect(text).toContain('total of 1 ended and priced runs: cost $0.010000');
    expect(text).toContain('Fully loaded margin: not known');
    expect(text).toContain('ledger reconciled, settled $0.010000, released $0.990000');
    expect(text).toContain('model tokens, input 100, cached input 40, output 10');
    expect(text).toContain('model $0.010000, workspace $0.000000, tools $0.000000');
  });

  it('keeps working, unpriced and inconsistent runs out of the total and counts them', () => {
    const text = tariffReport([
      run({ id: 'working', phase: 'running', state: 'active', snapshot: snapshot({ state: 'active' }) }),
      run({ id: 'starting', phase: 'starting', state: 'starting', snapshot: null }),
      run({ id: 'unmetered', snapshot: snapshot({ usage: null }) }),
      run({ id: 'other-list', priceVersion: '2026-12-22' }),
      run({ id: 'broken', snapshot: snapshot({ usage: [] }) }),
      run({ id: 'not-done', state: 'active' }),
    ]);
    expect(text).toContain('run working (active), not final');
    expect(text).toContain('no report yet: cost not known yet, at most $1.000000');
    expect(text).toContain('no price, its use was not reported');
    expect(text).toContain('no price, no tariff for 2026-12-22');
    expect(text).toContain('excluded from totals, The use of the attempts does not add up');
    expect(text).toContain('excluded from totals, gateway state is not final');
    expect(text).toContain('total of 0 ended and priced runs');
    expect(text).toContain('none without a price');
    expect(text).toContain('left out of the total: 2 still working, 2 ended without a price (cost $0.020000)');
  });

  it('counts the rest of the limit of a lost run as unknown cost', () => {
    const text = tariffReport([lost()]);
    expect(text).toContain('run r1 (failed), lost by the runtime');
    expect(text).not.toContain('not final');
    expect(text).toContain('cost $1.000000: settled $0.010000, held or unknown $0.990000');
    expect(text).toContain('excluded from totals, no final runtime report');
    expect(text).toContain('total of 0 ended and priced runs');
  });

  it('counts the whole limit of a run that was lost before any report', () => {
    const text = tariffReport([lost({ snapshot: null })]);
    expect(text).toContain('cost unknown, up to $1.000000');
    expect(text).toContain('total of 0 ended and priced runs');
  });

  it('does not put a figure on a lost run without a limit', () => {
    const uncapped = { capMicros: null };
    const text = tariffReport([
      lost({ ...uncapped, id: 'silent', snapshot: null }),
      lost({ ...uncapped, id: 'heard', snapshot: snapshot({ state: 'active', spend: spend({ capMicros: null }) }) }),
    ]);
    expect(text).toContain('cost not known: no report and no limit');
    expect(text).toContain('cost at least $0.010000');
    expect(text).toContain('excluded from totals, no final runtime report');
    expect(text).toContain('total of 0 ended and priced runs');
    expect(text).toContain('1 ended with a cost that is not known');
  });

  it('charges nothing to a run that was never sent or that the runtime refused', () => {
    const text = tariffReport([
      run({ state: 'cancelled', submittedAt: null, snapshot: null, ledger: ledger({ settle: 0, release: 1_000_000 }) }),
      run({
        state: 'failed',
        reason: { code: 'invalid_request', retryable: false },
        snapshot: null,
        ledger: ledger({ settle: 0, release: 1_000_000 }),
      }),
    ]);
    expect(text.match(/never ran: cost \$0\.000000/g)).toHaveLength(2);
    expect(text).toContain('total of 2 ended and priced runs: cost $0.000000');
  });

  it('counts held and unknown amounts as cost, and marks them while they can change', () => {
    const text = tariffReport([
      run({
        phase: 'reconciling',
        ledger: ledger({ release: 985_000, unknown: 5_000 }),
        snapshot: snapshot({
          spend: spend({ heldMicros: 2_000, unknownMicros: 3_000 }),
          usage: [{ ...attempt, openMicros: 5_000 }],
        }),
      }),
    ]);
    expect(text).toContain('run r1 (completed), reconciling: held or unknown amounts can still change');
    expect(text).toContain('cost $0.015000: settled $0.010000, held or unknown $0.005000');
    expect(text).toContain('excluded from totals, settlement is not final');
    expect(text).toContain('total of 0 ended and priced runs');
  });

  it('shows a negative margin when the cost passed the limit of the run', () => {
    const text = tariffReport([
      run({
        capMicros: 2_000,
        snapshot: snapshot({ spend: spend({ capMicros: 2_000 }) }),
        ledger: ledger({ first: 2000, hold: 2000, settle: 2000, release: 0 }),
      }),
    ]);
    expect(text).toContain('simulated price $0.006000 (0.60 credits)');
    expect(text).toContain('gross margin -$0.004000, -66.7%');
    expect(text).toContain('over limit $0.008000, useful cost $0.002000');
  });

  it('prices a run of the price list with paid searches by its own tariff', () => {
    const text = tariffReport([
      run({
        priceVersion: WEB_PRICE_VERSION,
        ledger: ledger({ settle: 15_000, release: 985_000 }),
        snapshot: snapshot({
          spend: spend({ actualMicros: 15_000 }),
          usage: [{ ...attempt, toolMicros: 5_000 }],
        }),
      }),
    ]);
    expect(text).toContain('simulated price $0.045000 (4.50 credits), tariff simulated-web-2026-12-24');
    expect(text).toContain('tools $0.005000');
  });

  it('separates platform-paid failure from a useful cancelled part without changing settlement', () => {
    const time = { usedMs: 300_000, platformMs: 150_000, isComplete: true, actualMicros: 6168 };
    const text = tariffReport([
      run({
        state: 'cancelled',
        snapshot: snapshot({
          state: 'cancelled',
          spend: spend({ actualMicros: 16_168 }),
          usage: [{ ...attempt, workspace: time }],
        }),
        ledger: ledger({ settle: 16_168, release: 983_832 }),
      }),
    ]);
    expect(text).toContain('ledger reconciled, settled $0.016168');
    expect(text).toContain('platform-paid workspace failures $0.003084, over limit $0.000000, useful cost $0.013084');
    expect(text).toContain('simulated price $0.039252');
  });

  it('leaves missing, conflicting, incomplete and pending evidence out of all amounts in the total', () => {
    const rows = [
      run({ ledger: null }),
      run({ ledger: ledger({ ownerMatches: 0 }) }),
      run({ ledger: ledger({ versionMatches: 0 }) }),
      run({ ledger: ledger({ valid: 0 }) }),
      run({ ledger: ledger({ hold: 1_000_001 }) }),
      run({ ledger: ledger({ settle: 9000, release: 991000 }) }),
      run({ ledger: ledger({ settle: 10000, unknown: 5, release: 989995 }) }),
      run({ snapshot: snapshot({ usage: [{ ...attempt, workspace: { ...attempt.workspace, isComplete: false } }] }) }),
      run({
        snapshot: snapshot({ usage: [attempt, attempt], spend: spend({ actualMicros: 20000 }) }),
        ledger: ledger({ settle: 20000, release: 980000 }),
      }),
    ];
    const text = tariffReport([run(), ...rows]);
    for (const reason of [
      'missing ledger',
      'owner mismatch',
      'price version mismatch',
      'invalid ledger entry or sequence',
      'hold still open or out of balance',
      'amount differs from the runtime',
      'workspace time is incomplete',
      'duplicated attempt usage',
    ]) {
      expect(text).toContain(reason);
    }
    expect(text).toContain('total of 1 ended and priced runs: cost $0.010000, simulated price $0.030000');
    expect(text).toContain('missing, inconsistent or unfinished evidence: 9');
  });

  it('reconciles an uncapped run and a hold raised above the cap acknowledged by the runtime', () => {
    const text = tariffReport([
      run({
        capMicros: null,
        snapshot: snapshot({ spend: spend({ capMicros: null }) }),
        ledger: ledger({ first: 0, hold: 10000, release: 0 }),
      }),
      run({ capMicros: 2_000_000, ledger: ledger({ hold: 2_000_000, release: 1_990_000 }) }),
    ]);
    expect(text).toContain('total of 2 ended and priced runs: cost $0.020000');
  });

  it('reads the run and signed ledger corrections together without exporting identities or content', () => {
    const db = openNodeSyncSql();
    try {
      db.all(
        'CREATE TABLE swarm_runs(owner,id,price_version,phase,state,submitted_at,cap_micros,reason,snapshot,created_at)',
      );
      db.all(
        'CREATE TABLE swarm_ledger(owner,run_id,seq INTEGER,kind,amount_micros INTEGER,price_version,PRIMARY KEY(run_id,seq))',
      );
      db.all(
        "INSERT INTO swarm_runs VALUES ('private owner','r1',?,'ended','completed',1,1000000,NULL,?,20)",
        WORKSPACE_PRICE_VERSION,
        JSON.stringify({ ...snapshot(), content: 'private content' }),
      );
      const read = () => db.all<{ ledger: string | null }>(tariffQuery(10))[0]?.ledger;
      expect(read()).toBeNull();
      const append = (seq: number, kind: string, amount: number) =>
        db.all(
          "INSERT INTO swarm_ledger VALUES('private owner','r1',?,?,?,?)",
          seq,
          kind,
          amount,
          WORKSPACE_PRICE_VERSION,
        );
      append(0, 'hold', 1_000_000);
      append(1, 'settle', 9_000);
      append(2, 'unknown', 1_000);
      append(3, 'release', 990_000);
      append(4, 'unknown', -1_000);
      append(5, 'settle', 1_000);
      expect(db.all(tariffQuery(21))).toEqual([]);
      expect(tariffRows([{ success: true, results: db.all(tariffQuery(10)) }])).toHaveLength(1);
      expect(JSON.stringify(db.all(tariffQuery(10)))).not.toContain('private');
      expect(JSON.parse(read() ?? 'null')).toEqual(ledger({ entries: 6 }));
      db.all("UPDATE swarm_ledger SET owner='other', price_version='old' WHERE seq=3");
      expect(JSON.parse(read() ?? 'null')).toMatchObject({ ownerMatches: 0, versionMatches: 0 });
      db.all('DELETE FROM swarm_ledger WHERE seq=2');
      expect(JSON.parse(read() ?? 'null')).toMatchObject({ valid: 0 });
    } finally {
      db.close();
    }
  });
});

describe('the options of the tariff script', () => {
  it('requires one successful query with readable rows before printing totals', () => {
    const ok = { success: true, results: [] };
    for (const response of [
      null,
      [],
      [ok, ok],
      [{ results: [] }],
      [{ success: false, results: [] }],
      [{ ...ok, results: [null] }],
      [{ ...ok, results: [{}] }],
    ]) {
      expect(tariffRows(response)).toBeNull();
    }
    expect(tariffRows([ok])).toEqual([]);
  });

  it('accepts staging or the local database', () => {
    expect(readTariffOptions({ env: 'staging', days: '7' })).toEqual({ days: 7 });
    expect(readTariffOptions({ local: true, days: '30', persistTo: '/tmp/d1' })).toEqual({ days: 30 });
  });

  it('refuses any other environment, loose numbers and a state directory without --local', () => {
    for (const options of [
      { days: '7' },
      { env: 'production', days: '7' },
      { env: 'staging', local: true, days: '7' },
      { env: 'staging', days: '7', persistTo: '/tmp/d1' },
      ...['0', '-1', '1.5', '1e3', '0x10', ' 7', '', '10000'].map((days) => ({ env: 'staging', days })),
    ]) {
      expect(readTariffOptions(options)).toHaveProperty('error');
    }
  });
});
