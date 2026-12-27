import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { NavGoalClientTracker } from './nav_goal_clients.js';

function createHarness({ stubborn = false, unkillable = false, isLinux = true } = {}) {
    const alive = new Set();
    const procs = new Map();
    const signals = [];
    const logs = [];
    const tracker = new NavGoalClientTracker({
        isLinux,
        pollMs: 1,
        softMs: 15,
        hardMs: 15,
        processKill: (pid, sig) => {
            signals.push([pid, sig]);
            const target = pid < 0 ? -pid : pid;
            if (sig === 0) {
                if (!alive.has(target)) { const err = new Error('ESRCH'); err.code = 'ESRCH'; throw err; }
                return;
            }
            if (unkillable) return;
            if (stubborn && sig === 'SIGTERM') return;
            if (alive.has(target)) {
                alive.delete(target);
                const proc = procs.get(target);
                if (proc) proc.emit('exit', null, sig);
            }
        },
        listByPgid: (pgid) => (alive.has(pgid) ? [pgid] : []),
        log: (line) => logs.push(line)
    });
    const addProc = (requestId, pid) => {
        const proc = new EventEmitter();
        proc.pid = pid;
        proc.kill = () => {};
        procs.set(pid, proc);
        alive.add(pid);
        tracker.add({ requestId, proc, pid, goal: { x: 1, y: 2, yaw: 0 } });
        return proc;
    };
    return { tracker, signals, alive, logs, addProc };
}

test('客户端正常退出后自动从跟踪表移除', () => {
    const { tracker, addProc } = createHarness();
    const proc = addProc('nav-1', 1001);
    assert.equal(tracker.size, 1);
    proc.emit('exit', 0, null);
    assert.equal(tracker.size, 0);
});

test('下发新目标时仅回收旧客户端，保留最新目标', async () => {
    const { tracker, signals, alive, addProc } = createHarness();
    addProc('nav-old', 1001);
    addProc('nav-new', 1002);

    const res = await tracker.reapExcept('nav-new', 'superseded');

    assert.equal(res.targeted, 1);
    assert.equal(res.residual, 0);
    assert.deepEqual(tracker.list().map((e) => e.requestId), ['nav-new']);
    assert.ok(alive.has(1002));
    assert.ok(!alive.has(1001));
    // 优先向进程组投递 SIGTERM（detached 子进程 pgid = pid）
    assert.ok(signals.some(([pid, sig]) => pid === -1001 && sig === 'SIGTERM'));
});

test('停止导航时回收全部客户端且幂等', async () => {
    const { tracker, alive, addProc } = createHarness();
    addProc('nav-a', 2001);
    addProc('nav-b', 2002);

    const first = await tracker.reapAll('stop_task');
    assert.equal(first.targeted, 2);
    assert.equal(first.residual, 0);
    assert.equal(tracker.size, 0);
    assert.equal(alive.size, 0);

    const second = await tracker.reapAll('stop_task');
    assert.deepEqual(second, { targeted: 0, residual: 0 });
});

test('SIGTERM 不退出时升级为 SIGKILL', async () => {
    const { tracker, signals, alive, addProc } = createHarness({ stubborn: true });
    addProc('nav-stubborn', 3001);

    const res = await tracker.reapAll('stop_task');

    assert.equal(res.targeted, 1);
    assert.equal(res.residual, 0);
    assert.equal(tracker.size, 0);
    assert.equal(alive.size, 0);
    assert.ok(signals.some(([pid, sig]) => pid === -3001 && sig === 'SIGKILL'));
});

test('进程无法杀死时返回 residual 并仍清理跟踪表', async () => {
    const { tracker, addProc } = createHarness({ unkillable: true });
    addProc('nav-zombie', 4001);

    const res = await tracker.reapAll('stop_task');

    assert.equal(res.targeted, 1);
    assert.equal(res.residual, 1);
    assert.equal(tracker.size, 0);
});

test('非 Linux 平台降级为仅按 pid 终止', async () => {
    const { tracker, signals, alive, addProc } = createHarness({ isLinux: false });
    addProc('nav-win', 5001);

    const res = await tracker.reapAll('stop_task');

    assert.equal(res.targeted, 1);
    assert.equal(res.residual, 0);
    assert.equal(alive.size, 0);
    assert.ok(signals.every(([pid]) => pid > 0));
});

test('reap 不存在的 requestId 安全返回', async () => {
    const { tracker } = createHarness();
    const res = await tracker.reap('missing');
    assert.equal(res.skipped, true);
    assert.equal(res.residual, false);
});
