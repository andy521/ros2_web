// ============================================================================
// nav_goal_clients.js
//
// 跟踪并回收「导航目标下发」的旁路子进程（ros2 action send_goal ...）。
//
// 背景：/api/navigate_to_pose 以 detached 方式 spawn 一个 ros2 action
// send_goal 客户端进程去下发 NavigateToPose 目标，该进程会一直阻塞等待
// action 结果。它不属于 registry 里的受管任务（不能由 terminateTask 触及），
// 因此必须在以下时机主动回收，否则会成为孤儿进程：
//   1) 下发新目标时（最新目标优先，旧客户端不再需要）
//   2) 停止导航时（nav2 已停止，等待结果的客户端永远不会返回）
//   3) 后端退出时
//
// 只回收本进程 spawn 的客户端进程组，不触碰 nav2 / bringup 等其他进程。
// ============================================================================
import fs from 'fs';

const defaultProcessKill = (pid, sig) => process.kill(pid, sig);

function defaultListPidsByPgid(pgid) {
    const out = [];
    let entries = [];
    try { entries = fs.readdirSync('/proc'); } catch { return out; }
    for (const e of entries) {
        if (!/^\d+$/.test(e)) continue;
        const pid = parseInt(e, 10);
        if (pid === process.pid) continue;
        try {
            const raw = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
            const rparen = raw.lastIndexOf(')');
            if (rparen < 0) continue;
            const rest = raw.slice(rparen + 2).trim().split(/\s+/);
            const state = rest[0];
            if (state === 'Z') continue; // 僵尸进程不算存活，等父进程回收即可
            if (parseInt(rest[2], 10) === pgid) out.push(pid);
        } catch { /* 进程可能已退出，忽略 */ }
    }
    return out;
}

export class NavGoalClientTracker {
    constructor(options = {}) {
        this.isLinux = options.isLinux ?? (process.platform === 'linux');
        this.pollMs = options.pollMs ?? 100;
        this.softMs = options.softMs ?? 1500;
        this.hardMs = options.hardMs ?? 1500;
        this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
        this.processKill = options.processKill ?? defaultProcessKill;
        this.listByPgid = options.listByPgid ?? defaultListPidsByPgid;
        this.log = options.log ?? ((line) => console.log(line));
        this.clients = new Map();
    }

    get size() { return this.clients.size; }

    list() { return Array.from(this.clients.values()); }

    add({ requestId, proc, pid = proc && proc.pid, pgid = null, goal = null }) {
        const entry = {
            requestId,
            proc,
            pid,
            pgid: this.isLinux ? (pgid ?? pid) : null,
            goal,
            startedAt: Date.now(),
            exited: false,
            reaping: null
        };
        this.clients.set(requestId, entry);
        if (proc && typeof proc.once === 'function') {
            const onGone = () => {
                entry.exited = true;
                // 正常结束时自行摘除；回收进行中则交给回收流程统一摘除
                if (!entry.reaping && this.clients.get(requestId) === entry) this.clients.delete(requestId);
            };
            proc.once('exit', onGone);
            proc.once('error', onGone);
        }
        return entry;
    }

    _pidAlive(pid) {
        if (!pid) return false;
        try { this.processKill(pid, 0); return true; }
        catch (e) { return !!(e && e.code === 'EPERM'); }
    }

    _alive(entry) {
        if (!entry.exited && this._pidAlive(entry.pid)) return true;
        if (this.isLinux && entry.pgid) {
            try { return this.listByPgid(entry.pgid).length > 0; } catch { return false; }
        }
        return false;
    }

    _signal(entry, signal) {
        // 先向进程组投递（detached 子进程自成进程组，bash 与 python 一并覆盖），
        // 再补投主进程，最后兜底 proc.kill，均为幂等操作。
        if (this.isLinux && entry.pgid) {
            try { this.processKill(-entry.pgid, signal); }
            catch (e) { if (e && e.code !== 'ESRCH') this.log(`[nav_goal] kill -${entry.pgid} ${signal} failed: ${e.message}`); }
        }
        try { this.processKill(entry.pid, signal); }
        catch (e) { if (e && e.code !== 'ESRCH') this.log(`[nav_goal] kill ${entry.pid} ${signal} failed: ${e.message}`); }
        try { entry.proc && typeof entry.proc.kill === 'function' && entry.proc.kill(signal); } catch { /* ignore */ }
    }

    async _waitGone(entry, timeoutMs) {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
            if (!this._alive(entry)) return true;
            if (Date.now() >= deadline) return false;
            await this.sleep(this.pollMs);
        }
    }

    async _reap(entry, reason) {
        if (entry.reaping) return entry.reaping;
        entry.reaping = (async () => {
            const startedAt = Date.now();
            let residual = false;
            if (this._alive(entry)) {
                this._signal(entry, 'SIGTERM');
                let gone = await this._waitGone(entry, this.softMs);
                if (!gone) {
                    this._signal(entry, 'SIGKILL');
                    gone = await this._waitGone(entry, this.hardMs);
                }
                residual = !gone;
            }
            if (this.clients.get(entry.requestId) === entry) this.clients.delete(entry.requestId);
            this.log(`[nav_goal] reaped request=${entry.requestId} reason=${reason} elapsed=${Date.now() - startedAt}ms${residual ? ' RESIDUAL' : ''}`);
            return { requestId: entry.requestId, residual };
        })().finally(() => { entry.reaping = null; });
        return entry.reaping;
    }

    async reap(requestId, reason = 'reap') {
        const entry = this.clients.get(requestId);
        if (!entry) return { requestId, residual: false, skipped: true };
        return this._reap(entry, reason);
    }

    async reapExcept(keepRequestId, reason = 'superseded') {
        const entries = this.list().filter((e) => e.requestId !== keepRequestId);
        if (entries.length === 0) return { targeted: 0, residual: 0 };
        const results = await Promise.all(entries.map((e) => this._reap(e, reason)));
        return { targeted: results.length, residual: results.filter((r) => r.residual).length };
    }

    async reapAll(reason = 'reap_all') {
        const entries = this.list();
        if (entries.length === 0) return { targeted: 0, residual: 0 };
        const results = await Promise.all(entries.map((e) => this._reap(e, reason)));
        return { targeted: results.length, residual: results.filter((r) => r.residual).length };
    }
}
