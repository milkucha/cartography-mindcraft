/**
 * Loader for the frozen long-route tasks (probe/long_tasks.json). Validates the
 * fields the runner needs and throws a clear error on anything missing.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const LONG_TASKS_FILE = path.join(here, 'long_tasks.json');
export const ROUTE_TASKS = ['LC', 'LW1', 'LW2', 'MT', 'RV'];

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const isPoint = p => Boolean(p) && isNum(p.x) && isNum(p.y) && isNum(p.z);
const isText = v => typeof v === 'string' && v.trim() !== '';

function need(ok, id, what) {
    if (!ok) throw new Error(`long_tasks: task ${id ?? '?'}: missing or invalid ${what}`);
}

/** Throws when a task lacks a field its kind needs. Returns the task. */
export function validateLongTask(task) {
    need(task && typeof task === 'object', null, 'task object');
    need(isText(task.id), null, 'id');
    const id = task.id;
    if (ROUTE_TASKS.includes(id)) {
        need(isPoint(task.start), id, 'start {x,y,z}');
        need(isPoint(task.target), id, 'target {x,y,z}');
    } else if (id === 'M1') {
        need(isPoint(task.shore), id, 'shore {x,y,z}');
        need(isPoint(task.far_point), id, 'far_point {x,y,z}');
        need(isText(task.prompt_show), id, 'prompt_show');
        need(isText(task.prompt_walk), id, 'prompt_walk');
        need(task.arrive && isNum(task.arrive.radius_blocks) && isNum(task.arrive.consecutive_samples), id,
            'arrive {radius_blocks, consecutive_samples}');
        need(Array.isArray(task.lake_cells) && task.lake_cells.length > 0 &&
            task.lake_cells.every(c => Array.isArray(c) && c.length === 2 && c.every(isNum)), id,
            'lake_cells [[x,z],...]');
    }
    return task;
}

/** Load and validate the frozen tasks. Returns the parsed file ({ seed, spawn, tasks, ... }). */
export function loadLongTasks(file = LONG_TASKS_FILE) {
    let data;
    try {
        data = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
        throw new Error(`long_tasks: cannot read ${file}: ${e.message}`, { cause: e });
    }
    if (!data || !Array.isArray(data.tasks) || !data.tasks.length) throw new Error(`long_tasks: ${file} has no tasks array`);
    for (const task of data.tasks) validateLongTask(task);
    const ids = data.tasks.map(t => t.id);
    for (const id of [...ROUTE_TASKS, 'M1'])
        if (!ids.includes(id)) throw new Error(`long_tasks: task ${id} is missing`);
    return data;
}
