import express from 'express';
import cors from 'cors';
import { spawn, execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { NavGoalClientTracker } from './nav_goal_clients.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rosDistro = process.env.ROS_DISTRO || 'humble';
const IS_LINUX = process.platform === 'linux';

const app = express();
const port = 3000;

app.use(cors());
app.use(express.json());

// ======================= 停止算法参数（可环境变量覆盖） =======================
function intEnv(name, def) {
    const v = parseInt(process.env[name], 10);
    return Number.isFinite(v) && v > 0 ? v : def;
}
const POLL_MS = intEnv('STOP_POLL_MS', 200);
const SOFT_MS = intEnv('STOP_SOFT_TIMEOUT_MS', 8000);
const HARD_MS = intEnv('STOP_HARD_TIMEOUT_MS', 4000);

// ======================= 进程登记（ProcessRecord / ProcessRegistry） =======================
// record: { id, taskName, pid, pgid, leaderStartTime, cmd, startedAt, bashExited, proc }
class ProcessRegistry {
    constructor() { this.map = new Map(); }
    _key(taskName, id) { return `${taskName}:${id}`; }
    set(taskName, record) { this.map.set(this._key(taskName, record.id), record); }
    get(taskName, id) { return this.map.get(this._key(taskName, id)) || null; }
    delete(taskName, id) { this.map.delete(this._key(taskName, id)); }
    listByTask(taskName) {
        const prefix = `${taskName}:`;
        const out = [];
        for (const [k, v] of this.map) if (k.startsWith(prefix)) out.push(v);
        return out;
    }
    all() { return Array.from(this.map.values()); }
}
const registry = new ProcessRegistry();

// 导航目标下发客户端（ros2 action send_goal）跟踪器：独立于 registry，不参与 terminateTask
const navGoalClients = new NavGoalClientTracker();

// 运行时状态：当前导航使用的地图（不含 .yaml 的绝对路径）；地图保存互斥标志
let currentNavigationMapPath = null;
let saving = false;

// ======================= /proc 读取工具（Linux） =======================
function readProcStat(pid) {
    if (!IS_LINUX || !pid) return null;
    try {
        const raw = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        const rparen = raw.lastIndexOf(')');
        if (rparen < 0) return null;
        const rest = raw.slice(rparen + 2).trim().split(/\s+/);
        const pgid = parseInt(rest[2], 10);
        const starttime = rest[19];
        if (!Number.isFinite(pgid) || starttime === undefined) return null;
        return { pgid, starttime };
    } catch {
        return null;
    }
}
function readPgid(pid) { const s = readProcStat(pid); return s ? s.pgid : null; }
function getLeaderStartTime(pid) { const s = readProcStat(pid); return s ? s.starttime : null; }

function processAlive(pid) {
    if (!pid) return false;
    try { process.kill(pid, 0); return true; }
    catch (e) { return e && e.code === 'EPERM'; }
}

function collectDescendants(pid) {
    const result = new Set();
    if (!IS_LINUX || !pid) return result;
    const stack = [pid];
    while (stack.length) {
        const cur = stack.pop();
        let tids = [];
        try { tids = fs.readdirSync(`/proc/${cur}/task`); } catch { continue; }
        for (const tid of tids) {
            let children = '';
            try { children = fs.readFileSync(`/proc/${cur}/task/${tid}/children`, 'utf8'); } catch { continue; }
            for (const tok of children.trim().split(/\s+/)) {
                if (!tok) continue;
                const c = parseInt(tok, 10);
                if (Number.isFinite(c) && !result.has(c)) { result.add(c); stack.push(c); }
            }
        }
    }
    return result;
}

function listPidsByPgid(pgid) {
    const out = [];
    if (!IS_LINUX || !pgid) return out;
    let entries = [];
    try { entries = fs.readdirSync('/proc'); } catch { return out; }
    for (const e of entries) {
        if (!/^\d+$/.test(e)) continue;
        const pid = parseInt(e, 10);
        if (pid === process.pid) continue;
        const s = readProcStat(pid);
        if (s && s.pgid === pgid) out.push(pid);
    }
    return out;
}

function collectTree(rootPids) {
    const set = new Set();
    const queue = [];
    for (const r of rootPids) {
        if (r) { set.add(r); queue.push(r); }
    }
    while (queue.length) {
        const cur = queue.shift();
        for (const c of collectDescendants(cur)) {
            if (!set.has(c)) { set.add(c); queue.push(c); }
        }
        const pg = readPgid(cur);
        if (pg) {
            for (const q of listPidsByPgid(pg)) {
                if (!set.has(q)) { set.add(q); queue.push(q); }
            }
        }
    }
    set.delete(process.pid);
    return set;
}

function liveSet(pidSet) {
    const alive = [];
    for (const p of pidSet) {
        if (p !== process.pid && processAlive(p)) alive.push(p);
    }
    return alive;
}

function aliveTargets(record) {
    if (!record || !record.pid) return [];
    if (!IS_LINUX) {
        return processAlive(record.pid) ? [record.pid] : [];
    }
    return liveSet(collectTree([record.pid]));
}

// ======================= 信号投递（逐进程 + 各成员进程组 双通道） =======================
function dispatch(targets, signal, rootPgid) {
    const groups = new Set();
    if (IS_LINUX && rootPgid) groups.add(rootPgid);
    for (const pid of targets) {
        try { process.kill(pid, signal); }
        catch (e) { if (e && e.code !== 'ESRCH' && e.code !== 'EPERM') console.error(`[stop] kill ${pid} ${signal}:`, e.message); }
        const pg = readPgid(pid);
        if (pg) groups.add(pg);
    }
    if (IS_LINUX) {
        for (const g of groups) {
            try { process.kill(-g, signal); }
            catch (e) { if (e && e.code !== 'ESRCH') console.error(`[stop] kill -${g} ${signal}:`, e.message); }
        }
    }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitGone(persistent, timeoutMs) {
    const check = () => {
        const fresh = collectTree(Array.from(persistent));
        for (const p of fresh) persistent.add(p);
        persistent.delete(process.pid);
        return liveSet(persistent);
    };
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (check().length === 0) return true;
        await sleep(POLL_MS);
    }
    return check().length === 0;
}

// ======================= 彻底终止算法（状态机）【task_stop_fix 已上线，勿改】 =======================
async function terminateTask(record) {
    const startedAt = Date.now();
    if (!record || !record.pid) {
        return { success: true, signalPath: 'NONE', targetedPids: [], residualPids: [], elapsedMs: 0, idempotent: true };
    }

    if (!IS_LINUX) {
        if (!processAlive(record.pid)) {
            return { success: true, signalPath: 'NONE', targetedPids: [], residualPids: [], elapsedMs: 0, idempotent: true, degraded: true };
        }
        try { record.proc && record.proc.kill('SIGKILL'); } catch { /* ignore */ }
        const stillAlive = processAlive(record.pid);
        return {
            success: !stillAlive,
            signalPath: 'KILL',
            targetedPids: [record.pid],
            residualPids: stillAlive ? [record.pid] : [],
            elapsedMs: Date.now() - startedAt,
            idempotent: false,
            degraded: true
        };
    }

    const persistent = collectTree([record.pid]);
    const initial = liveSet(persistent);
    if (initial.length === 0) {
        return { success: true, signalPath: 'NONE', targetedPids: [], residualPids: [], elapsedMs: Date.now() - startedAt, idempotent: true };
    }

    const targeted = new Set(persistent);
    let signalPath = 'TERM';

    dispatch(initial, 'SIGTERM', record.pgid);
    let gone = await waitGone(persistent, SOFT_MS);

    if (!gone) {
        signalPath = 'TERM+KILL';
        dispatch([record.pid], 'SIGKILL', record.pgid);
        const mid = liveSet(persistent);
        for (const p of mid) targeted.add(p);
        dispatch(mid, 'SIGKILL');
        gone = await waitGone(persistent, HARD_MS);

        if (!gone) {
            const again = liveSet(persistent);
            for (const p of again) targeted.add(p);
            dispatch(again, 'SIGKILL');
            gone = await waitGone(persistent, Math.min(HARD_MS, 2000));
        }
    }

    const residual = liveSet(persistent);
    return {
        success: residual.length === 0,
        signalPath,
        targetedPids: Array.from(targeted),
        residualPids: residual,
        elapsedMs: Date.now() - startedAt
    };
}

// ======================= 残留校验辅助（ROS 层，可降级） =======================
function rosExec(innerCmd, timeout = 5000) {
    return new Promise((resolve) => {
        if (!IS_LINUX) return resolve(null);
        const cmd = `source /opt/ros/${rosDistro}/setup.bash >/dev/null 2>&1; ${innerCmd}`;
        execFile('bash', ['-c', cmd], { timeout }, (err, stdout) => {
            if (err) return resolve(null);
            resolve(String(stdout || ''));
        });
    });
}

async function getCmdVelPublisherCount() {
    const out = await rosExec('ros2 topic info /cmd_vel --verbose 2>/dev/null | grep -m1 "Publisher count"');
    if (!out) return null;
    const m = out.match(/Publisher count:\s*(\d+)/);
    return m ? parseInt(m[1], 10) : null;
}

async function getActiveNavNodes() {
    const out = await rosExec('ros2 node list 2>/dev/null');
    if (out === null) return null;
    return out.split('\n').map((s) => s.trim()).filter(Boolean)
        .filter((n) => /amcl|bt_navigator|controller_server|planner_server|map_server|velocity_smoother/.test(n));
}

// ======================= 配置与 ROS 命令构建 =======================
function loadConfig() {
    try {
        const configPath = path.join(__dirname, 'ros_config.json');
        const data = fs.readFileSync(configPath, 'utf8');
        return JSON.parse(data);
    } catch (err) {
        console.error('无法读取配置文件:', err);
        return { tasks: { mapping: [] } };
    }
}

function shellQuote(value) {
    return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function resolveWorkspaceSetup() {
    const explicitSetup = process.env.ROBOT_WORKSPACE_SETUP?.trim();
    if (explicitSetup) {
        return explicitSetup;
    }
    const explicitWorkspace = process.env.ROBOT_WORKSPACE?.trim();
    const home = process.env.HOME || '';
    const candidates = [
        explicitWorkspace ? path.join(explicitWorkspace, 'install/setup.bash') : null,
        home ? path.join(home, 'xuegeros_ws', 'install/setup.bash') : null,
        home ? path.join(home, 'xuegecar_ws', 'install/setup.bash') : null,
        home ? path.join(home, 'fishbot', 'install/setup.bash') : null
    ].filter(Boolean);
    return candidates.find((candidate) => fs.existsSync(candidate)) || '';
}

function buildShellCommand(command, args = []) {
    const safeArgs = (args || []).map((arg) => shellQuote(arg));
    return [command, ...safeArgs].join(' ');
}

function buildRosCommand(command, args = []) {
    const steps = [`source /opt/ros/${rosDistro}/setup.bash`];
    const workspaceSetup = resolveWorkspaceSetup();
    if (workspaceSetup) {
        steps.push(`source ${shellQuote(workspaceSetup)}`);
    }
    steps.push(buildShellCommand(command, args));
    return steps.join(' && ');
}

function launchManagedTask(taskName, task, argsOverride) {
    const { id, command, description } = task;
    const taskArgs = Array.isArray(argsOverride) ? argsOverride : (Array.isArray(task.args) ? task.args : []);
    const fullCommand = buildRosCommand(command, taskArgs);
    console.log(`[${id}] 启动: ${description} (${command} ${taskArgs.join(' ')})`);

    const proc = spawn('bash', ['-c', fullCommand], { detached: true, stdio: 'inherit' });
    const record = {
        id,
        taskName,
        pid: proc.pid,
        pgid: IS_LINUX ? proc.pid : null,
        leaderStartTime: IS_LINUX ? getLeaderStartTime(proc.pid) : null,
        cmd: fullCommand,
        startedAt: Date.now(),
        bashExited: false,
        proc
    };
    proc.on('error', (err) => {
        console.error(`[${id}] 启动错误:`, err.message);
        record.bashExited = true;
    });
    proc.on('exit', (code) => {
        console.log(`[${id}] 已退出 (代码: ${code})`);
        record.bashExited = true;
    });
    registry.set(taskName, record);
    return record;
}

// ======================= 运行时配置 =======================
app.get('/api/runtime_config', (req, res) => {
    const config = loadConfig();
    res.json({
        topics: config.topics || {},
        camera: config.camera || {}
    });
});

// ======================= 启动任务 =======================
app.post('/api/run_task/:taskName', (req, res) => {
    const taskName = req.params.taskName;
    console.log(`收到启动任务请求: ${taskName}`);
    const config = loadConfig();
    const tasks = config.tasks[taskName] || [];
    if (tasks.length === 0) {
        return res.status(404).json({ success: false, error: `任务类别 ${taskName} 未定义或为空` });
    }
    try {
        tasks.forEach((task) => {
            const delay = task.delay || 0;
            setTimeout(() => {
                const existing = registry.get(taskName, task.id);
                if (aliveTargets(existing).length > 0) {
                    console.log(`[${task.id}] 已在运行，忽略重复启动`);
                    return;
                }
                launchManagedTask(taskName, task);
            }, delay);
        });
        res.json({ success: true, message: `任务 [${taskName}] 已按配置启动` });
    } catch (error) {
        console.error(`[${taskName}] 启动失败:`, error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ======================= 停止任务（彻底停止算法） =======================
app.post('/api/stop_task/:taskName', async (req, res) => {
    const taskName = req.params.taskName;
    console.log(`收到停止任务请求: ${taskName}`);
    const config = loadConfig();
    const tasks = config.tasks[taskName] || [];
    if (tasks.length === 0) {
        return res.status(404).json({ success: false, error: `任务类别 ${taskName} 未定义或为空` });
    }
    try {
        const baselinePublishers = await getCmdVelPublisherCount();
        const perTask = [];
        let anyResidual = false;

        for (const task of tasks) {
            const id = task.id;
            const record = registry.get(taskName, id);
            const result = await terminateTask(record);
            const residualPids = result.residualPids || [];
            const residual = residualPids.length > 0;
            if (residual) anyResidual = true;

            let cmdVelPublishers = null;
            let navNodes = null;
            if (taskName === 'navigation' || taskName === 'startup' || taskName === 'mapping') {
                cmdVelPublishers = await getCmdVelPublisherCount();
            }
            if (taskName === 'navigation') {
                navNodes = await getActiveNavNodes();
            }

            if (!residual && record) registry.delete(taskName, id);

            console.log(`[stop ${taskName}:${id}] path=${result.signalPath} targets=${result.targetedPids.length} residual=${residualPids.length} elapsed=${result.elapsedMs}ms cmdVelPublishers=${cmdVelPublishers}`);

            perTask.push({
                id,
                signalPath: result.signalPath,
                targetedPids: result.targetedPids,
                residualPids,
                elapsedMs: result.elapsedMs,
                cmdVelPublishers,
                navNodes,
                idempotent: !!result.idempotent
            });
        }

        // 停止导航时一并回收 navigate_to_pose 客户端（send_goal），
        // 防止 nav2 停止后客户端永久挂起、并在下次启动导航时重投旧目标
        let navGoalReap = { targeted: 0, residual: 0 };
        if (taskName === 'navigation') {
            try {
                navGoalReap = await navGoalClients.reapAll('stop_task');
            } catch (err) {
                console.error('[stop navigation] 回收导航目标客户端失败:', err.message);
            }
        }

        // 导航彻底停止后清除“导航中地图”标记
        if (taskName === 'navigation' && !anyResidual) currentNavigationMapPath = null;

        const details = {
            taskName,
            platform: process.platform,
            degraded: !IS_LINUX,
            baselinePublishers,
            tasks: perTask,
            navGoals: navGoalReap
        };

        if (anyResidual) {
            return res.json({ success: false, residual: true, error: `任务 [${taskName}] 停止后仍有进程残留`, details });
        }
        return res.json({ success: true, residual: false, message: `任务 [${taskName}] 已彻底停止`, details });
    } catch (error) {
        console.error(`[${taskName}] 停止失败:`, error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ======================= 任务状态（实时存活探测） =======================
app.get('/api/task_status/:taskName', (req, res) => {
    const taskName = req.params.taskName;
    const config = loadConfig();
    const tasks = config.tasks[taskName] || [];
    const isRunning = tasks.some((task) => aliveTargets(registry.get(taskName, task.id)).length > 0);
    res.json({ isRunning });
});

// 兼容旧的接口 (映射到 mapping 任务)
app.post('/api/start_mapping', (req, res) => res.redirect(307, '/api/run_task/mapping'));
app.post('/api/stop_mapping', (req, res) => res.redirect(307, '/api/stop_task/mapping'));
app.get('/api/mapping_status', (req, res) => res.redirect(301, '/api/task_status/mapping'));

// ======================= 地图列表（过滤隐藏/非普通文件） =======================
app.get('/api/list_maps', (req, res) => {
    const config = loadConfig();
    const mapsDir = config.maps_dir || config.save_map?.save_dir || '/tmp';
    try {
        if (!fs.existsSync(mapsDir)) {
            return res.json({ maps: [] });
        }
        const files = fs.readdirSync(mapsDir, { withFileTypes: true })
            .filter((d) => d.isFile() && !d.name.startsWith('.') && d.name.endsWith('.yaml'))
            .map((d) => ({
                name: d.name.replace('.yaml', ''),
                path: path.join(mapsDir, d.name.replace('.yaml', ''))
            }))
            .sort((a, b) => a.name.localeCompare(b.name));
        res.json({ maps: files });
    } catch (err) {
        console.error('[list_maps] 读取地图目录失败:', err);
        res.status(500).json({ maps: [], error: err.message });
    }
});

// ======================= 启动导航 =======================
app.post('/api/start_navigation', async (req, res) => {
    const { mapPath } = req.body;
    if (!mapPath || mapPath.trim() === '') {
        return res.status(400).json({ success: false, error: '请指定地图路径 (mapPath)' });
    }
    const config = loadConfig();
    const tasks = config.tasks['navigation'] || [];
    if (tasks.length === 0) {
        return res.status(404).json({ success: false, error: '未找到 navigation 任务配置' });
    }
    try {
        // 上一轮导航未正常停止时可能遗留目标客户端，启动前先清理，避免旧目标被新 nav2 重新接收
        const navRunning = tasks.some((t) => aliveTargets(registry.get('navigation', t.id)).length > 0);
        if (!navRunning) {
            try {
                await navGoalClients.reapAll('start_navigation');
            } catch (err) {
                console.error('[start_navigation] 清理旧目标客户端失败:', err.message);
            }
        }
        tasks.forEach((task) => {
            const delay = task.delay || 0;
            const baseArgs = Array.isArray(task.args) ? task.args : [];
            const navArgs = [...baseArgs, `map:=${mapPath}.yaml`];
            setTimeout(() => {
                const existing = registry.get('navigation', task.id);
                if (aliveTargets(existing).length > 0) {
                    console.log(`[${task.id}] 导航已在运行中，忽略重复启动`);
                    return;
                }
                console.log(`[${task.id}] 启动导航, 地图: ${mapPath}`);
                launchManagedTask('navigation', task, navArgs);
            }, delay);
        });
        // 记录当前导航地图（用于删除占用判定）
        currentNavigationMapPath = path.resolve(mapPath);
        res.json({ success: true, message: `导航已启动，地图: ${mapPath}` });
    } catch (error) {
        console.error('[start_navigation] 启动失败:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// 停止导航 / 查询导航状态 (复用通用接口)
app.post('/api/stop_navigation', (req, res) => res.redirect(307, '/api/stop_task/navigation'));
app.get('/api/navigation_status', (req, res) => res.redirect(301, '/api/task_status/navigation'));

// ======================= 删除地图（安全校验 + 级联图像 + 原子回滚） =======================
app.delete('/api/maps/:name', (req, res) => {
    if (req.get('X-Map-Delete') !== '1') {
        return res.status(403).json({ success: false, error: '来源非法' });
    }
    const origin = req.get('Origin');
    if (origin) {
        try {
            const originHost = new URL(origin).hostname;
            if (originHost !== req.hostname) {
                return res.status(403).json({ success: false, error: '跨站来源被拒绝' });
            }
        } catch {
            return res.status(403).json({ success: false, error: '来源非法' });
        }
    }

    const name = req.params.name;
    if (!name || name.startsWith('.') || /[\/\\\x00-\x1f]/.test(name) || Buffer.byteLength(name) > 250) {
        return res.status(400).json({ success: false, error: '地图名称非法' });
    }

    const config = loadConfig();
    const mapsDir = config.maps_dir || config.save_map?.save_dir || '/tmp';
    const base = path.resolve(mapsDir, name);
    const yamlPath = `${base}.yaml`;

    if (saving) {
        return res.status(409).json({ success: false, error: '地图正在保存，请稍后' });
    }
    if (currentNavigationMapPath && path.resolve(currentNavigationMapPath) === base) {
        return res.status(409).json({ success: false, error: '这张地图正在导航中，请先关闭导航' });
    }
    if (!fs.existsSync(yamlPath) || !fs.statSync(yamlPath).isFile()) {
        return res.status(404).json({ success: false, error: '地图不存在' });
    }

    // 解析 .yaml 的 image 字段（仅接受同目录纯文件名，防越界）
    let imageName = null;
    try {
        const txt = fs.readFileSync(yamlPath, 'utf8');
        const m = txt.match(/^\s*image:\s*(.+)$/m);
        if (m) imageName = m[1].trim().replace(/^["']|["']$/g, '');
    } catch { /* ignore */ }

    const delPaths = [yamlPath];
    if (imageName && path.basename(imageName) === imageName) {
        delPaths.push(path.join(mapsDir, imageName));
    }

    let staging;
    try {
        staging = fs.mkdtempSync(path.join(mapsDir, '.map-delete-'));
    } catch (e) {
        return res.status(500).json({ success: false, error: '创建暂存失败: ' + e.message });
    }

    const moved = [];
    try {
        for (const p of delPaths) {
            if (fs.existsSync(p)) {
                const dst = path.join(staging, path.basename(p));
                fs.renameSync(p, dst);
                moved.push([p, dst]);
            }
        }
        fs.rmSync(staging, { recursive: true, force: true });
        res.json({ success: true, message: `地图 ${name} 已删除`, deleted: delPaths.map((p) => path.basename(p)) });
    } catch (err) {
        for (const [orig, dst] of moved) {
            try { if (fs.existsSync(dst)) fs.renameSync(dst, orig); } catch { /* ignore */ }
        }
        try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
        res.status(500).json({ success: false, error: '删除失败: ' + err.message });
    }
});

// ======================= 保存地图（暂存 + 超时 + 非空校验 + 原子转正；不登记 registry） =======================
app.post('/api/save_map', (req, res) => {
    const { mapName } = req.body;
    if (!mapName || mapName.trim() === '') {
        return res.status(400).json({ success: false, error: '地图名称不能为空' });
    }
    if (saving) {
        return res.status(409).json({ success: false, error: '正在保存地图，请等待当前保存完成' });
    }

    const config = loadConfig();
    const saveMapConfig = config.save_map;
    if (!saveMapConfig || !saveMapConfig.command) {
        return res.status(500).json({ success: false, error: 'ros_config.json 中未配置 save_map 命令' });
    }

    const saveDir = saveMapConfig.save_dir || '/tmp';
    const safeName = mapName.trim().replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '_');
    if (!safeName || safeName.length > 180 || Buffer.byteLength(safeName) > 180) {
        return res.status(400).json({ success: false, error: '地图名称过长或无效' });
    }
    const savePath = `${saveDir}/${safeName}`;

    let staging;
    try {
        fs.mkdirSync(saveDir, { recursive: true });
        staging = fs.mkdtempSync(path.join(saveDir, '.map-save-'));
    } catch (e) {
        return res.status(500).json({ success: false, error: '创建暂存目录失败: ' + e.message });
    }
    const stagingBase = path.join(staging, safeName);

    // gmapping 适配：volatile 单档 + 超时
    const extraArgs = ['--ros-args', '-p', 'save_map_timeout:=10.0', '-p', 'map_subscribe_transient_local:=false'];
    const args = [...(saveMapConfig.args || []), stagingBase, ...extraArgs];
    const fullCommand = buildRosCommand(saveMapConfig.command, args);

    console.log(`[save_map] 正在保存地图到暂存: ${stagingBase}`);
    saving = true;

    // 注意：save_map 使用独立 spawn，不进入 registry（守护停止算法，避免被误杀/登记）
    const proc = spawn('bash', ['-c', fullCommand], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });

    let done = false;
    let timer = null;
    const finish = (fn) => {
        if (done) return;
        done = true;
        saving = false;
        if (timer) clearTimeout(timer);
        try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
        try { fn(); } catch { /* ignore */ }
    };

    timer = setTimeout(() => {
        try { process.kill(-proc.pid, 'SIGTERM'); } catch { /* ignore */ }
        setTimeout(() => { try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* ignore */ } }, 2000);
        finish(() => res.status(504).json({ success: false, error: '保存超时，请确认建图仍在运行' }));
    }, 45000);

    proc.on('exit', (code) => {
        if (done) return;
        const pgm = `${stagingBase}.pgm`;
        const yml = `${stagingBase}.yaml`;
        const ok = code === 0
            && fs.existsSync(pgm) && fs.statSync(pgm).size > 0
            && fs.existsSync(yml) && fs.statSync(yml).size > 0;
        if (!ok) {
            finish(() => res.status(500).json({ success: false, error: '地图文件未完整生成或保存失败' }));
            return;
        }
        try {
            fs.renameSync(pgm, `${savePath}.pgm`);
            fs.renameSync(yml, `${savePath}.yaml`);
            finish(() => res.json({ success: true, message: `地图已保存至 ${savePath}`, path: savePath }));
        } catch (e) {
            finish(() => res.status(500).json({ success: false, error: '保存转正失败: ' + e.message }));
        }
    });
    proc.on('error', (err) => {
        finish(() => res.status(500).json({ success: false, error: err.message }));
    });
});

// ======================= 导航目标下发（nav2 navigate_to_pose action，非阻塞，不登记 registry） =======================
app.post('/api/navigate_to_pose', (req, res) => {
    const body = req.body || {};
    const nx = Number(body.x);
    const ny = Number(body.y);
    const nyaw = Number.isFinite(Number(body.yaw)) ? Number(body.yaw) : 0;

    if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
        return res.status(400).json({ success: false, error: '坐标无效或越界' });
    }
    if (!IS_LINUX) {
        return res.status(503).json({ success: false, error: '导航动作服务未就绪/当前环境不支持' });
    }

    const config = loadConfig();
    const navCfg = config.navigate_action || {
        name: '/navigate_to_pose',
        type: 'nav2_msgs/action/NavigateToPose',
        frame_id: 'map'
    };

    // 导航是否运行（后端二次兜底，前端亦有前置校验）
    const navTasks = (config.tasks && config.tasks.navigation) || [];
    const navRunning = navTasks.some((t) => aliveTargets(registry.get('navigation', t.id)).length > 0);
    if (!navRunning) {
        return res.status(409).json({ success: false, error: '导航未启动，请先开始导航' });
    }

    const half = nyaw / 2;
    const qz = Math.sin(half);
    const qw = Math.cos(half);
    const now = Date.now();
    const goal = {
        pose: {
            header: {
                frame_id: navCfg.frame_id || 'map',
                stamp: { sec: Math.floor(now / 1000), nanosec: (now % 1000) * 1000000 }
            },
            pose: {
                position: { x: nx, y: ny, z: 0 },
                orientation: { x: 0, y: 0, z: qz, w: qw }
            }
        },
        behavior_tree: ''
    };

    const goalJson = JSON.stringify(goal);
    const cmd = buildRosCommand('ros2', ['action', 'send_goal', navCfg.name, navCfg.type, goalJson]);
    const requestId = `nav-${now}-${Math.floor(Math.random() * 1000)}`;

    try {
        // 独立 spawn，非阻塞，不登记 registry（不影响终止/停止算法）
        const proc = spawn('bash', ['-c', cmd], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
        // 跟踪为导航目标客户端：换目标 / 停止导航 / 后端退出时由 navGoalClients 回收
        navGoalClients.add({
            requestId,
            proc,
            pid: proc.pid,
            pgid: IS_LINUX ? proc.pid : null,
            goal: { x: nx, y: ny, yaw: nyaw }
        });
        let outBuf = '';
        const collect = (buf) => { outBuf = (outBuf + String(buf)).slice(-2000); };
        if (proc.stdout) proc.stdout.on('data', collect);
        if (proc.stderr) proc.stderr.on('data', collect);
        proc.on('exit', (code) => {
            const tail = outBuf.slice(-300).replace(/\s+/g, ' ');
            console.log(`[navigate_to_pose ${requestId}] exit=${code} ${tail}`);
        });
        proc.on('error', (err) => console.error(`[navigate_to_pose ${requestId}] spawn error:`, err.message));

        // 最新目标优先：异步回收此前仍在等待 action 结果的客户端进程，避免挂起累积
        navGoalClients.reapExcept(requestId, 'superseded')
            .catch((err) => console.error('[nav_goal] 回收被替换目标客户端失败:', err.message));

        console.log(`[navigate_to_pose ${requestId}] dispatched goal (${nx.toFixed(2)}, ${ny.toFixed(2)}, yaw=${nyaw.toFixed(2)})`);
        return res.json({ success: true, accepted: true, dispatched: 1, action: navCfg.name, requestId });
    } catch (error) {
        console.error('[navigate_to_pose] 下发失败:', error);
        return res.status(500).json({ success: false, error: '导航目标下发失败: ' + error.message });
    }
});

// ======================= 系统资源状态（读 /proc /sys，2s 采样，降级 null） =======================
let systemSample = null;
let lastSampleAt = 0;
let lastCpuTimes = null;

function readCpuTimes() {
    try {
        const line = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0];
        const p = line.trim().split(/\s+/).slice(1).map(Number);
        const idle = p[3] + (p[4] || 0);
        const total = p.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
        return { idle, total };
    } catch { return null; }
}

function sampleSystem() {
    if (!IS_LINUX) return;
    try {
        const cpu = readCpuTimes();
        let cpuPct = null;
        if (cpu && lastCpuTimes) {
            const dt = cpu.total - lastCpuTimes.total;
            const di = cpu.idle - lastCpuTimes.idle;
            if (dt > 0) cpuPct = Math.max(0, Math.min(100, Math.round((1 - di / dt) * 100)));
        }
        if (cpu) lastCpuTimes = cpu;

        let mem = null;
        try {
            const mi = fs.readFileSync('/proc/meminfo', 'utf8');
            const get = (k) => { const m = mi.match(new RegExp('^' + k + ':\\s+(\\d+)', 'm')); return m ? Number(m[1]) * 1024 : null; };
            const total = get('MemTotal');
            const avail = get('MemAvailable');
            if (total && avail !== null) {
                const used = total - avail;
                mem = { total_bytes: total, used_bytes: used, percent: Math.round((used / total) * 100) };
            }
        } catch { /* ignore */ }

        let temp = null;
        try {
            const zones = fs.readdirSync('/sys/class/thermal').filter((d) => d.startsWith('thermal_zone'));
            for (const z of zones) {
                try {
                    const t = Number(fs.readFileSync(`/sys/class/thermal/${z}/temp`, 'utf8').trim());
                    if (Number.isFinite(t) && t > 0) { temp = Math.round((t / 1000) * 10) / 10; break; }
                } catch { /* ignore */ }
            }
        } catch { /* ignore */ }

        systemSample = { cpu_percent: cpuPct, memory: mem, cpu_temperature_c: temp };
        lastSampleAt = Date.now();
    } catch { /* ignore */ }
}

{
    const t = setInterval(sampleSystem, 2000);
    if (t && typeof t.unref === 'function') t.unref();
}
sampleSystem();

app.get('/api/system-status', (req, res) => {
    const fresh = systemSample && (Date.now() - lastSampleAt) < 8000;
    const s = fresh ? systemSample : { cpu_percent: null, memory: null, cpu_temperature_c: null };
    res.json({
        success: true,
        hostname: os.hostname(),
        cpu_percent: s.cpu_percent,
        memory: s.memory,
        cpu_temperature_c: s.cpu_temperature_c,
        server_time: Date.now(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        sampled_at: lastSampleAt || null
    });
});

// ======================= 退出清理（彻底停止后再退出） =======================
async function stopAllProcesses() {
    console.log('正在清理所有活跃进程...');
    try {
        const navReap = await navGoalClients.reapAll('shutdown');
        if (navReap.targeted > 0) console.log(`[cleanup nav_goal_clients] reaped=${navReap.targeted} residual=${navReap.residual}`);
    } catch (err) {
        console.error('清理导航目标客户端出错:', err.message);
    }
    const records = registry.all();
    for (const record of records) {
        const result = await terminateTask(record);
        if (result.success) registry.delete(record.taskName, record.id);
        console.log(`[cleanup ${record.taskName}:${record.id}] path=${result.signalPath} residual=${result.residualPids.length} elapsed=${result.elapsedMs}ms`);
    }
}

let shuttingDown = false;
async function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`收到 ${signal}，开始彻底清理...`);
    try {
        await stopAllProcesses();
    } catch (err) {
        console.error('清理过程中出错:', err);
    }
    process.exit();
}

process.on('SIGINT', () => { gracefulShutdown('SIGINT'); });
process.on('SIGTERM', () => { gracefulShutdown('SIGTERM'); });

app.listen(port, () => {
    console.log(`ROS 2 运行服务后端已启动并监听在 http://localhost:${port}`);
});

// 供本地逻辑校验使用（Windows 降级/幂等分支）
export { terminateTask, aliveTargets, collectTree, registry, ProcessRegistry, readProcStat, collectDescendants, listPidsByPgid };
